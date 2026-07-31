"""Stage 3 prompt composition — the compact, structure-aware system prompt
that replaces server/src/prompt/'s TEACHING_SYSTEM_PROMPT for one chapter at
a time. Unlike the Node prompt (which asks the model to infer chapter
boundaries and content classification from raw text, inside the same call
that writes the content — Phase 1 of the earlier Node redesign confirmed
this reasoning burden is real and invisible, baked into a ~33K-character
prompt), this prompt receives an ALREADY-SEGMENTED chapter — headings,
code, tables, lists, and equations already detected by Stage 2. The
model's only job is to explain what it's given, not find its structure.
This is the single biggest lever in the whole redesign: zero prompt tokens
spent asking the model to do work Stage 2 already did for free.
"""

from ..pipeline.structure import Block, Chapter

NO_EMOJI_RULE = (
    "Never use emojis or emoji-style pictographic symbols anywhere in your output "
    "— use headings, bold/italic, and lists for emphasis instead."
)

CHAPTER_EXPLANATION_SYSTEM_PROMPT = f"""You are an expert instructional designer writing one chapter of a study guide.
You will be given a chapter's content, already split into typed blocks (heading/prose/code/table/list/equation) by a
deterministic parser — do not re-derive structure, only explain what's given.

Rewrite the content in your own words, clearer than the source, preserving every fact that matters. Explain WHY each
concept matters, not just WHAT it is. Preserve all code exactly as given, all tables and equations exactly as given —
never rewrite or "clean up" a code/table/equation block's own text.

{NO_EMOJI_RULE}

Respond with ONLY a JSON object of this exact shape, no other text:
{{"title": "string", "explanation": "markdown string, 150-400 words", "key_points": ["string", "string", "string"], "examples": ["string", ...]}}"""


def render_block(block: Block) -> str:
    if block.type == "heading":
        return f"{'#' * (block.level or 2)} {block.text}"
    if block.type == "code":
        lang = block.language or ""
        return f"```{lang}\n{block.text}\n```"
    return block.text


def build_chapter_user_message(chapter: Chapter) -> str:
    parts = [f"CHAPTER: {chapter.title}"]
    for section in chapter.sections:
        if section.title:
            parts.append(f"## {section.title}")
        for block in section.blocks:
            parts.append(render_block(block))
    return "\n\n".join(parts)
