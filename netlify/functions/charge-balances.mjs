// Scheduled function — runs every morning. Charges the balance of every
// split-schedule booking whose due date (paymentPlan.balanceDueDate, by
// default 14 days before arrival) has arrived, on the payment method the
// guest saved during the first Checkout.
//
// balanceStatus lifecycle (only on bookings with paymentPlan.mode "split"):
//   "scheduled"        down payment received, balance not yet due / not yet tried
//   "processing"       charge submitted, bank still settling (e.g. SEPA debit) —
//                      re-checked on every run until it resolves
//   "action_required"  automatic charge failed (declined, authentication
//                      needed, no saved method) — guest got a payment link,
//                      owner got an email; stripe-webhook.mjs marks it paid
//   "paid"             balance received
//
// Each booking is charged at most once automatically (idempotency key per
// booking in chargeBalanceOffSession), so a re-run or overlapping run can
// never double-charge.
import { listBookings, saveBooking, pushHistory } from "./_lib/store.mjs";
import { chargeBalanceOffSession, retrieveBalanceIntent, createBalancePaymentLink } from "./_lib/stripe.mjs";
import { todayInParis, isBalanceDue } from "./_lib/paymentPlan.mjs";
import { recordBalancePaid, notifyOwnerBalancePaid } from "./_lib/balance.mjs";
import { sendGuestEmail } from "./_lib/notify.mjs";
import { Resend } from "resend";

export default async () => {
  const today = todayInParis();
  const bookings = await listBookings({ strong: true });
  const results = [];

  for (const b of bookings) {
    if (!isBalanceDue(b, today)) continue;
    try {
      const r =
        b.balanceStatus === "processing" && b.balancePaymentIntentId
          ? await retrieveBalanceIntent(b.balancePaymentIntentId)
          : await chargeBalanceOffSession(b);

      if (r.outcome === "succeeded") {
        recordBalancePaid(b, r.paymentIntentId, b.paymentPlan.balanceCents, "automatic");
        await saveBooking(b.id, b);
        await notifyOwnerBalancePaid(b);
        await sendGuestEmail(b, "balancePaid");
      } else if (r.outcome === "processing") {
        if (b.balanceStatus !== "processing") {
          b.balanceStatus = "processing";
          b.balancePaymentIntentId = r.paymentIntentId;
          pushHistory(b, "balance_processing", { paymentIntentId: r.paymentIntentId });
          await saveBooking(b.id, b);
        }
      } else {
        await fallBackToPaymentLink(b, r.error);
      }
      results.push({ id: b.id, outcome: r.outcome });
    } catch (e) {
      // Leave the booking as it was so the next run retries; tell the owner.
      console.error(`charge-balances: ${b.id} failed:`, e.message);
      results.push({ id: b.id, outcome: "error", error: e.message });
    }
  }

  return new Response(JSON.stringify({ ok: true, today, results }), { headers: { "content-type": "application/json" } });
};

async function fallBackToPaymentLink(b, reason) {
  const link = await createBalancePaymentLink(b);
  b.balanceStatus = "action_required";
  b.balancePaymentLinkId = link.id;
  b.balancePaymentLinkUrl = link.url;
  b.balanceFailureReason = reason || null;
  pushHistory(b, "balance_action_required", { reason: reason || null, paymentLinkId: link.id });
  await saveBooking(b.id, b);
  await sendGuestEmail(b, "balanceActionRequired");
  await notifyOwnerBalanceFailed(b, reason);
}

async function notifyOwnerBalanceFailed(b, reason) {
  const key = process.env.RESEND_API_KEY;
  const ownerEmail = process.env.OWNER_EMAIL;
  if (!key || !ownerEmail) return;
  try {
    const resend = new Resend(key);
    const eur = (b.paymentPlan.balanceCents / 100).toFixed(2);
    await resend.emails.send({
      from: process.env.NOTIFY_FROM_EMAIL || "L'Ancienne École <bookings@ancienne-ecole.rent>",
      to: ownerEmail,
      subject: `Restant niet automatisch afgeschreven — ${b.name}, ${b.checkin} t/m ${b.checkout}`,
      html: `<div style="font-family: sans-serif;"><p>Het restant van <b>€${eur}</b> voor <b>${b.name}</b> (${b.checkin} t/m ${b.checkout}) kon niet automatisch worden afgeschreven${reason ? ` (<code>${String(reason).replace(/[<>&]/g, "")}</code>)` : ""}.</p><p>De gast heeft automatisch een betaallink gekregen: <a href="${b.balancePaymentLinkUrl}">${b.balancePaymentLinkUrl}</a>. Je krijgt een e-mail zodra er betaald is. Hoor je binnen een paar dagen niets, neem dan even contact op met de gast.</p></div>`,
    });
  } catch (e) {
    console.error("charge-balances: failed to notify owner:", e.message);
  }
}

export const config = {
  schedule: "0 6 * * *", // daily, 07:00 / 08:00 French time
};
