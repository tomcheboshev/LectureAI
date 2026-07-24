import { describe, it, expect } from "vitest";

process.env.JWT_ACCESS_SECRET = "test-access-secret-do-not-use-in-real-deployments";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-do-not-use-in-real-deployments";

const { verifyFileSignature, extractFileText } = await import("./packages.js");

// A minimal, genuinely valid 1x1 PNG (real magic bytes: the 8-byte PNG
// signature) — enough for file-type to positively identify it as "png"
// without needing a full, renderable image.
const PNG_BYTES = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108020000009077", "hex");

function fakeFile(buffer, originalname, mimetype = "application/octet-stream") {
  return { buffer, originalname, mimetype };
}

describe("verifyFileSignature", () => {
  it("accepts a genuinely valid PNG named photo.png", async () => {
    await expect(verifyFileSignature(fakeFile(PNG_BYTES, "photo.png"), "png")).resolves.toBeUndefined();
  });

  it("rejects a PNG's real bytes disguised with a .jpg extension", async () => {
    await expect(verifyFileSignature(fakeFile(PNG_BYTES, "photo.jpg"), "jpg")).rejects.toThrow(/doesn't look like a valid file/);
  });

  it("rejects a PNG's real bytes disguised as a PDF", async () => {
    await expect(verifyFileSignature(fakeFile(PNG_BYTES, "doc.pdf"), "pdf")).rejects.toThrow(/doesn't look like a valid file/);
  });

  it("rejects a PNG's real bytes disguised as a plain text file", async () => {
    // Plain-text kinds (txt/md/srt/vtt) have no expected signature of their
    // own — the check instead rejects because file-type DID detect a real
    // binary signature where genuine text would have none.
    await expect(verifyFileSignature(fakeFile(PNG_BYTES, "notes.txt"), "txt")).rejects.toThrow(/doesn't look like a valid file/);
  });

  it("accepts genuine plain text with no detectable binary signature", async () => {
    const buf = Buffer.from("Just some genuine lecture notes.", "utf-8");
    await expect(verifyFileSignature(fakeFile(buf, "notes.txt"), "txt")).resolves.toBeUndefined();
  });

  it("thrown errors carry status 400 and userFacing so respondError renders them correctly", async () => {
    try {
      await verifyFileSignature(fakeFile(PNG_BYTES, "photo.jpg"), "jpg");
      throw new Error("should have thrown");
    } catch (err) {
      expect(err.status).toBe(400);
      expect(err.userFacing).toBe(true);
    }
  });
});

describe("extractFileText — signature gate runs before any parser", () => {
  it("rejects a disguised file before reaching the PDF parser", async () => {
    // If the signature gate didn't run first, this would instead fail with
    // a pdf-parse error about invalid PDF structure, not the signature
    // error — asserting the specific message proves the gate ran first.
    await expect(extractFileText(fakeFile(PNG_BYTES, "doc.pdf"), {})).rejects.toThrow(/doesn't look like a valid file/);
  });

  it("still extracts a genuine plain text upload normally", async () => {
    const buf = Buffer.from("Lecture 1: Introduction to algorithms.", "utf-8");
    const result = await extractFileText(fakeFile(buf, "lecture.txt"), {});
    expect(result.file_type).toBe("txt");
    expect(result.text).toContain("Lecture 1");
  });
});
