// PRODUCTION_AUDIT.md P2-4 — defense-in-depth over the hand-rolled,
// escape-first renderers in useMarkdown.js/useLatex.js. Those renderers are
// careful (HTML-escape everything that isn't recognized markup, gate every
// href/src through isSafeUrl to block javascript: URIs) and the audit found
// no confirmed hole in them — but their safety depends entirely on regex
// correctness across every future edit, and every one of their outputs is
// injected into the DOM via v-html with AI-generated text as the ultimate
// source. A single small shared sanitize pass, applied once at each
// renderer's actual exit point (not scattered per call site), means a
// mistake in one regex can no longer become a real XSS — it degrades to
// stripped/missing markup instead.
//
// USE_PROFILES: html (the tags/attributes this app's renderers actually
// produce — div/span/p/table/code/pre/a/img/strong/em/mark/headings/lists/
// blockquotes/etc., all vetted by DOMPurify's own allowlist) + mathMl
// (KaTeX's structural output — <math>/<semantics>/<mrow>/<annotation>/etc.
// — KaTeX's OWN HTML output already relies on this, so it must be allowed
// or every rendered formula would come back empty). Mermaid diagrams are a
// deliberately separate path (MermaidDiagram.vue) and not sanitized here —
// mermaid already runs its own DOMPurify pass internally on the SVG it
// constructs from parsed diagram syntax, not arbitrary passthrough HTML.
import DOMPurify from "dompurify";

// DOMPurify needs a real DOM (a `window` to attach to) — it throws
// "DOMPurify.sanitize is not a function" under Node/SSR, where none exists.
// This only matters for the build's SSR prerender pass
// (client/scripts/prerender.mjs), which is scoped to SEO marketing/legal
// pages (meta.seo.prerender: true) — never the authenticated app (see
// client/CLAUDE.md: "don't add prerendering to authenticated routes"), so
// every AI-content v-html site this sanitizer actually exists to protect
// (StudyPackagePage, RichContent, CodeExample, ...) always runs in a real
// browser, never SSR. The two prerendered pages that DO call renderMarkdown
// (Privacy/Terms) render static, developer-authored markdown bundled with
// the app, not AI output — skipping sanitization for that one static
// snapshot is safe, and the escape-first renderers underneath still apply
// regardless. Once the client hydrates in a real browser, sanitizeHtml runs
// for real on every subsequent render, including those same two pages.
const hasDom = typeof window !== "undefined" && typeof window.document !== "undefined";

export function sanitizeHtml(html) {
  if (!hasDom) return html;
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true, mathMl: true } });
}
