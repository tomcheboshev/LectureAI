"""Per-user upload dedup key — Python port of
server/src/services/structuredLecture.js's hashCleanedText. SHA-256 of the
CLEANED text (not raw file bytes) — two uploads that extract to identical
cleaned text dedup even if the source files differ byte-for-byte (e.g. a
re-saved PDF).
"""

import hashlib


def hash_cleaned_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
