import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import Stripe from "stripe";

process.env.JWT_ACCESS_SECRET = "test-access-secret-do-not-use-in-real-deployments";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-do-not-use-in-real-deployments";
process.env.STRIPE_SECRET_KEY = "sk_test_dummy_key_for_signature_construction_only";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_dummy_secret";

const { default: app } = await import("../app.js");
const { default: User } = await import("../models/User.js");
const { default: ProcessedWebhookEvent } = await import("../models/ProcessedWebhookEvent.js");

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
  await Promise.all([User.deleteMany({}), ProcessedWebhookEvent.deleteMany({})]);
  vi.restoreAllMocks();
});

// Builds a real, validly-signed webhook request body the way Stripe's own
// signature verification expects — using the Stripe SDK's own test-helper
// (`generateTestHeaderString`), not a hand-rolled HMAC, so this exercises
// the exact same `constructEvent` code path production traffic does.
function signedPayload(eventBody) {
  const payload = JSON.stringify(eventBody);
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET });
  return { payload, header };
}

function fakeEvent(id, overrides = {}) {
  return {
    id,
    type: "customer.subscription.trial_will_end", // a handler that does nothing but a lookup + (no-op, no user found) log — no side effects to worry about in this idempotency test
    data: { object: { customer: "cus_nonexistent", trial_end: 1700000000 } },
    ...overrides,
  };
}

describe("POST /api/billing/webhook — idempotency", () => {
  it("processes a new event and records it as processed", async () => {
    const { payload, header } = signedPayload(fakeEvent("evt_test_1"));
    const res = await request(app).post("/api/billing/webhook").set("Content-Type", "application/json").set("stripe-signature", header).send(payload);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, handled: true });

    const record = await ProcessedWebhookEvent.findOne({ stripeEventId: "evt_test_1" });
    expect(record).toBeTruthy();
    expect(record.eventType).toBe("customer.subscription.trial_will_end");
  });

  it("does not re-run the handler for a redelivered event with the same id", async () => {
    const { payload, header } = signedPayload(fakeEvent("evt_test_2"));

    const first = await request(app).post("/api/billing/webhook").set("Content-Type", "application/json").set("stripe-signature", header).send(payload);
    expect(first.status).toBe(200);
    expect(await ProcessedWebhookEvent.countDocuments({ stripeEventId: "evt_test_2" })).toBe(1);

    // Redelivery: identical payload/signature, sent again.
    const second = await request(app).post("/api/billing/webhook").set("Content-Type", "application/json").set("stripe-signature", header).send(payload);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ received: true, handled: true });
    // Still exactly one record — the second delivery was recognized as a
    // repeat and skipped, not processed (and re-inserted) a second time.
    expect(await ProcessedWebhookEvent.countDocuments({ stripeEventId: "evt_test_2" })).toBe(1);
  });

  it("does not record a failed handler attempt as processed, so a retry can genuinely re-run it", async () => {
    const { WEBHOOK_HANDLERS } = await import("../services/billing/webhookHandlers.js");
    const spy = vi.spyOn(WEBHOOK_HANDLERS, "customer.subscription.trial_will_end").mockImplementation(() => {
      throw new Error("simulated transient failure");
    });

    const { payload, header } = signedPayload(fakeEvent("evt_test_3"));
    const res = await request(app).post("/api/billing/webhook").set("Content-Type", "application/json").set("stripe-signature", header).send(payload);
    expect(res.status).toBe(500);
    expect(await ProcessedWebhookEvent.countDocuments({ stripeEventId: "evt_test_3" })).toBe(0);

    spy.mockRestore();
  });

  it("rejects a request with an invalid signature", async () => {
    const payload = JSON.stringify(fakeEvent("evt_test_4"));
    const res = await request(app).post("/api/billing/webhook").set("Content-Type", "application/json").set("stripe-signature", "t=1,v1=not-a-real-signature").send(payload);
    expect(res.status).toBe(400);
  });
});
