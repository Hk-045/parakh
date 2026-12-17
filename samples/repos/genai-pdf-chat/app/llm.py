"""Grounded answer from Claude, with retries on transient API errors."""
import os
import time
from pathlib import Path

import anthropic

from .guard import clean_chunk
from .ingest import Chunk

PROMPT = (Path(__file__).parent.parent / "prompts" / "answer.txt").read_text()
MODEL = os.getenv("ANTHROPIC_MODEL", "claude-opus-5-5")
client = anthropic.Anthropic()  # reads ANTHROPIC_API_KEY from the environment
NOT_FOUND = "I can't find that in the document, so I won't guess."


def build_context(chunks: list[Chunk]) -> str:
    return "\n\n".join(f'<document page="{c.page}">\n{clean_chunk(c.text)}\n</document>' for c in chunks)


def answer(question: str, chunks: list[Chunk], retries: int = 3) -> str:
    if not chunks:
        return NOT_FOUND
    for attempt in range(retries):
        try:
            message = client.messages.create(
                model=MODEL,
                max_tokens=600,
                system=PROMPT,
                messages=[{"role": "user", "content": f"{build_context(chunks)}\n\nQuestion: {question}"}],
            )
            if message.stop_reason == "refusal":
                return "The model declined to answer this question."
            return "".join(block.text for block in message.content if block.type == "text").strip() or NOT_FOUND
        except (anthropic.RateLimitError, anthropic.APIConnectionError, anthropic.InternalServerError):
            if attempt == retries - 1:
                raise
            time.sleep(2 ** attempt)
    return NOT_FOUND
