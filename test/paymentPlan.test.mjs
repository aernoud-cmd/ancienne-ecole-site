// Split payment schedule: 50% (incl. deposit) at booking, balance charged
// automatically 14 days before arrival — matching the owner's contracts.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computePaymentPlan,
  paidSoFarCents,
  planRefund,
  isBalanceDue,
  todayInParis,
} from "../netlify/functions/_lib/paymentPlan.mjs";
import { firstPaymentLineItems } from "../netlify/functions/_lib/stripe.mjs";
import { calculateQuote } from "../netlify/functions/_lib/pricing.mjs";
import { baseSettings, baseRates } from "./helpers.mjs";

const quote = calculateQuote({ checkin: "2027-06-12", checkout: "2027-06-19", adults: 6, children: 0, pets: 0 }, baseSettings(), baseRates());

test("defaults: deposit €150 and a 50% / 14-day split schedule", () => {
  const s = baseSettings();
  assert.equal(s.depositCents, 15000);
  assert.deepEqual(s.paymentSchedule, { mode: "split", firstPaymentPercent: 50, balanceDaysBeforeArrival: 14 });
});

test("split: half now, the rest 14 days before arrival, amounts add up exactly", () => {
  const p = computePaymentPlan(quote, "2027-06-12", baseSettings(), "2026-11-29");
  assert.equal(p.mode, "split");
  assert.equal(p.balanceDueDate, "2027-05-29");
  assert.equal(p.firstCents + p.balanceCents, quote.totalWithDepositCents);
  assert.equal(p.firstCents, Math.round(quote.totalWithDepositCents / 2));
});

test("booking within the 14 days: everything at once", () => {
  assert.equal(computePaymentPlan(quote, "2027-06-12", baseSettings(), "2027-05-29").mode, "full");
  assert.equal(computePaymentPlan(quote, "2027-06-12", baseSettings(), "2027-06-01").firstCents, quote.totalWithDepositCents);
  // One day before the due date is still split.
  assert.equal(computePaymentPlan(quote, "2027-06-12", baseSettings(), "2027-05-28").mode, "split");
});

test("schedule switched to 'full' on /admin: everything at once", () => {
  const s = baseSettings({ paymentSchedule: { mode: "full" } });
  assert.equal(computePaymentPlan(quote, "2027-06-12", s, "2026-11-29").mode, "full");
});

test("odd totals: rounding never loses or invents a cent", () => {
  const q = { totalWithDepositCents: 100001 };
  const p = computePaymentPlan(q, "2027-06-12", baseSettings(), "2026-11-29");
  assert.equal(p.firstCents + p.balanceCents, 100001);
});

test("paidSoFar: split booking before the balance = only the down payment", () => {
  const b = { paid: true, quote, payments: [{ kind: "first", paymentIntentId: "pi_1", amountCents: 80000 }] };
  assert.equal(paidSoFarCents(b), 80000);
  // Legacy booking (no payments list) = full frozen total.
  assert.equal(paidSoFarCents({ paid: true, quote }), quote.totalWithDepositCents);
});

test("refund is split over both payments, balance first, never more than each took", () => {
  const b = {
    payments: [
      { kind: "first", paymentIntentId: "pi_first", amountCents: 80000 },
      { kind: "balance", paymentIntentId: "pi_bal", amountCents: 80000 },
    ],
  };
  assert.deepEqual(planRefund(b, 100000), [
    { paymentIntentId: "pi_bal", amountCents: 80000 },
    { paymentIntentId: "pi_first", amountCents: 20000 },
  ]);
  b.refundsByPaymentIntent = { pi_bal: 80000 };
  assert.deepEqual(planRefund(b, 80000), [{ paymentIntentId: "pi_first", amountCents: 80000 }]);
});

test("balance job only acts on confirmed, paid, split bookings that are due", () => {
  const b = { status: "confirmed", paid: true, balanceStatus: "scheduled", paymentPlan: { mode: "split", balanceDueDate: "2027-05-29" } };
  assert.equal(isBalanceDue(b, "2027-05-28"), false);
  assert.equal(isBalanceDue(b, "2027-05-29"), true);
  assert.equal(isBalanceDue({ ...b, status: "cancelled" }, "2027-06-01"), false);
  assert.equal(isBalanceDue({ ...b, balanceStatus: "paid" }, "2027-06-01"), false);
  assert.equal(isBalanceDue({ ...b, balanceStatus: "action_required" }, "2027-06-01"), false);
  assert.equal(isBalanceDue({ ...b, balanceStatus: "processing" }, "2027-06-01"), true);
});

test("Stripe down-payment line charges exactly the frozen first amount", () => {
  const plan = computePaymentPlan(quote, "2027-06-12", baseSettings(), "2026-11-29");
  const lines = firstPaymentLineItems({ checkin: "2027-06-12", checkout: "2027-06-19", lang: "nl", quote, paymentPlan: plan });
  assert.equal(lines.length, 1);
  assert.equal(lines[0].price_data.unit_amount, plan.firstCents);
  assert.match(lines[0].price_data.product_data.description, /2027-05-29/);
});

test("todayInParis uses the French calendar date", () => {
  // 23:30 UTC on 28 Nov = 00:30 on 29 Nov in Paris (winter time).
  assert.equal(todayInParis(new Date("2026-11-28T23:30:00Z")), "2026-11-29");
});
