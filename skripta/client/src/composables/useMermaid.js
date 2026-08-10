// mermaid is a large dependency (its diagram-type renderers alone add
// hundreds of KB) — loaded lazily so a study package with zero diagrams
// never pays for it, instead of bundling it directly into every visit to
// StudyPackagePage.

// Mermaid's flowchart grammar reserves `|` for edge-label syntax
// (A -->|Yes| B) — an unquoted `|` (or other special character) inside a
// node's square-bracket label breaks its parser. AI-generated diagrams
// occasionally produce labels like `Tape[Tape Cells: ... | 0 | 1 | ...]`
// that trip this. Quoting an already-safe label is a no-op for Mermaid's
// parser, so this runs unconditionally on every unquoted square-bracket
// node label (`Id[label]`, no space between id and bracket — this is
// deliberately narrow: it does NOT touch `subgraph Id [Title]` syntax,
// which has a space before the bracket and is a different construct) —
// closing off the whole class of "special character in a node label"
// failures, not just the pipe-character instance that was reported.
const UNQUOTED_NODE_LABEL_RE = /(\w+)\[([^[\]]+)\]/g;

export function quoteUnsafeNodeLabels(code) {
  return code.replace(UNQUOTED_NODE_LABEL_RE, (full, id, label) => {
    if (label.startsWith('"') && label.endsWith('"')) return full; // already quoted, leave as-is
    // Compound shapes — [(cylinder)], [/parallelogram/], [\trapezoid\], [/trap\], [\trap/] —
    // carry their shape sigil INSIDE the brackets. Quoting them would silently downgrade the
    // shape to a plain rectangle, and a trailing backslash would break the closing quote
    // outright. Leave any label starting or ending with (, /, or \ untouched.
    if (/^[(/\\]/.test(label) || /[)/\\]$/.test(label)) return full;
    // Mermaid's escape for a literal double-quote inside a quoted label is the HTML entity
    // #quot;, not a backslash escape (a backslash escape is not valid Mermaid label syntax).
    return `${id}["${label.replace(/"/g, "#quot;")}"]`;
  });
}

let mermaidPromise = null;
function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((m) => m.default);
  }
  return mermaidPromise;
}

let renderSeq = 0;

// Renders one Mermaid diagram to an SVG string. Each call gets a unique id
// (mermaid's own render() requires one and reuses stale DOM state otherwise).
//
// isDark selects Mermaid's own "dark" vs "neutral" theme to match the
// app's current light/dark mode — mermaid.initialize() is safe to call
// repeatedly to reconfigure global settings, and doing it here (right
// before every render, not once at module load) is what lets a diagram
// that was rendered in light mode come out correctly themed if the user
// later toggles dark mode and the caller re-renders (see
// MermaidDiagram.vue's watcher). Previously this was set ONCE to a fixed
// "neutral" (light) theme at first import and never revisited — every
// Mermaid diagram in the app was light-themed regardless of the
// surrounding page's dark/light state.
//
// suppressErrorRendering: without it, mermaid.render() does NOT reject on
// invalid diagram syntax — it resolves successfully with an SVG containing
// its own built-in "Syntax error in text" error graphic (the bomb icon),
// which the caller's try/catch never sees because nothing actually threw.
// That error graphic then gets rendered as if it were a real diagram
// instead of falling through to this app's own clean fallback (the raw
// code in a styled box). This flag makes render() throw for real on
// invalid syntax, which is what the catch block is written to expect.
export async function renderMermaidToSvg(code, isDark) {
  const mermaid = await loadMermaid();
  mermaid.initialize({
    startOnLoad: false,
    theme: isDark ? "dark" : "neutral",
    securityLevel: "strict",
    suppressErrorRendering: true,
  });
  const id = `mermaid-${Date.now()}-${renderSeq++}`;
  const { svg } = await mermaid.render(id, quoteUnsafeNodeLabels(code.trim()));
  return svg;
}

// Splits raw text into alternating plain-text and ```mermaid fenced-code
// segments, so a caller can render each with the appropriate renderer. The
// backend prompt asks for Mermaid diagrams embedded inside otherwise-plain
// description strings (diagrams_or_tables_explained, practice task
// solutions) — before this, those fences were only ever shown as raw text.
export function splitMermaidSegments(text) {
  const segments = [];
  const pattern = /```mermaid\n?([\s\S]*?)```/g;
  let lastIndex = 0;
  for (const match of String(text || "").matchAll(pattern)) {
    if (match.index > lastIndex) segments.push({ type: "text", content: text.slice(lastIndex, match.index) });
    segments.push({ type: "mermaid", content: match[1].trim() });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) segments.push({ type: "text", content: text.slice(lastIndex) });
  return segments;
}
