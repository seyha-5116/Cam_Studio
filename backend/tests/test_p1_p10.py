"""Unit tests for the CamDub Studio P1-P10 backend batch.

Covers the authored files under ``khmerdub-p1-p10/work-backend/backend/``
(never the cloned repo), with a temp SQLite DB and mocked providers —
no network, no live Gemini/Ollama, no real video:

- P1: 429 + Retry-After on Gemini falls back to Ollama and cools Gemini
  down; fallback order honours settings and never invents a key.
- P3: exactly one error_code at a time; missing key vs invalid key are
  distinct; 429 maps to RATE_LIMITED with a cooldown.
- P1/P2: translate batches are checkpointed in the DB; a kill
  mid-translation + restart + resume never re-requests a finished batch.
- P5: counts are persisted on the project row after STT/Translate.
- P6: build_job_state() returns the full API contract (11 stages,
  overall_pct, error_code, device, realtime_factor, eta, needs_attention).
- P7: video-hash intermediate cache hit/miss.
- P9: provider settings never return a full key (masked hint only);
  a stored legacy Gemini model is migrated.
- P10: structured job logs round-trip as plain text; retry-stage resets
  exactly one stage.

Stdlib ``unittest`` only. Missing sibling modules that this batch does
not author (providers.llm_claude / llm_ollama / llm_gemini, providers
.tts_edge, utils.title, pipeline.demo_data) are stubbed in sys.modules
before the real authored modules are imported — the same pattern the
earlier full-fix test used. If a stub is ever wrong about a real
sibling's interface, the affected test fails loudly.
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

# --------------------------------------------------------------------------- #
# Stubs for sibling modules this batch does not author.
# --------------------------------------------------------------------------- #
def _maybe_stub(name, module):
    """Install `module` as `name` only when the real module is missing.

    The stubs exist for the isolated fix folder, where several real files
    were never copied. In the full repo the real modules exist, and the
    stubs must NOT shadow them: a stub left in sys.modules leaks into
    every other test module collected in the same pytest run (e.g. the
    utils.title stub below made TitleTests see a clean_title that only
    strips, and a tts_edge stub would shadow the real _retry_after_from),
    so `pytest tests/` fails while each file passes on its own.
    """
    import importlib

    try:
        importlib.import_module(name)
    except ImportError:
        sys.modules[name] = module


# Only fill in STAGES/SCRIPT when the real pipeline.demo_data is missing:
# in the full repo the real module already has them, and overwriting the
# real STAGES/SCRIPT would change jobs/diarize behaviour for every test
# module collected after this one.
_demo_data = sys.modules.get("pipeline.demo_data")
if _demo_data is None:
    _demo_data = __import__("types").ModuleType("pipeline.demo_data")
    sys.modules["pipeline.demo_data"] = _demo_data
if not hasattr(_demo_data, "STAGES"):
    _demo_data.STAGES = [
    {"key": "ingest", "label": "នាំចូលវីដេអូ", "label_en": "Ingest", "weight": 5},
    {"key": "separate", "label": "ញែកសំឡេង", "label_en": "Separate audio", "weight": 8},
    {"key": "stt", "label": "ស្តាប់ភាសាចិន", "label_en": "Speech to text", "weight": 16},
    {"key": "diarize", "label": "ញែកតួអង្គ", "label_en": "Diarization", "weight": 8},
    {"key": "translate", "label": "បកប្រែជាខ្មែរ", "label_en": "Translate", "weight": 14},
    {"key": "refine", "label": "កែសម្រួលភាសា", "label_en": "Refine", "weight": 12},
    {"key": "verify", "label": "ផ្ទៀងផ្ទាត់អត្ថន័យ", "label_en": "Verify meaning", "weight": 6},
    {"key": "tts", "label": "បង្កើតសំឡេង", "label_en": "Voice synthesis", "weight": 18},
    {"key": "style", "label": "កែសំឡេង", "label_en": "Voice styling", "weight": 5},
    {"key": "timing", "label": "ផ្គូផ្គងពេលវេលា", "label_en": "Timing", "weight": 6},
    {"key": "render", "label": "បង្កើតឯកសារ", "label_en": "Render", "weight": 6},
    ]
if not hasattr(_demo_data, "SCRIPT"):
    _demo_data.SCRIPT = []

import types as _types

for _name in ("providers.llm_claude", "providers.llm_ollama", "providers.llm_gemini"):
    _mod = _types.ModuleType(_name)

    async def _complete(*args, **kwargs):
        return None

    _mod.complete = _complete
    sys.modules[_name] = _mod

_tts_edge = _types.ModuleType("providers.tts_edge")


class _TTSError(Exception):
    def __init__(self, message, *, kind="network", retry_after=None):
        super().__init__(message)
        self.kind = kind
        self.retry_after = retry_after


class _TTSRateLimitError(_TTSError):
    def __init__(self, message="Edge TTS rate limit exceeded", *, retry_after=None):
        super().__init__(message, kind="rate_limited", retry_after=retry_after)


_tts_edge.TTSError = _TTSError
_tts_edge.TTSRateLimitError = _TTSRateLimitError
_maybe_stub("providers.tts_edge", _tts_edge)

_title = _types.ModuleType("utils.title")
_title.clean_title = lambda text: (text or "").strip()
_maybe_stub("utils.title", _title)

# Real authored modules under test.
import db  # noqa: E402
import config  # noqa: E402
import jobs  # noqa: E402
from providers import llm as llm_mod  # noqa: E402
from providers import provider_registry  # noqa: E402
from providers.llm_errors import LLMError, classify_error, from_status  # noqa: E402
from pipeline import base as base_mod  # noqa: E402
from pipeline import translate as translate_mod  # noqa: E402
from utils import job_logs  # noqa: E402


class _TempDbTestCase(unittest.TestCase):
    """Base class that points the real db module at a temp SQLite file."""

    def setUp(self):
        super().setUp()
        # VM-only quirk: this sandbox's NO_PROXY contains bracketed IPv6
        # entries that httpx's URL parser rejects ("Invalid port: ':1]'")
        # when AsyncClient() reads proxy env. John's PC does not have
        # this. Scrub it here so client construction works in tests.
        self._orig_env = {}
        for key in ("NO_PROXY", "no_proxy"):
            if key in os.environ:
                self._orig_env[key] = os.environ.pop(key)
        self._tmp = tempfile.TemporaryDirectory()
        self._orig_db_path = db.DB_PATH
        db.DB_PATH = Path(self._tmp.name) / "khmerdub.db"
        self._orig_data_dir = db.DATA_DIR
        db.DATA_DIR = Path(self._tmp.name) / "data"
        db.init_db()
        # Keep the LLM disk cache out of the deliverable tree.
        self._orig_cache = llm_mod.CACHE_DIR
        llm_mod.CACHE_DIR = Path(self._tmp.name) / "llm_cache"
        llm_mod.CACHE_DIR.mkdir(parents=True, exist_ok=True)
        provider_registry._COOLDOWNS.clear()
        provider_registry._BUCKETS.clear()

    def tearDown(self):
        llm_mod.CACHE_DIR = self._orig_cache
        db.DATA_DIR = self._orig_data_dir
        db.DB_PATH = self._orig_db_path
        self._tmp.cleanup()
        os.environ.update(self._orig_env)
        super().tearDown()

    def _make_project(self) -> dict:
        return db.create_project(title="Test project", source_type="upload")


# --------------------------------------------------------------------------- #
# P3: error classification — exactly one code, never two at once.
# --------------------------------------------------------------------------- #
class TestErrorClassification(_TempDbTestCase):
    def test_each_kind_maps_to_exactly_one_code(self):
        cases = [
            (LLMError("auth", "bad key"), False, "INVALID_KEY"),
            (LLMError("auth", "no key", missing_key=True), False, "MISSING_KEY"),
            (LLMError("rate_limit", "slow down", retry_after=5), False, "RATE_LIMITED"),
            (LLMError("quota", "out of quota"), False, "QUOTA_EXHAUSTED"),
            (LLMError("network", "down"), False, "NETWORK_ERROR"),
            (LLMError("model", "no such model"), False, "MODEL_ERROR"),
            (LLMError("unknown", "???"), False, "UNKNOWN"),
            (LLMError("auth", "bad key"), True, "MISSING_KEY"),
        ]
        for exc, missing, expected in cases:
            self.assertEqual(classify_error(exc, missing_key=missing), expected)
            self.assertEqual(exc.error_code if not missing else classify_error(exc, missing_key=True), expected)

    def test_missing_key_is_never_also_rate_limited(self):
        # The old bug: paused_reason conflated the two. One failure carries
        # one code — a missing key must not surface as a cooldown.
        exc = LLMError("auth", "no key configured", missing_key=True)
        self.assertEqual(classify_error(exc), "MISSING_KEY")
        self.assertNotEqual(classify_error(exc), "RATE_LIMITED")

    def test_from_status_429_is_quota_or_rate_limit(self):
        err = from_status(429, "Resource exhausted", retry_after=30)
        self.assertIn(err.kind, {"quota", "rate_limit"})
        self.assertEqual(err.retry_after, 30)

    def test_missing_key_detection_by_settings(self):
        self.assertTrue(jobs._missing_key_for({}, "gemini"))
        self.assertFalse(jobs._missing_key_for({"gemini_api_key": "k"}, "gemini"))
        self.assertTrue(jobs._missing_key_for({}, None))


# --------------------------------------------------------------------------- #
# P1: fallback order + 429/Retry-After -> next provider + cooldown.
# --------------------------------------------------------------------------- #
class TestProviderFallback(_TempDbTestCase, unittest.IsolatedAsyncioTestCase):
    async def test_429_with_retry_after_falls_back_and_cools_down(self):
        calls: list[str] = []

        async def fake_call(provider, prompt, system, settings, client=None):
            calls.append(provider)
            if provider == "gemini":
                raise LLMError("rate_limit", "slow down", retry_after=5, status=429, provider="gemini")
            return "សួស្តីពី Ollama"

        settings = {
            "llm_provider": "gemini",
            "gemini_api_key": "test-key",
            "llm_retries": 2,
            "provider_order": ["gemini", "ollama"],
        }
        with mock.patch.object(provider_registry, "call_provider", side_effect=fake_call):
            result = await llm_mod.complete("សួស្តី", None, settings)
        self.assertEqual(result, "សួស្តីពី Ollama")
        self.assertEqual(calls, ["gemini", "ollama"])
        self.assertGreater(provider_registry.cooldown_remaining("gemini"), 0)

    async def test_missing_key_raises_missing_key_not_network(self):
        settings = {
            "llm_provider": "gemini",
            "gemini_api_key": "",
            "ollama_url": "http://127.0.0.1:9",
        }
        with self.assertRaises(LLMError) as ctx:
            await llm_mod.complete("សួស្តី", None, settings)
        self.assertEqual(ctx.exception.error_code, "MISSING_KEY")

    def test_order_never_invents_groq_or_openrouter_keys(self):
        order = provider_registry.ordered_providers({"provider_order": ["gemini", "groq", "openrouter", "ollama"]})
        self.assertNotIn("groq", order)
        self.assertNotIn("openrouter", order)
        order2 = provider_registry.ordered_providers(
            {"provider_order": ["gemini", "groq", "ollama"], "gemini_api_key": "k", "groq_api_key": "gsk-test"}
        )
        self.assertIn("groq", order2)
        self.assertEqual(order2[0], "gemini")


# --------------------------------------------------------------------------- #
# P1/P2: translate-batch checkpoints + kill-mid-translation resume.
# --------------------------------------------------------------------------- #
class TestTranslateCheckpoints(_TempDbTestCase):
    def test_checkpoint_round_trip_and_hash_invalidation(self):
        project = self._make_project()
        db.save_translate_batch(
            project["id"], 0, start_idx=0, end_idx=29, segment_count=30,
            source_hash="abc", provider="gemini", model="gemini-3.7-flash",
            prompt_version="p1-v1",
        )
        done = db.completed_translate_batch_indices(project["id"])
        self.assertEqual(done, {0})
        # Same batch, changed prompt/model hash -> checkpoint invalid.
        self.assertEqual(
            db.completed_translate_batch_indices(project["id"], source_hashes={0: "different"}),
            set(),
        )
        self.assertEqual(db.get_translate_batches(project["id"])[0]["provider"], "gemini")


class TestKillMidTranslationResume(_TempDbTestCase, unittest.IsolatedAsyncioTestCase):
    async def test_resume_never_re_requests_a_finished_batch(self):
        project = self._make_project()
        pid = project["id"]
        db.insert_speakers(pid, [{"id": "spk1", "label": "តួឯក", "gender": "male"}])
        segments = [
            {
                "idx": i, "start": float(i * 2), "end": float(i * 2 + 1.5),
                "text_zh": f"这是第{i}句台词",
            }
            for i in range(70)
        ]
        db.insert_segments(pid, segments)
        db.save_settings({
            "llm_provider": "gemini",
            "gemini_api_key": "test-key",
            "llm_batch_size": 30,
            "provider_order": ["gemini", "ollama"],
        })
        calls = {"glossary": 0, "translate": 0, "ids": []}
        kill_after = {"translate_calls": 2}  # raise on the 2nd translate call

        async def fake_complete(prompt, system, settings, retries=None):
            if system and "Extract recurring" in system:
                calls["glossary"] += 1
                return '{"terms": []}'
            calls["translate"] += 1
            if calls["translate"] >= kill_after["translate_calls"] and kill_after["translate_calls"] > 0:
                raise asyncio.CancelledError()
            targets = [int(i) for i in re.findall(r'"id": (\d+), "target": true', prompt)]
            calls["ids"].extend(targets)
            mapping = {str(i): f"សួស្តីលេខ{i}" for i in targets}
            return json.dumps({"segments": mapping}, ensure_ascii=False)

        async def report(pct, **kwargs):
            return None

        with (
            mock.patch.object(config, "LLM_CONCURRENCY", 1),
            mock.patch.object(llm_mod, "complete", side_effect=fake_complete),
        ):
            with self.assertRaises(asyncio.CancelledError):
                await translate_mod.run(project, report)
            # Proof the first batch checkpointed before the kill.
            done_batches = db.completed_translate_batch_indices(pid)
            self.assertEqual(done_batches, {0})
            first_run_ids = list(calls["ids"])
            self.assertEqual(sorted(first_run_ids), list(range(30)))
            # Restart + resume: the provider must never see batch 0 again.
            kill_after["translate_calls"] = 0
            calls["ids"] = []
            await translate_mod.run(db.get_project(pid), report)
        resumed_ids = calls["ids"]
        self.assertTrue(resumed_ids, "resume made no translate calls")
        self.assertFalse(
            set(resumed_ids) & set(range(30)),
            f"resume re-requested finished batch 0 lines: {sorted(set(resumed_ids) & set(range(30)))}",
        )
        self.assertEqual(db.completed_translate_batch_indices(pid), {0, 1, 2})
        counts = db.get_project(pid)
        self.assertEqual(counts["translated_count"], 70)
        self.assertEqual(counts["total_sentences"], 70)


# --------------------------------------------------------------------------- #
# P5/P6: counts + the job_state API contract.
# --------------------------------------------------------------------------- #
class TestJobStateContract(_TempDbTestCase):
    def test_counts_persisted_after_segments(self):
        project = self._make_project()
        db.insert_speakers(project["id"], [{"id": "s1", "label": "A"}, {"id": "s2", "label": "B"}])
        db.insert_segments(project["id"], [
            {"idx": 0, "start": 0, "end": 1, "text_zh": "你好", "text_km_draft": "សួស្តី"},
            {"idx": 1, "start": 1, "end": 2, "text_zh": "再见", "text_km_draft": ""},
        ])
        counts = db.refresh_project_counts(project["id"])
        self.assertEqual(counts, {"sentence_count": 2, "speaker_count": 2, "translated_count": 1, "total_sentences": 2})
        stored = db.get_project(project["id"])
        self.assertEqual(stored["sentence_count"], 2)
        self.assertEqual(stored["translated_count"], 1)

    def test_build_job_state_contract_shape(self):
        project = self._make_project()
        states = jobs.initial_states()
        states[0]["status"] = "done"
        states[0]["elapsed_seconds"] = 12.5
        states[2]["status"] = "running"
        states[2]["pct"] = 50
        db.update_project(project["id"], stage_states=states, progress=10, duration=600)
        db.set_job_state(
            project["id"], stage="stt", status="running",
            error="LLM_QUOTA", error_code="RATE_LIMITED", provider="gemini",
            http_status=429, last_error="slow down", retry_count=1,
            retry_at=None, cooldown_seconds=60, device="cpu",
        )
        state = jobs.build_job_state(project["id"])
        for field in (
            "status", "stage", "overall_pct", "current_stage_key", "error_code",
            "error_message_km", "error_message_en", "provider", "http_status",
            "last_error", "retry_count", "retry_at", "cooldown_seconds",
            "device", "stages", "realtime_factor", "eta_seconds", "needs_attention",
        ):
            self.assertIn(field, state, f"missing contract field {field}")
        self.assertEqual(len(state["stages"]), 11)
        self.assertEqual(state["stages"][0]["status"], "done")
        self.assertEqual(state["stages"][0]["elapsed_seconds"], 12.5)
        self.assertEqual(state["stages"][2]["status"], "running")
        self.assertEqual(state["stages"][1]["status"], "waiting")
        self.assertEqual(state["current_stage_key"], "stt")
        self.assertEqual(state["error_code"], "RATE_LIMITED")
        self.assertTrue(state["error_message_km"])
        self.assertTrue(state["needs_attention"])
        self.assertIn(state["device"], {"cuda", "cpu"})
        # Weighted overall: ingest done (5) + stt running at 50% (16*0.5=8)
        # over total weight 104 -> 12.5%.
        self.assertAlmostEqual(state["overall_pct"], 12.5, places=1)

    def test_resume_info_and_single_stage_reset(self):
        project = self._make_project()
        states = jobs.initial_states()
        states[0]["status"] = "done"
        states[1]["status"] = "done"
        states[2]["status"] = "error"
        db.update_project(project["id"], stage_states=states)
        info = jobs.resume_info(project["id"])
        self.assertEqual(info["skipped_stages"], ["ingest", "separate"])
        self.assertEqual(info["resumed_from"]["stage"], "stt")
        self.assertTrue(jobs.reset_stage_only(project["id"], "stt"))
        after = jobs._merge_states(db.get_project(project["id"])["stage_states"])
        self.assertEqual(after[0]["status"], "done")
        self.assertEqual(after[1]["status"], "done")
        self.assertEqual(after[2]["status"], "pending")
        self.assertFalse(jobs.reset_stage_only(project["id"], "not-a-stage"))


# --------------------------------------------------------------------------- #
# P7: video-hash intermediate cache.  P9: masked keys + model migration.
# P10: structured job logs.
# --------------------------------------------------------------------------- #
class TestVideoHashCache(_TempDbTestCase):
    def test_cache_hit_miss_and_validation(self):
        tmp = Path(self._tmp.name)
        # Isolate the cache: otherwise /tmp/khmerdub/cache from an earlier
        # run would make the "miss" assertion see a stale hit.
        db.save_settings({"temp_dir": str(tmp / "work")})
        video = tmp / "movie.mp4"
        video.write_bytes(b"\x00" * 2048 + b"fake-video-bytes" * 100)
        vhash = base_mod.video_hash(video)
        self.assertEqual(vhash, base_mod.video_hash(video))
        self.assertIsNone(base_mod.cache_lookup(vhash, "background.wav"))
        stem = tmp / "background.wav"
        stem.write_bytes(b"RIFF" + b"\x00" * 100)
        base_mod.cache_put(vhash, "background.wav", stem)
        hit = base_mod.cache_lookup(vhash, "background.wav")
        self.assertIsNotNone(hit)
        self.assertGreater(hit.stat().st_size, 0)
        # An empty cached file is a miss, never trusted.
        empty = base_mod.cache_dir(vhash) / "empty.wav"
        empty.write_bytes(b"")
        self.assertIsNone(base_mod.cache_lookup(vhash, "empty.wav"))


class TestProviderSettingsMasked(_TempDbTestCase):
    def test_keys_never_returned_in_full(self):
        db.save_settings({"gemini_api_key": "AIza-SECRET-1234567890"})
        providers = db.get_provider_settings()["providers"]
        self.assertIsInstance(providers, list)
        gemini = next(p for p in providers if p["id"] == "gemini")
        self.assertTrue(gemini["key_set"])
        self.assertEqual(gemini["key_hint"], "••••7890")
        blob = json.dumps(providers)
        self.assertNotIn("AIza-SECRET-1234567890", blob)

    def test_migrate_stored_models_on_demand(self):
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
                ("llm_model", json.dumps("gemini-3.5-flash-lite")),
            )
            conn.commit()
        self.assertTrue(db.migrate_stored_models())
        self.assertEqual(db.get_settings()["llm_model"], "gemini-3.7-flash")
        self.assertFalse(db.migrate_stored_models())


class TestJobLogs(_TempDbTestCase):
    def test_append_and_read_text(self):
        project = self._make_project()
        job_logs.append(project["id"], "translate", "info", "Batch 0 done", batch=0)
        job_logs.append(project["id"], "translate", "warning", "Rate limited, cooling down")
        text = job_logs.read_text(project["id"])
        self.assertIn("Batch 0 done", text)
        self.assertIn("[translate]", text)
        self.assertIn("Rate limited", text)


if __name__ == "__main__":
    unittest.main()
