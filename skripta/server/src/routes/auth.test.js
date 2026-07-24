import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";

// JWT secrets must exist before ANY server module is imported — several
// modules (services/auth/tokens.js) read them at module-evaluation time,
// not lazily inside a function. Setting them before the dynamic import
// below is what makes that safe.
process.env.JWT_ACCESS_SECRET = "test-access-secret-do-not-use-in-real-deployments";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-do-not-use-in-real-deployments";
process.env.ALLOW_INSECURE_COOKIES = "true"; // supertest doesn't run over HTTPS
process.env.DEBUG_AUTH_LINKS = "true"; // surfaces devVerificationLink etc. so tests can act on them without a real email provider

const { default: app } = await import("../app.js");
const { default: User } = await import("../models/User.js");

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
});

// Pulls the named cookie's value out of a supertest response's raw
// Set-Cookie header array (supertest has no built-in cookie jar — every
// subsequent request that needs a cookie must echo it back explicitly,
// same as a real browser would via document.cookie/automatic cookie
// attachment).
function getCookie(res, name) {
  const raw = res.headers["set-cookie"]?.find((c) => c.startsWith(`${name}=`));
  if (!raw) return null;
  return raw.split(";")[0]; // "name=value", stripping attributes (Path, HttpOnly, ...)
}

// authLimiter (routes/auth.js, 20 req/15min) is IP-keyed and its state is
// process-wide, not reset between tests — sharing one source IP across ~16
// test cases each calling /register and/or /login would exhaust it well
// before the suite finishes and start returning 429s that look like
// unrelated failures. app.js sets `trust proxy: 1`, so a distinct
// X-Forwarded-For per test gives each test its own rate-limit bucket,
// exactly like testing from N different real clients would — this doesn't
// weaken or bypass the limiter's actual logic, just avoids cross-test
// interference in it.
let ipCounter = 0;
function uniqueIp() {
  ipCounter += 1;
  return `10.0.${Math.floor(ipCounter / 255)}.${ipCounter % 255}`;
}

const REGISTER_BODY = {
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  password: "correct-horse-1",
  confirmPassword: "correct-horse-1",
};

describe("Auth lifecycle: register -> verify -> login -> refresh -> logout", () => {
  it("registers a new account and issues an access token + refresh/csrf cookies", async () => {
    const res = await request(app).post("/api/auth/register").set("X-Forwarded-For", uniqueIp()).send(REGISTER_BODY);
    expect(res.status).toBe(201);
    expect(res.body.accessToken).toBeTruthy();
    expect(res.body.user.email).toBe("ada@example.com");
    expect(res.body.user.emailVerified).toBe(false);
    expect(getCookie(res, "refresh_token")).toBeTruthy();
    expect(getCookie(res, "csrf_token")).toBeTruthy();
    // DEBUG_AUTH_LINKS=true (test-only) surfaces this instead of requiring a
    // real email provider.
    expect(res.body.devVerificationLink).toBeTruthy();
  });

  it("rejects a duplicate registration with the same email", async () => {
    const ip = uniqueIp();
    await request(app).post("/api/auth/register").set("X-Forwarded-For", ip).send(REGISTER_BODY);
    const res = await request(app).post("/api/auth/register").set("X-Forwarded-For", ip).send(REGISTER_BODY);
    expect(res.status).toBe(409);
  });

  it("rejects registration with a weak password", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .set("X-Forwarded-For", uniqueIp())
      .send({ ...REGISTER_BODY, email: "weak@example.com", password: "short", confirmPassword: "short" });
    expect(res.status).toBe(400);
  });

  it("verifies the email via the token from the (test-mode) dev link", async () => {
    const registerRes = await request(app).post("/api/auth/register").set("X-Forwarded-For", uniqueIp()).send(REGISTER_BODY);
    // devVerificationLink is ".../verify-email/<token>" (a path segment, not
    // a query string) — see services/auth/email.js.
    const token = registerRes.body.devVerificationLink.split("/").pop();
    const verifyRes = await request(app).post("/api/auth/verify-email").send({ token });
    expect(verifyRes.status).toBe(200);

    const user = await User.findOne({ email: "ada@example.com" });
    expect(user.emailVerified).toBe(true);
  });

  it("logs in with correct credentials and issues fresh tokens", async () => {
    const ip = uniqueIp();
    await request(app).post("/api/auth/register").set("X-Forwarded-For", ip).send(REGISTER_BODY);
    const res = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", ip)
      .send({ email: "ada@example.com", password: "correct-horse-1" });
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();
    expect(getCookie(res, "refresh_token")).toBeTruthy();
  });

  it("rejects login with the wrong password without revealing whether the email exists", async () => {
    const ip = uniqueIp();
    await request(app).post("/api/auth/register").set("X-Forwarded-For", ip).send(REGISTER_BODY);
    const res = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", ip)
      .send({ email: "ada@example.com", password: "wrong-password-1" });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Invalid email or password.");
  });

  it("rejects login for a nonexistent email with the identical generic message (no user enumeration)", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", uniqueIp())
      .send({ email: "nobody@example.com", password: "whatever-1" });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Invalid email or password.");
  });

  it("locks the account after repeated failed login attempts", async () => {
    const ip = uniqueIp();
    await request(app).post("/api/auth/register").set("X-Forwarded-For", ip).send(REGISTER_BODY);
    for (let i = 0; i < 5; i++) {
      await request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", ip)
        .send({ email: "ada@example.com", password: "wrong-password-1" });
    }
    const res = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", ip)
      .send({ email: "ada@example.com", password: "correct-horse-1" });
    expect(res.status).toBe(423);
    expect(res.body.reason).toBe("account_locked");
  });

  it("refreshes an access token given a valid refresh cookie + matching CSRF header, and rotates the refresh token", async () => {
    const registerRes = await request(app).post("/api/auth/register").set("X-Forwarded-For", uniqueIp()).send(REGISTER_BODY);
    const refreshCookie = getCookie(registerRes, "refresh_token");
    const csrfCookie = getCookie(registerRes, "csrf_token");
    const csrfValue = csrfCookie.split("=")[1];

    const res = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", [refreshCookie, csrfCookie])
      .set("X-CSRF-Token", csrfValue);
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();

    // The old refresh token was rotated out — reusing it must now fail.
    const reuseRes = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", [refreshCookie, csrfCookie])
      .set("X-CSRF-Token", csrfValue);
    expect(reuseRes.status).toBe(401);
  });

  it("rejects a refresh with a missing/mismatched CSRF header (double-submit-cookie protection)", async () => {
    const registerRes = await request(app).post("/api/auth/register").set("X-Forwarded-For", uniqueIp()).send(REGISTER_BODY);
    const refreshCookie = getCookie(registerRes, "refresh_token");
    const csrfCookie = getCookie(registerRes, "csrf_token");

    const noHeaderRes = await request(app).post("/api/auth/refresh").set("Cookie", [refreshCookie, csrfCookie]);
    expect(noHeaderRes.status).toBe(403);

    const wrongHeaderRes = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", [refreshCookie, csrfCookie])
      .set("X-CSRF-Token", "not-the-real-token");
    expect(wrongHeaderRes.status).toBe(403);
  });

  it("rejects a refresh with a valid CSRF pair but no refresh cookie at all", async () => {
    // A self-consistent (cookie === header) CSRF pair with no session behind
    // it at all — passes the double-submit check, so this specifically
    // isolates and verifies the *next* guard: "no active session."
    const res = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", ["csrf_token=standalone-value"])
      .set("X-CSRF-Token", "standalone-value");
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("No active session.");
  });

  it("logs out, clearing the session so the old refresh token no longer works", async () => {
    const registerRes = await request(app).post("/api/auth/register").set("X-Forwarded-For", uniqueIp()).send(REGISTER_BODY);
    const refreshCookie = getCookie(registerRes, "refresh_token");
    const csrfCookie = getCookie(registerRes, "csrf_token");
    const csrfValue = csrfCookie.split("=")[1];

    const logoutRes = await request(app)
      .post("/api/auth/logout")
      .set("Cookie", [refreshCookie, csrfCookie])
      .set("X-CSRF-Token", csrfValue);
    expect(logoutRes.status).toBe(200);

    const refreshAfterLogout = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", [refreshCookie, csrfCookie])
      .set("X-CSRF-Token", csrfValue);
    expect(refreshAfterLogout.status).toBe(401);
  });

  // Regression test for the refresh-token race condition fixed earlier this
  // session (auth.js's issueTokens/refresh switched from a JS array
  // read-modify-write + user.save() to atomic $push/$pull) — two
  // concurrent refreshes of two DIFFERENT sessions on the same account must
  // both succeed, neither silently overwriting the other's newly-issued
  // token.
  it("does not lose a concurrent session's token when two different sessions refresh at the same time", async () => {
    const ip = uniqueIp();
    const registerRes = await request(app).post("/api/auth/register").set("X-Forwarded-For", ip).send(REGISTER_BODY);
    // A second concurrent session, e.g. a second device/tab — log in again
    // to mint a second, independent refresh token for the same account.
    const secondLoginRes = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", ip)
      .send({ email: "ada@example.com", password: "correct-horse-1" });

    const cookieA = getCookie(registerRes, "refresh_token");
    const csrfA = getCookie(registerRes, "csrf_token");
    const cookieB = getCookie(secondLoginRes, "refresh_token");
    const csrfB = getCookie(secondLoginRes, "csrf_token");
    expect(cookieB).toBeTruthy(); // sanity: the second login itself must have succeeded

    const [resA, resB] = await Promise.all([
      request(app).post("/api/auth/refresh").set("Cookie", [cookieA, csrfA]).set("X-CSRF-Token", csrfA.split("=")[1]),
      request(app).post("/api/auth/refresh").set("Cookie", [cookieB, csrfB]).set("X-CSRF-Token", csrfB.split("=")[1]),
    ]);

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);

    // Both newly-rotated tokens must be independently valid — the bug this
    // guards against was one session's save() wholesale-overwriting the
    // other's just-appended token.
    const newCookieA = getCookie(resA, "refresh_token");
    const newCsrfA = getCookie(resA, "csrf_token");
    const newCookieB = getCookie(resB, "refresh_token");
    const newCsrfB = getCookie(resB, "csrf_token");

    const verifyA = await request(app).post("/api/auth/refresh").set("Cookie", [newCookieA, newCsrfA]).set("X-CSRF-Token", newCsrfA.split("=")[1]);
    const verifyB = await request(app).post("/api/auth/refresh").set("Cookie", [newCookieB, newCsrfB]).set("X-CSRF-Token", newCsrfB.split("=")[1]);
    expect(verifyA.status).toBe(200);
    expect(verifyB.status).toBe(200);
  });
});

describe("Ownership scoping — ancillary auth routes require authentication", () => {
  it("rejects GET /api/auth/me with no access token", async () => {
    const res = await request(app).get("/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("returns the caller's own profile with a valid access token", async () => {
    const registerRes = await request(app).post("/api/auth/register").set("X-Forwarded-For", uniqueIp()).send(REGISTER_BODY);
    expect(registerRes.status).toBe(201); // sanity: registration itself must have succeeded
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${registerRes.body.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe("ada@example.com");
  });

  it("rejects a request with a garbage/forged access token", async () => {
    const res = await request(app).get("/api/auth/me").set("Authorization", "Bearer not-a-real-jwt");
    expect(res.status).toBe(401);
  });
});
