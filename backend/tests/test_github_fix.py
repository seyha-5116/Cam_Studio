"""Unit tests for the CamDub Studio GitHub-fix batch.

Covers the fixed behaviour in the authored files under
``khmerdub-github-fix/backend/`` (never the cloned repo):

(a) Gemini default model is ``gemini-3.7-flash`` in db defaults, the
    providers/llm fallback, and the providers/llm_gemini complete default.
(b) The stored-settings migration in db.get_settings() replaces
    ``gemini-3.5-flash-lite`` / ``gemini-2.0-flash`` / ``""`` with
    ``gemini-3.7-flash`` and persists it (temp SQLite DB).
(c) write_vtt never emits ``.1000`` millis and cue numbers are sequential
    in both write_vtt and write_srt.
(d) pipeline/verify.run() preserves a pre-existing ``tts_failed`` flag
    while clearing deterministic translation flags.
(e) pipeline/tts._edge_attempts() does NOT retry a rate-limit error
    (1 call) but still retries timeout errors (5 calls).
(f) db.delete_project() also deletes flag_exemptions / repair_review rows.

Stdlib ``unittest`` only, no FastAPI import.

Test scaffolding note: this VM has no ``httpx`` installed, and only the
six fixed files were authored into the fix folder (config, pipeline.base,
providers.media / llm_claude / llm_ollama / llm_errors and
providers.tts_edge were NOT copied from the clone). So before importing
the real authored modules, this file installs minimal stubs for those
missing pieces into ``sys.modules`` (a fake ``httpx``, a fake ``config``
with the same attribute names/values the real config exposes, a fake
``pipeline.base``, and fake provider modules whose typed-error classes
mirror the real ones' interface: kind / retry_after / retryable).
The modules under test — db, utils.audio, providers.llm,
providers.llm_gemini, pipeline.verify, pipeline.tts — are the real
authored files. If a stub is ever wrong about a real sibling's interface,
the affected test fails loudly instead of silently passing.
"""
from __future__ import annotations

import asyncio
import inspect
import json
import sqlite3
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

# --------------------------------------------------------------------------- #
# Stubs for dependencies that are not part of this fix batch.
# --------------------------------------------------------------------------- #
def _maybe_stub(name, module):
    """Install `module` as `name` only when the real module is missing.

    The stubs exist for the isolated fix folder, where several real files
    were never copied. In the full repo the real modules exist, and the
    stubs must NOT shadow them: a stub left in sys.modules leaks into
    every other test module collected in the same pytest run, so
    `pytest tests/` fails at collection (jobs/main import the stub
    instead of the real file) while each file passes on its own.
    """
    import importlib

    try:
        importlib.import_module(name)
    except ImportError:
        sys.modules[name] = module


try:
    import httpx  # type: ignore  # noqa: F401
except ImportError:  # pragma: no cover - this VM has no httpx
    _httpx = types.ModuleType("httpx")

    class _AsyncClient:
        def __init__(self, *args, **kwargs):
            self.is_closed = False

        async def post(self, *args, **kwargs):
            raise RuntimeError("stub httpx client: no network in tests")

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

    class _HTTPError(Exception):
        pass

    _httpx.AsyncClient = _AsyncClient
    _httpx.HTTPError = _HTTPError
    sys.modules["httpx"] = _httpx

_config = types.ModuleType("config")
_config.LLM_BATCH_SIZE = 30
_config.LLM_CONCURRENCY = 2
_config.VERIFY_LLM = False  # keep verify tests offline: no LLM calls
_config.TTS_CONCURRENCY = 8
_config.TTS_DB_BATCH_SIZE = 8
_config.TTS_SEGMENT_TIMEOUT_SECONDS = 300
_config.TTS_EDGE_CALL_TIMEOUT_SECONDS = 60
_config.TTS_TIMEOUTS_BEFORE_SLOWDOWN = 5
_config.DEMO_ENABLED = False
_maybe_stub("config", _config)

_base = types.ModuleType("pipeline.base")
_base.Reporter = object


def _project_dir(project_id):
    return Path(tempfile.gettempdir()) / "camdub-test" / project_id


def _tts_dir(project_id):
    return _project_dir(project_id) / "tts"


_base.project_dir = _project_dir
_base.tts_dir = _tts_dir
# translate.py also needs these two from pipeline.base.
_base.clean_foreign_script = lambda text: text or ""


async def _simulate(*args, **kwargs):
    return None


_base.simulate = _simulate
_maybe_stub("pipeline.base", _base)

_demo_data = types.ModuleType("pipeline.demo_data")
_demo_data.SCRIPT = []
_maybe_stub("pipeline.demo_data", _demo_data)

_llm_errors = types.ModuleType("providers.llm_errors")


class LLMError(Exception):
    def __init__(self, kind, message, retry_after=None, status=None):
        super().__init__(message)
        self.kind = kind
        self.retry_after = retry_after
        self.status = status


def _from_status(status, text, retry_after=None):
    return LLMError("unknown", text, retry_after=retry_after, status=status)


_llm_errors.LLMError = LLMError
_llm_errors.from_status = _from_status
_maybe_stub("providers.llm_errors", _llm_errors)

for _name in ("providers.llm_claude", "providers.llm_ollama"):
    _mod = types.ModuleType(_name)

    async def _complete(*args, **kwargs):
        return None

    _mod.complete = _complete
    _maybe_stub(_name, _mod)

_media = types.ModuleType("providers.media")
_media.normalize_speech = lambda *a, **k: None
_media.clip_duration = lambda *a, **k: None
_maybe_stub("providers.media", _media)

_tts_edge = types.ModuleType("providers.tts_edge")


class TTSError(Exception):
    RETRYABLE_KINDS = frozenset({"rate_limited", "timeout", "network"})

    def __init__(self, message, *, kind="network", retry_after=None):
        super().__init__(message)
        self.kind = kind
        self.retry_after = retry_after

    @property
    def retryable(self):
        return self.kind in self.RETRYABLE_KINDS


class TTSRateLimitError(TTSError):
    def __init__(self, message="Edge TTS rate limit exceeded", *, retry_after=None):
        super().__init__(message, kind="rate_limited", retry_after=retry_after)


_tts_edge.TTSError = TTSError
_tts_edge.TTSRateLimitError = TTSRateLimitError
_tts_edge.last_error = None


async def _synthesize(*args, **kwargs):
    return False


_tts_edge.synthesize = _synthesize
_tts_edge.available = lambda: False
# NOTE: tts_edge is conditional here (see _maybe_stub above). The
# TestEdgeAttemptsRateLimit tests patch tts_mod.tts_edge -- the module
# object pipeline/tts actually calls -- so they work whether the real
# module or the stub is in play.
_maybe_stub("providers.tts_edge", _tts_edge)

# Real authored modules under test.
import db  # noqa: E402
from utils.audio import write_srt, write_vtt  # noqa: E402
from providers import llm as llm_mod  # noqa: E402
from providers import llm_gemini  # noqa: E402
from pipeline import verify as verify_mod  # noqa: E402
from pipeline import tts as tts_mod  # noqa: E402
from pipeline import translate as translate_mod  # noqa: E402

# The verify tests must stay offline even when the real config is used:
# never let a test trigger a real LLM call or demo data.
import config as _config_module  # noqa: E402

_config_module.VERIFY_LLM = False
_config_module.DEMO_ENABLED = False

FIXED_MODEL = "gemini-3.7-flash"


class _TempDbTestCase(unittest.TestCase):
    """Base class that points the real db module at a temp SQLite file."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self._orig_db_path = db.DB_PATH
        db.DB_PATH = Path(self._tmp.name) / "khmerdub.db"
        db.init_db()

    def tearDown(self):
        db.DB_PATH = self._orig_db_path
        self._tmp.cleanup()

    def _stored_model(self):
        with sqlite3.connect(db.DB_PATH) as conn:
            row = conn.execute(
                "SELECT value FROM settings WHERE key = 'llm_model'"
            ).fetchone()
        return json.loads(row[0]) if row else None

    def _store_model(self, value):
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
                ("llm_model", json.dumps(value)),
            )
            conn.commit()


# --------------------------------------------------------------------------- #
# (a) Gemini default model
# --------------------------------------------------------------------------- #
class TestGeminiDefaultModel(unittest.TestCase):
    def test_db_default(self):
        self.assertEqual(db.DEFAULT_SETTINGS["llm_model"], FIXED_MODEL)

    def test_llm_fallback(self):
        self.assertEqual(llm_mod._model({}), FIXED_MODEL)
        self.assertEqual(llm_mod._model({"llm_model": ""}), FIXED_MODEL)
        self.assertEqual(llm_mod._model({"llm_model": None}), FIXED_MODEL)
        self.assertEqual(llm_mod._model({"llm_model": "custom-model"}), "custom-model")

    def test_llm_gemini_complete_default(self):
        params = inspect.signature(llm_gemini.complete).parameters
        self.assertEqual(params["model"].default, FIXED_MODEL)

    def test_no_stale_model_string_left_as_default(self):
        # The legacy names legitimately still appear in db.py's
        # LEGACY_LLM_MODELS migration set (that is how old installs are
        # recognised); they must no longer appear as a default/fallback.
        db_text = (BACKEND_DIR / "db.py").read_text(encoding="utf-8")
        self.assertNotIn('"llm_model": "gemini-3.5-flash-lite"', db_text)
        self.assertNotIn('"llm_model": "gemini-2.0-flash"', db_text)
        llm_text = (BACKEND_DIR / "providers" / "llm.py").read_text(encoding="utf-8")
        self.assertNotIn('or "gemini-3.5-flash-lite"', llm_text)
        self.assertNotIn('or "gemini-2.0-flash"', llm_text)
        gemini_text = (BACKEND_DIR / "providers" / "llm_gemini.py").read_text(encoding="utf-8")
        self.assertNotIn('model: str = "gemini-3.5-flash-lite"', gemini_text)
        self.assertNotIn('model: str = "gemini-2.0-flash"', gemini_text)


# --------------------------------------------------------------------------- #
# (b) Stored-settings migration
# --------------------------------------------------------------------------- #
class TestSettingsMigration(_TempDbTestCase):
    def test_migrates_legacy_lite(self):
        self._store_model("gemini-3.5-flash-lite")
        self.assertEqual(db.get_settings()["llm_model"], FIXED_MODEL)
        self.assertEqual(self._stored_model(), FIXED_MODEL)

    def test_migrates_legacy_2_0(self):
        self._store_model("gemini-2.0-flash")
        self.assertEqual(db.get_settings()["llm_model"], FIXED_MODEL)
        self.assertEqual(self._stored_model(), FIXED_MODEL)

    def test_migrates_empty(self):
        self._store_model("")
        self.assertEqual(db.get_settings()["llm_model"], FIXED_MODEL)
        self.assertEqual(self._stored_model(), FIXED_MODEL)

    def test_keeps_deliberate_model(self):
        self._store_model("gemini-2.5-flash")
        self.assertEqual(db.get_settings()["llm_model"], "gemini-2.5-flash")
        self.assertEqual(self._stored_model(), "gemini-2.5-flash")

    def test_migration_is_idempotent(self):
        self._store_model("gemini-3.5-flash-lite")
        db.get_settings()
        self.assertEqual(db.get_settings()["llm_model"], FIXED_MODEL)
        self.assertEqual(self._stored_model(), FIXED_MODEL)


# --------------------------------------------------------------------------- #
# (c) VTT / SRT timestamps and cue numbering
# --------------------------------------------------------------------------- #
class TestSubtitleWriters(unittest.TestCase):
    def _segments(self):
        return [
            # 2.9996s must round to 3.000, never 02.1000.
            {"idx": 0, "start": 2.9996, "end": 5.9996,
             "text_km_final": "សួស្តី"},
            # Empty text: skipped, must not leave a gap in cue numbers.
            {"idx": 1, "start": 6.0, "end": 8.0, "text_km_final": "   "},
            # No usable times: skipped, must not leave a gap either.
            {"idx": 2, "start": None, "end": 9.0, "text_km_final": "លា"},
            {"idx": 3, "start": 10.0, "end": 12.5,
             "text_km_final": "អរគុណ"},
            # Non-dialogue: skipped.
            {"idx": 4, "start": 13.0, "end": 14.0,
             "text_km_final": "ស្ងាត់", "non_dialogue": 1},
            {"idx": 5, "start": 62.9996, "end": 65.0,
             "text_km_final": "លាហើយ"},
        ]

    def test_vtt_no_1000_millis_and_sequential_cues(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "out.vtt"
            write_vtt(path, self._segments())
            text = path.read_text(encoding="utf-8")
        self.assertNotIn(".1000", text)
        self.assertIn("00:00:03.000 --> 00:00:06.000", text)
        self.assertIn("00:01:03.000 --> 00:01:05.000", text)
        # Only cues 1, 2, 3 exist (for the three written lines), in order.
        cue_lines = [line for line in text.splitlines() if line.strip().isdigit()]
        self.assertEqual(cue_lines, ["1", "2", "3"])

    def test_srt_no_1000_millis_and_sequential_cues(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "out.srt"
            write_srt(path, self._segments())
            text = path.read_text(encoding="utf-8")
        self.assertNotIn(",1000", text)
        self.assertIn("00:00:03,000 --> 00:00:06,000", text)
        cue_lines = [line for line in text.splitlines() if line.strip().isdigit()]
        self.assertEqual(cue_lines, ["1", "2", "3"])


# --------------------------------------------------------------------------- #
# (d) verify.run preserves TTS flags
# --------------------------------------------------------------------------- #
class TestVerifyPreservesTtsFlags(_TempDbTestCase):
    def test_run_keeps_tts_failed_and_too_long_clears_numbers(self):
        pid = "prj_test12345"
        db.insert_segments(pid, [
            {"idx": 0, "start": 0.0, "end": 2.0, "text_zh": "你好",
             "text_km_final": "សួស្តី"},
            {"idx": 1, "start": 2.0, "end": 4.0, "text_zh": "谢谢",
             "text_km_final": "អរគុណ"},
        ])
        segments = db.get_segments(pid)
        seg1, seg2 = segments[0], segments[1]
        db.add_flag(seg1["id"], pid, "tts_failed", "Edge failed")
        db.add_flag(seg1["id"], pid, "numbers", "stale deterministic flag")
        db.add_flag(seg2["id"], pid, "too_long", "stale overlong flag")

        async def _report(*args, **kwargs):
            return None

        asyncio.run(verify_mod.run({"id": pid}, _report, auto_repair=False))

        flags = db.get_flags(pid)
        kinds = {(f["segment_id"], f["kind"]) for f in flags}
        self.assertIn((seg1["id"], "tts_failed"), kinds)
        self.assertIn((seg2["id"], "too_long"), kinds)
        self.assertNotIn((seg1["id"], "numbers"), kinds)

    def test_run_no_longer_calls_clear_flags(self):
        text = (BACKEND_DIR / "pipeline" / "verify.py").read_text(encoding="utf-8")
        # The old call (as a code statement, not a mention in a comment).
        self.assertNotIn("\n    clear_flags(pid)\n", text)
        self.assertIn("clear_segment_flags_by_kind", text)


# --------------------------------------------------------------------------- #
# (e) TTS rate-limit: no retry; timeout: still retried
# --------------------------------------------------------------------------- #
class TestEdgeAttemptsRateLimit(unittest.TestCase):
    def _run_attempts(self, error):
        calls = {"n": 0}
        # Patch the tts_edge module object pipeline/tts actually calls.
        # (Patching this file's own stub object would miss when the real
        # module is in play, and the fake would never run.)
        target = tts_mod.tts_edge

        async def _fake_synthesize(*args, **kwargs):
            calls["n"] += 1
            target.last_error = error
            return False

        async def _main():
            with mock.patch.object(target, "synthesize", _fake_synthesize):
                with mock.patch.object(asyncio, "sleep", mock.AsyncMock()):
                    return await tts_mod._edge_attempts(
                        "សួស្តី", "km-KH-PisethNeural", Path("/tmp/x.mp3"),
                        "+0%", "+0Hz", idx=0, sem=None,
                    )

        ok, last = asyncio.run(_main())
        return ok, last, calls["n"]

    def test_rate_limit_returns_after_one_call(self):
        ok, last, n_calls = self._run_attempts(
            tts_mod.tts_edge.TTSRateLimitError("rate limited", retry_after=60)
        )
        self.assertFalse(ok)
        self.assertEqual(n_calls, 1)
        self.assertIsInstance(last, tts_mod.tts_edge.TTSRateLimitError)

    def test_rate_limit_kind_string_also_returns_at_once(self):
        ok, last, n_calls = self._run_attempts(
            tts_mod.tts_edge.TTSError("rate limited", kind="rate_limited")
        )
        self.assertFalse(ok)
        self.assertEqual(n_calls, 1)

    def test_timeout_still_retries_five_times(self):
        ok, last, n_calls = self._run_attempts(
            tts_mod.tts_edge.TTSError("timed out", kind="timeout")
        )
        self.assertFalse(ok)
        self.assertEqual(n_calls, tts_mod.TTS_MAX_ATTEMPTS)
        self.assertEqual(last.kind, "timeout")

    def test_overlong_branch_clears_only_too_long(self):
        text = (BACKEND_DIR / "pipeline" / "tts.py").read_text(encoding="utf-8")
        self.assertIn('clear_segment_flags_by_kind(segment["id"], {"too_long"})', text)
        self.assertNotIn("clear_segment_flags(segment", text)


# --------------------------------------------------------------------------- #
# (f) delete_project cleans up exemptions + repair review
# --------------------------------------------------------------------------- #
class TestDeleteProjectCleanup(_TempDbTestCase):
    def test_delete_removes_exemptions_and_repair_review(self):
        pid = "prj_test12345"
        db.insert_segments(pid, [
            {"idx": 0, "start": 0.0, "end": 2.0, "text_zh": "你好",
             "text_km_final": "សួស្តី"},
        ])
        seg_id = db.get_segments(pid)[0]["id"]
        db.add_flag_exemptions(pid, [seg_id], {"numbers"})
        db.record_repair_review(pid, seg_id, attempts=1, verdict="review",
                                reason="needs human")
        db.delete_project(pid)
        with sqlite3.connect(db.DB_PATH) as conn:
            exemptions = conn.execute(
                "SELECT COUNT(*) FROM flag_exemptions WHERE project_id = ?", (pid,)
            ).fetchone()[0]
            reviews = conn.execute(
                "SELECT COUNT(*) FROM repair_review WHERE project_id = ?", (pid,)
            ).fetchone()[0]
        self.assertEqual(exemptions, 0)
        self.assertEqual(reviews, 0)


# --------------------------------------------------------------------------- #
# (g) translate._translate_targets: lines recovered by the right split must
# not be flagged missing (stale `missing` list). Regression test for the
# sentence-#2946 block: the original code raised
# "ការបកប្រែបរាជ័យនៅប្រយោគ 2946" naming a line the right split had
# already recovered, because `missing` was never recomputed after
# `mapping.update(right)`. The flag-and-continue fix kept the same shape,
# so without the recompute it would flag already-translated lines as
# missing_translation instead.
# --------------------------------------------------------------------------- #
class TestTranslateRightSplitRecovery(unittest.TestCase):
    def _segments(self, count):
        return [
            {
                "id": 100 + idx,
                "idx": idx,
                "text_zh": f"中文{idx}",
                "speaker_id": None,
                "start": float(idx * 2),
                "end": float(idx * 2 + 1.5),
            }
            for idx in range(count)
        ]

    def test_right_split_recovery_is_not_flagged(self):
        # Five lines: the outer batch recovers line 0, the split recovers
        # 1-2 (left) and 3-4 (right). After the right split the stale
        # `missing` list is [3, 4] (two lines), so without the recompute the
        # code flags both -- in the original code it raised naming sentence
        # 4, a line that had already been translated.
        segments = self._segments(5)
        project = {"id": "prj_test", "style": "drama"}
        replies = [
            # Outer batch: only line 0 translates.
            '{"segments": {"0": "សួស្តី", "1": "not Khmer", '
            '"2": "not Khmer", "3": "not Khmer", "4": "not Khmer"}}',
            # Outer retry of [1, 2, 3, 4]: still invalid.
            '{"segments": {"1": "not Khmer", "2": "not Khmer", '
            '"3": "not Khmer", "4": "not Khmer"}}',
            # Left split [1, 2]: line 1 translates, line 2 needs single-line.
            '{"segments": {"1": "សួស្តី", "2": "not Khmer"}}',
            '{"segments": {"2": "not Khmer"}}',
            "សួស្តី",
            # Right split [3, 4]: line 3 translates, line 4 needs single-line.
            '{"segments": {"3": "សួស្តី", "4": "not Khmer"}}',
            '{"segments": {"4": "not Khmer"}}',
            "សួស្តី",
        ]
        with (
            mock.patch.object(
                translate_mod.llm, "complete",
                new=mock.AsyncMock(side_effect=replies),
            ) as complete,
            mock.patch.object(translate_mod, "add_flag") as add_flag,
        ):
            result = asyncio.run(
                translate_mod._translate_targets(
                    project, segments, list(segments), [], [], {}
                )
            )
        self.assertEqual(complete.await_count, 8)
        self.assertEqual(
            result, {idx: "សួស្តី" for idx in range(5)}
        )
        # Both split-recovered lines are translated: neither may be flagged.
        add_flag.assert_not_called()

    def test_genuinely_untranslatable_line_is_still_flagged_once(self):
        segments = self._segments(1)
        project = {"id": "prj_test", "style": "drama"}
        replies = [
            '{"segments": {"0": "not Khmer"}}',
            '{"segments": {"0": "not Khmer"}}',
            "not Khmer",  # single-line plain attempt
            "not Khmer",  # single-line correction attempt
        ]
        with (
            mock.patch.object(
                translate_mod.llm, "complete",
                new=mock.AsyncMock(side_effect=replies),
            ) as complete,
            mock.patch.object(translate_mod, "add_flag") as add_flag,
        ):
            result = asyncio.run(
                translate_mod._translate_targets(
                    project, segments, list(segments), [], [], {}
                )
            )
        self.assertEqual(complete.await_count, 4)
        self.assertEqual(result, {})
        add_flag.assert_called_once()
        _, _, kind, reason = add_flag.call_args.args
        self.assertEqual(kind, "missing_translation")
        self.assertIn("ប្រយោគ 1", reason)


if __name__ == "__main__":
    unittest.main(verbosity=2)
