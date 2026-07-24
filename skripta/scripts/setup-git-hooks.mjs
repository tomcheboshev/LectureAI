// Registers .husky/ (this project's git hooks, kept husky-format for
// familiarity/compatibility but NOT using the husky npm package — its own
// auto-setup assumes the git repository root and the directory `npm
// install` runs from are the same, which isn't true here: this project's
// package.json lives in a SUBDIRECTORY of the actual git repo (the repo
// root is one level up, containing .git). `git config core.hooksPath`
// itself has no such assumption — it's just told the correct path,
// resolved here via `git rev-parse --show-toplevel` regardless of which
// directory this script is invoked from.
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(thisDir, ".."); // the directory containing this package.json and .husky/

try {
  const gitRoot = execSync("git rev-parse --show-toplevel", { cwd: projectRoot, encoding: "utf8" }).trim();
  const hooksDir = path.join(projectRoot, ".husky");
  const relativeHooksPath = path.relative(gitRoot, hooksDir).split(path.sep).join("/"); // git config wants forward slashes even on Windows
  execSync(`git config core.hooksPath "${relativeHooksPath}"`, { cwd: projectRoot });
  console.log(`Git hooks registered: core.hooksPath = ${relativeHooksPath}`);
} catch (err) {
  // Not a git repo (e.g. installed from a tarball) or git isn't on PATH —
  // non-fatal, this only affects local pre-commit convenience, never the
  // CI gitleaks gate (.github/workflows/ci.yml), which runs independently.
  console.warn("Could not register git hooks (not a git checkout, or git unavailable):", err.message);
}
