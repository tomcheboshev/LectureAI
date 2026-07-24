import mongoose from "mongoose";

const { Schema } = mongoose;

// One document per successfully-processed Stripe webhook event.id — Stripe
// guarantees at-least-once delivery, meaning any event can arrive more than
// once (network retry, Stripe-side redelivery after a slow response,
// etc.). Without this, a redelivered event re-runs its handler from
// scratch, which for several handlers means a duplicate customer-facing
// email (Welcome Premium, Subscription Cancelled, ...) — see
// routes/billingWebhook.js, which checks this collection before dispatch.
// TTL-expired automatically (30 days — comfortably longer than Stripe's own
// redelivery window) rather than kept forever, since this collection's only
// purpose is de-duplication within that window, not a permanent audit
// trail (Stripe's own dashboard already is one).
const ProcessedWebhookEventSchema = new Schema({
  stripeEventId: { type: String, required: true, unique: true },
  eventType: String,
  processedAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 },
});

export default mongoose.model("ProcessedWebhookEvent", ProcessedWebhookEventSchema);
