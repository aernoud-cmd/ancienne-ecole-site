// Payment schedule for a direct booking — matches the owner's own rental
// contracts: a percentage of the total (including the refundable deposit)
// is charged when the guest books, the rest is charged automatically a
// fixed number of days before arrival, using the card/payment method the
// guest saved during that first Stripe Checkout. Booking closer to arrival
// than that means everything is charged at once.
//
// Pure and unit-testable: no Stripe, no storage. book.mjs freezes the
// result on the booking (booking.paymentPlan) so a later settings change on
// /admin never changes what an existing guest pays or when.
import { addDaysISO } from "./dates.mjs";

export const DEFAULT_PAYMENT_SCHEDULE = {
  // "split" = first part now, balance later. "full" = everything at booking.
  mode: "split",
  firstPaymentPercent: 50,
  balanceDaysBeforeArrival: 14,
};

// Today's calendar date in France (the house's own time zone), as
// YYYY-MM-DD. The balance due date is a French calendar date, so "today"
// must be too — not the server's UTC date, which is a day off around
// midnight.
export function todayInParis(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(now);
}

/**
 * @param {object} quote      calculateQuote() result (uses totalWithDepositCents)
 * @param {string} checkin    YYYY-MM-DD
 * @param {object} settings   pricing settings (settings.paymentSchedule)
 * @param {string} todayISO   YYYY-MM-DD, French local date
 * @returns {{mode:"split"|"full", firstPaymentPercent:number, firstCents:number,
 *            balanceCents:number, balanceDueDate:string|null}}
 */
export function computePaymentPlan(quote, checkin, settings, todayISO) {
  const schedule = { ...DEFAULT_PAYMENT_SCHEDULE, ...(settings?.paymentSchedule || {}) };
  const total = quote.totalWithDepositCents;
  const full = { mode: "full", firstPaymentPercent: 100, firstCents: total, balanceCents: 0, balanceDueDate: null };

  const pct = Number(schedule.firstPaymentPercent);
  const days = Number(schedule.balanceDaysBeforeArrival);
  if (schedule.mode !== "split" || !(pct > 0 && pct < 100) || !(days >= 1)) return full;

  const balanceDueDate = addDaysISO(checkin, -days);
  // The balance must fall due strictly after today — otherwise there is no
  // "later" left to charge it in, and the guest simply pays everything now.
  if (balanceDueDate <= todayISO) return full;

  const firstCents = Math.round((total * pct) / 100);
  return {
    mode: "split",
    firstPaymentPercent: pct,
    firstCents,
    balanceCents: total - firstCents,
    balanceDueDate,
  };
}

// What the guest has actually paid so far, in cents. New bookings keep an
// explicit `payments` list (one entry per successful Stripe payment); older
// bookings from before the split schedule existed were always paid in full
// in one go, so for those "paid" simply means the frozen total.
export function paidSoFarCents(booking) {
  if (Array.isArray(booking.payments) && booking.payments.length) {
    return booking.payments.reduce((sum, p) => sum + (p.amountCents || 0), 0);
  }
  return booking.paid ? booking.quote?.totalWithDepositCents ?? 0 : 0;
}

// Every PaymentIntent that took money for this booking, with how much it
// took — used to split a refund across the first payment and the balance.
export function paymentIntentsOf(booking) {
  if (Array.isArray(booking.payments) && booking.payments.length) {
    return booking.payments.filter((p) => p.paymentIntentId).map((p) => ({ id: p.paymentIntentId, amountCents: p.amountCents }));
  }
  if (booking.stripePaymentIntentId) {
    return [{ id: booking.stripePaymentIntentId, amountCents: booking.quote?.totalWithDepositCents ?? 0 }];
  }
  return [];
}

/**
 * Splits a refund of `amountCents` across the booking's payments, newest
 * first (the balance before the first payment), never refunding more from
 * one PaymentIntent than it took minus what was already refunded from it.
 * Returns [{paymentIntentId, amountCents}] — empty if nothing to refund.
 */
export function planRefund(booking, amountCents) {
  const refundedByPi = booking.refundsByPaymentIntent || {};
  const legacyRefunded = !booking.refundsByPaymentIntent ? booking.refundConfirmedTotalCents || 0 : 0;
  const out = [];
  let remaining = amountCents;
  const pis = paymentIntentsOf(booking).reverse();
  for (const pi of pis) {
    if (remaining <= 0) break;
    const already = refundedByPi[pi.id] ?? (pis.length === 1 ? legacyRefunded : 0);
    const refundable = Math.max(0, pi.amountCents - already);
    const take = Math.min(refundable, remaining);
    if (take > 0) {
      out.push({ paymentIntentId: pi.id, amountCents: take });
      remaining -= take;
    }
  }
  return out;
}

// Whether charge-balances.mjs should act on this booking today.
export function isBalanceDue(b, todayISO) {
  return (
    b.status === "confirmed" &&
    b.paid &&
    b.paymentPlan?.mode === "split" &&
    ["scheduled", "processing"].includes(b.balanceStatus) &&
    b.paymentPlan.balanceDueDate <= todayISO
  );
}

