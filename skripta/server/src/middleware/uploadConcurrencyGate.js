// Multer's memoryStorage buffers an entire upload into RAM before the
// 2-slot job-queue concurrency limit (services/jobQueue.js) ever applies —
// several concurrent large uploads (a legitimate burst, or abuse) could
// previously exhaust server memory with no gate in between at all. This
// tracks a process-wide "bytes currently buffering" counter and rejects a
// new upload with 503 once a configured ceiling is hit, checked BEFORE
// multer starts buffering (using the request's own Content-Length header as
// the size estimate — not perfectly exact for a multipart body's non-file
// fields/boundaries, but well within the margin that matters for a memory
// ceiling, and multer's own per-file/per-request hard caps already bound
// the worst case further).
import { logger } from "../utils/logger.js";

const MAX_IN_FLIGHT_BYTES = Number(process.env.MAX_IN_FLIGHT_UPLOAD_BYTES) || 500 * 1024 * 1024; // 500MB default

let inFlightBytes = 0;

export function uploadConcurrencyGate(req, res, next) {
  const contentLength = Number(req.headers["content-length"]) || 0;

  if (inFlightBytes + contentLength > MAX_IN_FLIGHT_BYTES) {
    logger.warn(`Upload rejected: ${inFlightBytes + contentLength} bytes would exceed the ${MAX_IN_FLIGHT_BYTES}-byte in-flight ceiling.`);
    return res.status(503).json({ error: "The server is handling too many large uploads right now. Please try again in a moment." });
  }

  inFlightBytes += contentLength;
  let released = false;
  function release() {
    if (released) return; // 'finish' and 'close' can both fire for the same request — only decrement once
    released = true;
    inFlightBytes = Math.max(0, inFlightBytes - contentLength);
  }
  res.on("finish", release);
  res.on("close", release);

  next();
}
