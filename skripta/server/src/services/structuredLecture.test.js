import { describe, it, expect, vi, beforeEach } from "vitest";
import { hashCleanedText } from "./structuredLecture.js";

describe("hashCleanedText", () => {
  it("returns a stable 64-char hex SHA-256 digest", () => {
    const h1 = hashCleanedText("Hello world");
    const h2 = hashCleanedText("Hello world");
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
  });

  it("returns different hashes for different text", () => {
    expect(hashCleanedText("Hello world")).not.toBe(hashCleanedText("Hello there"));
  });
});
