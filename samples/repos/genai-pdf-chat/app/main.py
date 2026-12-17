import os
import shutil
import tempfile

from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, UploadFile
from pydantic import BaseModel

load_dotenv()

from .guard import check_question  # noqa: E402
from .ingest import load_pdf  # noqa: E402
from .llm import answer  # noqa: E402
from .retrieve import Index  # noqa: E402

app = FastAPI(title="PDF chat")
state: dict[str, Index] = {}
MAX_QUESTION_CHARS = int(os.getenv("MAX_QUESTION_CHARS", "500"))


class Ask(BaseModel):
    question: str


@app.post("/upload")
async def upload(file: UploadFile = File(...)):
    if file.content_type != "application/pdf":
        raise HTTPException(400, "Upload a PDF file.")
    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp:
        shutil.copyfileobj(file.file, tmp)
    try:
        chunks = load_pdf(tmp.name)
    except ValueError as e:
        raise HTTPException(400, str(e))
    finally:
        os.unlink(tmp.name)
    state["index"] = Index(chunks)
    return {"chunks": len(chunks)}


@app.post("/ask")
def ask(body: Ask):
    if "index" not in state:
        raise HTTPException(400, "Upload a PDF first.")
    try:
        question = check_question(body.question, MAX_QUESTION_CHARS)
    except ValueError as e:
        raise HTTPException(400, str(e))
    chunks = state["index"].search(question)
    try:
        return {"answer": answer(question, chunks), "pages": sorted({c.page for c in chunks})}
    except Exception:
        raise HTTPException(502, "The model is not reachable right now. Try again in a minute.")
