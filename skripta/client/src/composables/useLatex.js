import katex from "katex";
import { sanitizeHtml } from "./useSafeHtml.js";

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// escapeHtml leaves quotes untouched (it's only ever used ahead of KaTeX
// rendering or plain text nodes, neither of which are HTML attributes) —
// this one is for values interpolated into a double-quoted attribute
// (img alt/src, a href), where a bare `"` would break out of the attribute
// and let arbitrary attributes (e.g. `onerror=`) be injected.
function escapeAttr(str) {
  return String(str ?? "").replace(/"/g, "&quot;");
}

// Fixes two rendering-artifact classes that should never reach a student:
// (1) a literal two-character `\n` (backslash + "n") surviving in a string
//     instead of a real newline — happens when a value gets escaped twice
//     somewhere upstream (`\n` re-escaped to `\\n`, which JSON.parse then
//     decodes back to the literal two characters instead of a real
//     newline). Only converts `\n` immediately followed by whitespace,
//     another backslash, or end-of-string — never mid-word — so it can't
//     eat a legitimate backslash the way a blind global replace would.
// (2) a stray `/n` artifact, matched conservatively (whitespace-bounded on
//     both sides) so it can never match inside a real word or unit like
//     "km/h".
// Callers MUST only pass this text that's already confirmed to be outside
// a math span (see renderLatexSegments below) — LaTeX commands starting
// with "n" (\neq, \nabla, \notin, \newline) live inside $...$/$$...$$ and
// must never pass through this function.
//
// The lookahead's last alternative, [^a-z], is deliberate: a literal `\n`
// artifact is converted UNLESS the character right after it is a lowercase
// letter — which is what every real LaTeX \n-command (\neq, \nabla,
// \notin, \newline, \nu, \ni, \nmid...) looks like at this one character
// of lookahead, and is the only signal available without hardcoding a
// macro-name list. This is belt-and-suspenders — renderLatexSegments never
// actually hands this function math content — but it also means a rare
// compound case is deliberately left unconverted: two artifacts in a row
// where the second is immediately followed by a lowercase word (e.g. an
// artifact-laden paragraph break right before a lowercase-starting
// sentence) still shows one literal `\n`. Accepted as a known limitation
// rather than a masked bug — the common single-artifact case (the shape
// the reported bug actually takes) is what this fixes.
const LITERAL_NEWLINE_ARTIFACT_RE = /\\n(?=\s|\\|$|[^a-z])/g;
const STRAY_SLASH_N_RE = /(?<=\s|^)\/n(?=\s|$)/g;

export function normalizeTextArtifacts(text) {
  return String(text ?? "")
    .replace(LITERAL_NEWLINE_ARTIFACT_RE, "\n")
    .replace(STRAY_SLASH_N_RE, "\n");
}

function renderMath(expr, displayMode) {
  try {
    const html = katex.renderToString(expr, { throwOnError: false, displayMode, strict: "ignore" });
    // KaTeX's own CSS sets `.katex-display > .katex { white-space: nowrap }`
    // with no horizontal scroll affordance of its own — a wide equation
    // (long derivation, matrix, multi-term expression) would otherwise
    // silently push past its container with no way to see the rest. Wrap
    // display-mode output the same way .rich-table-wrap handles wide tables.
    return displayMode ? `<div class="katex-display-wrap">${html}</div>` : html;
  } catch {
    return escapeHtml(expr);
  }
}

// Matches $$...$$ (block, tried first) or $...$ (inline) in one pass, using
// Pandoc's own tex_math_dollars rules: the opening $ must not be immediately
// followed by whitespace, the closing $ must not be immediately preceded by
// whitespace, and the closing $ must not be immediately followed by a digit.
//
// A digit is explicitly allowed right after the *opening* $ — math in this
// app's content constantly starts with a bare numeral ("$2 \cdot 0.62 =
// 1.24$", "$0.5 \cdot 2 = 1.0$"), so excluding that case (an earlier version
// of this regex did) silently left the majority of worked-example formulas
// as unrendered literal text. The original motivating bug — prose like
// "costs $500 and the CPU costs $300" spanning from the first $ to the
// second and leaving "300" orphaned — is already prevented by the
// closing-side whitespace guard alone: the character right before the
// second $ (a space, from "costs $300") fails `(?<!\s)`, so neither $ ever
// matches as math and both are left as plain text. The trailing
// not-followed-by-digit guard on the close additionally guards against a
// pathological "$5$10" back-to-back case.
const MATH_PATTERN = /\$\$([\s\S]+?)\$\$|\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g;

/**
 * Scans RAW (unescaped) text once for $$...$$ / $...$ math segments,
 * escaping everything else and rendering matches with KaTeX. Doing this
 * in a single pass over the original text — rather than escaping first
 * and then running separate block/inline regex passes — is essential:
 * a second regex pass over text that already contains inserted KaTeX
 * HTML can match "$" characters *inside* that HTML (e.g. in a KaTeX
 * error message echoing the source) and mangle the markup.
 */
export function renderLatexSegments(rawText) {
  let out = "";
  let lastIndex = 0;
  for (const match of rawText.matchAll(MATH_PATTERN)) {
    out += escapeHtml(normalizeTextArtifacts(rawText.slice(lastIndex, match.index)));
    const [full, block, inline] = match;
    out += block !== undefined ? renderMath(block.trim(), true) : renderMath(inline.trim(), false);
    lastIndex = match.index + full.length;
  }
  out += escapeHtml(normalizeTextArtifacts(rawText.slice(lastIndex)));
  return out;
}

// Only http(s)/mailto/relative URLs are ever turned into a real href/src —
// anything else (e.g. a "javascript:" URI) falls back to plain escaped
// text instead of a link, since this HTML is inserted via v-html.
function isSafeUrl(url) {
  return /^(https?:|mailto:|\/|#)/i.test(url.trim());
}

// StudyPackage content fields are Schema.Types.Mixed (server/CLAUDE.md) — soft
// validation lets a shape mismatch through rather than failing a whole
// chapter, so nothing guarantees a field that's SUPPOSED to be a string
// actually is one by the time it reaches the renderer. A blind String(x)
// on an object produces the literal text "[object Object]", which must
// never reach a student. This is the last-mile defensive guard.
function toRenderableString(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .filter((v) => typeof v === "string" || typeof v === "number")
      .join(", ");
  }
  console.warn("renderInline: received a non-renderable value where text was expected", value);
  return "";
}

// Inline formatting shared by every renderer in this app: LaTeX first (via
// renderLatexSegments, which does its own HTML-escaping of everything that
// isn't math) so **bold** markers inside a $...$ span are never misread as
// literal asterisks, then bold/italic/inline-code/links/images on top of
// the result. Lives here (not in useMarkdown.js) so useMarkdown.js can
// import it without a circular dependency, since it already imports
// renderLatexSegments from this module.
//
// Images before links: an image "![alt](url)" contains "[alt](url)" as a
// substring, so a link pass run first would misfire on it and produce a
// bare <a> where an <img> belongs.
export function renderInline(text) {
  return renderLatexSegments(toRenderableString(text))
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (full, alt, url) => (isSafeUrl(url) ? `<img src="${escapeAttr(url)}" alt="${escapeAttr(alt)}" loading="lazy">` : full))
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (full, label, url) => (isSafeUrl(url) ? `<a href="${escapeAttr(url)}" rel="noopener noreferrer">${label}</a>` : full))
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>")
    // Soft academic highlight, ==text== — see .hl in style.css. Never the
    // harsh saturated default <mark> yellow; a low-opacity, rounded tint
    // instead, the same restrained palette the rest of the redesign uses.
    .replace(/==([^=\n]+)==/g, '<mark class="hl">$1</mark>');
}

/**
 * Renders plain text that may contain LaTeX ($$...$$/$...$) plus inline
 * markdown (**bold**, *italic*, `code`), escaping everything else. Safe for
 * v-html: the only unescaped HTML injected is KaTeX's own trusted output
 * plus the handful of inline tags this function itself adds. No block-level
 * treatment (no headings/lists/tables) — for long-form content that needs
 * that, use renderMarkdown from useMarkdown.js instead.
 */
export function renderLatexText(text) {
  if (!text) return "";
  return sanitizeHtml(renderInline(text).replace(/\n/g, "<br>"));
}

/**
 * Wraps a formula string as block math, stripping any $ delimiters the
 * source may already include (the AI sometimes wraps formula fields in
 * $...$ itself despite the field being dedicated to the formula) so it's
 * never double-wrapped into "$$$...$$$".
 */
export function renderBlockFormula(formula) {
  const trimmed = String(formula || "").trim().replace(/^\${1,2}/, "").replace(/\${1,2}$/, "");
  return sanitizeHtml(renderMath(trimmed, true));
}
