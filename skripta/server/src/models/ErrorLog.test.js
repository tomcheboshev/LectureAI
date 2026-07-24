import { describe, it, expect, beforeAll, afterAll } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

const { default: ErrorLog } = await import("./ErrorLog.js");

let mongod;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await ErrorLog.syncIndexes();
}, 60000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

describe("ErrorLog TTL index", () => {
  it("has a createdAt TTL index set to 90 days, so entries auto-expire instead of growing forever", async () => {
    const indexes = await ErrorLog.collection.indexes();
    const ttlIndex = indexes.find((i) => i.key.createdAt === 1 && typeof i.expireAfterSeconds === "number");
    expect(ttlIndex).toBeDefined();
    expect(ttlIndex.expireAfterSeconds).toBe(60 * 60 * 24 * 90);
  });
});
