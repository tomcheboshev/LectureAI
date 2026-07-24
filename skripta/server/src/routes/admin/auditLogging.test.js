import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";

process.env.JWT_ACCESS_SECRET = "test-access-secret-do-not-use-in-real-deployments";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-do-not-use-in-real-deployments";

const { default: app } = await import("../../app.js");
const { default: User } = await import("../../models/User.js");
const { default: ContactMessage } = await import("../../models/ContactMessage.js");
const { default: SupportTicket } = await import("../../models/SupportTicket.js");
const { default: AdminActionLog } = await import("../../models/AdminActionLog.js");
const { signAccessToken } = await import("../../services/auth/tokens.js");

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
  await Promise.all([
    User.deleteMany({}),
    ContactMessage.deleteMany({}),
    SupportTicket.deleteMany({}),
    AdminActionLog.deleteMany({}),
  ]);
});

async function makeAdmin() {
  const admin = await User.create({ firstName: "Ad", lastName: "Min", email: "admin@example.com", passwordHash: "x", role: "admin" });
  return { admin, token: signAccessToken(admin._id) };
}

// Two mutating admin routes found (via a full sweep across every
// server/src/routes/admin/*.js file) to have no AdminActionLog entry at
// all, even though sibling routes in the same files already do — an audit
// trail that covers some admin mutations but not others is worse than it
// looks, since it gives a false sense of completeness. Fixed both; these
// tests are what actually prove it, not just that the route still returns
// 200. (A third fix, admin/coupons.js's two routes, isn't covered here —
// they call the real Stripe API via getStripe(), which throws immediately
// without a configured STRIPE_SECRET_KEY, and this suite doesn't mock
// Stripe network calls — same disclosed-gap pattern as
// services/billing/webhookHandlers.test.js's own Stripe-dependent gap.)
describe("Admin mutating routes that were previously missing AdminActionLog coverage", () => {
  it("PATCH /api/admin/contact/:id now logs an AdminActionLog entry", async () => {
    const { token } = await makeAdmin();
    const msg = await ContactMessage.create({ name: "N", email: "n@example.com", subject: "S", message: "M", status: "new" });

    const res = await request(app)
      .patch(`/api/admin/contact/${msg._id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ status: "read", adminNotes: "looked into it" });

    expect(res.status).toBe(200);
    const logs = await AdminActionLog.find({ targetType: "ContactMessage", targetId: msg._id }).lean();
    expect(logs).toHaveLength(1);
    expect(logs[0].action).toBe("contact_message_updated");
  });

  it("POST /api/admin/support/:id/notes now logs an AdminActionLog entry", async () => {
    const { admin, token } = await makeAdmin();
    const owner = await User.create({ firstName: "O", lastName: "W", email: "owner@example.com", passwordHash: "x" });
    const ticket = await SupportTicket.create({ owner: owner._id, subject: "S", body: "M", status: "open" });

    const res = await request(app)
      .post(`/api/admin/support/${ticket._id}/notes`)
      .set("Authorization", `Bearer ${token}`)
      .send({ note: "Investigating." });

    expect(res.status).toBe(200);
    const logs = await AdminActionLog.find({ targetType: "SupportTicket", targetId: ticket._id }).lean();
    expect(logs).toHaveLength(1);
    expect(logs[0].action).toBe("ticket_note_added");
    expect(logs[0].admin.toString()).toBe(admin._id.toString());
  });
});
