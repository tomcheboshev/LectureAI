// Small per-key in-process mutex — serializes async work that shares a key,
// so a "check something, then act on it" sequence (e.g. "count this user's
// packages, then create one") can't race with itself for the same key. Only
// meaningful within a single Node process; like the in-process job queue
// (see docs/adr/0001-durable-job-queue.md), this does not coordinate across
// multiple server instances — a future multi-instance deploy would need a
// distributed lock (e.g. Redis) instead.
const queues = new Map();

export function withLock(key, fn) {
  const tail = (queues.get(key) || Promise.resolve()).catch(() => {});
  const run = tail.then(fn);
  const settled = run.catch(() => {});
  queues.set(key, settled);
  settled.finally(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return run;
}
