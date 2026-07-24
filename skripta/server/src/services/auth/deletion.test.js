import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

const { default: User } = await import("../../models/User.js");
const { default: StudyPackage } = await import("../../models/StudyPackage.js");
const { default: SupportTicket } = await import("../../models/SupportTicket.js");
const { purgeExpiredDeletions } = await import("./deletion.js");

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
  await Promise.all([User.deleteMany({}), StudyPackage.deleteMany({}), SupportTicket.deleteMany({})]);
});

// Covers the gap found while writing docs/gdpr-compliance.md's retention
// table: SupportTicket wasn't touched by account deletion at all before
// this fix, so a purged account's support history stayed tied to an
// identity that no longer existed. The fix is deliberately NOT a cascade
// delete (support tickets have real business/support-history value,
// unlike StudyPackage) — it severs the `owner` link and leaves the ticket
// content itself in place, bounded instead by SupportTicket's own
// 2-year TTL index.
describe("purgeExpiredDeletions", () => {
  it("severs the owner link on a purged account's support tickets, without deleting the tickets", async () => {
    const user = await User.create({
      firstName: "A",
      lastName: "B",
      email: "purge@example.com",
      passwordHash: "x",
      deletionScheduledAt: new Date(Date.now() - 1000),
    });
    const ticket = await SupportTicket.create({ owner: user._id, subject: "Help", body: "Something broke", status: "open" });

    const result = await purgeExpiredDeletions();
    expect(result.purged).toBe(1);

    expect(await User.findById(user._id)).toBeNull();
    const survivingTicket = await SupportTicket.findById(ticket._id).lean();
    expect(survivingTicket).not.toBeNull();
    expect(survivingTicket.owner).toBeUndefined();
    expect(survivingTicket.subject).toBe("Help");
    expect(survivingTicket.body).toBe("Something broke");
  });

  it("still cascade-deletes StudyPackage on purge (unchanged behavior)", async () => {
    const user = await User.create({
      firstName: "A",
      lastName: "B",
      email: "purge2@example.com",
      passwordHash: "x",
      deletionScheduledAt: new Date(Date.now() - 1000),
    });
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" } });

    await purgeExpiredDeletions();

    expect(await StudyPackage.findById(pkg._id)).toBeNull();
  });

  it("leaves another user's tickets untouched", async () => {
    const purgedUser = await User.create({
      firstName: "A",
      lastName: "B",
      email: "purge3@example.com",
      passwordHash: "x",
      deletionScheduledAt: new Date(Date.now() - 1000),
    });
    const activeUser = await User.create({ firstName: "C", lastName: "D", email: "active@example.com", passwordHash: "x" });
    await SupportTicket.create({ owner: purgedUser._id, subject: "S1", body: "B1", status: "open" });
    const activeTicket = await SupportTicket.create({ owner: activeUser._id, subject: "S2", body: "B2", status: "open" });

    await purgeExpiredDeletions();

    const survivingActiveTicket = await SupportTicket.findById(activeTicket._id).lean();
    expect(survivingActiveTicket.owner.toString()).toBe(activeUser._id.toString());
  });
});
