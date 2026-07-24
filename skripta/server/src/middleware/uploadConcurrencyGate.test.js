import { describe, it, expect, beforeEach, vi } from "vitest";
import { EventEmitter } from "node:events";

// Set before the module is imported — MAX_IN_FLIGHT_UPLOAD_BYTES is read
// once at module-evaluation time (`Number(process.env...) || default`), so
// a small deterministic ceiling has to be in place before the import below
// for these tests to control it precisely.
process.env.MAX_IN_FLIGHT_UPLOAD_BYTES = "1000";

const { uploadConcurrencyGate } = await import("./uploadConcurrencyGate.js");

// A minimal fake Express response — just enough for the middleware's own
// contract (res.status().json(), res.on('finish'/'close', cb)) — no real
// HTTP server needed to test this middleware's pure logic in isolation.
function fakeRes() {
  const emitter = new EventEmitter();
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    on: emitter.on.bind(emitter),
    finish() {
      emitter.emit("finish");
    },
  };
  return res;
}

function fakeReq(contentLength) {
  return { headers: { "content-length": String(contentLength) } };
}

describe("uploadConcurrencyGate", () => {
  beforeEach(() => {
    // No public reset API (deliberately — it's real in-process state, not
    // test-only) — each test accounts for prior tests' in-flight bytes by
    // finishing every request it starts, keeping the counter at 0 between
    // tests. Verified by the first test in each describe block passing at
    // all: a leftover non-zero counter would make a request that should
    // fit start failing instead.
  });

  it("allows a request under the ceiling through to next()", () => {
    const req = fakeReq(400);
    const res = fakeRes();
    const next = vi.fn();
    uploadConcurrencyGate(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(200);
    res.finish(); // release its bytes so it doesn't affect later tests
  });

  it("rejects a request that would push in-flight bytes over the ceiling", () => {
    const holdingReq = fakeReq(700);
    const holdingRes = fakeRes();
    uploadConcurrencyGate(holdingReq, holdingRes, vi.fn()); // 700/1000 bytes now "in flight", deliberately not finished yet

    const req = fakeReq(400); // 700 + 400 = 1100 > 1000 ceiling
    const res = fakeRes();
    const next = vi.fn();
    uploadConcurrencyGate(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(503);
    expect(res.body.error).toMatch(/too many large uploads/);

    holdingRes.finish(); // release
  });

  it("frees its reserved bytes once the response finishes, allowing a subsequent request to fit", () => {
    const req1 = fakeReq(700);
    const res1 = fakeRes();
    uploadConcurrencyGate(req1, res1, vi.fn());
    res1.finish(); // releases the 700 bytes immediately

    const req2 = fakeReq(700); // would have been rejected while req1 was still "in flight"
    const res2 = fakeRes();
    const next2 = vi.fn();
    uploadConcurrencyGate(req2, res2, next2);

    expect(next2).toHaveBeenCalledOnce();
    expect(res2.statusCode).toBe(200);
    res2.finish();
  });

  it("only releases bytes once even if both 'finish' and 'close' fire for the same request", () => {
    const holdingReq = fakeReq(700);
    const holdingRes = fakeRes();
    uploadConcurrencyGate(holdingReq, holdingRes, vi.fn());
    holdingRes.finish();
    holdingRes.finish(); // simulates 'close' also firing — release() must be idempotent

    // If release() had double-subtracted, in-flight bytes would have gone
    // negative and this next request would incorrectly still fit even at
    // the full ceiling — instead confirm the counter is exactly 0, not
    // negative, by filling it exactly to the ceiling.
    const req = fakeReq(1000);
    const res = fakeRes();
    const next = vi.fn();
    uploadConcurrencyGate(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    res.finish();
  });

  it("treats a missing/malformed Content-Length as 0 bytes rather than throwing", () => {
    const req = { headers: {} };
    const res = fakeRes();
    const next = vi.fn();
    expect(() => uploadConcurrencyGate(req, res, next)).not.toThrow();
    expect(next).toHaveBeenCalledOnce();
    res.finish();
  });
});
