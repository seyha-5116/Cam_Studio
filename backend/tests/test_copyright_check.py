"""Unit tests for backend/pipeline/copyright.py (Phase 1).

Stdlib ``unittest`` only. The module under test has no imports outside
the stdlib, so it is imported directly from the authored fix folder —
never from the cloned repo.
"""
from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from pipeline.copyright import DISCLAIMER_KM, assess_copyright_risk


def _project(**overrides):
    base = {
        "id": "p1",
        "title": "រឿងសាកល្បង",
        "source_type": "upload",
        "source_url": None,
        "duration": 600,
        "rights_confirmed": 1,
        "source_meta": {"uploader": "ខ្ញុំ", "duration": 600},
    }
    base.update(overrides)
    return base


def _check(result, check_id):
    return next(c for c in result["checks"] if c["id"] == check_id)


class TestCopyrightRisk(unittest.TestCase):
    def test_own_upload_rights_confirmed_is_low(self):
        result = assess_copyright_risk(_project())
        self.assertEqual(result["risk_level"], "low")
        self.assertLess(result["score"], 30)
        self.assertEqual(_check(result, "rights")["status"], "pass")

    def test_url_long_drama_no_rights_is_high(self):
        result = assess_copyright_risk(
            _project(
                source_type="url",
                source_url="https://www.youtube.com/watch?v=abc123",
                duration=2700,  # 45 នាទី = ភាគពេញ
                rights_confirmed=0,
                source_meta={
                    "uploader": "Drama Channel",
                    "webpage_url": "https://www.youtube.com/watch?v=abc123",
                    "duration": 2700,
                },
            )
        )
        self.assertEqual(result["risk_level"], "high")
        self.assertGreaterEqual(result["score"], 60)
        self.assertEqual(_check(result, "rights")["status"], "fail")
        self.assertEqual(_check(result, "duration")["status"], "fail")
        self.assertTrue(result["reasons_km"])
        self.assertTrue(result["guidance_km"])

    def test_short_clip_rights_confirmed_is_low_or_medium(self):
        result = assess_copyright_risk(
            _project(duration=120, source_meta={"uploader": "ខ្ញុំ", "duration": 120})
        )
        self.assertIn(result["risk_level"], ("low", "medium"))
        self.assertEqual(_check(result, "duration")["status"], "pass")

    def test_original_audio_raises_risk(self):
        without = assess_copyright_risk(_project(), {"original_volume": 0})
        with_audio = assess_copyright_risk(
            _project(), {"original_volume": 0.12, "include_source": False}
        )
        with_source = assess_copyright_risk(
            _project(), {"original_volume": 0, "include_source": True}
        )
        self.assertGreater(with_audio["score"], without["score"])
        self.assertGreater(with_source["score"], without["score"])
        self.assertEqual(_check(with_audio, "original_audio")["status"], "warn")
        self.assertEqual(_check(with_source, "original_audio")["status"], "warn")

    def test_unknown_uploader_is_warn(self):
        result = assess_copyright_risk(
            _project(
                source_type="url",
                source_url="https://example.com/video/1",
                rights_confirmed=1,
                source_meta={},
            )
        )
        self.assertEqual(_check(result, "uploader")["status"], "warn")
        self.assertIn("មិនដឹង", _check(result, "uploader")["detail_km"])

    def test_demo_project_is_low(self):
        result = assess_copyright_risk(
            _project(source_type="demo", rights_confirmed=0, duration=120)
        )
        self.assertEqual(result["risk_level"], "low")
        self.assertEqual(_check(result, "rights")["status"], "pass")

    def test_no_rights_is_high_even_for_short_upload(self):
        result = assess_copyright_risk(_project(rights_confirmed=0, duration=120))
        self.assertEqual(result["risk_level"], "high")
        self.assertEqual(_check(result, "rights")["status"], "fail")

    def test_disclaimer_always_present(self):
        result = assess_copyright_risk(_project())
        self.assertEqual(result["disclaimer_km"], DISCLAIMER_KM)
        self.assertIn("មិនអាចធានា", result["disclaimer_km"])
        self.assertIn("មិនបានលុបសិទ្ធិ", result["disclaimer_km"])

    def test_source_meta_as_json_string(self):
        result = assess_copyright_risk(
            _project(
                source_type="url",
                source_url="https://www.iqiyi.com/v_abc.html",
                rights_confirmed=1,
                source_meta='{"uploader": "iQIYI", "duration": 2700}',
                duration=2700,
            )
        )
        self.assertEqual(_check(result, "source")["status"], "fail")
        self.assertIn("iQIYI", _check(result, "uploader")["detail_km"])

    def test_score_is_bounded(self):
        result = assess_copyright_risk(
            _project(
                source_type="url",
                source_url="https://www.youtube.com/watch?v=x",
                duration=3600,
                rights_confirmed=0,
                source_meta={"duration": 3600},
            ),
            {"include_source": True, "original_volume": 1},
        )
        self.assertGreaterEqual(result["score"], 0)
        self.assertLessEqual(result["score"], 100)


if __name__ == "__main__":
    unittest.main()
