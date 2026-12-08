"""Unit tests for the API-key fixes (2026-11-29).

John's report: "I always change to a new API key, why is always this?"
Two root causes, both fixed here:

1. ``providers.llm.is_live`` checked only the *active* provider, so a
   saved Gemini key was invisible while the selector still said Demo
   (or Ollama while Ollama was down): every screen kept reporting
   "no API key" even though Translate itself already falls back across
   providers (P1). ``is_live`` now counts a key saved for ANY provider.
2. A 429 from Google stores a ``retry_at`` cooldown (retryDelay, e.g.
   62921s) in ``job_state`` and every Start/Resume refuses while it is
   active. ``db.clear_rate_limit_cooldowns`` clears it, and the two
   settings-save endpoints call it when a saved API key value changes
   or the active provider switches, so a NEW key unblocks Resume at
   once instead of waiting out the old key's cooldown.

Stdlib ``unittest`` only, temp SQLite DB, no network (Ollama checks hit
127.0.0.1:11434 with a 0.35s timeout and fail fast where nothing listens).
"""
from __future__ import annotations

import sys
import tempfile
import time
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

# NOTE: no sys.modules stubs here on purpose. This file is collected
# FIRST (alphabetical order), and inserting a fake "pipeline.demo_data"
# before the real "pipeline" package is imported breaks later imports
# of pipeline.* ("cannot import name ... from 'pipeline.base' (unknown
# location)"). In the full repo every sibling module is real, so plain
# imports are correct; the other test files already stub only when a
# module is genuinely missing.
import db  # noqa: E402
import jobs  # noqa: E402
from providers import llm as llm_provider  # noqa: E402


class IsLiveTests(unittest.TestCase):
    """is_live counts a key saved for ANY provider, not only the active one."""

    def test_demo_provider_with_gemini_key_is_live(self):
        # The reported bug: selector still "demo", Gemini key saved.
        self.assertTrue(llm_provider.is_live({"llm_provider": "demo", "gemini_api_key": "AIza-TEST-KEY"}))

    def test_demo_provider_without_any_key_is_not_live(self):
        self.assertFalse(llm_provider.is_live({"llm_provider": "demo"}))

    def test_gemini_active_with_gemini_key_is_live(self):
        self.assertTrue(llm_provider.is_live({"llm_provider": "gemini", "gemini_api_key": "AIza-TEST-KEY"}))

    def test_gemini_active_without_key_but_claude_key_is_live(self):
        # Translate falls back to Claude, so the status must agree.
        self.assertTrue(llm_provider.is_live({"llm_provider": "gemini", "claude_api_key": "sk-ant-test"}))

    def test_gemini_active_without_any_key_is_not_live(self):
        self.assertFalse(llm_provider.is_live({"llm_provider": "gemini"}))

    def test_ollama_active_unreachable_but_gemini_key_is_live(self):
        # Ollama is down in this environment; the saved key still counts.
        self.assertTrue(llm_provider.is_live({"llm_provider": "ollama", "gemini_api_key": "AIza-TEST-KEY"}))

    def test_claude_active_with_claude_key_is_live(self):
        self.assertTrue(llm_provider.is_live({"llm_provider": "claude", "claude_api_key": "sk-ant-test"}))

    def test_unknown_provider_without_keys_is_not_live(self):
        self.assertFalse(llm_provider.is_live({"llm_provider": "demo", "gemini_api_key": ""}))


class ClearCooldownTests(unittest.TestCase):
    """clear_rate_limit_cooldowns unblocks Resume without losing progress."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self._orig_db_path = db.DB_PATH
        db.DB_PATH = Path(self._tmp.name) / "khmerdub.db"
        db.init_db()

    def tearDown(self):
        db.DB_PATH = self._orig_db_path
        self._tmp.cleanup()

    def _pause_with_cooldown(self, project_id, seconds=62921):
        db.set_job_state(
            project_id,
            status="paused",
            error="LLM_QUOTA",
            error_code="RATE_LIMITED",
            retry_at=time.time() + seconds,
        )

    def test_cooldown_blocks_then_clear_unblocks(self):
        self._pause_with_cooldown("prj_cool")
        self.assertGreater(jobs.cooldown_remaining("prj_cool"), 60000)
        cleared = db.clear_rate_limit_cooldowns()
        self.assertEqual(cleared, 1)
        self.assertEqual(jobs.cooldown_remaining("prj_cool"), 0)

    def test_clear_keeps_job_row_and_progress(self):
        self._pause_with_cooldown("prj_keep")
        db.clear_rate_limit_cooldowns()
        state = db.get_job_state("prj_keep")
        self.assertIsNotNone(state)
        self.assertEqual(state.get("status"), "paused")
        self.assertEqual(state.get("error_code"), "RATE_LIMITED")
        self.assertIsNone(state.get("retry_at"))

    def test_clear_returns_zero_when_nothing_cooling_down(self):
        db.set_job_state("prj_idle", status="idle")
        self.assertEqual(db.clear_rate_limit_cooldowns(), 0)

    def test_clear_only_touches_rows_with_retry_at(self):
        self._pause_with_cooldown("prj_a", seconds=100)
        self._pause_with_cooldown("prj_b", seconds=200)
        db.set_job_state("prj_c", status="paused", error_code="MISSING_KEY")
        self.assertEqual(db.clear_rate_limit_cooldowns(), 2)
        self.assertEqual(jobs.cooldown_remaining("prj_a"), 0)
        self.assertEqual(jobs.cooldown_remaining("prj_b"), 0)


if __name__ == "__main__":
    unittest.main()
