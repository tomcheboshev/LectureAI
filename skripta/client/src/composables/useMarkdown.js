// The full "highlight.js" package registers ~190 languages out of the box,
// which alone added ~1MB to the bundle. Use the core build and register
// only the languages realistically seen in study-package chat/code content.
import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import python from "highlight.js/lib/languages/python";
import java from "highlight.js/lib/languages/java";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import go from "highlight.js/lib/languages/go";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import php from "highlight.js/lib/languages/php";
import ruby from "highlight.js/lib/languages/ruby";
import plaintext from "highlight.js/lib/languages/plaintext";
import { renderLatexSegments, renderInline } from "./useLatex.js";
import { sanitizeHtml } from "./useSafeHtml.js";

hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("python", python);
hljs.registerLanguage("java", java);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("c", cpp);
hljs.registerLanguage("csharp", csharp);
hljs.registerLanguage("go", go);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("shell", bash);
hljs.registerLanguage("json", json);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("html", xml);
hljs.registerLanguage("css", css);
hljs.registerLanguage("php", php);
hljs.registerLanguage("ruby", ruby);
hljs.registerLanguage("plaintext", plaintext);

// code_examples[] entries are Schema.Types.Mixed and go through soft
// validation only — a malformed AI response (or a JSON-repair pass gone
// wrong) can leave `code` undefined, or the whole entry as something other
// than the expected object shape. String(str ?? "") makes this safe for
// every caller instead of relying on each call site to pass a real string —
// the same "never trust AI output" pattern already used for
// stripLeadingOrdinal/slugifyHeading above.
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Some AI-generated "step-by-step" list items already start with their own
// ordinal ("1. Compare target against the root...") because the model is
// naturally writing numbered instructions — if a component then ALSO adds
// its own numbered marker (a CSS list-style or a manual badge), the result
// shows the number twice ("1. 1. Compare..."). Strip it once, at render
// time, rather than trying to prevent the model from ever writing it.
const LEADING_ORDINAL_RE = /^\s*(?:\d+[.)]|[-*])\s+/;

export function stripLeadingOrdinal(text) {
  return String(text ?? "").replace(LEADING_ORDINAL_RE, "");
}

// Deterministic slug for a heading's DOM id — used both when rendering the
// heading itself (renderBlock, below) and when building the "on this page"
// TOC list from the same source text (extractHeadingSections) — one
// function, so the two never drift out of sync with each other.
export function slugifyHeading(text) {
  return String(text ?? "")
    .replace(/\$\$?[\s\S]*?\$\$?/g, "") // drop inline/display math — not slug-safe and not needed for readability
    .replace(/[*`_]/g, "") // strip markdown emphasis/code markers
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60) || "section";
}

export function highlightCode(lang, code) {
  // A malformed code_examples[] entry (undefined/non-string `code`, or the
  // whole entry not even shaped as an object) must never crash the whole
  // page — normalize once, at the entry point, rather than trusting every
  // caller to have already done it.
  const safeCode = String(code ?? "");
  try {
    if (lang && hljs.getLanguage(lang)) {
      return { html: hljs.highlight(safeCode, { language: lang }).value, lang };
    }
    const auto = hljs.highlightAuto(safeCode);
    return { html: auto.value, lang: auto.language || "" };
  } catch {
    return { html: escapeHtml(safeCode), lang: lang || "" };
  }
}

// Callout box types the AI is instructed (see prompt/rules.js) to use for
// definition/concept/example/mistake/warning/tip/info asides, expressed as
// fenced code blocks with one of these as the "language" tag (e.g.
// ```tip ... ```) — a syntax models reliably produce, and one that degrades
// gracefully to a plain code block if a renderer that doesn't know about it
// ever sees it. No icon glyph here (this used to be an emoji) — a colored
// left accent + an uppercase label is the whole visual signal, the same
// convention Notion/GitBook-style docs use, rather than an icon per box.
const CALLOUT_TYPES = {
  definition: { labelKey: "definition" },
  concept: { labelKey: "concept" },
  example: { labelKey: "example" },
  mistake: { labelKey: "mistake" },
  warning: { labelKey: "warning" },
  tip: { labelKey: "tip" },
  info: { labelKey: "info" },
};

// Callout bodies get the SAME block-level parser (headings, real
// ordered/unordered lists, blockquotes, wrapped-list-continuation) as the
// main chapter description — one parser, not two. Previously this only
// split on blank lines and wrapped each piece in a bare <p>, so a
// multi-step numbered list placed inside a callout fence (a real, observed
// case — a worked-example trace) rendered as flat <br>-joined text instead
// of an actual <ol>. renderBlock is defined later in this file as a plain
// function declaration, so it's safely hoisted and callable here despite
// appearing earlier in the source.
function renderCallout(type, body) {
  const meta = CALLOUT_TYPES[type];
  const inlineBody = body
    .split(/\n{2,}/)
    .map((block) => renderBlock(block))
    .join("");
  const label = meta.labelKey.charAt(0).toUpperCase() + meta.labelKey.slice(1);
  return `<div class="callout callout-${type}"><div class="callout-body"><span class="callout-label">${label}</span>${inlineBody}</div></div>`;
}

// GFM pipe tables aren't blank-line-delimited like other blocks (rows are
// single newlines apart), so they're pulled out in their own line-based
// pass before the blank-line split below — otherwise a table's rows fall
// through to the generic paragraph fallback as literal "| a | b |" text.
const TABLE_ROW_RE = /^\s*\|?(.+)\|?\s*$/;
const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function renderTable(headerLine, bodyLines) {
  const headers = splitTableRow(headerLine);
  const rows = bodyLines.map(splitTableRow);
  const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead>`;
  const tbody = `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`).join("")}</tbody>`;
  return `<div class="rich-table-wrap"><table class="rich-table">${thead}${tbody}</table></div>`;
}

function extractTables(text, placeholders) {
  const lines = text.split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const header = lines[i];
    const separator = lines[i + 1];
    if (header?.includes("|") && separator !== undefined && TABLE_SEPARATOR_RE.test(separator) && TABLE_ROW_RE.test(header)) {
      const body = [];
      let j = i + 2;
      while (j < lines.length && lines[j].includes("|") && lines[j].trim() !== "") {
        body.push(lines[j]);
        j++;
      }
      const token = "TABLEPLACEHOLDER" + placeholders.length;
      placeholders.push(renderTable(header, body));
      out.push(token);
      i = j;
    } else {
      out.push(header);
      i++;
    }
  }
  return out.join("\n");
}

// Matches a placeholder token (code/callout, display math, or table) that an
// earlier extraction pass swapped in for a block that could legitimately span
// blank lines. Recognized both as a whole block and as a standalone line
// inside a mixed block (e.g. "Here is code:\nCODEBLOCKPLACEHOLDER0\nNext.").
const PLACEHOLDER_LINE_RE = /^(?:CODEBLOCK|MATHBLOCK|TABLE)PLACEHOLDER\d+$/;
const HEADING_RE = /^(#{1,4})\s+(.+)$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;
const BULLET_RE = /^[-*]\s+(.*)$/;
const ORDERED_RE = /^\d+\.\s+(.*)$/;

// Parses ONE blank-line-delimited block into (possibly several) HTML
// elements. Unlike the previous whole-block heuristics — which required a
// heading to be alone in its block and required EVERY line of a list block to
// be a list item — this walks the block line-by-line, so the real patterns
// generated content actually produces render correctly:
//   * a "### Heading" immediately followed by its paragraph on the next line
//     (no blank line between) — previously leaked the literal "### Heading";
//   * a list preceded by an intro line ("Key steps:") or containing a wrapped
//     continuation line — previously collapsed the WHOLE list into a <p> with
//     visible "-" markers;
//   * blockquotes ("> ...") — previously leaked as "&gt; ...".
// Inline formatting, LaTeX, and the v-html safety model are unchanged: every
// text span still flows through renderInline (which HTML-escapes everything
// that isn't math or one of the fixed inline tags it emits).
//
// idPrefix (for the Study Notes chapter TOC): when non-empty, every heading
// rendered here also gets a matching id="<idPrefix><slug>" so ChapterToc.vue
// can link straight to it — see extractHeadingSections below, which builds
// the same ids from the same HEADING_RE/slugifyHeading so the two can never
// drift apart.
function renderBlock(block, idPrefix) {
  const trimmed = block.trim();
  if (PLACEHOLDER_LINE_RE.test(trimmed)) return trimmed;

  const lines = block.split("\n");
  const out = [];
  let para = [];
  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${renderInline(para.join("\n")).replace(/\n/g, "<br>")}</p>`);
      para = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const line = raw.trim();

    if (PLACEHOLDER_LINE_RE.test(line)) {
      flushPara();
      out.push(line);
      i++;
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      flushPara();
      const level = Math.min(heading[1].length + 3, 6); // ## -> h5, ### -> h6, capped
      const idAttr = idPrefix ? ` id="${idPrefix}${slugifyHeading(heading[2])}"` : "";
      out.push(`<h${level} class="rich-heading"${idAttr}>${renderInline(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      flushPara();
      const quoted = [];
      while (i < lines.length) {
        const m = lines[i].trim().match(BLOCKQUOTE_RE);
        if (!m) break;
        quoted.push(m[1]);
        i++;
      }
      out.push(`<blockquote class="rich-quote">${renderInline(quoted.join("\n")).replace(/\n/g, "<br>")}</blockquote>`);
      continue;
    }

    const isBullet = BULLET_RE.test(line);
    const isOrdered = ORDERED_RE.test(line);
    if (isBullet || isOrdered) {
      flushPara();
      const ordered = isOrdered;
      const re = ordered ? ORDERED_RE : BULLET_RE;
      const items = [];
      while (i < lines.length) {
        const lraw = lines[i];
        const ltrim = lraw.trim();
        const m = ltrim.match(re);
        if (m) {
          items.push(m[1]);
          i++;
          continue;
        }
        // A line of the OTHER list type ends this list (the outer loop starts
        // the new one). A blank line or a non-indented plain line ends it too.
        if (BULLET_RE.test(ltrim) || ORDERED_RE.test(ltrim)) break;
        // An indented, non-empty continuation line is a wrapped list item —
        // fold it into the current item instead of dropping the whole list.
        if (ltrim !== "" && /^\s+\S/.test(lraw) && items.length) {
          items[items.length - 1] += " " + ltrim;
          i++;
          continue;
        }
        break;
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map((x) => `<li>${renderInline(x)}</li>`).join("")}</${tag}>`);
      continue;
    }

    para.push(raw);
    i++;
  }
  flushPara();
  return out.join("");
}

// Scans raw chapter description text for ##/### headings WITHOUT doing a
// full render — used to build the ChapterToc sidebar's link list. Code
// fences are stripped first so a "#" inside a code comment is never
// misread as a heading (mirrors renderMarkdown's own code-fence handling).
export function extractHeadingSections(text, idPrefix) {
  if (!text) return [];
  const withoutCode = String(text).replace(/```[\s\S]*?```/g, "");
  const sections = [];
  for (const line of withoutCode.split("\n")) {
    const match = line.match(HEADING_RE);
    if (match) {
      sections.push({
        id: `${idPrefix}${slugifyHeading(match[2])}`,
        label: match[2].replace(/[*`_]/g, "").trim(),
      });
    }
  }
  return sections;
}

/**
 * Rich block-level renderer: headings, GFM tables, callout boxes, code
 * fences, LaTeX, lists, blockquotes, and inline formatting. Used for
 * long-form generated content (chapter descriptions, worked solutions, full
 * lecture summaries) and chat replies.
 */
export function renderMarkdown(text, { copyLabel = "Copy", idPrefix = "" } = {}) {
  if (!text) return "";

  // Code fences (including callout fences) are pulled out as placeholder
  // tokens before the blank-line split below, since real code very often
  // contains blank lines itself — splitting first would slice a fenced
  // block into several "paragraphs" and run paragraph/list regexes over
  // its already-highlighted HTML.
  const codeBlocks = [];
  const withCodePlaceholders = text.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const trimmed = code.trim();
    const token = "CODEBLOCKPLACEHOLDER" + codeBlocks.length;
    if (CALLOUT_TYPES[lang]) {
      codeBlocks.push(renderCallout(lang, trimmed));
    } else {
      const { html, lang: detected } = highlightCode(lang, trimmed);
      codeBlocks.push(
        `<div class="code-block"><div class="code-block-header"><span>${escapeHtml(detected || "text")}</span><button type="button" class="code-copy-btn">${escapeHtml(copyLabel)}</button></div><pre><code class="hljs">${html}</code></pre></div>`
      );
    }
    return token;
  });

  // Display math ($$...$$) gets the same placeholder protection — without
  // it, a formula the model split across a blank line for readability gets
  // cut into two separate "paragraphs" by the split below, each left with an
  // unbalanced $$ that renderLatexSegments can't recognize as math anymore.
  const mathBlocks = [];
  const withMathPlaceholders = withCodePlaceholders.replace(/\$\$[\s\S]+?\$\$/g, (fullMatch) => {
    const token = "MATHBLOCKPLACEHOLDER" + mathBlocks.length;
    mathBlocks.push(renderLatexSegments(fullMatch));
    return token;
  });

  const tablePlaceholders = [];
  const withPlaceholders = extractTables(withMathPlaceholders, tablePlaceholders);

  const blocks = withPlaceholders.split(/\n{2,}/).map((block) => renderBlock(block, idPrefix));

  const html = blocks
    .join("")
    .replace(/CODEBLOCKPLACEHOLDER(\d+)/g, (_, i) => codeBlocks[Number(i)])
    .replace(/MATHBLOCKPLACEHOLDER(\d+)/g, (_, i) => mathBlocks[Number(i)])
    .replace(/TABLEPLACEHOLDER(\d+)/g, (_, i) => tablePlaceholders[Number(i)]);
  return sanitizeHtml(html);
}
