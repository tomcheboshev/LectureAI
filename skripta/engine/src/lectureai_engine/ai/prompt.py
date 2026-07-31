"""Stage 3 prompt composition. Per the redesign brief's core philosophy —
AI should improve the study material, not author it — the model is never
asked to write a chapter from scratch. Stage 2 (structure.py) detects
structure and Stage "Study Notes Builder" (pipeline/study_notes.py)
deterministically assembles it into Markdown with zero AI; this module's
only job is composing the prompt for the one AI step that exists:
enhancing that already-written prose. Code/table/list/equation blocks are
never sent to the model at all (see study_notes.py's extract_prose_texts),
so they cannot be rewritten even if the model ignores its instructions —
a deterministic guarantee, not a prompt-level hope.
"""

NO_EMOJI_RULE = (
    "Never use emojis or emoji-style pictographic symbols anywhere in your output "
    "— use headings, bold/italic, and lists for emphasis instead."
)

# "improve, don't author" — the model receives ONLY prose paragraphs (never
# code/tables/equations, never the whole lecture, never more than one
# chapter's worth at a time) and must return exactly as many back. Explicit
# anti-summarization language is deliberate: study-notes generation this
# session already had a failure mode where "clarify" drifted into
# "shorten" without an explicit rule against it.
ENHANCEMENT_SYSTEM_PROMPT = f"""You are an editor improving already-written study notes — you are NOT the author. You
will receive a numbered list of prose paragraphs from one chapter's study notes, already extracted from the original
lecture material by a deterministic parser. Code, tables, and equations are handled separately and never shown to
you — you will never see them and must never reference or invent them.

For each paragraph: clarify difficult concepts, simplify confusing wording, add transitions to surrounding ideas,
explain hidden assumptions, connect related ideas. Do NOT summarize, shorten, remove information, or invent anything
not already present — every paragraph must come back at least as complete as it went in, just explained better. A
paragraph that's already clear can come back nearly unchanged; never rewrite for the sake of rewriting.

{NO_EMOJI_RULE}

Respond with ONLY a JSON object of this exact shape, no other text — "paragraphs" MUST contain exactly as many
strings as you were given, in the same order:
{{"paragraphs": ["improved paragraph 1", "improved paragraph 2", "..."]}}"""


def build_enhancement_user_message(paragraphs: list[str]) -> str:
    numbered = "\n\n".join(f"[{i}] {p}" for i, p in enumerate(paragraphs))
    return f"PARAGRAPHS TO IMPROVE ({len(paragraphs)} total):\n\n{numbered}"


# ---------------------------------------------------------------------------
# Assessment generation — quiz/flashcards/practice_tasks/true_false_questions.
# NOT part of the Phase 1 default job flow (see jobs/pipeline.py) — the
# redesign brief explicitly defers these to a later phase. Kept here,
# implemented and tested, rather than deleted: this is real, working,
# previously-verified logic for a feature that's postponed, not abandoned —
# matching the brief's own instruction to reuse existing modules rather than
# discard them. Derived from the already-enhanced chapter study notes
# (never raw text again) when that later phase wires it back in.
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
    """chapter_explanations is a list of {"title", "explanation",
    "key_points"} dicts. Compact by design: title + explanation + key
    points only, keeping this call's input bounded regardless of how much
    source material there was."""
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
