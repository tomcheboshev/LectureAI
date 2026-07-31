import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

describe("engine client", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.ENGINE_BASE_URL = "http://engine.test";
    process.env.ENGINE_INTERNAL_SECRET = "test-secret";
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe("submitJob", () => {
    it("posts to /jobs with the internal secret header and returns the jobId", async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ jobId: "job-123" }),
      });
      vi.stubGlobal("fetch", fetchMock);

      const { submitJob } = await import("./client.js");
      const jobId = await submitJob({ ownerId: "u1", packageId: "p1", sources: [{ filename: "a.txt", mimeType: "text/plain", bytes: "YWJj" }] });

      expect(jobId).toBe("job-123");
      expect(fetchMock).toHaveBeenCalledWith(
        "http://engine.test/jobs",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({ "X-Internal-Secret": "test-secret", "Content-Type": "application/json" }),
        })
      );
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body).toEqual({ ownerId: "u1", packageId: "p1", sources: [{ filename: "a.txt", mimeType: "text/plain", bytes: "YWJj" }], options: undefined });
    });

    it("throws a descriptive error when the engine rejects the request", async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 422,
        json: async () => ({ detail: "Source 'a.txt' has neither content nor a url." }),
      });
      vi.stubGlobal("fetch", fetchMock);

      const { submitJob } = await import("./client.js");
      await expect(submitJob({ ownerId: "u1", packageId: "p1", sources: [] })).rejects.toThrow(/neither content nor a url/);
    });
  });

  describe("getJob", () => {
    it("gets /jobs/:id with the internal secret header", async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ jobId: "job-123", status: "queued", ownerId: "u1", packageId: "p1" }),
      });
      vi.stubGlobal("fetch", fetchMock);

      const { getJob } = await import("./client.js");
      const snapshot = await getJob("job-123");

      expect(snapshot.status).toBe("queued");
      expect(fetchMock).toHaveBeenCalledWith("http://engine.test/jobs/job-123", expect.objectContaining({ headers: expect.objectContaining({ "X-Internal-Secret": "test-secret" }) }));
    });
  });
});
