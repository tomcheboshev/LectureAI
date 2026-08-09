import { describe, it, expect } from "vitest";
import { normalizeChatRequest } from "./requestNormalizer.js";

const GOOD_B64 = "A".repeat(200); // well above MIN_BASE64_IMAGE_LENGTH, valid base64 alphabet

describe("normalizeChatRequest — messages", () => {
  it("passes a well-formed single text turn through unchanged in shape", () => {
    const result = normalizeChatRequest({ messages: [{ role: "user", text: "hello" }], maxTokens: 100, label: "test" });
    expect(result.messages).toEqual([{ role: "user", text: "hello" }]);
  });

  it("drops a turn with no text and no images", () => {
    const result = normalizeChatRequest({
      messages: [{ role: "user", text: "" }, { role: "user", text: "keep me" }],
      maxTokens: 100,
      label: "test",
    });
    expect(result.messages).toEqual([{ role: "user", text: "keep me" }]);
  });

  it("drops a turn whose text is only whitespace and has no images", () => {
    const result = normalizeChatRequest({ messages: [{ role: "user", text: "   \n  " }, { role: "user", text: "real" }], maxTokens: 100, label: "test" });
    expect(result.messages).toEqual([{ role: "user", text: "real" }]);
  });

  it("keeps a turn with images even if text is empty (image-only content is valid)", () => {
    const result = normalizeChatRequest({
      messages: [{ role: "user", text: "", images: [{ mimeType: "image/png", base64: GOOD_B64 }] }],
      maxTokens: 100,
      label: "test",
    });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].images).toHaveLength(1);
  });

  it("coerces an unrecognized role to 'user'", () => {
    const result = normalizeChatRequest({ messages: [{ role: "system", text: "hi" }], maxTokens: 100, label: "test" });
    expect(result.messages[0].role).toBe("user");
  });

  it("preserves 'assistant' role", () => {
    const result = normalizeChatRequest({ messages: [{ role: "assistant", text: "hi" }], maxTokens: 100, label: "test" });
    expect(result.messages[0].role).toBe("assistant");
  });

  it("throws a validationError when messages is not an array", () => {
    expect(() => normalizeChatRequest({ messages: undefined, maxTokens: 100, label: "test" })).toThrow(/messages/i);
  });

  it("throws a validationError when messages is an empty array", () => {
    try {
      normalizeChatRequest({ messages: [], maxTokens: 100, label: "test" });
      throw new Error("should have thrown");
    } catch (err) {
      expect(err.validationError).toBe(true);
      expect(err.permanent).toBe(true);
      expect(err.field).toBe("messages");
    }
  });

  it("throws a validationError when every turn is empty/malformed after normalization", () => {
    expect(() => normalizeChatRequest({ messages: [{ role: "user", text: "" }, null, { text: 123 }], maxTokens: 100, label: "test" })).toThrow(
      /messages/i
    );
  });
});

describe("normalizeChatRequest — images", () => {
  it("drops an image with a non-image mimeType", () => {
    const result = normalizeChatRequest({
      messages: [{ role: "user", text: "hi", images: [{ mimeType: "application/pdf", base64: GOOD_B64 }] }],
      maxTokens: 100,
      label: "test",
    });
    expect(result.messages[0].images).toBeUndefined();
  });

  it("drops an image with missing/empty base64", () => {
    const result = normalizeChatRequest({
      messages: [{ role: "user", text: "hi", images: [{ mimeType: "image/png", base64: "" }] }],
      maxTokens: 100,
      label: "test",
    });
    expect(result.messages[0].images).toBeUndefined();
  });

  it("drops an image whose base64 is too short to be real image data", () => {
    const result = normalizeChatRequest({
      messages: [{ role: "user", text: "hi", images: [{ mimeType: "image/png", base64: "abc" }] }],
      maxTokens: 100,
      label: "test",
    });
    expect(result.messages[0].images).toBeUndefined();
  });

  it("drops an image whose base64 contains invalid characters", () => {
    const result = normalizeChatRequest({
      messages: [{ role: "user", text: "hi", images: [{ mimeType: "image/png", base64: "not-valid-base64!! ".repeat(10) }] }],
      maxTokens: 100,
      label: "test",
    });
    expect(result.messages[0].images).toBeUndefined();
  });

  it("keeps a valid image and preserves its id (used for the IMG<n> manifest reference)", () => {
    const result = normalizeChatRequest({
      messages: [{ role: "user", text: "hi", images: [{ id: "IMG1", mimeType: "image/jpeg", base64: GOOD_B64 }] }],
      maxTokens: 100,
      label: "test",
    });
    expect(result.messages[0].images).toEqual([{ id: "IMG1", mimeType: "image/jpeg", base64: GOOD_B64 }]);
  });

  it("keeps valid images and drops only the invalid ones within the same turn (partial salvage, not all-or-nothing)", () => {
    const result = normalizeChatRequest({
      messages: [
        {
          role: "user",
          text: "hi",
          images: [
            { mimeType: "image/png", base64: GOOD_B64 },
            { mimeType: "text/plain", base64: GOOD_B64 },
          ],
        },
      ],
      maxTokens: 100,
      label: "test",
    });
    expect(result.messages[0].images).toHaveLength(1);
    expect(result.messages[0].images[0].mimeType).toBe("image/png");
  });
});

describe("normalizeChatRequest — maxTokens", () => {
  it("defaults maxTokens when missing", () => {
    const result = normalizeChatRequest({ messages: [{ role: "user", text: "hi" }], label: "test" });
    expect(result.maxTokens).toBeGreaterThan(0);
  });

  it("defaults maxTokens when zero or negative", () => {
    const result = normalizeChatRequest({ messages: [{ role: "user", text: "hi" }], maxTokens: -5, label: "test" });
    expect(result.maxTokens).toBeGreaterThan(0);
  });

  it("defaults maxTokens when NaN", () => {
    const result = normalizeChatRequest({ messages: [{ role: "user", text: "hi" }], maxTokens: NaN, label: "test" });
    expect(result.maxTokens).toBeGreaterThan(0);
  });

  it("floors a non-integer maxTokens", () => {
    const result = normalizeChatRequest({ messages: [{ role: "user", text: "hi" }], maxTokens: 100.7, label: "test" });
    expect(result.maxTokens).toBe(100);
  });

  it("clamps an absurdly large maxTokens to a safe ceiling", () => {
    const result = normalizeChatRequest({ messages: [{ role: "user", text: "hi" }], maxTokens: 10_000_000, label: "test" });
    expect(result.maxTokens).toBeLessThan(10_000_000);
    expect(result.maxTokens).toBeGreaterThan(0);
  });

  it("keeps a normal, valid maxTokens unchanged", () => {
    const result = normalizeChatRequest({ messages: [{ role: "user", text: "hi" }], maxTokens: 4096, label: "test" });
    expect(result.maxTokens).toBe(4096);
  });
});

describe("normalizeChatRequest — system and responseFormat", () => {
  it("passes a non-empty system prompt through", () => {
    const result = normalizeChatRequest({ system: "You are a helpful assistant.", messages: [{ role: "user", text: "hi" }], maxTokens: 100, label: "test" });
    expect(result.system).toBe("You are a helpful assistant.");
  });

  it("normalizes an empty/whitespace-only system to undefined", () => {
    const result = normalizeChatRequest({ system: "   ", messages: [{ role: "user", text: "hi" }], maxTokens: 100, label: "test" });
    expect(result.system).toBeUndefined();
  });

  it("passes responseFormat 'json' through", () => {
    const result = normalizeChatRequest({ messages: [{ role: "user", text: "hi" }], maxTokens: 100, responseFormat: "json", label: "test" });
    expect(result.responseFormat).toBe("json");
  });

  it("drops an unrecognized responseFormat value", () => {
    const result = normalizeChatRequest({ messages: [{ role: "user", text: "hi" }], maxTokens: 100, responseFormat: "xml", label: "test" });
    expect(result.responseFormat).toBeUndefined();
  });
});
