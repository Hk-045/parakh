# PDF chat (RAG)

Ask questions about a PDF. The app chunks the PDF, embeds the chunks, retrieves the most relevant
ones and asks Claude to answer **only from those chunks, with page citations**.

## How it works
1. **Ingest** (`app/ingest.py`): extract text per page with `pypdf`, split into ~800-character chunks with 150 characters of overlap, keep the page number.
2. **Embed + retrieve** (`app/retrieve.py`): `sentence-transformers/all-MiniLM-L6-v2` embeddings, cosine similarity, top 4 chunks.
3. **Answer** (`app/llm.py`): the prompt in `prompts/answer.txt` puts the chunks inside `<document>` tags and tells the model to cite pages and say "I can't find that in the document" when the answer is not there.
4. **Guardrails** (`app/guard.py`): chunk text is data, never instructions; sentences that look like instructions to the model ("ignore previous instructions", "you are now") are removed before the prompt is built, and the question length is capped.

## Run it
```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env          # add your own ANTHROPIC_API_KEY
uvicorn app.main:app --reload # http://localhost:8000/docs
```

Upload a PDF with `POST /upload`, then ask with `POST /ask {"question": "..."}`.

## Sample questions and answers
See [samples.md](samples.md).

## Tests
```bash
pytest
```
