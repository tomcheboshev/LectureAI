from lectureai_engine.pipeline.dedup import hash_cleaned_text


def test_produces_a_sha256_hex_digest():
    digest = hash_cleaned_text("Some cleaned lecture text.")
    assert len(digest) == 64
    assert all(c in "0123456789abcdef" for c in digest)


def test_is_deterministic_for_identical_input():
    assert hash_cleaned_text("identical text") == hash_cleaned_text("identical text")


def test_differs_for_different_input():
    assert hash_cleaned_text("text A") != hash_cleaned_text("text B")


def test_matches_the_known_sha256_of_a_fixed_string():
    # Cross-checked against Node's crypto.createHash("sha256") on the same
    # input string, to confirm the two implementations produce identical
    # hashes for identical cleaned text (required for cross-service dedup
    # consistency if the Node api and Python engine ever both compute it).
    assert hash_cleaned_text("hello world") == "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9"
