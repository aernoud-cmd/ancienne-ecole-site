// Shared by stripe-webhook.mjs (balance paid via the fallback Payment Link)
// and charge-balances.mjs (balance charged automatically) so both paths
// record and announce a paid balance identically.
import { Resend } from "resend";
import { pushHistory } from "./store.mjs";

// Shared with charge-balances.mjs (automatic charge) so both paths record
// the balance identically.
export function recordBalancePaid(booking, paymentIntentId, amountCents, via) {
  booking.balanceStatus = "paid";
  booking.balancePaidAt = new Date().toISOString();
  booking.balancePaymentIntentId = paymentIntentId;
  booking.payments = [
    ...(Array.isArray(booking.payments) ? booking.payments : []),
    { kind: "balance", paymentIntentId, amountCents, paidAt: booking.balancePaidAt, via },
  ];
  pushHistory(booking, "balance_paid", { paymentIntentId, amountCents, via });
}

export async function notifyOwnerBalancePaid(booking) {
  const key = process.env.RESEND_API_KEY;
  const ownerEmail = process.env.OWNER_EMAIL;
  if (!key || !ownerEmail) return;
  try {
    const resend = new Resend(key);
    const eur = ((booking.paymentPlan?.balanceCents || 0) / 100).toFixed(2);
    await resend.emails.send({
      from: process.env.NOTIFY_FROM_EMAIL || "L'Ancienne École <bookings@ancienne-ecole.rent>",
      to: ownerEmail,
      subject: `Restant betaald — ${booking.name}, ${booking.checkin} t/m ${booking.checkout}`,
      html: `<div style="font-family: sans-serif;"><p>Het restant van <b>€${eur}</b> voor <b>${booking.name}</b> (${booking.checkin} t/m ${booking.checkout}) is betaald. De boeking is nu volledig voldaan.</p></div>`,
    });
  } catch (e) {
    console.error("stripe-webhook: failed to notify owner of balance payment:", e.message);
  }
}

