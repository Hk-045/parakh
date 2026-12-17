"""Embeddings + cosine top-k search, kept in memory."""
import numpy as np
from sentence_transformers import SentenceTransformer

from .ingest import Chunk

_model = SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2")


class Index:
    def __init__(self, chunks: list[Chunk]):
        self.chunks = chunks
        self.vectors = _model.encode([c.text for c in chunks], normalize_embeddings=True)

    def search(self, question: str, k: int = 4) -> list[Chunk]:
        q = _model.encode([question], normalize_embeddings=True)[0]
        scores = self.vectors @ q
        best = np.argsort(-scores)[:k]
        return [self.chunks[i] for i in best if scores[i] > 0.2]
