"""PDF -> page-tagged chunks with overlap."""
from dataclasses import dataclass

from pypdf import PdfReader

CHUNK_CHARS = 800
OVERLAP_CHARS = 150


@dataclass
class Chunk:
    page: int
    text: str


def chunk_text(text: str, page: int, size: int = CHUNK_CHARS, overlap: int = OVERLAP_CHARS) -> list[Chunk]:
    text = " ".join(text.split())
    if not text:
        return []
    chunks, start = [], 0
    while start < len(text):
        end = min(len(text), start + size)
        chunks.append(Chunk(page=page, text=text[start:end]))
        if end == len(text):
            break
        start = end - overlap
    return chunks


def load_pdf(path: str) -> list[Chunk]:
    reader = PdfReader(path)
    chunks: list[Chunk] = []
    for number, page in enumerate(reader.pages, start=1):
        chunks.extend(chunk_text(page.extract_text() or "", number))
    if not chunks:
        raise ValueError("This PDF has no readable text (is it a scan?).")
    return chunks
