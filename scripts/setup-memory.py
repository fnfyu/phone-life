"""Provision a pinned MIT-licensed multilingual E5 model; never opens Phone Life DB/config.

Network is used ONLY by this explicit setup command. Runtime is strictly offline.
Official model card: https://huggingface.co/intfloat/multilingual-e5-small
Transformers loading: https://huggingface.co/docs/transformers/v4.46.3/en/model_doc/auto
Optional explicitly selected community mirror: https://hf-mirror.com (same pinned hashes).
No dependencies are installed here: prefer existing .venv-voice Python unchanged.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import time
import urllib.request

MODEL_ID = "intfloat/multilingual-e5-small"
REVISION = "614241f622f53c4eeff9890bdc4f31cfecc418b3"
DIMENSIONS = 384
# Pinned SHA-256 for every file. Large-file hashes match official HF LFS
# metadata; ordinary files were downloaded at this commit and verified against
# official Git blob identifiers before pinning these stronger SHA-256 values.
FILES = {
    "config.json": (655, "sha256", "69137736cab8b8903a07fe8afaafdda25aac55415a12a55d1bffa9f581abf959"),
    "model.safetensors": (470641600, "sha256", "1a55775f53449dac10a2bcbc312469fac40b96d53198c407081a831f81c98477"),
    "tokenizer.json": (17082730, "sha256", "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39"),
    "tokenizer_config.json": (443, "sha256", "a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b"),
    "special_tokens_map.json": (167, "sha256", "d05497f1da52c5e09554c0cd874037a083e1dc1b9cfd48034d1c717f1afc07a7"),
    "README.md": (497538, "sha256", "0038de97aee16258cecbad7ffda4b4febd6953e747a00e0ddbc8e6ed241e9c1c"),
}
DEFAULT_MODEL = Path(os.environ.get("PHONE_LIFE_HOME", Path.home() / ".phone-life")) / "memory-models" / ("multilingual-e5-small-" + REVISION)


def verify_file(path: Path, spec: tuple) -> dict:
    size, algorithm, expected = spec
    if path.stat().st_size != size:
        raise ValueError("model file size mismatch")
    sha256 = hashlib.sha256()
    upstream = hashlib.sha1(("blob %d\0" % size).encode()) if algorithm == "git-sha1" else hashlib.sha256()
    with path.open("rb") as source:
        while chunk := source.read(1024 * 1024):
            sha256.update(chunk)
            upstream.update(chunk)
    if upstream.hexdigest() != expected:
        raise ValueError("pinned model file hash mismatch")
    return {"sha256": sha256.hexdigest(), "size": size}


def provision(directory: Path, source: str = "https://huggingface.co") -> dict:
    if source not in ("https://huggingface.co", "https://hf-mirror.com"):
        raise ValueError("unsupported model source")
    # Check the original leaf before resolve(), which otherwise hides symlinks.
    if directory.is_symlink():
        raise ValueError("model directory must not be a symbolic link")
    directory = directory.resolve()
    directory.mkdir(parents=True, exist_ok=True)
    verified = {}
    for name, spec in FILES.items():
        target = directory / name
        partial = directory / (name + ".part")
        if target.is_symlink() or partial.is_symlink():
            raise ValueError("model files must not be symbolic links")
        try:
            verified[name] = verify_file(target, spec)
            print("verified " + name, flush=True)
            continue
        except (OSError, ValueError):
            pass
        # An invalid/partial model cannot retain a ready marker from an older run.
        marker = directory / "memory-model.json"
        if marker.exists():
            marker.unlink()
        url = f"{source}/{MODEL_ID}/resolve/{REVISION}/{name}"
        for attempt in range(3):
            try:
                request = urllib.request.Request(url, headers={"User-Agent": "PhoneLife-Memory-Setup/1.0"})
                with urllib.request.urlopen(request, timeout=90) as response, partial.open("wb") as output:
                    received = 0
                    while chunk := response.read(1024 * 1024):
                        received += len(chunk)
                        if received > spec[0]:
                            raise ValueError("model download exceeded pinned size")
                        output.write(chunk)
                verified[name] = verify_file(partial, spec)
                os.replace(partial, target)
                print("downloaded and verified " + name, flush=True)
                break
            except Exception as exc:
                print(f"download attempt {attempt + 1} failed for {name}: {type(exc).__name__}", file=sys.stderr, flush=True)
                if attempt == 2:
                    raise RuntimeError("pinned model provisioning failed; no ready manifest published") from None
    manifest = {
        "schemaVersion": 1, "ready": True, "modelId": MODEL_ID,
        "revision": REVISION, "dimensions": DIMENSIONS,
        "modelKey": f"{MODEL_ID}@{REVISION}:mean-l2-e5-v1",
        "license": "MIT", "modelCard": f"https://huggingface.co/{MODEL_ID}/blob/{REVISION}/README.md",
        "source": source, "format": "safetensors", "pooling": "attention-mask-mean",
        "normalization": "l2", "prefixes": {"query": "query: ", "passage": "passage: "},
        "maxTokens": 512, "localOnly": True,
        "inference": {"device": "cpu", "dtype": "float32", "attention": "eager", "intraOpThreads": 1},
        "files": verified,
    }
    marker = directory / "memory-model.json"
    temporary = directory / "memory-model.json.part"
    if marker.is_symlink() or temporary.is_symlink():
        raise ValueError("manifest must not be a symbolic link")
    encoded = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    # Idempotent ready installations do not need network access or metadata rewrites.
    if not marker.exists() or marker.read_text(encoding="utf-8") != encoded:
        temporary.write_text(encoded, encoding="utf-8")
        os.replace(temporary, marker)
    return manifest


def smoke(directory: Path) -> dict:
    """Synthetic only. Report numeric scores/timing; never log input texts."""
    worker_path = Path(__file__).resolve().parents[1] / "controller" / "memory_embeddings.py"
    spec = importlib.util.spec_from_file_location("phone_memory_embeddings", worker_path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    started = time.perf_counter()
    engine = module.LocalEmbeddingEngine(directory)
    load_ms = (time.perf_counter() - started) * 1000
    passages = [
        "我玩过《刺客信条：枭雄》，探索维多利亚时代伦敦的工厂、蒸汽火车和工人生活。",
        "晚饭吃了西红柿炒鸡蛋和米饭，还买了新鲜苹果。",
    ]
    started = time.perf_counter()
    vectors = engine.embed(passages, "passage")
    first_batch_ms = (time.perf_counter() - started) * 1000
    queries = ["英国工业革命时期城市社会与机械化发展的历史", "British Industrial Revolution: steam-powered factories and urban workers"]
    started = time.perf_counter()
    queries_vectors = engine.embed(queries, "query")
    query_ms = (time.perf_counter() - started) * 1000
    scores = [[sum(a * b for a, b in zip(query, passage)) for passage in vectors] for query in queries_vectors]
    # E5 scores have a high baseline and are not calibrated probabilities.
    if not all(row[0] > row[1] + 0.02 for row in scores):
        raise RuntimeError("synthetic multilingual semantic ranking failed")
    result = {"modelKey": engine.model_key, "dimensions": engine.dimensions, "loadMs": round(load_ms, 2),
              "passageBatchMs": round(first_batch_ms, 2), "queryBatchMs": round(query_ms, 2),
              "scores": scores, "semanticRankingPassed": True}
    print(json.dumps(result), flush=True)
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-path", type=Path, default=DEFAULT_MODEL)
    parser.add_argument("--source", choices=["https://huggingface.co", "https://hf-mirror.com"], default="https://huggingface.co")
    parser.add_argument("--smoke", action="store_true", help="run synthetic offline Chinese/English ranking after setup")
    args = parser.parse_args()
    provision(args.model_path, args.source)
    print(json.dumps({"pythonPath": str(Path(sys.executable).resolve()), "modelPath": str(args.model_path.resolve()),
                      "modelKey": f"{MODEL_ID}@{REVISION}:mean-l2-e5-v1", "dimensions": DIMENSIONS}))
    if args.smoke:
        smoke(args.model_path.resolve())
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"Memory setup unavailable: {type(exc).__name__}", file=sys.stderr)
        raise SystemExit(1)
