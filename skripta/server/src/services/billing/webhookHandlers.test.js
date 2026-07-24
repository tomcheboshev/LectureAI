import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

const { default: User } = await import("../../models/User.js");
const { default: Invoice } = await import("../../models/Invoice.js");
const { WEBHOOK_HANDLERS } = await import("./webhookHandlers.js");

// Stripe is this app's single highest financial-risk code path (per
// production_tasks.md's Testing category) — these exercise each handler
// against real Mongo persistence (mongodb-memory-server) with hand-built
// event payloads shaped like real Stripe objects, not mocks of Mongoose
// itself, so a handler that silently writes the wrong field is actually
// caught.
//
// NOT covered: `charge.dispute.created` — its handler calls
// getStripe().charges.retrieve(), a real outbound Stripe API call with no
// mocking library (e.g. nock) installed to intercept it. Flagged here
// rather than silently skipped; a follow-up task should add one.

let mongod;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
}, 60000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  await User.deleteMany({});
  await Invoice.deleteMany({});
});

async function makeUser(overrides = {}) {
  return User.create({
    firstName: "Ada",
    lastName: "Lovelace",
    email: `ada-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
    passwordHash: "irrelevant-for-these-tests",
    ...overrides,
  });
}

// Builds a minimal Stripe Subscription object shaped exactly as
// applySubscriptionToUser (webhookHandlers.js) reads it — matching the
// current Stripe API version's field locations verified in that file's own
// comment (current_period_end lives per-item, not top-level).
function fakeSubscription(overrides = {}) {
  return {
    id: "sub_test123",
    customer: "cus_test123",
    status: "active",
    cancel_at_period_end: false,
    trial_end: null,
    items: { data: [{ price: { id: "price_monthly_test", recurring: { interval: "month" } }, current_period_end: Math.floor(Date.now() / 1000) + 2592000 }] },
    ...overrides,
  };
}

describe("checkout.session.completed", () => {
  it("links the Stripe customer id to the referenced user", async () => {
    const user = await makeUser();
    const event = {
      data: {
        object: {
          mode: "subscription",
          client_reference_id: String(user._id),
          customer: "cus_new123",
          // No `discounts` field — creditReferralIfApplicable must no-op
          // (return early) rather than attempt a live Stripe lookup.
        },
      },
    };
    await WEBHOOK_HANDLERS["checkout.session.completed"](event);
    const updated = await User.findById(user._id);
    expect(updated.stripeCustomerId).toBe("cus_new123");
  });

  it("ignores a non-subscription-mode session", async () => {
    const user = await makeUser();
    const event = { data: { object: { mode: "payment", client_reference_id: String(user._id), customer: "cus_x" } } };
    await WEBHOOK_HANDLERS["checkout.session.completed"](event);
    const updated = await User.findById(user._id);
    expect(updated.stripeCustomerId).toBeUndefined();
  });

  it("does nothing (does not throw) when the referenced user doesn't exist", async () => {
    const event = { data: { object: { mode: "subscription", client_reference_id: new mongoose.Types.ObjectId().toString(), customer: "cus_x" } } };
    await expect(WEBHOOK_HANDLERS["checkout.session.completed"](event)).resolves.toBeUndefined();
  });
});

describe("customer.subscription.created / .updated", () => {
  it("sets the user to pro and syncs subscription fields for a new active subscription", async () => {
    const user = await makeUser({ stripeCustomerId: "cus_test123", plan: "free" });
    const event = { data: { object: fakeSubscription() } };
    await WEBHOOK_HANDLERS["customer.subscription.created"](event);

    const updated = await User.findById(user._id);
    expect(updated.plan).toBe("pro");
    expect(updated.subscriptionStatus).toBe("active");
    expect(updated.stripeSubscriptionId).toBe("sub_test123");
    expect(updated.billingInterval).toBe("month");
    expect(updated.currentPeriodEnd).toBeInstanceOf(Date);
  });

  it("recognizes a student price id and sets isStudent", async () => {
    process.env.STRIPE_PRICE_MONTHLY_STUDENT = "price_student_test";
    const user = await makeUser({ stripeCustomerId: "cus_test123" });
    const event = {
      data: { object: fakeSubscription({ items: { data: [{ price: { id: "price_student_test", recurring: { interval: "month" } }, current_period_end: 1234567890 }] } }) },
    };
    await WEBHOOK_HANDLERS["customer.subscription.created"](event);
    const updated = await User.findById(user._id);
    expect(updated.isStudent).toBe(true);
    delete process.env.STRIPE_PRICE_MONTHLY_STUDENT;
  });

  it("downgrades to free for a canceled/incomplete_expired status", async () => {
    const user = await makeUser({ stripeCustomerId: "cus_test123", plan: "pro" });
    const event = { data: { object: fakeSubscription({ status: "canceled" }) } };
    await WEBHOOK_HANDLERS["customer.subscription.updated"](event);
    const updated = await User.findById(user._id);
    expect(updated.plan).toBe("free");
  });

  it("leaves `plan` untouched for a past_due status (grace period governs downgrade, not this handler)", async () => {
    const user = await makeUser({ stripeCustomerId: "cus_test123", plan: "pro" });
    const event = { data: { object: fakeSubscription({ status: "past_due" }) } };
    await WEBHOOK_HANDLERS["customer.subscription.updated"](event);
    const updated = await User.findById(user._id);
    expect(updated.plan).toBe("pro");
    expect(updated.subscriptionStatus).toBe("past_due");
  });

  it("does nothing for a subscription whose customer matches no user", async () => {
    const event = { data: { object: fakeSubscription({ customer: "cus_unknown" }) } };
    await expect(WEBHOOK_HANDLERS["customer.subscription.updated"](event)).resolves.toBeUndefined();
  });
});

describe("customer.subscription.deleted", () => {
  it("downgrades the user to free and clears subscription state", async () => {
    const user = await makeUser({ stripeCustomerId: "cus_test123", plan: "pro", cancelAtPeriodEnd: true, gracePeriodEndsAt: new Date() });
    const event = { data: { object: fakeSubscription() } };
    await WEBHOOK_HANDLERS["customer.subscription.deleted"](event);
    const updated = await User.findById(user._id);
    expect(updated.plan).toBe("free");
    expect(updated.subscriptionStatus).toBe("canceled");
    expect(updated.cancelAtPeriodEnd).toBe(false);
    expect(updated.gracePeriodEndsAt).toBeNull();
  });
});

describe("invoice.paid / invoice.payment_failed", () => {
  function fakeInvoice(overrides = {}) {
    return {
      id: "in_test123",
      customer: "cus_test123",
      status: "paid",
      amount_paid: 999,
      currency: "usd",
      hosted_invoice_url: "https://stripe.example/invoice",
      invoice_pdf: "https://stripe.example/invoice.pdf",
      period_start: 1700000000,
      period_end: 1702592000,
      created: 1700000000,
      billing_reason: "subscription_cycle",
      parent: { subscription_details: { subscription: "sub_test123" } },
      ...overrides,
    };
  }

  it("upserts an Invoice record and clears a pending grace period on payment", async () => {
    const user = await makeUser({ stripeCustomerId: "cus_test123", gracePeriodEndsAt: new Date() });
    const event = { data: { object: fakeInvoice() } };
    await WEBHOOK_HANDLERS["invoice.paid"](event);

    const invoice = await Invoice.findOne({ stripeInvoiceId: "in_test123" });
    expect(invoice).toBeTruthy();
    expect(invoice.amountPaid).toBe(999);
    expect(invoice.owner.toString()).toBe(user._id.toString());

    const updated = await User.findById(user._id);
    expect(updated.gracePeriodEndsAt).toBeNull();
  });

  it("is idempotent — a redelivered invoice.paid event upserts the same record, not a duplicate", async () => {
    const user = await makeUser({ stripeCustomerId: "cus_test123" });
    const event = { data: { object: fakeInvoice() } };
    await WEBHOOK_HANDLERS["invoice.paid"](event);
    await WEBHOOK_HANDLERS["invoice.paid"](event);
    const count = await Invoice.countDocuments({ stripeInvoiceId: "in_test123" });
    expect(count).toBe(1);
    void user;
  });

  it("starts a grace period on payment failure for the user's current subscription", async () => {
    const user = await makeUser({ stripeCustomerId: "cus_test123", stripeSubscriptionId: "sub_test123" });
    const event = { data: { object: fakeInvoice({ status: "open" }) } };
    await WEBHOOK_HANDLERS["invoice.payment_failed"](event);
    const updated = await User.findById(user._id);
    expect(updated.gracePeriodEndsAt).toBeInstanceOf(Date);
    expect(updated.gracePeriodEndsAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("ignores a payment failure on an invoice belonging to a superseded subscription", async () => {
    const user = await makeUser({ stripeCustomerId: "cus_test123", stripeSubscriptionId: "sub_current_active" });
    const event = { data: { object: fakeInvoice({ status: "open", parent: { subscription_details: { subscription: "sub_old_stale" } } }) } };
    await WEBHOOK_HANDLERS["invoice.payment_failed"](event);
    const updated = await User.findById(user._id);
    expect(updated.gracePeriodEndsAt).toBeNull();
  });
});

describe("charge.refunded", () => {
  it("marks the matching Invoice as refunded with the refunded amount", async () => {
    const user = await makeUser({ stripeCustomerId: "cus_test123" });
    await Invoice.create({ owner: user._id, stripeInvoiceId: "in_test123", status: "paid", amountPaid: 999, currency: "usd", createdAt: new Date() });
    const event = { data: { object: { customer: "cus_test123", invoice: "in_test123", amount_refunded: 999, currency: "usd", id: "ch_test123" } } };
    await WEBHOOK_HANDLERS["charge.refunded"](event);
    const invoice = await Invoice.findOne({ stripeInvoiceId: "in_test123" });
    expect(invoice.refunded).toBe(true);
    expect(invoice.amountRefunded).toBe(999);
  });
});
