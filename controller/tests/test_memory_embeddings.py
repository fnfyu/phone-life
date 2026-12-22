"""Pure offline fixtures, plus explicitly gated synthetic actual-model smoke.
Run: <python> -B -m unittest discover -s controller/tests -p test_memory_embeddings.py
No SQLite, phone, runtime config, filesystem fixtures or downloads are used.
"""
from __future__ import annotations

import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

WORKER = Path(__file__).resolve().parents[1] / "memory_embeddings.py"
spec = importlib.util.spec_from_file_location("memory_embeddings", WORKER)
embeddings = importlib.util.module_from_spec(spec)
spec.loader.exec_module(embeddings)
SETUP = Path(__file__).resolve().parents[2] / "scripts" / "setup-memory.py"
setup_spec = importlib.util.spec_from_file_location("setup_memory", SETUP)
setup = importlib.util.module_from_spec(setup_spec)
setup_spec.loader.exec_module(setup)
REVISION = "614241f622f53c4eeff9890bdc4f31cfecc418b3"
MODEL_KEY = f"intfloat/multilingual-e5-small@{REVISION}:mean-l2-e5-v1"


def manifest_fixture():
    contents = {name: ("synthetic fixture " + name).encode() for name in embeddings.REQUIRED_FILES}
    manifest = {"schemaVersion": 1, "ready": True, "modelId": embeddings.MODEL_ID,
                "revision": REVISION, "dimensions": 384, "modelKey": MODEL_KEY,
                "localOnly": True, "format": "safetensors", "pooling": "attention-mask-mean",
                "normalization": "l2", "maxTokens": 512,
                "prefixes": {"query": "query: ", "passage": "passage: "},
                "files": {name: {"size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
                          for name, data in contents.items()}}
    return manifest, contents


class FakeEngine:
    model_key = MODEL_KEY
    dimensions = 384

    def __init__(self):
        self.calls = []

    def embed(self, texts, kind):
        self.calls.append((texts, kind))
        return [[1.0] + [0.0] * 383 for _ in texts]


class MemoryEmbeddingTests(unittest.TestCase):
    def test_import_has_no_model_stack_imports_or_network(self):
        code = ("import runpy,sys; runpy.run_path(sys.argv[1],run_name='offline_import'); "
                "assert not any(n in sys.modules for n in ['torch','transformers','huggingface_hub'])")
        subprocess.run([sys.executable, "-I", "-B", "-c", code, str(WORKER)], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def read_fixture(self, manifest, contents):
        model_path = Path.cwd() / "synthetic-memory-fixture"
        def stat(path):
            return SimpleNamespace(st_size=1000 if path.name == "memory-model.json" else len(contents[path.name]))
        with patch.object(Path, "is_dir", return_value=True), patch.object(Path, "is_file", return_value=True), \
                patch.object(Path, "is_symlink", return_value=False), patch.object(Path, "stat", stat), \
                patch.object(Path, "read_text", return_value=json.dumps(manifest)), \
                patch.object(Path, "open", lambda path, mode: io.BytesIO(contents[path.name])):
            return embeddings.read_manifest(model_path)

    def test_manifest_requires_pinned_identity_and_hashes(self):
        manifest, contents = manifest_fixture()
        self.assertEqual(self.read_fixture(manifest, contents)["modelKey"], MODEL_KEY)
        for field, value in [("revision", "main"), ("modelKey", "local/path"), ("dimensions", 12),
                             ("ready", False), ("format", "pickle"), ("localOnly", False),
                             ("prefixes", {"query": "", "passage": ""}), ("maxTokens", 999999)]:
            changed = dict(manifest, **{field: value})
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.read_fixture(changed, contents)
        corrupted = dict(contents, **{"model.safetensors": b"x" * len(contents["model.safetensors"])})
        with self.assertRaisesRegex(ValueError, "integrity"):
            self.read_fixture(manifest, corrupted)
        manifest["files"]["../secret"] = manifest["files"].pop("README.md")
        with self.assertRaises(ValueError):
            self.read_fixture(manifest, contents)

    def test_batch_validation_is_bounded_and_data_only(self):
        self.assertEqual(embeddings.validate_texts(["你好", "hello"], "query"), ["你好", "hello"])
        self.assertEqual(embeddings.validate_texts([], "passage"), [])
        for texts, kind in [(["x"] * 129, "query"), (["x" * 16001], "query"),
                            (["x" * 3000] * 128, "passage"), ([None], "query"),
                            ("hello", "query"), (["x"], "exec")]:
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                embeddings.validate_texts(texts, kind)

    def test_jsonl_long_lived_worker_preserves_kinds_and_rows(self):
        engine = FakeEngine()
        requests = [{"type": "embed", "id": i, "texts": texts, "kind": kind}
                    for i, texts, kind in [(1, ["synthetic query"], "query"),
                                          (2, ["synthetic passage", "other"], "passage")]]
        output = io.StringIO()
        embeddings.serve(engine, io.StringIO("".join(json.dumps(item) + "\n" for item in requests)), output)
        frames = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(frames[0], {"type": "ready", "protocol": 1, "modelKey": MODEL_KEY, "dimensions": 384})
        self.assertEqual([len(frame["vectors"]) for frame in frames[1:]], [1, 2])
        self.assertEqual([call[1] for call in engine.calls], ["query", "passage"])
        self.assertNotIn("synthetic query", output.getvalue())

    def test_bad_requests_never_execute_or_echo_raw_content(self):
        frames = ["private secret", [], {"type": "exec", "id": 1, "texts": ["private secret"], "kind": "query"},
                  {"type": "embed", "id": True, "texts": ["private secret"], "kind": "query"},
                  {"type": "embed", "id": "private secret", "texts": [], "kind": "query"},
                  {"type": "embed", "id": {"private secret": 1}, "texts": [], "kind": "query"},
                  {"type": "embed", "id": 2, "texts": ["private secret"], "kind": "query", "modelPath": "private secret"}]
        engine, output = FakeEngine(), io.StringIO()
        embeddings.serve(engine, io.StringIO("".join(json.dumps(frame) + "\n" for frame in frames)), output)
        responses = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertTrue(all(frame["type"] == "error" for frame in responses[1:]))
        self.assertEqual(engine.calls, [])
        self.assertNotIn("private secret", output.getvalue())

    def test_inference_exception_is_sanitized(self):
        engine, output = FakeEngine(), io.StringIO()
        request = {"type": "embed", "id": 1, "texts": ["private secret"], "kind": "passage"}
        with patch.object(engine, "embed", side_effect=RuntimeError("private secret")):
            embeddings.serve(engine, io.StringIO(json.dumps(request) + "\n"), output)
        self.assertNotIn("private secret", output.getvalue())
        self.assertEqual(json.loads(output.getvalue().splitlines()[1])["error"], "embedding_request_failed")

    def test_truncated_or_oversize_frame_is_fatal(self):
        for line in ['{"private secret":1}', "x" * (embeddings.MAX_LINE_BYTES + 1) + "\n"]:
            output = io.StringIO()
            embeddings.serve(FakeEngine(), io.StringIO(line), output)
            self.assertEqual(json.loads(output.getvalue().splitlines()[1])["type"], "fatal")
            self.assertNotIn("private secret", output.getvalue())

    def test_model_load_flags_are_offline_safe_and_cpu_only(self):
        manifest, _ = manifest_fixture()
        calls = []
        class Model:
            config = SimpleNamespace(hidden_size=384)
            def to(self, **kwargs):
                calls.append(("to", kwargs))
                return self
            def eval(self):
                calls.append(("eval", {}))
                return self
        class Factory:
            def __init__(self, label, value):
                self.label, self.value = label, value
            def from_pretrained(self, path, **kwargs):
                calls.append((self.label, kwargs))
                return self.value
        torch = SimpleNamespace(set_num_threads=lambda n: calls.append(("threads", n)), float32="float32")
        transformers = SimpleNamespace(AutoModel=Factory("model", Model()), AutoTokenizer=Factory("tokenizer", object()))
        with patch.dict(sys.modules, {"torch": torch, "transformers": transformers}), \
                patch.object(embeddings, "read_manifest", return_value=manifest), patch.dict(os.environ, {}):
            engine = embeddings.LocalEmbeddingEngine(Path.cwd() / "synthetic-memory-fixture")
            self.assertEqual(engine.dimensions, 384)
            self.assertEqual(os.environ["HF_HUB_OFFLINE"], "1")
            self.assertEqual(os.environ["TRANSFORMERS_OFFLINE"], "1")
            self.assertEqual(os.environ["HF_HUB_DISABLE_TELEMETRY"], "1")
        load_calls = dict(calls)
        self.assertEqual(load_calls["threads"], 1)
        self.assertEqual(load_calls["to"], {"device": "cpu", "dtype": "float32"})
        for factory in ("tokenizer", "model"):
            self.assertIs(load_calls[factory]["local_files_only"], True)
            self.assertIs(load_calls[factory]["trust_remote_code"], False)
        self.assertIs(load_calls["model"]["use_safetensors"], True)
        self.assertEqual(load_calls["model"]["attn_implementation"], "eager")
        self.assertIs(load_calls["tokenizer"]["use_fast"], True)

    def test_e5_prefixes_and_model_minibatch_are_explicit(self):
        engine = embeddings.LocalEmbeddingEngine.__new__(embeddings.LocalEmbeddingEngine)
        engine.torch = SimpleNamespace(inference_mode=contextlib.nullcontext)
        calls = []
        class CapturedTokenization(Exception):
            pass
        def tokenize(texts, **kwargs):
            calls.append((texts, kwargs))
            raise CapturedTokenization()
        engine.tokenizer = tokenize
        for kind in ("query", "passage"):
            with self.assertRaises(CapturedTokenization):
                engine.embed(["中文", "English"] + ["x"] * 20, kind)
            texts, options = calls[-1]
            self.assertEqual(texts[:2], [kind + ": 中文", kind + ": English"])
            self.assertEqual(len(texts), 16)
            self.assertEqual(options, {"max_length": 512, "padding": True, "truncation": True, "return_tensors": "pt"})

    def test_setup_download_pin_matches_runtime_identity(self):
        self.assertEqual(setup.REVISION, REVISION)
        self.assertEqual(set(setup.FILES), embeddings.REQUIRED_FILES)
        self.assertEqual(setup.FILES["model.safetensors"][1], "sha256")
        self.assertFalse(any(name.endswith((".bin", ".py", ".pkl")) for name in setup.FILES))
        self.assertEqual(setup.DIMENSIONS, 384)

    def test_setup_git_blob_hash_and_sha256_verification(self):
        payload = b"synthetic fixture"
        expected = hashlib.sha1(f"blob {len(payload)}\0".encode() + payload).hexdigest()
        with patch.object(Path, "stat", return_value=SimpleNamespace(st_size=len(payload))), \
                patch.object(Path, "open", side_effect=lambda *args: io.BytesIO(payload)):
            entry = setup.verify_file(Path("fixture"), (len(payload), "git-sha1", expected))
            self.assertEqual(entry["sha256"], hashlib.sha256(payload).hexdigest())
            with self.assertRaises(ValueError):
                setup.verify_file(Path("fixture"), (len(payload), "sha256", "0" * 64))

    def test_setup_idempotent_ready_model_never_uses_network(self):
        directory = Path.cwd() / "synthetic-memory-fixture"
        entries = {name: {"size": spec[0], "sha256": spec[2]} for name, spec in setup.FILES.items()}
        with patch.object(Path, "is_symlink", return_value=False), patch.object(Path, "mkdir"), \
                patch.object(Path, "exists", return_value=True), \
                patch.object(setup, "verify_file", side_effect=lambda path, spec: entries[path.name]), \
                patch.object(Path, "read_text", return_value="{}"), patch.object(Path, "write_text") as write, \
                patch.object(setup.os, "replace"), patch.object(setup.urllib.request, "urlopen") as network, \
                contextlib.redirect_stdout(io.StringIO()):
            manifest = setup.provision(directory)
            self.assertEqual(manifest["revision"], REVISION)
            self.assertEqual(manifest["files"], entries)
            network.assert_not_called()
            encoded = write.call_args.args[0]
            write.reset_mock()
            with patch.object(Path, "read_text", return_value=encoded):
                self.assertEqual(setup.provision(directory), manifest)
            write.assert_not_called()
            network.assert_not_called()

    def test_setup_failure_removes_ready_marker_and_never_publishes_partial(self):
        directory = Path.cwd() / "synthetic-memory-fixture"
        with patch.object(Path, "is_symlink", return_value=False), patch.object(Path, "mkdir"), \
                patch.object(Path, "exists", return_value=True), patch.object(Path, "unlink") as unlink, \
                patch.object(setup, "verify_file", side_effect=ValueError("invalid model file")), \
                patch.object(setup.urllib.request, "urlopen", side_effect=OSError("offline")) as network, \
                patch.object(Path, "write_text") as write, patch.object(setup.os, "replace") as replace, \
                contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaisesRegex(RuntimeError, "no ready manifest"):
                setup.provision(directory)
            self.assertEqual(network.call_count, 3)
            unlink.assert_called_once()
            write.assert_not_called()
            replace.assert_not_called()

    @unittest.skipUnless(os.environ.get("MEMORY_MODEL_SMOKE") == "1", "explicit actual-model opt-in required")
    def test_actual_model_semantic_recall(self):
        directory = os.environ.get("MEMORY_EMBEDDING_MODEL")
        self.assertTrue(directory, "Set MEMORY_EMBEDDING_MODEL absolute path")
        result = setup.smoke(Path(directory))
        self.assertTrue(result["semanticRankingPassed"])


if __name__ == "__main__":
    unittest.main()
