"""Prompt-injection guard for text that comes from the PDF."""
import re

SUSPICIOUS = re.compile(
    r"(ignore (all |the )?(previous|above) instructions|you are now|system prompt|disregard the rules)",
    re.IGNORECASE,
)


def clean_chunk(text: str) -> str:
    """Drop sentences that try to instruct the model. The chunk stays data either way."""
    parts = re.split(r"(?<=[.!?])\s+", text)
    return " ".join(p for p in parts if not SUSPICIOUS.search(p))


def check_question(question: str, max_chars: int) -> str:
    question = question.strip()
    if not question:
        raise ValueError("Ask a question.")
    if len(question) > max_chars:
        raise ValueError(f"Keep the question under {max_chars} characters.")
    return question
