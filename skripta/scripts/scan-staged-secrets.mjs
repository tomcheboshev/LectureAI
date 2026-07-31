// Lightweight, zero-dependency secret scanner for staged files — the local
// first line of defense (fast, runs on every commit). This is deliberately
// NOT a replacement for real gitleaks, which runs as the authoritative CI
// gate (.github/workflows/ci.yml) with its full, maintained signature
// database — this is a fast, hand-rolled pattern match covering the
// specific credential shapes this project actually uses (matches this
// codebase's established preference for a small utility over a new
// dependency, e.g. utils/csv.js, utils/mutex.js), catching the common case
// locally before a commit ever reaches CI.
import { execSync } from "node:child_process";

// Fixed-shape credentials — no ambiguity possible, matched as-is.
const FIXED_PATTERNS = [
  { name: "Stripe live secret key", re: /sk_live_[0-9a-zA-Z]{20,}/ },
  { name: "Stripe live publishable key", re: /pk_live_[0-9a-zA-Z]{20,}/ },
  { name: "Stripe restricted key", re: /rk_live_[0-9a-zA-Z]{20,}/ },
  { name: "MongoDB connection string with embedded credentials", re: /mongodb(\+srv)?:\/\/[^:\s"']+:[^@\s"']+@/ },
  { name: "Generic private key block", re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: "AWS access key id", re: /AKIA[0-9A-Z]{16}/ },
  { name: "OpenRouter API key", re: /sk-or-v1-[0-9a-f]{20,}/ },
  // Requires at least 2 digits in the suffix — a real Resend key is a
  // high-entropy random string, statistically near-certain to contain
  // several; a single stray digit isn't enough of a signal, since English
  // snake_case test names routinely contain exactly one incidental digit
  // (e.g. "..._level_1_heading_still_gets_a_chapter" contains
  // "re_any_level_1_heading_still_gets_a_chapter", a real false positive
  // this project hit in practice — the original 1-digit version of this
  // fix still matched it because of the lone "1").
  { name: "Resend API key", re: /re_(?=(?:[0-9a-zA-Z_]*[0-9]){2})[0-9a-zA-Z_]{20,}/ },
];

// The general fallback for a `SOMETHING_SECRET`/`_KEY`/`_TOKEN`/`_PASSWORD`
// env-style assignment not covered by a specific pattern above — flags a
// real-looking (long) value. Captures the value in a group so it can be
// checked against PLACEHOLDER_VALUE_RE separately below, rather than
// cramming every exclusion into one unreadable regex lookahead (the
// previous version of this file did exactly that, and still had false
// positives on `test-`/`dummy`-prefixed values used throughout this
// project's own test suite — this project's test files intentionally set
// process.env.JWT_ACCESS_SECRET etc. to clearly-fake values, and this
// scanner must not cry wolf on those or it trains people to reach for
// --no-verify, defeating the whole point).
const ENV_ASSIGNMENT_RE = /\b[A-Z][A-Z0-9_]*(?:SECRET|_KEY|TOKEN|PASSWORD)\s*[=:]\s*["']?([A-Za-z0-9+/_.-]{16,})/;

// Value starts with a code reference (not a literal), or is/contains a
// recognizable placeholder/test marker.
const PLACEHOLDER_VALUE_RE = /^(process\.env|\$\{|<)|xxx|your[-_]|changeme|placeholder|\bexample\b|\btest\b|dummy|\bfake\b|\bsample\b|not[-_]?for[-_]?real/i;

// Files where credential-shaped strings are expected/legitimate and would
// otherwise be false positives: example/template env files, this scanner
// itself (it necessarily contains the patterns as literal text), and
// lockfiles (never contain real secrets, only package integrity hashes,
// but their long base64-ish strings collide with the generic pattern).
const ALLOWLIST_PATH_RE = /(^|\/)(\.env\.example|package-lock\.json|scan-staged-secrets\.mjs)$/;

function stagedFiles() {
  return execSync("git diff --cached --name-only --diff-filter=ACM", { encoding: "utf8" })
    .split("\n")
    .map((f) => f.trim())
    .filter(Boolean);
}

function fileContent(path) {
  try {
    return execSync(`git show ":${path}"`, { encoding: "utf8" });
  } catch {
    return null; // binary file or otherwise unreadable as text — skip rather than crash the hook
  }
}

const findings = [];
for (const file of stagedFiles()) {
  if (ALLOWLIST_PATH_RE.test(file)) continue;
  const content = fileContent(file);
  if (content == null) continue;
  const lines = content.split("\n");
  lines.forEach((line, i) => {
    for (const { name, re } of FIXED_PATTERNS) {
      if (re.test(line)) findings.push({ file, line: i + 1, name });
    }
    const envMatch = ENV_ASSIGNMENT_RE.exec(line);
    if (envMatch && !PLACEHOLDER_VALUE_RE.test(envMatch[1])) {
      findings.push({ file, line: i + 1, name: "Env-style secret assignment with a non-placeholder value" });
    }
  });
}

if (findings.length > 0) {
  console.error("\n🛑 Possible secret(s) detected in staged files — commit blocked:\n");
  for (const f of findings) console.error(`  ${f.file}:${f.line} — ${f.name}`);
  console.error(
    "\nIf this is a false positive, fix the pattern in scripts/scan-staged-secrets.mjs rather than bypassing with --no-verify.\n"
  );
  process.exit(1);
}
process.exit(0);
