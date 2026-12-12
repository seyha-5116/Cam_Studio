"""CamDub Studio v3.0 backend regression tests.

Covers the 2026-12-12 incidents:
- Start always failed with "error port 8000" (uncached heavy health
  probes + torch import on the event loop + synchronous dispatch).
- AI check 500: one bad batch reply aborted the whole repair, saving
  nothing.
- Expired-workspace cleanup deleted a ready/unexported movie's source,
  background and most voice clips (project 21_).
- Coverage claimed 1.0/missing 0 from DB text while files were gone.
- Recovery: re-link source, adopt surviving clips, regenerate only
  missing/zero-byte/silent voice.

Run from backend/:  python -m pytest tests/test_v3_backend.py -q
"""
from __future__ import annotations

import asyncio
import io
import json
import math
import os
import struct
import sys
import tempfile
import time
import unittest
import wave
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import db  # noqa: E402
import jobs  # noqa: E402
import main  # noqa: E402
import router  # noqa: E402
from pipeline import verify as verify_pipeline  # noqa: E402
from pipeline.base import project_dir  # noqa: E402

KM = "គាត់មានលុយច្រើនណាស់"
KM_FIXED = "គាត់មានលុយ 5000000 រៀល"


def write_wav(path: Path, *, amplitude: int = 10000, seconds: float = 0.5) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    rate = 16000
    frames = int(rate * seconds)
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(
            b"".join(
                struct.pack("<h", int(amplitude * math.sin(i / 10)))
                for i in range(frames)
            )
        )
    return path


class V3Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        # Temp root on the workspace disk: /tmp in the VM is 512 MB,
        # smaller than the workspace-size estimate margin.
        cls._root = Path(
            tempfile.mkdtemp(
                prefix="camdub-v3-tests-",
                dir=str(Path(__file__).resolve().parents[2]),
            )
        )
        cls._original_db_path = db.DB_PATH
        db.DB_PATH = cls._root / "test.db"
        db.init_db()
        db.save_settings({"temp_dir": str(cls._root / "temp"), "retention_hours": 24})

    @classmethod
    def tearDownClass(cls) -> None:
        db.DB_PATH = cls._original_db_path
        import shutil

        shutil.rmtree(cls._root, ignore_errors=True)

    def make_project(self, *, status: str = "ready", duration: float = 100.0) -> dict:
        project = db.create_project(
            title="v3 test", source_type="upload", duration=duration,
            storage_root=str(self._root / "temp"),
        )
        db.update_project(project["id"], status=status)
        return db.get_project(project["id"])

    def add_segments(self, project_id: str, count: int, **overrides) -> list[dict]:
        segments = []
        for idx in range(count):
            seg = {
                "idx": idx,
                "start": idx * 2.0,
                "end": idx * 2.0 + 1.5,
                "text_zh": "他有500万",
                "text_km_draft": KM,
                "text_km_final": KM,
                "speaker_id": None,
                "tts_path": None,
                "tts_status": "pending",
                "non_dialogue": 0,
            }
            seg.update(overrides)
            segments.append(seg)
        db.insert_segments(project_id, segments)
        return db.get_segments(project_id)


class VersionTests(V3Base):
    def test_version_is_3_0_0(self) -> None:
        self.assertEqual(main.APP_VERSION, "3.0.0")
        self.assertEqual(main.app.version, "3.0.0")


class CleanupSafetyTests(V3Base):
    def _age_project(self, project_id: str, days: int = 10) -> None:
        old = time.strftime(
            "%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - days * 86400)
        )
        with db.connect() as conn:
            conn.execute(
                "UPDATE projects SET updated_at = ? WHERE id = ?",
                (old, project_id),
            )
        folder = project_dir(project_id)
        stamp = time.time() - days * 86400
        os.utime(folder, (stamp, stamp))

    def test_cleanup_never_deletes_ready_unexported_project(self) -> None:
        project = self.make_project(status="ready")
        folder = project_dir(project["id"])
        (folder / "source.mp4").write_bytes(b"movie")
        write_wav(folder / "tts" / "seg_0.wav")
        self._age_project(project["id"])
        result = main.cleanup_expired_workspaces()
        self.assertTrue((folder / "source.mp4").exists())
        self.assertTrue((folder / "tts" / "seg_0.wav").exists())
        self.assertGreaterEqual(result["skipped_unexported"], 1)

    def test_cleanup_never_deletes_paused_or_failed_project(self) -> None:
        for status in ("paused", "failed", "processing", "queued"):
            project = self.make_project(status=status)
            folder = project_dir(project["id"])
            (folder / "source.mp4").write_bytes(b"movie")
            self._age_project(project["id"])
            main.cleanup_expired_workspaces()
            self.assertTrue(
                (folder / "source.mp4").exists(), f"{status} project was deleted"
            )

    def test_cleanup_deletes_only_expired_exported_project(self) -> None:
        fresh = self.make_project(status="exported")
        fresh_folder = project_dir(fresh["id"])
        (fresh_folder / "source.mp4").write_bytes(b"movie")
        old = self.make_project(status="exported")
        old_folder = project_dir(old["id"])
        (old_folder / "source.mp4").write_bytes(b"movie")
        self._age_project(old["id"])
        result = main.cleanup_expired_workspaces()
        self.assertTrue((fresh_folder / "source.mp4").exists())
        self.assertFalse(old_folder.exists())
        self.assertGreaterEqual(result["cleaned"], 1)

    def test_cleanup_keeps_orphan_folders(self) -> None:
        orphan = self._root / "temp" / "projects" / "prj_orphan0001"
        orphan.mkdir(parents=True, exist_ok=True)
        (orphan / "source.mp4").write_bytes(b"only copy")
        result = main.cleanup_expired_workspaces()
        self.assertTrue((orphan / "source.mp4").exists())
        self.assertGreaterEqual(result["orphans_kept"], 1)

    def test_manual_cleanup_skips_unexported(self) -> None:
        project = self.make_project(status="ready")
        folder = project_dir(project["id"])
        (folder / "source.mp4").write_bytes(b"movie")
        result = main.cleanup_now()
        self.assertTrue((folder / "source.mp4").exists())
        self.assertGreaterEqual(result["skipped_unexported"], 1)

    def test_cleanup_one_unexported_requires_confirm(self) -> None:
        project = self.make_project(status="ready")
        folder = project_dir(project["id"])
        (folder / "source.mp4").write_bytes(b"movie")
        with self.assertRaises(main.HTTPException) as ctx:
            main.cleanup_one_project(project["id"])
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertTrue((folder / "source.mp4").exists())


class CoverageHonestyTests(V3Base):
    def test_coverage_reports_missing_files_not_100_percent(self) -> None:
        project = self.make_project(status="ready")
        segments = self.add_segments(project["id"], 4)
        for seg in segments:
            db.update_segment(
                seg["id"],
                text_km_final=KM_FIXED,
                tts_path=f"projects/{project['id']}/tts/seg_{seg['idx']}.wav",
                tts_status="ready",
            )
        # Only one clip actually exists on disk; no source at all.
        write_wav(project_dir(project["id"]) / "tts" / "seg_0.wav")
        result = main.project_coverage(project["id"])
        self.assertEqual(result["voice_total"], 4)
        self.assertEqual(result["voice_present"], 1)
        self.assertEqual(result["voice_missing"], 3)
        self.assertEqual(result["voice_missing_line_numbers"], [2, 3, 4])
        self.assertFalse(result["source_present"])
        self.assertFalse(result["background_present"])
        self.assertTrue(result["blocking"])

    def test_coverage_counts_adoptable_clip_with_cleared_ref(self) -> None:
        project = self.make_project(status="ready")
        self.add_segments(project["id"], 2, text_km_final=KM_FIXED)
        write_wav(project_dir(project["id"]) / "tts" / "seg_0.wav")
        write_wav(project_dir(project["id"]) / "tts" / "seg_1.wav")
        (project_dir(project["id"]) / "source.mp4").write_bytes(b"movie")
        result = main.project_coverage(project["id"])
        self.assertEqual(result["voice_missing"], 0)
        self.assertEqual(result["voice_adoptable"], 2)
        self.assertTrue(result["source_present"])

    def test_missing_audio_gate_rejects_zero_and_silent(self) -> None:
        project = self.make_project(status="ready")
        segments = self.add_segments(project["id"], 3, text_km_final=KM_FIXED)
        folder = project_dir(project["id"]) / "tts"
        write_wav(folder / "seg_0.wav")  # real voice
        (folder / "seg_1.wav").parent.mkdir(parents=True, exist_ok=True)
        (folder / "seg_1.wav").write_bytes(b"")  # zero-byte
        write_wav(folder / "seg_2.wav", amplitude=0)  # silent
        missing = main._missing_audio_segments(project["id"], segments)
        self.assertEqual([seg["idx"] for seg in missing], [1, 2])


class AiRepairResilienceTests(V3Base):
    def _reply(self, batch_idx: list[int], action: str = "fix") -> str:
        return json.dumps(
            {
                "segments": {
                    str(idx): {"action": action, "text": KM_FIXED, "reason": "ok"}
                    for idx in batch_idx
                }
            }
        )

    def test_one_bad_batch_never_aborts_repair_and_progress_is_saved(self) -> None:
        project = self.make_project(status="ready")
        self.add_segments(project["id"], 24)  # 3 batches of 8, numbers-flagged
        calls = {"n": 0}

        async def fake_complete(prompt, system, settings, retries=None):
            calls["n"] += 1
            if calls["n"] == 1:
                return self._reply(list(range(0, 8)))
            if calls["n"] in (2, 3):
                return "this is not json at all"
            return self._reply(list(range(16, 24)))

        with patch.object(
            verify_pipeline.llm, "complete", side_effect=fake_complete
        ):
            result = asyncio.run(
                verify_pipeline.review_flagged_segments(project["id"], {})
            )
        self.assertEqual(result["changed"], 16)
        self.assertEqual(len(result["failed_batches"]), 1)
        self.assertEqual(result["failed_batches"][0]["line_numbers"], list(range(9, 17)))
        self.assertEqual(len(result["failed_segment_ids"]), 8)
        self.assertEqual(result["remaining"], 8)
        stored = db.get_segments(project["id"])
        self.assertEqual(stored[0]["text_km_final"], KM_FIXED)
        self.assertEqual(stored[23]["text_km_final"], KM_FIXED)
        self.assertEqual(stored[8]["text_km_final"], KM)  # failed batch untouched

        # Retry-failed-only: exactly the failed segment ids.
        async def fake_retry(prompt, system, settings, retries=None):
            return self._reply(list(range(8, 16)))

        with patch.object(
            verify_pipeline.llm, "complete", side_effect=fake_retry
        ):
            retry = asyncio.run(
                verify_pipeline.review_flagged_segments(
                    project["id"], {},
                    only_segment_ids=result["failed_segment_ids"],
                )
            )
        self.assertEqual(retry["changed"], 8)
        self.assertEqual(retry["remaining"], 0)
        self.assertEqual(retry["failed_batches"], [])

    def test_provider_failure_returns_structured_result_not_raise(self) -> None:
        project = self.make_project(status="ready")
        self.add_segments(project["id"], 8)

        async def dead(prompt, system, settings, retries=None):
            raise RuntimeError("provider unreachable")

        with patch.object(verify_pipeline.llm, "complete", side_effect=dead):
            result = asyncio.run(
                verify_pipeline.review_flagged_segments(project["id"], {})
            )
        self.assertFalse(result["ok"])
        self.assertEqual(len(result["failed_batches"]), 1)
        self.assertEqual(result["failed_batches"][0]["error_kind"], "provider_error")
        self.assertTrue(result["error_km"])


class StartFastTests(V3Base):
    def test_start_queues_and_returns_fast(self) -> None:
        project = self.make_project(status="queued")
        health = {"start_blockers": [], "llm_blocker": None}
        with (
            patch.object(main, "_project_start_health", new=AsyncMock(return_value=health)),
            patch.object(main.router, "enqueue", return_value={"queued": True, "position": 1}),
            patch.object(main.router, "dispatch_once", return_value={"started": [project["id"]]}),
        ):
            started = time.monotonic()
            result = asyncio.run(main.start_project(project["id"], main.StartBody()))
            elapsed = time.monotonic() - started
        self.assertTrue(result["ok"])
        self.assertEqual(result["status"], "queued")
        self.assertLess(elapsed, 2.0)

    def test_start_failure_is_structured_khmer_not_bare_500(self) -> None:
        project = self.make_project(status="queued")
        health = {"start_blockers": [], "llm_blocker": None}
        with (
            patch.object(main, "_project_start_health", new=AsyncMock(return_value=health)),
            patch.object(main.router, "enqueue", side_effect=RuntimeError("db locked")),
        ):
            with self.assertRaises(main.HTTPException) as ctx:
                asyncio.run(main.start_project(project["id"], main.StartBody()))
        self.assertEqual(ctx.exception.detail["code"], "START_FAILED")
        self.assertTrue(ctx.exception.detail["message"])

    def test_health_probes_are_cached(self) -> None:
        main._HEALTH_PROBE_CACHE.update(at=0.0, value=None)
        ffmpeg_ok = unittest.mock.Mock(return_value={"ok": False})
        with (
            patch.object(main.media, "ffmpeg_ok", ffmpeg_ok),
            patch.object(main.media, "ffprobe_ok", return_value={"ok": True}),
            patch.object(main.media, "ytdlp_status", return_value={"ok": True}),
            patch.object(main.stt_provider, "import_status", return_value={"ok": True}),
            patch.object(main.stt_provider, "cuda_runtime_status", return_value={"available": False}),
            patch.object(main.diarize_pipeline, "available", return_value=True),
            patch.object(main.tts_edge, "available", return_value=True),
            patch.object(main, "hardware", return_value={"cpu_cores": 4}),
        ):
            main._heavy_health_probes()
            main._heavy_health_probes()
        self.assertEqual(ffmpeg_ok.call_count, 1)
        main._HEALTH_PROBE_CACHE.update(at=0.0, value=None)

    def test_jobs_start_works_from_worker_thread(self) -> None:
        project = self.make_project(status="queued")

        async def noop(project_id: str) -> None:
            return None

        async def scenario() -> bool:
            jobs.set_event_loop()
            with patch.object(jobs, "run_pipeline", noop):
                started = await asyncio.to_thread(jobs.start, project["id"])
                await asyncio.sleep(0.2)
                return started

        self.assertTrue(asyncio.run(scenario()))


class RouterDispatchTests(V3Base):
    def test_dispatch_starts_oldest_queued(self) -> None:
        project = self.make_project(status="queued")
        result = router.enqueue(project["id"])
        self.assertTrue(result["queued"])
        with patch.object(router.jobs, "start", return_value=True) as start:
            summary = router.dispatch_once()
        self.assertEqual(summary["started"], [project["id"]])
        start.assert_called_once()
        status = router.get_status()
        self.assertEqual(status["max_concurrent"], 1)
        self.assertIn(status["device"], {"cuda", "cpu"})


class RecoveryTests(V3Base):
    def test_voice_recovery_plan_selection(self) -> None:
        project = self.make_project(status="ready")
        segments = self.add_segments(project["id"], 5, text_km_final=KM_FIXED)
        folder = project_dir(project["id"]) / "tts"
        # seg 0: ready with DB ref; seg 1: adoptable (ref cleared);
        # seg 2: zero-byte; seg 3: silent; seg 4: missing entirely.
        write_wav(folder / "seg_0.wav")
        db.update_segment(
            segments[0]["id"],
            tts_path=f"projects/{project['id']}/tts/seg_0.wav",
            tts_status="ready",
        )
        write_wav(folder / "seg_1.wav")
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "seg_2.wav").write_bytes(b"")
        write_wav(folder / "seg_3.wav", amplitude=0)
        plan = main._voice_recovery_plan(project["id"], db.get_segments(project["id"]))
        self.assertEqual([s["idx"] for s in plan["ready"]], [0])
        self.assertEqual([s["idx"] for s, _ in plan["adoptable"]], [1])
        self.assertEqual([s["idx"] for s in plan["missing"]], [2, 3, 4])

    def test_recover_voice_adopts_and_synthesizes_only_missing(self) -> None:
        project = self.make_project(status="ready")
        segments = self.add_segments(project["id"], 3, text_km_final=KM_FIXED)
        folder = project_dir(project["id"]) / "tts"
        write_wav(folder / "seg_0.wav")  # adoptable
        synthesized: list[int] = []

        async def fake_synthesize(project_id, seg, voice, preset, settings):
            synthesized.append(seg["idx"])
            clip = write_wav(folder / f"seg_{seg['idx']}.wav")
            return f"projects/{project_id}/tts/{clip.name}", 0.5

        async def scenario() -> dict:
            with patch.object(main, "synthesize_one", side_effect=fake_synthesize):
                await main._run_voice_recovery(project["id"])
            return dict(main._RECOVERY_JOBS[project["id"]])

        job = asyncio.run(scenario())
        self.assertEqual(job["status"], "done")
        self.assertEqual(job["adopted"], 1)
        self.assertEqual(job["generated"], 2)
        self.assertEqual(sorted(synthesized), [1, 2])  # seg 0 never regenerated
        stored = db.get_segments(project["id"])
        self.assertTrue(all(s["tts_path"] for s in stored))
        self.assertTrue(all(s["tts_status"] == "ready" for s in stored))

    def test_recover_voice_dry_run_counts(self) -> None:
        project = self.make_project(status="ready")
        self.add_segments(project["id"], 2, text_km_final=KM_FIXED)
        write_wav(project_dir(project["id"]) / "tts" / "seg_0.wav")
        result = asyncio.run(
            main.recover_voice(project["id"], main.RecoverVoiceBody(dry_run=True))
        )
        self.assertEqual(result["status"], "dry_run")
        self.assertEqual(result["adoptable"], 1)
        self.assertEqual(result["missing"], 1)
        self.assertEqual(result["missing_line_numbers"], [2])

    def _upload(self, name: str, data: bytes = b"fake-video"):
        from fastapi import UploadFile

        return UploadFile(filename=name, file=io.BytesIO(data))

    def test_relink_source_preserves_script_and_restores_file(self) -> None:
        project = self.make_project(status="ready", duration=100.0)
        self.add_segments(project["id"], 2, text_km_final=KM_FIXED)
        with patch.object(
            main.media, "probe", return_value={"duration": 101.0, "has_audio": True}
        ):
            result = asyncio.run(
                main.relink_source(project["id"], file=self._upload("movie.mp4"))
            )
        self.assertTrue(result["ok"])
        self.assertTrue(result["background_needed"])
        self.assertTrue((project_dir(project["id"]) / "source.mp4").exists())
        stored = db.get_project(project["id"])
        self.assertEqual(stored["source_path"], "source.mp4")
        self.assertEqual(len(db.get_segments(project["id"])), 2)

    def test_relink_source_refuses_wrong_duration(self) -> None:
        project = self.make_project(status="ready", duration=3600.0)
        folder = project_dir(project["id"])
        (folder / "source.mp4").write_bytes(b"original")
        with patch.object(
            main.media, "probe", return_value={"duration": 60.0, "has_audio": True}
        ):
            with self.assertRaises(main.HTTPException) as ctx:
                asyncio.run(
                    main.relink_source(project["id"], file=self._upload("wrong.mp4"))
                )
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertEqual(ctx.exception.detail["code"], "DURATION_MISMATCH")
        self.assertEqual((folder / "source.mp4").read_bytes(), b"original")


if __name__ == "__main__":
    unittest.main()
