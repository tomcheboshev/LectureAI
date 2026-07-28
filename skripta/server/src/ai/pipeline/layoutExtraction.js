import mammoth from "mammoth";
import { parseOffice } from "officeparser";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

// mammoth's default style map (node_modules/mammoth/lib/options-reader.js's
// _defaultStyleMap) already maps Word's built-in "Heading 1"..."Heading 6"
// paragraph styles to <h1>-<h6> — confirmed by reading that file directly
// rather than assumed, since a wrong assumption here would silently produce
// zero structure for every DOCX upload. convertToHtml() applies this
// mapping with no extra options needed.
//
// Splits the resulting HTML at each heading tag: heading text becomes the
// section title, everything until the next heading (any level — this
// sub-project doesn't nest DOCX sub-headings into a chapter/section tree,
// it treats every heading as one flat section boundary, matching the
// StructuredLecture shape's `sections` array) becomes that section's text.
// Non-heading tags are stripped and their text content joined with single
// spaces — good enough for feeding the classification-only AI call (Task
// 7), which reads plain text per section, not markup.
export function sectionsFromHeadingHtml(html) {
  const headingRe = /<h[1-6][^>]*>(.*?)<\/h[1-6]>/gis;
  const matches = [...html.matchAll(headingRe)];
  if (matches.length === 0) return [];

  const stripTags = (fragment) =>
    fragment
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, " ")
      .trim();

  const sections = [];
  for (let i = 0; i < matches.length; i++) {
    const title = stripTags(matches[i][1]);
    const bodyStart = matches[i].index + matches[i][0].length;
    const bodyEnd = i + 1 < matches.length ? matches[i + 1].index : html.length;
    const text = stripTags(html.slice(bodyStart, bodyEnd));
    sections.push({ title, order: i, text });
  }
  return sections;
}

// Returns null (not []) when there's no usable heading structure at all —
// the Task 8 orchestrator treats null as "fall through to the AI path",
// distinct from a legitimately empty document.
export async function extractDocxStructure(buffer) {
  const { value: html } = await mammoth.convertToHtml({ buffer });
  const sections = sectionsFromHeadingHtml(html);
  return sections.length > 0 ? sections : null;
}

// officeparser's PowerPointParser.js already distinguishes a slide's title
// placeholder from its body text at parse time — extractShapeNodes() there
// checks p:nvSpPr > p:nvPr > p:ph[@type="title"|"ctrTitle"] and emits
// {type:'heading', metadata:{level:1}} instead of {type:'paragraph'} for
// exactly that shape (confirmed by reading that file directly). This
// function just walks the AST officeparser already built — it does not
// re-parse the PPTX XML itself.
export function sectionsFromPptxAst(ast) {
  const sections = [];
  for (const slide of ast.content || []) {
    if (slide.type !== "slide") continue;
    let title = null;
    const bodyParts = [];
    for (const node of slide.children || []) {
      const text = (node.text || "").trim();
      if (!text) continue;
      if (node.type === "heading" && title === null) {
        title = text;
      } else {
        bodyParts.push(text);
      }
    }
    const text = bodyParts.join(" ");
    if (title !== null || text) {
      sections.push({ title, order: sections.length, text });
    }
  }
  return sections;
}

export async function extractPptxStructure(buffer) {
  const ast = await parseOffice(buffer);
  const sections = sectionsFromPptxAst(ast);
  return sections.length > 0 ? sections : null;
}

const HEADING_MAX_CHARS = 120;
const HEADING_SIZE_RATIO = 1.3;

function modalFontSize(lines) {
  const counts = new Map();
  for (const line of lines) {
    counts.set(line.fontSize, (counts.get(line.fontSize) || 0) + 1);
  }
  let mode = null;
  let best = 0;
  for (const [size, count] of counts) {
    if (count > best || (count === best && (mode === null || size < mode))) {
      best = count;
      mode = size;
    }
  }
  return mode;
}

// `pages` is [{pageNumber, items}] where each item is a raw pdfjs-dist
// TextItem ({str, transform, fontName, ...}) — grouped into "lines" here by
// rounding the item's y-position (transform[5]) to the nearest integer,
// since pdfjs emits one item per text run, not per visual line, and runs on
// the same line share (approximately) the same y.
export function sectionsFromPdfTextItems(pages) {
  const lines = [];
  for (const page of pages) {
    const byY = new Map();
    for (const it of page.items) {
      if (!it.str || !it.str.trim()) continue;
      const y = Math.round(it.transform[5]);
      const fontSize = Math.round(Math.abs(it.transform[0]));
      const key = `${page.pageNumber}:${y}`;
      if (!byY.has(key)) byY.set(key, { pageNumber: page.pageNumber, y, fontSize, parts: [] });
      byY.get(key).parts.push(it.str);
    }
    for (const line of byY.values()) {
      lines.push({ pageNumber: line.pageNumber, y: line.y, fontSize: line.fontSize, text: line.parts.join("").trim() });
    }
  }
  // Reading order: page number ascending, y descending (PDF's coordinate
  // origin is bottom-left, so a larger y is higher up the page / earlier).
  lines.sort((a, b) => a.pageNumber - b.pageNumber || b.y - a.y);

  const bodySize = modalFontSize(lines);
  if (bodySize === null) return [];

  const isHeading = (line) => line.fontSize >= bodySize * HEADING_SIZE_RATIO && line.text.length <= HEADING_MAX_CHARS;
  if (!lines.some(isHeading)) return [];

  const sections = [];
  let current = null;
  for (const line of lines) {
    if (isHeading(line)) {
      current = { title: line.text, order: sections.length, textParts: [] };
      sections.push(current);
    } else {
      if (!current) {
        current = { title: null, order: sections.length, textParts: [] };
        sections.push(current);
      }
      current.textParts.push(line.text);
    }
  }
  return sections.map(({ title, order, textParts }) => ({ title, order, text: textParts.join(" ") }));
}

export async function extractPdfStructure(buffer) {
  const doc = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: true, disableFontFace: true }).promise;
  try {
    const pages = [];
    const pageCount = Math.min(doc.numPages, 60); // matches extract.js's own MAX_PAGES guard for the same reason
    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();
      pages.push({ pageNumber: pageNum, items: content.items });
      page.cleanup();
    }
    const sections = sectionsFromPdfTextItems(pages);
    return sections.length > 0 ? sections : null;
  } finally {
    await doc.destroy();
  }
}
