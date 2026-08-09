import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../models/ErrorLog.js", () => ({ default: { create: vi.fn().mockResolvedValue({}) } }));

import ErrorLog from "../models/ErrorLog.js";
import { logError, logWarning } from "./logger.js";

describe("logError", () => {
  beforeEach(() => vi.clearAllMocks());

  it("persists an ErrorLog entry with level 'error', the message, and the stack", async () => {
    const err = new Error("boom");
    logError(err, { packageId: "p1", stage: "generation" });
    await vi.waitFor(() => expect(ErrorLog.create).toHaveBeenCalled());
    expect(ErrorLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ level: "error", message: "boom", stack: err.stack, context: { packageId: "p1", stage: "generation" } })
    );
  });

  it("stringifies a non-Error value passed as err", async () => {
    logError("plain string error", null);
    await vi.waitFor(() => expect(ErrorLog.create).toHaveBeenCalled());
    expect(ErrorLog.create).toHaveBeenCalledWith(expect.objectContaining({ message: "plain string error" }));
  });

  it("never throws even if ErrorLog.create rejects", async () => {
    ErrorLog.create.mockRejectedValueOnce(new Error("mongo down"));
    expect(() => logError(new Error("boom"), {})).not.toThrow();
  });
});

describe("logWarning", () => {
  beforeEach(() => vi.clearAllMocks());

  it("persists an ErrorLog entry with level 'warn' and the given message/context", async () => {
    logWarning("Study package validation warnings (2)", { packageId: "p1", warnings: ["a", "b"] });
    await vi.waitFor(() => expect(ErrorLog.create).toHaveBeenCalled());
    expect(ErrorLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ level: "warn", message: "Study package validation warnings (2)", context: { packageId: "p1", warnings: ["a", "b"] } })
    );
  });

  it("never throws even if ErrorLog.create rejects", async () => {
    ErrorLog.create.mockRejectedValueOnce(new Error("mongo down"));
    expect(() => logWarning("some warning", {})).not.toThrow();
  });
});
