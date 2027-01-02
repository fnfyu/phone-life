"""Offline CPU semantic embeddings. No model/dependency imports or network at import time.

JSONL is a data-only protocol: paths arrive solely as trusted parent argv, never in
requests. Requests cannot select a model, file, tool, executable, device or code.
Model recipe follows the official multilingual-e5-small model card (MIT): masked
mean pooling, L2 normalization, English query:/passage: prefixes even for Chinese.
"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sys
import time

MAX_TEXTS = 128
MAX_TEXT_CHARS = 16000
MAX_TOTAL_CHARS = 262144
MAX_LINE_BYTES = 2 * 1024 * 1024
BATCH_SIZE = 16
MODEL_ID = "intfloat/multilingual-e5-small"
REQUIRED_FILES = {"config.json", "model.safetensors", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "README.md"}


def read_manifest(model_path: Path, verify_hashes: bool = True) -> dict:
    if not model_path.is_absolute() or not model_path.is_dir():
        raise ValueError("absolute local model directory required")
    manifest_path = model_path / "memory-model.json"
    if manifest_path.stat().st_size > 65536 or manifest_path.is_symlink():
        raise ValueError("invalid local model manifest")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if (not isinstance(manifest, dict) or manifest.get("schemaVersion") != 1
            or manifest.get("ready") is not True or manifest.get("localOnly") is not True
            or manifest.get("modelId") != MODEL_ID
            or not re.fullmatch(r"[0-9a-f]{40}", str(manifest.get("revision", "")))
            or manifest.get("dimensions") != 384 or manifest.get("format") != "safetensors"
            or manifest.get("pooling") != "attention-mask-mean" or manifest.get("normalization") != "l2"
            or manifest.get("prefixes") != {"query": "query: ", "passage": "passage: "}
            or manifest.get("maxTokens") != 512):
        raise ValueError("unsupported local model manifest")
    expected_key = f"{MODEL_ID}@{manifest['revision']}:mean-l2-e5-v1"
    if manifest.get("modelKey") != expected_key:
        raise ValueError("model identity mismatch")
    files = manifest.get("files")
    if not isinstance(files, dict) or set(files) != REQUIRED_FILES:
        raise ValueError("incomplete model file manifest")
    for name, entry in files.items():
        if (not isinstance(entry, dict) or not re.fullmatch(r"[0-9a-f]{64}", str(entry.get("sha256", "")))
                or type(entry.get("size")) is not int or entry["size"] <= 0):
            raise ValueError("invalid model file manifest")
        path = model_path / name
        if path.is_symlink() or not path.is_file() or path.stat().st_size != entry["size"]:
            raise ValueError("model file missing or size mismatch")
        if verify_hashes:
            digest = hashlib.sha256()
            with path.open("rb") as stream:
                while chunk := stream.read(1024 * 1024):
                    digest.update(chunk)
            if digest.hexdigest() != entry["sha256"]:
                raise ValueError("model file integrity mismatch")
    return manifest


def validate_texts(texts: object, kind: object) -> list[str]:
    if kind not in ("query", "passage"):
        raise ValueError("invalid embedding kind")
    if not isinstance(texts, list) or len(texts) > MAX_TEXTS:
        raise ValueError("invalid embedding batch")
    if any(not isinstance(text, str) or len(text) > MAX_TEXT_CHARS for text in texts):
        raise ValueError("invalid embedding text size or type")
    if sum(len(text) for text in texts) > MAX_TOTAL_CHARS:
        raise ValueError("embedding batch exceeds character limit")
    return texts


class LocalEmbeddingEngine:
    def __init__(self, model_path: Path):
        model_path = Path(model_path)
        self.manifest = read_manifest(model_path)
        self.model_key = self.manifest["modelKey"]
        self.dimensions = self.manifest["dimensions"]
        # Set before importing HF libraries; no runtime HTTP, telemetry, or GPU work.
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["TRANSFORMERS_OFFLINE"] = "1"
        os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
        os.environ["TOKENIZERS_PARALLELISM"] = "false"
        os.environ["DO_NOT_TRACK"] = "1"
        with contextlib.redirect_stdout(sys.stderr):
            import torch
            from transformers import AutoModel, AutoTokenizer
            # Opt-in CUDA FP32 speeds up batch=16/32 passage indexing by ~30x with cosine=1.000000
            # vs CPU; default stays single-thread CPU eager to preserve Windows Torch determinism.
            use_cuda = (
                os.environ.get("PHONE_LIFE_EMBED_CUDA") == "1"
                and hasattr(torch, "cuda")
                and callable(getattr(torch.cuda, "is_available", None))
                and bool(torch.cuda.is_available())
            )
            if not use_cuda:
                torch.set_num_threads(1)
            self.torch = torch
            self.device = "cuda" if use_cuda else "cpu"
            self.tokenizer = AutoTokenizer.from_pretrained(str(model_path), local_files_only=True,
                                                           trust_remote_code=False, use_fast=True)
            # Explicit eager attention avoids nonfinite SDPA CPU outputs observed
            # with the existing torch 2.4.0 Windows build; no dependency mutation.
            self.model = AutoModel.from_pretrained(str(model_path), local_files_only=True,
                                                   trust_remote_code=False, use_safetensors=True,
                                                   attn_implementation="eager")
            try:
                self.model = self.model.to(device=self.device, dtype=torch.float32).eval()
            except Exception:
                if self.device != "cpu":
                    self.device = "cpu"
                    torch.set_num_threads(1)
                    self.model = self.model.to(device="cpu", dtype=torch.float32).eval()
                else:
                    raise
        if self.model.config.hidden_size != self.dimensions:
            raise ValueError("model dimension mismatch")

    def embed(self, texts: list[str], kind: str = "passage") -> list[list[float]]:
        validate_texts(texts, kind)
        result = []
        torch = self.torch
        device = getattr(self, "device", "cpu")
        with torch.inference_mode():
            for offset in range(0, len(texts), BATCH_SIZE):
                prefixed = [kind + ": " + text for text in texts[offset:offset + BATCH_SIZE]]
                batch = self.tokenizer(prefixed, max_length=512, padding=True, truncation=True, return_tensors="pt")
                if device != "cpu" and hasattr(batch, "to"):
                    batch = batch.to(device)
                hidden = self.model(**batch).last_hidden_state
                mask = batch["attention_mask"].unsqueeze(-1).bool()
                pooled = hidden.masked_fill(~mask, 0.0).sum(dim=1) / mask.sum(dim=1).clamp(min=1)
                norms = torch.linalg.vector_norm(pooled, dim=1, keepdim=True)
                if not torch.isfinite(pooled).all().item() or (norms <= 0).any().item():
                    raise ValueError("nonfinite or zero model vector")
                vectors = (pooled / norms).cpu().tolist()
                if any(len(row) != self.dimensions or not all(math.isfinite(x) for x in row) for row in vectors):
                    raise ValueError("invalid model output")
                result.extend(vectors)
        if len(result) != len(texts):
            raise ValueError("model row count mismatch")
        return result


def emit(frame: dict, output) -> None:
    output.write(json.dumps(frame, ensure_ascii=True, allow_nan=False, separators=(",", ":")) + "\n")
    output.flush()


def serve(engine, source, output) -> None:
    emit({"type": "ready", "protocol": 1, "modelKey": engine.model_key, "dimensions": engine.dimensions}, output)
    while True:
        line = source.readline(MAX_LINE_BYTES + 1)
        if not line:
            return
        if len(line.encode("utf-8")) > MAX_LINE_BYTES or not line.endswith("\n"):
            emit({"type": "fatal", "error": "invalid_request_frame"}, output)
            return
        request_id = None
        try:
            frame = json.loads(line)
            if not isinstance(frame, dict):
                raise ValueError("invalid request")
            candidate_id = frame.get("id")
            if type(candidate_id) is not int or candidate_id < 1:
                raise ValueError("invalid request")
            request_id = candidate_id  # Never echo unvalidated/string IDs in errors.
            if frame.get("type") != "embed" or set(frame) != {"id", "type", "texts", "kind"}:
                raise ValueError("invalid request")
            texts = validate_texts(frame["texts"], frame["kind"])
            started = time.perf_counter()
            vectors = engine.embed(texts, frame["kind"])
            emit({"type": "result", "id": request_id, "modelKey": engine.model_key,
                  "dimensions": engine.dimensions, "vectors": vectors,
                  "elapsedMs": round((time.perf_counter() - started) * 1000, 3)}, output)
        except Exception:
            # Never include exceptions, tracebacks, token strings, paths or memory contents.
            emit({"type": "error", "id": request_id, "error": "embedding_request_failed"}, output)


def main() -> int:
    parser = argparse.ArgumentParser(description="Local-only CPU embedding JSONL worker")
    parser.add_argument("--model-path", required=True, type=Path)
    args = parser.parse_args()
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="strict")
    try:
        engine = LocalEmbeddingEngine(args.model_path)
        serve(engine, sys.stdin, sys.stdout)
        return 0
    except Exception:
        emit({"type": "fatal", "error": "local_embedding_unavailable"}, sys.stdout)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
