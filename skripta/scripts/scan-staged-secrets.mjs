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

const PATTERNS = [
  { name: "Stripe live secret key", re: /sk_live_[0-9a-zA-Z]{20,}/ },
  { name: "Stripe live publishable key", re: /pk_live_[0-9a-zA-Z]{20,}/ },
  { name: "Stripe restricted key", re: /rk_live_[0-9a-zA-Z]{20,}/ },
  { name: "MongoDB connection string with embedded credentials", re: /mongodb(\+srv)?:\/\/[^:\s"']+:[^@\s"']+@/ },
  { name: "Generic private key block", re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: "AWS access key id", re: /AKIA[0-9A-Z]{16}/ },
  { name: "OpenRouter API key", re: /sk-or-v1-[0-9a-f]{20,}/ },
  { name: "Resend API key", re: /re_[0-9a-zA-Z_]{20,}/ },
  // A *_SECRET / *_KEY / *_TOKEN / *_PASSWORD env-style assignment with a
  // real-looking (long, non-placeholder) value — the general fallback for
  // credential shapes not covered by a specific pattern above. Skips
  // obvious placeholders (empty, "xxx", "your-", "changeme", etc.) to keep
  // false positives low against .env.example-style files.
  {
    name: "Env-style secret assignment with a non-placeholder value",
    re: /\b[A-Z][A-Z0-9_]*(SECRET|_KEY|TOKEN|PASSWORD)\s*[=:]\s*["']?(?!$|["']?\s*$|xxx|your[-_]|changeme|placeholder|example|<|\$\{)[A-Za-z0-9+/_.-]{16,}/,
  },
];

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
  for (const { name, re } of PATTERNS) {
    lines.forEach((line, i) => {
      if (re.test(line)) findings.push({ file, line: i + 1, name });
    });
  }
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
