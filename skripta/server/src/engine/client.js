// HTTP client for the Python generation-engine service (see
// docs/superpowers/specs/2026-07-31-generation-engine-redesign-architecture.md).
// Not wired into any route yet — this is the contract's Node-side
// implementation, proven by its own tests; the real upload flow starts
// calling this once the engine's pipeline stages exist (Delivery Step 6).

function baseUrl() {
  return process.env.ENGINE_BASE_URL || "http://127.0.0.1:8000";
}

function authHeaders() {
  return { "X-Internal-Secret": process.env.ENGINE_INTERNAL_SECRET || "" };
}

export async function submitJob({ ownerId, packageId, sources, options }) {
  const res = await fetch(`${baseUrl()}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ ownerId, packageId, sources, options }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`engine job submission failed (${res.status}): ${body.detail || "unknown error"}`);
  }
  const data = await res.json();
  return data.jobId;
}

export async function getJob(jobId) {
  const res = await fetch(`${baseUrl()}/jobs/${jobId}`, { headers: authHeaders() });
  if (!res.ok) {
    throw new Error(`engine job lookup failed (${res.status})`);
  }
  return res.json();
}

// Hand-rolled SSE line parser over fetch's readable stream — Node has no
// built-in EventSource (that's a browser API) and this app's convention is
// to avoid a new dependency for something this small (see jsonRepair.js's
// own precedent of hand-rolled parsing over pulling in a library for a
// narrow, well-understood text format).
export function subscribeToJobEvents(jobId, onEvent) {
  const controller = new AbortController();

  (async () => {
    const res = await fetch(`${baseUrl()}/jobs/${jobId}/events`, { headers: authHeaders(), signal: controller.signal });
    if (!res.ok || !res.body) return;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    let pendingEvent = null;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffered += decoder.decode(value, { stream: true });
        const lines = buffered.split("\n");
        buffered = lines.pop() || "";
        for (const line of lines) {
          if (line.startsWith("event: ")) {
            pendingEvent = line.slice(7);
          } else if (line.startsWith("data: ") && pendingEvent) {
            onEvent({ event: pendingEvent, payload: JSON.parse(line.slice(6)) });
            pendingEvent = null;
          }
        }
      }
    } catch (err) {
      if (err.name !== "AbortError") throw err;
    }
  })();

  return { close: () => controller.abort() };
}
