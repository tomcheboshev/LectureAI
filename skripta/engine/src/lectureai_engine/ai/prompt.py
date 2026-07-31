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


# ---------------------------------------------------------------------------
# Assessment generation — quiz/flashcards/practice_tasks/true_false_questions.
# Derived from the already-generated chapter EXPLANATIONS (Stage 3's own
# prior output), never raw text again — matching the proven Node pattern
# (fullGeneration.js's generateAssessmentForPackage / buildDistilledSummaryText)
# of deferring assessment until the teaching half already exists, then
# deriving it from that compact distillation instead of a second pass over
# the full source material.
# ---------------------------------------------------------------------------

ASSESSMENT_SYSTEM_PROMPT = f"""You are writing the assessment half of a study guide, given already-written chapter
explanations (a distilled summary of a full course) — treat this as your authoritative source material.

Generate quiz questions, flashcards, practice tasks, and true/false questions that test real understanding.
Every quiz distractor must stem from a specific, real misconception a student would actually have — never an
obviously-wrong filler option. Every practice task needs a full step-by-step solution. `answer` for a
true/false item must be a literal JSON boolean, never a string.

{NO_EMOJI_RULE}

Respond with ONLY a JSON object of this exact shape, no other text:
{{
  "quiz": [{{"question": "string", "options": ["string", "string", "string", "string"], "correctAnswer": "string (must exactly match one option)", "explanation": "string"}}],
  "flashcards": [{{"front": "string", "back": "string"}}],
  "practice_tasks": [{{"task": "string", "solution": "string", "expected_answer": "string", "key_terms": ["string"]}}],
  "true_false_questions": [{{"statement": "string", "answer": true, "explanation": "string"}}]
}}"""


def build_distilled_summary(chapter_explanations: list[dict]) -> str:
    """chapter_explanations is a list of successful explain_chapter()
    results — {"title", "explanation", "key_points", ...}. Compact by
    design: title + explanation + key points only, not the full chapter
    content again — keeping this call's input bounded regardless of how
    much source material there was, the entire point of deferring
    assessment until this distillation exists."""
    parts = []
    for exp in chapter_explanations:
        key_points = "\n".join(f"- {p}" for p in exp.get("key_points", []))
        section = f"### {exp['title']}\n{exp['explanation']}"
        if key_points:
            section += f"\n{key_points}"
        parts.append(section)
    return "\n\n".join(parts)


def build_assessment_user_message(chapter_explanations: list[dict], counts: dict) -> str:
    distilled = build_distilled_summary(chapter_explanations)
    count_line = (
        f"Target counts: quiz={counts.get('quiz', 5)}, flashcards={counts.get('flashcards', 5)}, "
        f"practice_tasks={counts.get('practice', 5)}, true_false_questions={counts.get('trueFalse', 5)}."
    )
    return f"{count_line}\n\nDISTILLED COURSE SUMMARY:\n\n{distilled}"
