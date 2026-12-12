"""Fast, offline unit tests for G1-G13 helpers.

Run from backend/:  python -m unittest discover -s tests -v
"""
from __future__ import annotations

import asyncio
import io
import json
import math
import struct
import sys
import tempfile
import unittest
import wave
import zipfile
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import numpy as np
from starlette.requests import Request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import db  # noqa: E402
import jobs  # noqa: E402
import main  # noqa: E402
from providers import media, stt as stt_provider, tts_edge  # noqa: E402
from jobs import STAGE_KEYS, _merge_states, _weight_before, initial_states  # noqa: E402
from pipeline.base import project_dir  # noqa: E402
from pipeline.chunker import plan_chunks  # noqa: E402
from pipeline.ingest import _duration_with_fallback  # noqa: E402
from pipeline.stt import chunks_in_range, classify_non_dialogue  # noqa: E402
from pipeline import diarize as diarize_pipeline  # noqa: E402
from pipeline import refine as refine_pipeline  # noqa: E402
from pipeline import separate as separate_pipeline  # noqa: E402
from pipeline import timing as timing_pipeline  # noqa: E402
from pipeline import tts as tts_pipeline  # noqa: E402
from pipeline import translate as translate_pipeline  # noqa: E402
from pipeline import verify as verify_pipeline  # noqa: E402
from pipeline.verify import coverage_of  # noqa: E402
from providers.llm_errors import LLMError, from_status  # noqa: E402
from providers.media import _duration_from_ffmpeg_output  # noqa: E402
from utils.audio import write_srt  # noqa: E402
from utils.estimate import MODEL_DOWNLOAD_MB, estimate, hardware, language_vote, recommend_whisper  # noqa: E402
from utils.title import clean_title  # noqa: E402
from utils.storage import estimate_workspace_bytes, storage_snapshot  # noqa: E402


def setUpModule() -> None:
    """Point the DB at a fresh temp file with all tables.

    Most pipeline tests mock db access, but a few code paths (translate
    checkpoints, settings reads, project lookups) still hit SQLite. They
    used to pass only because the repo had a khmerdub.db lying around;
    without one SQLite creates an empty file and every query fails with
    "no such table". ApiRegressionTests manages its own temp DB on top
    of this one (it saves and restores DB_PATH itself).
    """
    global _MODULE_DB_DIR, _ORIGINAL_DB_PATH
    _MODULE_DB_DIR = tempfile.TemporaryDirectory()
    _ORIGINAL_DB_PATH = db.DB_PATH
    db.DB_PATH = Path(_MODULE_DB_DIR.name) / "test.db"
    db.init_db()


def tearDownModule() -> None:
    db.DB_PATH = _ORIGINAL_DB_PATH
    _MODULE_DB_DIR.cleanup()


def _write_loud_wav(path: Path) -> Path:
    """Real audible clip: the v3.0 voice gate listens, fake bytes fail."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(
            b"".join(
                struct.pack("<h", int(10000 * math.sin(i / 10)))
                for i in range(8000)
            )
        )
    return path


class TitleTests(unittest.TestCase):
    def test_strips_upload_junk(self) -> None:
        raw = "【高清】烟火人家 第04集 [ENG SUB] #shorts 1080p"
        self.assertEqual(clean_title(raw), "烟火人家 第04集")

    def test_keeps_meaningful_brackets(self) -> None:
        self.assertEqual(clean_title("第04集（重逢）"), "第04集（重逢）")

    def test_limits_to_80_on_word_boundary(self) -> None:
        raw = " ".join(["hello"] * 30)
        result = clean_title(raw)
        self.assertLessEqual(len(result), 80)
        self.assertFalse(result.endswith(" "))

    def test_empty(self) -> None:
        self.assertEqual(clean_title(None), "")
        self.assertEqual(clean_title("   "), "")


class EstimateTests(unittest.TestCase):
    def test_workspace_estimate_accounts_for_uncompressed_audio(self) -> None:
        required = estimate_workspace_bytes(100, 6000)
        source_only_estimate = int(100 * 1024 * 1024 * 2.5 + 500 * 1024 * 1024)
        self.assertGreater(required, source_only_estimate)
        self.assertGreater(required, 5 * 1024**3)

    def test_estimate_has_stages_and_positive_total(self) -> None:
        hw = {"cpu_cores": 8, "ram_gb": 16, "gpu": {"name": None, "vram_gb": 0, "cuda": False}}
        data = estimate(duration=600, hw=hw, stt_model="small", llm_live=False)
        self.assertGreater(data["total_seconds"], 0)
        self.assertGreater(data["speech_seconds"], 0)
        self.assertIn("translate", data["stages_seconds"])
        self.assertEqual(data["stt"]["download_mb"], MODEL_DOWNLOAD_MB["small"])
        self.assertFalse(data["llm_live"])

    def test_estimate_uses_current_ai_batch_size(self) -> None:
        hw = {"gpu": {"name": None, "vram_gb": 0, "cuda": False}}
        data = estimate(
            duration=600,
            hw=hw,
            stt_model="small",
            llm_live=True,
            segment_count=31,
        )
        self.assertEqual(data["llm_calls"], 2)

    def test_four_gigabyte_gpu_recommends_small_model(self) -> None:
        hw = {"gpu": {"name": "GTX 1650", "vram_gb": 4.0, "cuda": True}}
        self.assertEqual(recommend_whisper(hw)["model"], "small")

    def test_detected_gpu_is_not_marked_usable_without_cuda_libraries(self) -> None:
        with (
            patch(
                "utils.estimate.subprocess.run",
                return_value=SimpleNamespace(stdout="NVIDIA GeForce GTX 1650, 4096\n"),
            ),
            patch(
                "providers.stt.cuda_runtime_status",
                return_value={"available": False, "detail": "cublas64_12.dll missing"},
            ),
        ):
            hw = hardware()
        self.assertEqual(hw["gpu"]["name"], "NVIDIA GeForce GTX 1650")
        self.assertFalse(hw["gpu"]["cuda"])
        self.assertIn("cublas64_12.dll", hw["gpu"]["runtime_error"])

    def test_language_vote_weighted_majority(self) -> None:
        result = language_vote(
            [
                {"lang": "zh", "confidence": 0.9, "seconds": 600},
                {"lang": "yue", "confidence": 0.8, "seconds": 60},
            ]
        )
        self.assertEqual(result["lang"], "zh")
        self.assertEqual(result["mixed"], False)
        self.assertGreater(result["shares"]["zh"], result["shares"]["yue"])

    def test_language_vote_empty(self) -> None:
        self.assertEqual(language_vote([])["lang"], "unknown")


class LLMErrorTests(unittest.TestCase):
    def test_429_is_quota_and_pauses(self) -> None:
        error = from_status(429, "rate limit", retry_after=12)
        self.assertEqual(error.kind, "quota")
        self.assertEqual(error.paused_reason, "LLM_QUOTA")
        self.assertEqual(error.retry_after, 12)

    def test_auth_and_network(self) -> None:
        self.assertEqual(from_status(401, "unauthorized").kind, "auth")
        self.assertEqual(from_status(503, "down").kind, "network")
        self.assertEqual(LLMError("model", "x").paused_reason, "LLM_MODEL")


class WhisperRuntimeTests(unittest.TestCase):
    def test_auto_compute_uses_float16_on_cuda(self) -> None:
        original_models = dict(stt_provider._MODELS)
        stt_provider._MODELS.clear()
        model = object()
        try:
            with (
                patch(
                    "providers.stt.cuda_runtime_status",
                    return_value={"available": True, "device_count": 1},
                ),
                patch("faster_whisper.WhisperModel", return_value=model) as whisper_model,
            ):
                result = stt_provider.get_model("small", "auto", "auto")

            self.assertIs(result, model)
            whisper_model.assert_called_once_with(
                "small", device="auto", compute_type="float16"
            )
        finally:
            stt_provider._MODELS.clear()
            stt_provider._MODELS.update(original_models)

    def test_transcribe_window_decodes_only_requested_window(self) -> None:
        audio = np.zeros(16000, dtype=np.float32)
        rows = [{"start": 0.0, "end": 1.0, "text": "សួស្តី"}]
        with (
            patch.object(stt_provider, "_decode_audio", return_value=audio) as decode,
            patch.object(stt_provider, "_transcribe_samples", return_value=rows) as samples,
        ):
            result = stt_provider.transcribe_window(
                Path("full.wav"), start=120.0, duration=120.0, language="zh"
            )

        self.assertEqual(result, rows)
        decode.assert_called_once_with(Path("full.wav"), start=120.0, duration=120.0)
        self.assertIs(samples.call_args.args[0], audio)

    def test_samples_use_greedy_decoding(self) -> None:
        audio = np.zeros(16000, dtype=np.float32)
        with patch.object(stt_provider, "_transcribe", return_value=([], object())) as transcribe:
            stt_provider._transcribe_samples(audio, language="zh")

        options = transcribe.call_args.kwargs
        self.assertEqual(options["beam_size"], 1)
        self.assertEqual(options["temperature"], 0.0)
        self.assertFalse(options["word_timestamps"])

    def test_auto_device_uses_cpu_when_cuda_runtime_is_unavailable(self) -> None:
        original_models = dict(stt_provider._MODELS)
        stt_provider._MODELS.clear()
        model = object()
        try:
            with (
                patch(
                    "providers.stt.cuda_runtime_status",
                    return_value={"available": False, "detail": "missing DLL"},
                ),
                patch("providers.stt._cpu_model", return_value=(model, "small")) as cpu_model,
                patch("faster_whisper.WhisperModel") as whisper_model,
            ):
                result = stt_provider.get_model("small", "auto", "auto")
            self.assertIs(result, model)
            cpu_model.assert_called_once_with("small")
            whisper_model.assert_not_called()
        finally:
            stt_provider._MODELS.clear()
            stt_provider._MODELS.update(original_models)

    def test_transcribe_reports_inference_progress(self) -> None:
        class FakeModel:
            def transcribe(self, _audio, **_options):
                return iter(
                    [
                        SimpleNamespace(end=2.0),
                        SimpleNamespace(end=10.0),
                    ]
                ), None

        progress: list[float] = []
        with patch("providers.stt.get_model", return_value=FakeModel()):
            segments, _info = stt_provider._transcribe(
                audio=None,
                size="small",
                device="auto",
                compute="int8",
                progress=progress.append,
                duration_seconds=10,
            )
        self.assertEqual(len(segments), 2)
        self.assertEqual(progress, [20.0, 99.0])


class TranslationRetryTests(unittest.TestCase):
    def test_mixed_thai_and_khmer_translation_is_rejected(self) -> None:
        self.assertIsNone(
            translate_pipeline._valid_map(
                {"segments": {"0": "ចោលទៅ ช่างเถอะ"}},
                [{"idx": 0}],
            )
        )

    def test_thai_and_lao_output_is_cleaned_before_validation(self) -> None:
        for draft in ("สวัสดี", "ສະບາຍດີ"):
            cleaned = translate_pipeline.clean_foreign_script(draft)
            self.assertTrue(translate_pipeline.KHMER_RE.search(cleaned))
            self.assertIsNone(translate_pipeline.FOREIGN_SCRIPT_RE.search(cleaned))

    def test_cleaned_translation_map_recovers_thai_script(self) -> None:
        result = translate_pipeline._cleaned_partial_map(
            {"segments": {"0": "สวัสดี"}},
            [{"idx": 0}],
        )
        self.assertIsNotNone(result)
        self.assertNotRegex(result[0], r"[\u0e00-\u0eff]")

    def test_partial_translation_keeps_valid_lines_for_targeted_retry(self) -> None:
        result = translate_pipeline._partial_map(
            {"segments": {"0": "សួស្តី", "1": "សួស្តី ช่างเถอะ", "2": "លាហើយ"}},
            [{"idx": 0}, {"idx": 1}, {"idx": 2}],
        )

        self.assertEqual(result, {0: "សួស្តី", 2: "លាហើយ"})

    def test_prompt_marks_targets_and_source_duration(self) -> None:
        prompt = translate_pipeline._prompt(
            {"style": "drama"},
            [
                {"idx": 0, "start": 0, "end": 1.5, "text_zh": "等一下。"},
                {"idx": 1, "start": 1.5, "end": 3, "text_zh": "你去哪儿？"},
            ],
            [],
            [],
            {1},
        )

        self.assertIn('"target": false', prompt)
        self.assertIn('"target": true', prompt)
        self.assertIn('"duration_seconds": 1.5', prompt)

    def test_translation_uses_fewer_calls_for_long_transcripts(self) -> None:
        segments = [
            {
                "id": idx + 1,
                "idx": idx,
                "text_zh": "中文",
                "text_km_draft": None,
                "text_km_final": None,
                "speaker_id": None,
                "non_dialogue": False,
            }
            for idx in range(31)
        ]
        translated = json.dumps(
            {"segments": {str(idx): "សួស្តី" for idx in range(len(segments))}},
            ensure_ascii=False,
        )

        with (
            patch.object(translate_pipeline, "get_settings", return_value={}),
            patch.object(translate_pipeline, "get_segments", return_value=segments),
            patch.object(translate_pipeline, "get_speakers", return_value=[]),
            patch.object(translate_pipeline, "get_glossary", return_value=[]),
            patch.object(translate_pipeline, "_extract_glossary", new_callable=AsyncMock),
            patch.object(translate_pipeline.llm, "is_live", return_value=True),
            patch.object(
                translate_pipeline.llm,
                "complete",
                new_callable=AsyncMock,
                return_value=translated,
            ) as complete,
            patch.object(translate_pipeline, "update_segment") as update_segment,
        ):
            asyncio.run(
                translate_pipeline.run(
                    {"id": "prj_1234567890", "style": "drama"},
                    AsyncMock(),
                )
            )

        # All 31 lines share one identical source sentence, so only one
        # representative is translated and the rest reuse its translation.
        self.assertEqual(complete.await_count, 1)
        self.assertEqual(update_segment.call_count, len(segments))

    def test_invalid_language_output_is_retried_in_smaller_batches(self) -> None:
        segments = [
            {"idx": idx, "text_zh": "中文", "speaker_id": None}
            for idx in range(4)
        ]

        async def respond(prompt, _system, _settings):
            lines = prompt.split("Lines:\n", 1)[1].split("\n\n", 1)[0].splitlines()
            ids = [json.loads(line)["id"] for line in lines]
            translated = "not Khmer" if len(ids) > 2 else "សួស្តី"
            return json.dumps(
                {"segments": {str(idx): translated for idx in ids}},
                ensure_ascii=False,
            )

        with (
            patch.object(translate_pipeline, "CONTEXT", 0),
            patch.object(translate_pipeline.llm, "complete", side_effect=respond) as complete,
        ):
            result = asyncio.run(
                translate_pipeline._translate_batch(
                    {"style": "drama"}, segments, 0, 4, [], [], {}
                )
            )

        self.assertEqual(result, {idx: "សួស្តី" for idx in range(4)})
        self.assertEqual(complete.call_count, 4)

    def test_single_invalid_line_reports_the_line_number(self) -> None:
        segment = {"idx": 42, "text_zh": "中文", "speaker_id": None}
        with (
            patch.object(translate_pipeline, "CONTEXT", 0),
            patch.object(
                translate_pipeline.llm,
                "complete",
                new_callable=AsyncMock,
                return_value='{"segments":{"42":"not Khmer"}}',
            ) as complete,
        ):
            with self.assertRaisesRegex(RuntimeError, "43"):
                asyncio.run(
                    translate_pipeline._translate_batch(
                        {"style": "drama"}, [segment], 0, 1, [], [], {}
                    )
                )
        self.assertEqual(complete.await_count, 2)


class RefinementBatchTests(unittest.TestCase):
    def test_invalid_large_batch_is_split_to_preserve_valid_refinements(self) -> None:
        batch = [
            {"idx": idx, "text_km_draft": "អត្ថបទដើម"}
            for idx in range(4)
        ]
        replies = [
            '{"lines":{}}',
            '{"lines":{}}',
            '{"lines":{"0":"កែទីមួយ","1":"កែទីពីរ"}}',
            '{"lines":{"2":"កែទីបី","3":"កែទីបួន"}}',
        ]
        with patch.object(
            refine_pipeline.llm,
            "complete",
            new_callable=AsyncMock,
            side_effect=replies,
        ) as complete:
            result = asyncio.run(
                refine_pipeline._refine_batch(batch, "drama", "", {})
            )

        self.assertEqual(
            result,
            {0: "កែទីមួយ", 1: "កែទីពីរ", 2: "កែទីបី", 3: "កែទីបួន"},
        )
        self.assertEqual(complete.await_count, 4)

    def test_refinement_prompt_includes_neighboring_dialogue_and_timing(self) -> None:
        target = {
            "idx": 1,
            "start": 2,
            "end": 3.5,
            "text_zh": "你去哪儿？",
            "text_km_draft": "អ្នកទៅណា?",
        }
        before = {
            "idx": 0,
            "start": 0,
            "end": 1.5,
            "text_zh": "等一下。",
            "text_km_final": "ចាំបន្តិច។",
        }
        after = {
            "idx": 2,
            "start": 4,
            "end": 5,
            "text_zh": "我马上回来。",
            "text_km_draft": "ខ្ញុំនឹងត្រឡប់មកវិញភ្លាមៗ។",
        }
        with patch.object(
            refine_pipeline.llm,
            "complete",
            new_callable=AsyncMock,
            return_value='{"lines":{"1":"អ្នកទៅណា?"}}',
        ) as complete:
            result = asyncio.run(
                refine_pipeline._refine_batch(
                    [target], "drama", "", {}, [before], [after]
                )
            )

        self.assertEqual(result, {1: "អ្នកទៅណា?"})
        prompt = complete.await_args.args[0]
        self.assertIn("context only", prompt)
        self.assertIn("我马上回来", prompt)
        self.assertIn('"duration_seconds": 1.5', prompt)
        self.assertIn("return only these ids", prompt)


class TimingTests(unittest.TestCase):
    def test_tts_duration_requires_a_measured_clip_with_bounded_stretch(self) -> None:
        segment = {"start": 2.0, "end": 3.0}
        self.assertTrue(main._tts_duration_fits(segment, 2.0))
        self.assertFalse(main._tts_duration_fits(segment, 2.05))
        self.assertFalse(main._tts_duration_fits(segment, None))

    def test_segment_windows_extend_into_the_following_pause(self) -> None:
        segments = [
            {"idx": 0, "start": 0.0, "end": 1.0},
            {"idx": 1, "start": 2.0, "end": 3.0},
        ]
        self.assertEqual(
            tts_pipeline.segment_windows(segments), {0: 2.0, 1: 1.0}
        )

    def test_filter_script_option_matches_ffmpeg_generation(self) -> None:
        for version, option in [
            ("7.1.1", "-filter_complex_script"),
            ("9.0.2", "-/filter_complex"),
        ]:
            with patch.object(
                main.subprocess,
                "run",
                return_value=SimpleNamespace(
                    returncode=0,
                    stdout=f"ffmpeg version {version}",
                    stderr="",
                ),
            ):
                self.assertEqual(main._filter_complex_file_option("ffmpeg"), option)

    def test_atempo_filter_fits_clips_and_chains_large_speedups(self) -> None:
        self.assertIsNone(main._atempo_filter(1.0))
        self.assertEqual(main._atempo_filter(1.5), "atempo=1.500000")
        self.assertEqual(
            main._atempo_filter(4.2),
            "atempo=2.0,atempo=2.0,atempo=1.050000",
        )

    def test_audio_mixer_chunks_fan_in_and_preserves_exact_duration(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            clip = root / "clip.mp3"
            background = root / "background.wav"
            _write_loud_wav(clip)
            background.write_bytes(b"background")
            graphs = []
            commands = []

            def fake_run(args, **_kwargs):
                graph_path = Path(args[args.index("-/filter_complex") + 1])
                graph = graph_path.read_text(encoding="utf-8")
                graphs.append(graph)
                commands.append(args)
                self.assertEqual(args.count("-i"), 2)
                duration = float(args[args.index("-t") + 1])
                with wave.open(args[-1], "wb") as output:
                    output.setnchannels(2)
                    output.setsampwidth(2)
                    output.setframerate(main.RENDER_AUDIO_RATE)
                    output.writeframes(
                        b"\x00" * int(duration * main.RENDER_AUDIO_RATE * 4)
                    )
                return SimpleNamespace(returncode=0)

            with (
                patch.object(main, "RENDER_CHUNK_SECONDS", 1),
                patch.object(
                    main,
                    "_filter_complex_file_option",
                    return_value="-/filter_complex",
                ),
                patch.object(main.subprocess, "run", side_effect=fake_run),
            ):
                with tempfile.TemporaryDirectory() as work_dir:
                    rendered = main._render_audio_track(
                        "ffmpeg",
                        [
                            (
                                {
                                    "idx": 0,
                                    "start": 0.1,
                                    "end": 0.5,
                                    "tts_duration": 0.4,
                                },
                                clip,
                            ),
                            (
                                {
                                    "idx": 1,
                                    "start": 1.1,
                                    "end": 1.5,
                                    "tts_duration": 0.4,
                                },
                                clip,
                            ),
                        ],
                        background,
                        2,
                        0.12,
                        Path(work_dir),
                    )

                    with wave.open(str(rendered), "rb") as audio:
                        self.assertEqual(audio.getnframes(), 2 * main.RENDER_AUDIO_RATE)

            self.assertEqual(len(graphs), 2)
            self.assertTrue(all("amix=inputs=2" in graph for graph in graphs))
            self.assertTrue(all("[0:a]" in graph for graph in graphs))
            self.assertTrue(all(str(background) in args for args in commands))
            self.assertTrue(all("atempo=1.000000" not in graph for graph in graphs))

    def test_audio_mixer_caps_acceleration_without_cutting_the_line(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            clip = root / "clip.mp3"
            _write_loud_wav(clip)
            graphs = []

            def fake_run(args, **_kwargs):
                graph_path = Path(args[args.index("-/filter_complex") + 1])
                graphs.append(graph_path.read_text(encoding="utf-8"))
                duration = float(args[args.index("-t") + 1])
                with wave.open(args[-1], "wb") as output:
                    output.setnchannels(2)
                    output.setsampwidth(2)
                    output.setframerate(main.RENDER_AUDIO_RATE)
                    output.writeframes(
                        b"\x00" * int(duration * main.RENDER_AUDIO_RATE * 4)
                    )
                return SimpleNamespace(returncode=0)

            with (
                patch.object(
                    main,
                    "_filter_complex_file_option",
                    return_value="-/filter_complex",
                ),
                patch.object(main.subprocess, "run", side_effect=fake_run),
            ):
                main._render_audio_track(
                    "ffmpeg",
                    [
                        (
                            {
                                "idx": 0,
                                "start": 0,
                                "end": 1,
                                "tts_duration": 2.5,
                            },
                            clip,
                        )
                    ],
                    None,
                    3,
                    0,
                    root / "work",
                )

            self.assertEqual(len(graphs), 1)
            self.assertIn("atempo=2.000000", graphs[0])
            self.assertIn("atrim=start=0.000000:duration=1.250000", graphs[0])

    def test_mp4_uses_background_and_dub_only_and_copies_source_video(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            source = root / "source.mp4"
            clip = root / "clip.mp3"
            background = root / "audio" / "background.wav"
            out_dir = root / "exports"
            source.write_bytes(b"source")
            _write_loud_wav(clip)
            background.parent.mkdir()
            background.write_bytes(b"background")
            out_dir.mkdir()
            captured_graph = {}
            final_commands = []
            audio_commands = []

            def fake_run(args, **_kwargs):
                if Path(args[-1]).suffix == ".wav":
                    audio_commands.append(args)
                    graph_option = args[args.index("-/filter_complex") + 1]
                    captured_graph["text"] = Path(graph_option).read_text(
                        encoding="utf-8"
                    )
                    duration = float(args[args.index("-t") + 1])
                    with wave.open(args[-1], "wb") as output:
                        output.setnchannels(2)
                        output.setsampwidth(2)
                        output.setframerate(main.RENDER_AUDIO_RATE)
                        output.writeframes(
                            b"\x00" * int(duration * main.RENDER_AUDIO_RATE * 4)
                        )
                else:
                    final_commands.append(args)
                    Path(args[-1]).write_bytes(b"rendered")
                return SimpleNamespace(returncode=0)

            with (
                patch.object(main, "ffmpeg_path", return_value="ffmpeg"),
                patch.object(
                    main,
                    "_filter_complex_file_option",
                    return_value="-/filter_complex",
                ),
                patch.object(main, "_source_file", return_value=source),
                patch.object(main, "exports_dir", return_value=out_dir),
                patch.object(main, "project_dir", return_value=root),
                patch.object(main, "resolve_media_file", return_value=clip),
                patch.object(main.media, "has_audio", return_value=True),
                patch.object(main.media, "clip_duration", return_value=3.0),
                patch.object(main.media, "probe_duration", return_value=3.0),
                patch.object(main.subprocess, "run", side_effect=fake_run),
            ):
                rendered = main._render_mp4(
                    {"id": "prj_1234567890"},
                    [{
                        "id": 1,
                        "idx": 0,
                        "start": 1,
                        "end": 2.5,
                        "tts_path": "clip.mp3",
                        "tts_duration": 1.8,
                        "text_km_final": "សួស្តី ខ្ញុំជាចុងភៅ។",
                    }],
                    main.ExportBody(),
                )

            self.assertEqual(rendered, out_dir / "khmerdub_dub.mp4")
            self.assertIn("[0:a]", captured_graph["text"])
            self.assertIn(str(background), audio_commands[0])
            self.assertNotIn(str(source), audio_commands[0])
            self.assertIn("atempo=1.200000", captured_graph["text"])
            self.assertIn("atrim=start=0.000000:duration=1.500000", captured_graph["text"])
            self.assertEqual(len(final_commands), 1)
            self.assertIn("0:v:0", final_commands[0])
            self.assertIn("1:a:0", final_commands[0])
            self.assertNotIn("0:a:0", final_commands[0])
            self.assertIn("copy", final_commands[0])
            self.assertNotIn("libx264", final_commands[0])

    def test_mp4_failure_is_reported_without_replacing_previous_output(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            source = root / "source.mp4"
            clip = root / "clip.mp3"
            out_dir = root / "exports"
            source.write_bytes(b"source")
            _write_loud_wav(clip)
            out_dir.mkdir()
            output = out_dir / "khmerdub_dub.mp4"
            output.write_bytes(b"previous valid render")

            def fake_run(args, **_kwargs):
                if Path(args[-1]).suffix == ".wav":
                    duration = float(args[args.index("-t") + 1])
                    with wave.open(args[-1], "wb") as audio:
                        audio.setnchannels(2)
                        audio.setsampwidth(2)
                        audio.setframerate(main.RENDER_AUDIO_RATE)
                        audio.writeframes(
                            b"\x00" * int(duration * main.RENDER_AUDIO_RATE * 4)
                        )
                    return SimpleNamespace(returncode=0)
                raise main.subprocess.CalledProcessError(
                    1, args, stderr=b"encoder failed"
                )

            with (
                patch.object(main, "ffmpeg_path", return_value="ffmpeg"),
                patch.object(
                    main,
                    "_filter_complex_file_option",
                    return_value="-/filter_complex",
                ),
                patch.object(main, "_source_file", return_value=source),
                patch.object(main, "exports_dir", return_value=out_dir),
                patch.object(main, "project_dir", return_value=root),
                patch.object(main, "resolve_media_file", return_value=clip),
                patch.object(main.media, "has_audio", return_value=False),
                patch.object(main.media, "probe_duration", return_value=1.0),
                patch.object(main.subprocess, "run", side_effect=fake_run),
            ):
                # A failed render reports a 502 (Khmer message; FFmpeg
                # stderr goes to the backend log) and leaves the
                # previous output untouched.
                with self.assertRaises(main.HTTPException) as failure:
                    main._render_mp4(
                        {"id": "prj_1234567890"},
                        [{
                            "idx": 0,
                            "start": 0,
                            "end": 1,
                            "tts_path": "clip.mp3",
                            "tts_duration": 1,
                            "text_km_final": "សួស្តី",
                        }],
                        main.ExportBody(),
                    )
                self.assertEqual(failure.exception.status_code, 502)
                self.assertIn("FFmpeg នាំចេញវីដេអូមិនបានសម្រេច", failure.exception.detail)

            self.assertEqual(output.read_bytes(), b"previous valid render")
            self.assertEqual(list(out_dir.iterdir()), [output])

    def test_mp4_export_requires_a_background_stem_for_original_audio(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            source = root / "source.mp4"
            clip = root / "clip.mp3"
            source.write_bytes(b"source")
            _write_loud_wav(clip)
            with (
                patch.object(main, "ffmpeg_path", return_value="ffmpeg"),
                patch.object(main, "_source_file", return_value=source),
                patch.object(main, "exports_dir", return_value=root / "exports"),
                patch.object(main, "project_dir", return_value=root),
                patch.object(main, "resolve_media_file", return_value=clip),
                patch.object(main.media, "has_audio", return_value=True),
            ):
                with self.assertRaises(main.HTTPException) as missing_stem:
                    main._render_mp4(
                        {"id": "prj_1234567890"},
                        [{
                            "id": 1,
                            "idx": 0,
                            "start": 0,
                            "end": 1,
                            "tts_path": "clip.mp3",
                            "tts_duration": 1,
                            "text_km_final": "សួស្តី",
                        }],
                        main.ExportBody(burn_subtitles=False, quality="original"),
                    )

        self.assertEqual(missing_stem.exception.status_code, 409)
        self.assertIn("សំឡេងដើមនឹងមិនត្រូវបានលាយជាមួយសំឡេងខ្មែរទេ", missing_stem.exception.detail)

class SeparationTests(unittest.TestCase):
    def test_demucs_background_output_is_promoted_atomically(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            source = root / "source.mp4"
            audio_folder = root / "audio"
            source.write_bytes(b"video")
            audio_folder.mkdir()

            def extract(_source, target):
                target.write_bytes(b"stereo input")

            def run_demucs(
                _source, output_dir, device, _model_cache, *, disable_cudnn=False
            ):
                self.assertEqual(device, "cpu")
                stem = output_dir / "htdemucs" / "source_stereo" / "no_vocals.wav"
                stem.parent.mkdir(parents=True)
                stem.write_bytes(b"separated background")
                return stem

            with (
                patch.object(separate_pipeline, "_cuda_available", return_value=False),
                patch.object(
                    separate_pipeline.media, "extract_stereo_audio", side_effect=extract
                ),
                patch.object(
                    separate_pipeline, "_run_demucs_isolated", side_effect=run_demucs
                ),
            ):
                result = separate_pipeline._separate(source, audio_folder)

            self.assertEqual(result, audio_folder / "background.wav")
            self.assertEqual(result.read_bytes(), b"separated background")
            self.assertFalse((audio_folder / "source_stereo.wav").exists())

    def test_demucs_native_cuda_crash_falls_back_to_cpu(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            source = root / "source.mp4"
            audio_folder = root / "audio"
            source.write_bytes(b"video")
            audio_folder.mkdir()
            calls = []

            def extract(_source, target):
                target.write_bytes(b"stereo input")

            def run_demucs(_source, output_dir, device, _cache, *, disable_cudnn=False):
                calls.append((device, disable_cudnn))
                if len(calls) < 3:
                    raise RuntimeError("Could not load symbol cudnnGetLibConfig")
                stem = output_dir / "htdemucs" / "source_stereo" / "no_vocals.wav"
                stem.parent.mkdir(parents=True)
                stem.write_bytes(b"cpu background")
                return stem

            with (
                patch.object(separate_pipeline, "_cuda_available", return_value=True),
                patch.object(
                    separate_pipeline.media, "extract_stereo_audio", side_effect=extract
                ),
                patch.object(
                    separate_pipeline, "_run_demucs_isolated", side_effect=run_demucs
                ),
            ):
                result = separate_pipeline._separate(source, audio_folder)

            self.assertEqual(
                calls,
                [("cuda", False), ("cuda", True), ("cpu", False)],
            )
            self.assertEqual(result.read_bytes(), b"cpu background")

    def test_demucs_invocation_uses_vocal_two_stem_model(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            source = root / "input.wav"
            output = root / "out"
            samples = b"".join(
                struct.pack(
                    "<hh",
                    int(12000 * math.sin(2 * math.pi * 440 * index / 44100)),
                    int(12000 * math.sin(2 * math.pi * 440 * index / 44100)),
                )
                for index in range(44100)
            )
            with wave.open(str(source), "wb") as audio_file:
                audio_file.setnchannels(2)
                audio_file.setsampwidth(2)
                audio_file.setframerate(44100)
                audio_file.writeframes(samples)

            class FakeModel:
                sources = ["drums", "bass", "other", "vocals"]
                samplerate = 44100
                audio_channels = 2

                def cpu(self):
                    return self

                def to(self, _device):
                    return self

                def eval(self):
                    return self

            import torch

            def fake_apply(_model, audio, device):
                self.assertEqual(device, "cpu")
                return torch.stack(
                    [torch.full_like(audio, value) for value in (0.1, 0.2, 0.3, 1.0)]
                )

            with (
                patch.object(
                    separate_pipeline, "_load_demucs_model", return_value=FakeModel()
                ),
                patch.object(
                    separate_pipeline, "_apply_demucs_model", side_effect=fake_apply
                ) as apply_model,
            ):
                stem = separate_pipeline._run_demucs(
                    source, output, "cpu", root / "model-cache"
                )
                self.assertTrue(stem.is_file())
                self.assertGreater(stem.stat().st_size, 44)
                self.assertEqual(apply_model.call_count, 1)


class TTSFailureTests(unittest.TestCase):
    def test_speaker_gender_selects_matching_khmer_voice(self) -> None:
        settings = {
            "tts_voice_female": "km-KH-SreymomNeural",
            "tts_voice_male": "km-KH-PisethNeural",
        }
        self.assertEqual(
            tts_pipeline._voice_for_speaker(
                {"gender": "female", "voice": "km-KH-PisethNeural"}, settings
            ),
            "km-KH-SreymomNeural",
        )
        self.assertEqual(
            tts_pipeline._voice_for_speaker(
                {"gender": "male", "voice": "km-KH-SreymomNeural"}, settings
            ),
            "km-KH-PisethNeural",
        )

    def test_overlong_speech_retries_at_maximum_rate(self) -> None:
        self.assertEqual(tts_pipeline._faster_rate("+8%"), "+38%")

    def test_reusable_audio_requires_ready_status_and_existing_file(self) -> None:
        # The hash argument is gone: refine/verify now reset tts_status to
        # "pending" (and clear tts_path) whenever the text changes, so
        # reuse is decided by status + the file on disk, not by a hash.
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            clip = root / "tts" / "seg_0.wav"
            clip.parent.mkdir()
            clip.write_bytes(b"wav" + b"0" * 600)
            ready = {"tts_status": "ready", "tts_path": "tts/seg_0.wav"}
            self.assertTrue(tts_pipeline._has_reusable_audio(root, ready))
            self.assertFalse(
                tts_pipeline._has_reusable_audio(
                    root, {"tts_status": "pending", "tts_path": "tts/seg_0.wav"}
                )
            )
            self.assertFalse(
                tts_pipeline._has_reusable_audio(
                    root, {"tts_status": "ready", "tts_path": "tts/missing.wav"}
                )
            )
            clip.write_bytes(b"tiny")
            self.assertFalse(tts_pipeline._has_reusable_audio(root, ready))

    def test_retry_after_http_date_is_honoured(self) -> None:
        error = RuntimeError("429")
        retry_at = datetime.now(timezone.utc) + timedelta(seconds=45)
        error.headers = {"Retry-After": format_datetime(retry_at)}
        self.assertAlmostEqual(tts_edge._retry_after_from(error), 45, delta=3)

    def test_tts_stage_keeps_full_text_and_flags_overlong_audio(self) -> None:
        project_id = "prj_1234567890"
        segment = {
            "id": 1,
            "idx": 0,
            "start": 0,
            "end": 1,
            "text_zh": "请保存这份文件",
            "text_km_final": "សូមជួយរក្សាឯកសារនេះសម្រាប់ខ្ញុំ",
            "speaker_id": "spk_male",
            "tts_path": f"projects/{project_id}/tts/seg_0.mp3",
            "tts_duration": 2.5,
            "tts_status": "ready",
        }
        with tempfile.TemporaryDirectory() as temp_dir:
            project_path = Path(temp_dir) / "projects" / project_id
            clip = project_path / "tts" / "seg_0.mp3"
            clip.parent.mkdir(parents=True)
            clip.write_bytes(b"x" * 600)
            with (
                patch.object(
                    tts_pipeline, "project_dir", return_value=project_path
                ),
                patch.object(tts_pipeline, "get_settings", return_value={}),
                patch.object(
                    tts_pipeline, "get_segments", return_value=[segment]
                ),
                patch.object(
                    tts_pipeline,
                    "get_speakers",
                    return_value=[
                        {"id": "spk_male", "label": "Speaker", "gender": "male"}
                    ],
                ),
                patch.object(
                    tts_pipeline,
                    "synthesize_one",
                    new_callable=AsyncMock,
                ) as synthesize,
                patch.object(tts_pipeline, "clear_segment_flags_by_kind") as clear_flags,
                patch.object(tts_pipeline, "add_flag") as add_flag,
                patch.object(tts_pipeline, "update_segment") as update_segment,
            ):
                asyncio.run(
                    tts_pipeline.run({"id": project_id}, AsyncMock())
                )

        synthesize.assert_not_awaited()
        update_segment.assert_not_called()
        clear_flags.assert_called_once_with(1, {"too_long"})
        add_flag.assert_called_once()
        args = add_flag.call_args.args
        self.assertEqual(args[:3], (1, project_id, "too_long"))
        self.assertIn("full line is kept", args[3])

    def test_edge_tts_replaces_output_atomically(self) -> None:
        class FakeCommunicate:
            def __init__(self, *_args, **_kwargs):
                pass

            async def save(self, path: str) -> None:
                Path(path).write_bytes(b"n" * 600)

        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "segment.mp3"
            output.write_bytes(b"o" * 600)
            with patch.object(
                tts_edge, "edge_tts", SimpleNamespace(Communicate=FakeCommunicate)
            ):
                ok = asyncio.run(tts_edge.synthesize("text", "voice", output))

            self.assertTrue(ok)
            self.assertEqual(output.read_bytes(), b"n" * 600)
            self.assertEqual([path.name for path in output.parent.iterdir()], ["segment.mp3"])

    def test_edge_tts_failure_keeps_previous_audio_and_cleans_temp(self) -> None:
        class FailingCommunicate:
            def __init__(self, *_args, **_kwargs):
                pass

            async def save(self, path: str) -> None:
                Path(path).write_bytes(b"partial")
                raise OSError("connection interrupted")

        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "segment.mp3"
            output.write_bytes(b"o" * 600)
            with patch.object(
                tts_edge, "edge_tts", SimpleNamespace(Communicate=FailingCommunicate)
            ):
                ok = asyncio.run(tts_edge.synthesize("text", "voice", output))

            self.assertFalse(ok)
            self.assertEqual(output.read_bytes(), b"o" * 600)
            self.assertEqual([path.name for path in output.parent.iterdir()], ["segment.mp3"])

    def test_synthesis_duration_probe_does_not_block_event_loop(self) -> None:
        async def inline(fn, *args, **_kwargs):
            return fn(*args)

        with (
            tempfile.TemporaryDirectory() as temp_dir,
            patch.object(tts_pipeline, "tts_dir", return_value=Path(temp_dir)),
            patch.object(tts_pipeline, "rel_path", return_value="tts/seg_0.wav"),
            patch.object(tts_pipeline.tts_edge, "available", return_value=True),
            patch.object(
                tts_pipeline.tts_edge, "synthesize", new_callable=AsyncMock, return_value=True
            ),
            patch.object(tts_pipeline.media, "clip_duration", return_value=1.0) as duration_probe,
            patch.object(
                tts_pipeline.media, "normalize_speech", return_value=True
            ) as normalize,
            patch.object(asyncio, "to_thread", side_effect=inline) as to_thread,
        ):
            result = asyncio.run(
                tts_pipeline.synthesize_one(
                    "prj_1234567890",
                    {"idx": 0, "start": 0, "end": 2, "text_km_final": "សួស្តី"},
                    "km-KH-PisethNeural",
                    "adult",
                    {"tts_provider": "edge"},
                )
            )

        mp3 = Path(temp_dir) / "seg_0.mp3"
        wav = Path(temp_dir) / "seg_0.wav"
        self.assertEqual(result, ("tts/seg_0.wav", 1.0))
        self.assertEqual(to_thread.await_count, 3)
        self.assertEqual(to_thread.await_args_list[0].args, (duration_probe, mp3))
        self.assertEqual(to_thread.await_args_list[1].args, (normalize, mp3, wav))
        self.assertEqual(to_thread.await_args_list[2].args, (duration_probe, wav))

    def test_synthesis_retries_transient_edge_failures(self) -> None:
        async def inline(fn, *args, **_kwargs):
            return fn(*args)

        with (
            tempfile.TemporaryDirectory() as temp_dir,
            patch.object(tts_pipeline, "tts_dir", return_value=Path(temp_dir)),
            patch.object(tts_pipeline, "rel_path", return_value="tts/seg_0.mp3"),
            patch.object(tts_pipeline.tts_edge, "available", return_value=True),
            patch.object(
                tts_pipeline.tts_edge,
                "synthesize",
                new_callable=AsyncMock,
                side_effect=[False, False, True],
            ) as synthesize,
            patch.object(tts_pipeline.media, "clip_duration", return_value=1.0),
            patch.object(tts_pipeline.media, "normalize_speech", return_value=False),
            patch.object(asyncio, "to_thread", side_effect=inline),
            patch.object(asyncio, "sleep", new_callable=AsyncMock) as sleep,
            patch.object(tts_pipeline.random, "uniform", return_value=0.0),
        ):
            result = asyncio.run(
                tts_pipeline.synthesize_one(
                    "prj_1234567890",
                    {"idx": 0, "start": 0, "end": 2, "text_km_final": "សួស្តី"},
                    "km-KH-PisethNeural",
                    "adult",
                    {"tts_provider": "edge"},
                )
            )

        self.assertEqual(result, ("tts/seg_0.mp3", 1.0))
        self.assertEqual(synthesize.await_count, 3)
        self.assertEqual([call.args[0] for call in sleep.await_args_list], [5.0, 10.0])

    def test_voice_synthesis_uses_bounded_parallel_workers(self) -> None:
        # Edge concurrency is bounded inside synthesize_one (module-level
        # semaphore held only around Edge network calls, never through local
        # ffprobe/FFmpeg normalisation), so measure overlapping Edge calls
        # rather than overlapping synthesize_one calls.
        segments = [
            {
                "id": idx + 1,
                "idx": idx,
                "start": idx * 2,
                "end": idx * 2 + 2,
                "text_km_final": "សួស្តី",
                "speaker_id": "spk_male",
            }
            for idx in range(tts_pipeline.TTS_CONCURRENCY * 2)
        ]
        active = 0
        maximum_active = 0

        async def synthesize(*_args, **_kwargs):
            nonlocal active, maximum_active
            active += 1
            maximum_active = max(maximum_active, active)
            await asyncio.sleep(0.005)
            active -= 1
            return True

        with (
            tempfile.TemporaryDirectory() as temp_dir,
            patch.object(tts_pipeline, "get_settings", return_value={}),
            patch.object(tts_pipeline, "get_segments", return_value=segments),
            patch.object(
                tts_pipeline,
                "get_speakers",
                return_value=[{"id": "spk_male", "label": "Speaker", "gender": "male"}],
            ),
            patch.object(tts_pipeline, "tts_dir", return_value=Path(temp_dir)),
            patch.object(tts_pipeline, "rel_path", return_value="tts/segment.wav"),
            patch.object(tts_pipeline.tts_edge, "available", return_value=True),
            patch.object(
                tts_pipeline.tts_edge,
                "synthesize",
                new_callable=AsyncMock,
                side_effect=synthesize,
            ),
            patch.object(tts_pipeline.media, "clip_duration", return_value=1.0),
            patch.object(tts_pipeline.media, "normalize_speech", return_value=True),
            patch.object(tts_pipeline, "update_segment"),
        ):
            asyncio.run(tts_pipeline.run({"id": "prj_1234567890"}, AsyncMock()))

        self.assertEqual(maximum_active, tts_pipeline.TTS_CONCURRENCY)

    def test_voice_synthesis_infers_gender_from_assigned_voice(self) -> None:
        segments = [
            {
                "id": 1,
                "idx": 0,
                "start": 0,
                "end": 1.5,
                "speaker_id": "spk_unknown",
                "text_km_final": "សួស្តី",
            }
        ]
        synthesize = AsyncMock(return_value=("tts/seg_0.wav", 1.0))
        with (
            patch.object(tts_pipeline, "get_segments", return_value=segments),
            patch.object(tts_pipeline, "get_settings", return_value={}),
            patch.object(
                tts_pipeline,
                "get_speakers",
                return_value=[
                    {
                        "id": "spk_unknown",
                        "label": "Speaker 1",
                        "gender": "unknown",
                        "voice": "km-KH-PisethNeural",
                    }
                ],
            ),
            patch.object(tts_pipeline, "update_speaker") as update_speaker,
            patch.object(tts_pipeline, "synthesize_one", new=synthesize),
            patch.object(tts_pipeline, "update_segment"),
        ):
            asyncio.run(tts_pipeline.run({"id": "prj_1234567890"}, AsyncMock()))

        update_speaker.assert_called_once_with("spk_unknown", gender="male")
        self.assertEqual(synthesize.await_args.args[2], "km-KH-PisethNeural")

    def test_voice_synthesis_proceeds_without_confirmed_gender(self) -> None:
        segments = [
            {
                "id": 1,
                "idx": 0,
                "start": 0,
                "end": 1.5,
                "speaker_id": "spk_unknown",
                "text_km_final": "សួស្តី",
            }
        ]
        synthesize = AsyncMock(return_value=("tts/seg_0.wav", 1.0))
        with (
            patch.object(tts_pipeline, "get_segments", return_value=segments),
            patch.object(tts_pipeline, "get_settings", return_value={}),
            patch.object(
                tts_pipeline,
                "get_speakers",
                return_value=[
                    {
                        "id": "spk_unknown",
                        "label": "Speaker 1",
                        "gender": "unknown",
                        "voice": None,
                    }
                ],
            ),
            patch.object(tts_pipeline, "update_speaker") as update_speaker,
            patch.object(tts_pipeline, "synthesize_one", new=synthesize),
            patch.object(tts_pipeline, "update_segment"),
        ):
            asyncio.run(tts_pipeline.run({"id": "prj_1234567890"}, AsyncMock()))

        update_speaker.assert_not_called()
        self.assertEqual(synthesize.await_args.args[2], "km-KH-PisethNeural")

    def test_voice_synthesis_reuses_existing_files_and_retries_missing_ones(self) -> None:
        project_id = "prj_1234567890"
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            project_path = root / "projects" / project_id
            existing = project_path / "tts" / "seg_0.mp3"
            existing.parent.mkdir(parents=True)
            existing.write_bytes(b"x" * 600)
            segments = [
                {
                    "id": 1,
                    "idx": 0,
                    "start": 0,
                    "end": 2,
                    "text_km_final": "សួស្តី",
                    "speaker_id": "spk_male",
                    "tts_path": f"projects/{project_id}/tts/seg_0.mp3",
                    "tts_status": "ready",
                },
                {
                    "id": 2,
                    "idx": 1,
                    "start": 2,
                    "end": 4,
                    "text_km_final": "លាហើយ",
                    "speaker_id": "spk_male",
                    "tts_path": f"projects/{project_id}/tts/seg_1.mp3",
                    "tts_status": "ready",
                },
            ]
            with (
                patch.object(tts_pipeline, "project_dir", return_value=project_path),
                patch.object(tts_pipeline, "get_settings", return_value={}),
                patch.object(tts_pipeline, "get_segments", return_value=segments),
                patch.object(
                    tts_pipeline,
                    "get_speakers",
                    return_value=[
                        {"id": "spk_male", "label": "Speaker", "gender": "male"}
                    ],
                ),
                patch.object(
                    tts_pipeline,
                    "synthesize_one",
                    new_callable=AsyncMock,
                    return_value=("tts/seg_1.mp3", 1.0),
                ) as synthesize,
                patch.object(tts_pipeline, "update_segment"),
            ):
                asyncio.run(tts_pipeline.run({"id": project_id}, AsyncMock()))

        synthesize.assert_awaited_once()
        self.assertEqual(synthesize.await_args.args[1]["idx"], 1)

    def test_partial_synthesis_failure_flags_segment_and_finishes_stage(self) -> None:
        segments = [
            {
                "id": 1,
                "idx": 0,
                "start": 0,
                "end": 2,
                "text_km_final": "សួស្តី",
                "speaker_id": "spk_male",
            },
            {
                "id": 2,
                "idx": 1,
                "start": 2,
                "end": 4,
                "text_km_final": "លាហើយ",
                "speaker_id": "spk_male",
            },
        ]
        with (
            patch.object(tts_pipeline, "get_settings", return_value={}),
            patch.object(tts_pipeline, "get_segments", return_value=segments),
            patch.object(
                tts_pipeline,
                "get_speakers",
                return_value=[{"id": "spk_male", "label": "Speaker", "gender": "male"}],
            ),
            patch.object(tts_pipeline, "update_segment"),
            patch.object(
                tts_pipeline,
                "synthesize_one",
                new_callable=AsyncMock,
                side_effect=[("tts/seg_0.mp3", 1.0), RuntimeError("provider offline")],
            ),
        ):
            report = AsyncMock()
            asyncio.run(tts_pipeline.run({"id": "prj_1234567890"}, report))

        self.assertTrue(any(call.args[0] == 100 for call in report.await_args_list))


class MediaDurationTests(unittest.TestCase):
    def test_reads_duration_from_ffmpeg_header_without_decode(self) -> None:
        self.assertEqual(
            _duration_from_ffmpeg_output("Duration: 02:01:54.25, start: 0.000000"),
            7314.25,
        )

    def test_reads_progress_duration_and_rejects_missing_value(self) -> None:
        self.assertEqual(_duration_from_ffmpeg_output("frame=10 time=00:00:02.50"), 2.5)
        self.assertIsNone(_duration_from_ffmpeg_output("no duration here"))

    def test_audio_detection_uses_cached_probe(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "source.mp4"
            path.write_bytes(b"media")
            with patch.object(media, "probe", return_value={"has_audio": True}):
                self.assertTrue(media.has_audio(path))

            with patch.object(media, "probe", return_value={"has_audio": False}):
                self.assertFalse(media.has_audio(path))

    def test_url_metadata_duration_is_used_when_probe_fails(self) -> None:
        self.assertEqual(_duration_with_fallback(None, {"duration": 7314}), 7314.0)
        self.assertEqual(_duration_with_fallback(8.5, {"duration": 7314}), 8.5)
        self.assertIsNone(_duration_with_fallback(None, {"duration": 0}))


class YouTubeClientFallbackTests(unittest.TestCase):
    def test_preview_tries_every_player_client_on_bot_check(self) -> None:
        seen: list[str] = []

        class FakeYoutubeDL:
            def __init__(self, params):
                client = params.get("extractor_args", {}).get("youtube", {}).get("player_client", [])
                seen.append(client[0] if client else "default")

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def extract_info(self, _url, download=False):
                raise RuntimeError("Sign in to confirm you're not a bot")

        fake_module = SimpleNamespace(
            YoutubeDL=FakeYoutubeDL,
            version=SimpleNamespace(__version__="test"),
        )
        with (
            patch.dict(sys.modules, {"yt_dlp": fake_module}),
            patch.object(media, "ffmpeg", return_value=None),
        ):
            with self.assertRaisesRegex(ValueError, "login.*MP4"):
                media.preview_url("https://youtu.be/agBKnMv1CWs")

        self.assertEqual(seen, list(media.YOUTUBE_PLAYER_CLIENTS))


class VerificationProgressTests(unittest.TestCase):
    def test_mixed_script_does_not_count_as_complete_khmer_coverage(self) -> None:
        self.assertEqual(
            verify_pipeline.coverage_of(
                [{"non_dialogue": 0, "text_km_final": "ចោលទៅ ช่างเถอะ"}]
            ),
            0.0,
        )
        self.assertIn(
            "foreign_script",
            [kind for kind, _reason in verify_pipeline._basic_flags(
                {"text_zh": "算了算了", "text_km_final": "ចោលទៅ ช่างเถอะ"}, []
            )],
        )

    def test_llm_batches_report_incremental_progress(self) -> None:
        segments = [
            {"id": idx + 1, "idx": idx, "text_zh": "你好", "text_km_final": "សួស្តី"}
            for idx in range(3)
        ]
        progress: list[float] = []

        async def report(pct: float, **_kwargs) -> None:
            progress.append(pct)

        with (
            patch.object(verify_pipeline, "BATCH", 2),
            patch.object(verify_pipeline.config, "VERIFY_LLM", True),
            patch.object(verify_pipeline.llm, "is_live", return_value=True),
            patch.object(
                verify_pipeline.llm,
                "complete",
                new_callable=AsyncMock,
                return_value='{"segments":{}}',
            ) as complete,
        ):
            asyncio.run(verify_pipeline._llm_check(segments, {}, "project", report))

        self.assertEqual(complete.await_count, 2)
        self.assertEqual(len(progress), 2)
        self.assertAlmostEqual(progress[0], 35 + 50 * 2 / 3)
        self.assertEqual(progress[1], 85)


class ResumeStateTests(unittest.TestCase):
    def test_merge_keeps_done_stages(self) -> None:
        old = [
            {"key": "ingest", "status": "done", "pct": 100},
            {"key": "separate", "status": "done", "pct": 100},
            {"key": "stt", "status": "error", "pct": 42},
            {"key": "bogus", "status": "done", "pct": 100},
        ]
        merged = _merge_states(old)
        by_key = {state["key"]: state for state in merged}
        self.assertEqual(len(merged), len(STAGE_KEYS))
        self.assertEqual(by_key["ingest"]["status"], "done")
        self.assertEqual(by_key["separate"]["status"], "done")
        self.assertEqual(by_key["stt"]["status"], "error")
        self.assertNotIn("bogus", by_key)
        self.assertEqual(by_key["tts"]["status"], "pending")

    def test_weight_before_only_counts_done(self) -> None:
        states = initial_states()
        self.assertEqual(_weight_before(states), 0.0)
        for state in states[:3]:
            state["status"] = "done"
        self.assertGreater(_weight_before(states), 0.0)

    def test_merge_handles_garbage(self) -> None:
        self.assertEqual(len(_merge_states(None)), len(STAGE_KEYS))
        self.assertEqual(len(_merge_states("nope")), len(STAGE_KEYS))


class NonDialogueTests(unittest.TestCase):
    def test_music_and_no_speech_are_flagged(self) -> None:
        self.assertEqual(classify_non_dialogue("♪ ♪", 1, 3), "music")
        self.assertEqual(classify_non_dialogue("。。。", 1, 3), "no_speech")
        self.assertEqual(classify_non_dialogue("啊", 1, 1.2), "too_short")

    def test_real_line_is_dialogue(self) -> None:
        self.assertIsNone(classify_non_dialogue("你回来了。", 1, 3))
        self.assertIsNone(classify_non_dialogue("Hello there", 1, 3, language="en"))

    def test_repeated_line_is_flagged(self) -> None:
        self.assertEqual(classify_non_dialogue("谢谢", 1, 2, repeat_count=3), "repeated")

    def test_coverage_ignores_non_dialogue(self) -> None:
        segments = [
            {"non_dialogue": 0, "text_km_final": "សួស្តី"},
            {"non_dialogue": 1, "text_km_final": ""},
        ]
        self.assertEqual(coverage_of(segments), 1.0)
        self.assertEqual(coverage_of([{"non_dialogue": 1, "text_km_final": ""}]), 0.0)

    def test_srt_skips_non_dialogue(self) -> None:
        import tempfile

        segments = [
            {"start": 0, "end": 1, "text_km_final": "មួយ", "non_dialogue": 0},
            {"start": 1, "end": 2, "text_km_final": "", "non_dialogue": 1},
            {"start": 2, "end": 3, "text_km_final": "បី", "non_dialogue": 0},
        ]
        with tempfile.TemporaryDirectory() as folder:
            path = write_srt(Path(folder) / "x.srt", segments)
            body = path.read_text(encoding="utf-8")
        self.assertEqual(body.count("-->"), 2)
        self.assertIn("មួយ", body)
        self.assertIn("បី", body)


class TestRangeTests(unittest.TestCase):
    def test_range_keeps_only_chunks_starting_before_limit(self) -> None:
        chunks = plan_chunks(600, chunk_seconds=120, overlap=10)
        selected = chunks_in_range(chunks, 300)
        self.assertTrue(selected)
        self.assertTrue(all(chunk["start"] < 300 for chunk in selected))
        self.assertLess(len(selected), len(chunks))

    def test_zero_limit_keeps_everything(self) -> None:
        chunks = plan_chunks(600, chunk_seconds=120, overlap=10)
        self.assertEqual(chunks_in_range(chunks, 0), chunks)


class ApiRegressionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        # API regression tests must never write into a user's real project DB.
        cls._db_dir = tempfile.TemporaryDirectory(prefix="khmerdub-tests-")
        cls._original_db_path = db.DB_PATH
        db.DB_PATH = Path(cls._db_dir.name) / "test.db"
        db.init_db()
        db.save_settings({"temp_dir": str(Path(cls._db_dir.name) / "temp")})

    def setUp(self) -> None:
        db.save_settings({"temp_dir": str(Path(self._db_dir.name) / "temp")})

    @classmethod
    def tearDownClass(cls) -> None:
        db.DB_PATH = cls._original_db_path
        cls._db_dir.cleanup()

    def test_url_project_keeps_thumbnail_metadata(self) -> None:
        with patch.object(main.media, "preview_url", return_value={
            "title": "Demo title",
            "duration": 12.5,
            "thumbnail": "https://example.com/thumb.jpg",
        }):
            project = asyncio.run(
                main.create_project(
                    title=None,
                    language="zh",
                    style="drama",
                    source_type="url",
                    url="https://example.com/video.mp4",
                    rights_confirmed=True,
                    storage_drive=None,
                )
            )
        project_id = project["project"]["id"]
        stored = db.get_project(project_id)
        self.assertEqual(stored["thumbnail"], "https://example.com/thumb.jpg")
        self.assertEqual(stored["source_meta"]["thumbnail"], "https://example.com/thumb.jpg")
        db.delete_project(project_id)

    def test_project_updates_serialize_json_fields(self) -> None:
        project = db.create_project(title="JSON fields", source_type="upload")
        db.update_project(
            project["id"],
            waveform=[0.1, 0.5, 0.9],
            scene_boundaries=[1.5, 8.0],
            stage_states=[{"key": "ingest", "status": "done"}],
        )
        stored = db.get_project(project["id"])
        self.assertEqual(json.loads(stored["waveform"]), [0.1, 0.5, 0.9])
        self.assertEqual(json.loads(stored["scene_boundaries"]), [1.5, 8.0])
        self.assertEqual(stored["stage_states"], [{"key": "ingest", "status": "done"}])
        db.delete_project(project["id"])

    def test_diarization_assigns_speaker_to_all_segments(self) -> None:
        project = db.create_project(title="Speaker diarization", source_type="upload")
        source = project_dir(project["id"]) / "source.mp4"
        source.write_bytes(b"source")
        speaker_id = f"spk_{project['id']}_1"
        db.insert_speakers(
            project["id"],
            [{
                "id": speaker_id,
                "label": "Previous fallback",
                "gender": "unknown",
                "voice": "km-KH-PisethNeural",
            }],
        )
        db.insert_segments(
            project["id"],
            [
                {
                    "idx": idx,
                    "start": idx,
                    "end": idx + 1,
                    "text_zh": "你好",
                    "speaker_id": speaker_id,
                    "tts_path": "old.mp3",
                    "tts_duration": 1.0,
                    "tts_status": "ready",
                }
                for idx in range(20)
            ],
        )
        audio_seconds = np.arange(20 * 16000, dtype=np.float32) / 16000
        frequencies = np.where(audio_seconds < 4, 100, 220)
        samples = 0.3 * np.sin(2 * np.pi * frequencies * audio_seconds)
        tracks = {
            "SPEAKER_00": [(float(idx), float(idx + 1)) for idx in range(4)],
            "SPEAKER_01": [(float(idx), float(idx + 1)) for idx in range(4, 20)],
        }
        with (
            patch.object(diarize_pipeline, "available", return_value=True),
            patch.object(
                diarize_pipeline,
                "_diarize_source",
                return_value=(tracks, samples, 16000),
            ),
        ):
            asyncio.run(
                diarize_pipeline.run(
                    {**project, "source_path": "source.mp4"}, AsyncMock()
                )
            )

        segments = db.get_segments(project["id"])
        speakers = db.get_speakers(project["id"])
        self.assertEqual(len(segments), 20)
        self.assertEqual(len(speakers), 2)
        self.assertEqual({speaker["gender"] for speaker in speakers}, {"female", "male"})
        self.assertEqual(len({segment["speaker_id"] for segment in segments}), 2)
        self.assertNotEqual(segments[0]["speaker_id"], speaker_id)
        self.assertEqual(segments[4]["speaker_id"], speaker_id)
        self.assertTrue(all(segment["tts_path"] is None for segment in segments))
        self.assertTrue(all(segment["tts_status"] == "pending" for segment in segments))
        db.delete_project(project["id"])

    def test_diarization_does_not_fall_back_to_one_voice(self) -> None:
        project = db.create_project(title="Missing diarization", source_type="upload")
        db.insert_segments(
            project["id"],
            [{"idx": 0, "start": 0, "end": 1, "text_zh": "你好"}],
        )
        with patch.object(diarize_pipeline, "available", return_value=False):
            with self.assertRaisesRegex(RuntimeError, "SpeechBrain and scikit-learn"):
                asyncio.run(diarize_pipeline.run(project, AsyncMock()))
        self.assertEqual(db.get_speakers(project["id"]), [])
        db.delete_project(project["id"])

    def test_speaker_embeddings_cluster_matching_voices(self) -> None:
        windows = [
            ({"start": start, "end": start + 1}, np.zeros(16000, dtype=np.float32))
            for start in range(4)
        ]
        embeddings = np.array(
            [[1, 0], [0.99, 0.01], [0, 1], [0.01, 0.99]], dtype=np.float32
        )

        tracks = diarize_pipeline._embedding_tracks(windows, embeddings, 16000)

        self.assertEqual(len(tracks), 2)
        self.assertEqual(sorted(len(intervals) for intervals in tracks.values()), [2, 2])

    def test_speaker_embeddings_split_mixed_gender_clusters(self) -> None:
        sample_rate = 16000
        time = np.arange(sample_rate * 2, dtype=np.float32) / sample_rate
        male_audio = (0.1 * np.sin(2 * np.pi * 120 * time)).astype(np.float32)
        female_audio = (0.1 * np.sin(2 * np.pi * 240 * time)).astype(np.float32)
        windows = [
            ({"start": index, "end": index + 2}, male_audio if index < 3 else female_audio)
            for index in range(6)
        ]
        embeddings = np.tile(np.array([[1.0, 0.0]], dtype=np.float32), (6, 1))

        tracks = diarize_pipeline._embedding_tracks(windows, embeddings, sample_rate)

        self.assertEqual(len(tracks), 2)
        self.assertEqual(sorted(len(intervals) for intervals in tracks.values()), [3, 3])

    def test_speaker_embedding_cuda_oom_retries_on_cpu(self) -> None:
        windows = [({"start": 0.0, "end": 1.0}, np.zeros(16000, dtype=np.float32))]
        expected = np.ones((1, 192), dtype=np.float32)
        cpu_encoder = object()

        with (
            patch.object(
                diarize_pipeline,
                "_encode_windows",
                side_effect=[RuntimeError("CUDA out of memory"), expected],
            ) as encode,
            patch.object(diarize_pipeline, "_load_encoder", return_value=cpu_encoder) as load,
            patch("torch.cuda.empty_cache"),
        ):
            result = diarize_pipeline._encode_with_fallback(
                object(), windows, Path("cache"), "cuda:0"
            )

        np.testing.assert_array_equal(result, expected)
        load.assert_called_once_with(Path("cache"), "cpu")
        self.assertIs(encode.call_args.args[0], cpu_encoder)

    def test_speaker_matching_keeps_short_clear_dialogue(self) -> None:
        samples = np.ones(16000, dtype=np.float32)
        segments = [
            {"start": 0.0, "end": 0.6, "text_zh": "你好"},
            {"start": 0.6, "end": 1.09, "text_zh": "谢谢"},
        ]

        windows = diarize_pipeline._speech_windows(segments, samples, 16000)

        self.assertEqual([segment["text_zh"] for segment, _ in windows], ["你好"])

    def test_speaker_matching_smooths_bracketed_singleton_voice(self) -> None:
        tracks = {
            "speaker_a": [(0.0, 1.0), (2.0, 3.0)],
            "speaker_b": [(1.0, 2.0)],
        }

        result = diarize_pipeline._merge_bracketed_singletons(tracks)

        self.assertNotIn("speaker_b", result)
        self.assertEqual(len(result["speaker_a"]), 3)

    def test_speaker_matching_preserves_confirmed_gender(self) -> None:
        project = db.create_project(title="Preserved speaker casting", source_type="upload")
        speaker_id = f"spk_{project['id']}_1"
        db.insert_speakers(
            project["id"],
            [{
                "id": speaker_id,
                "label": "Confirmed female",
                "gender": "female",
                "voice": "km-KH-SreymomNeural",
            }],
        )
        db.insert_segments(
            project["id"],
            [{
                "idx": 0,
                "start": 0,
                "end": 1,
                "text_zh": "你好",
                "speaker_id": speaker_id,
                "tts_path": "tts/seg_0.mp3",
                "tts_duration": 1.0,
                "tts_status": "ready",
            }],
        )
        time = np.arange(16000, dtype=np.float32) / 16000
        samples = (0.3 * np.sin(2 * np.pi * 100 * time)).astype(np.float32)

        diarize_pipeline._persist_assignments(
            project["id"],
            db.get_segments(project["id"]),
            {"SPEAKER_00": [(0.0, 1.0)]},
            samples,
            16000,
        )

        self.assertEqual(db.get_speakers(project["id"])[0]["gender"], "female")
        self.assertEqual(db.get_segments(project["id"])[0]["tts_path"], "tts/seg_0.mp3")
        db.delete_project(project["id"])

    def test_speaker_model_fetch_does_not_use_hugging_face_token(self) -> None:
        with patch(
            "speechbrain.inference.speaker.EncoderClassifier.from_hparams"
        ) as from_hparams:
            diarize_pipeline._load_encoder(Path("cache"), "cpu")

        self.assertEqual(
            from_hparams.call_args.kwargs["source"],
            "speechbrain/spkrec-ecapa-voxceleb",
        )
        self.assertFalse(from_hparams.call_args.kwargs["fetch_config"].token)

    def test_project_media_uses_selected_storage_root(self) -> None:
        storage_root = Path(self._db_dir.name) / "secondary-drive"
        project = db.create_project(
            title="Stored elsewhere",
            source_type="url",
            storage_root=str(storage_root),
        )
        project_id = project["id"]
        asset = project_dir(project_id) / "preview" / "sample.mp4"
        asset.parent.mkdir(parents=True, exist_ok=True)
        asset.write_bytes(b"video")

        resolved = main.resolve_media_file(f"projects/{project_id}/preview/sample.mp4")
        self.assertEqual(resolved, asset.resolve())
        with self.assertRaises(Exception):
            main.resolve_media_file(f"projects/{project_id}/../../test.db")

        db.delete_project(project_id)

    def test_project_payload_exposes_background_audio_for_dub_preview(self) -> None:
        storage_root = Path(self._db_dir.name) / "preview-drive"
        project = db.create_project(
            title="Preview background",
            source_type="url",
            storage_root=str(storage_root),
        )
        project_id = project["id"]
        self.assertIsNone(main.decorate_project(project)["background_audio_url"])

        background = project_dir(project_id) / "audio" / "background.wav"
        background.parent.mkdir(parents=True, exist_ok=True)
        background.write_bytes(b"background stem")

        decorated = main.decorate_project(project)
        self.assertEqual(
            decorated["background_audio_url"],
            f"/api/projects/{project_id}/asset/audio/background.wav",
        )
        db.delete_project(project_id)

    def test_project_workspace_tracks_actual_temp_root_after_settings_change(self) -> None:
        original_root = Path(self._db_dir.name) / "original-temp"
        next_root = Path(self._db_dir.name) / "next-temp"
        db.save_settings({"temp_dir": str(original_root)})
        existing = db.create_project(title="Existing", source_type="url", storage_root=str(original_root))
        existing_dir = original_root / "projects" / existing["id"]
        existing_dir.mkdir(parents=True)
        db.save_settings({"temp_dir": str(next_root)})
        self.assertEqual(project_dir(existing["id"]), existing_dir)

        not_started = db.create_project(title="Not started", source_type="url", storage_root=str(original_root))
        self.assertEqual(project_dir(not_started["id"]), next_root / "projects" / not_started["id"])
        self.assertEqual(Path(db.get_project(not_started["id"])["storage_root"]), next_root)
        db.delete_project(existing["id"])
        db.delete_project(not_started["id"])

    def test_url_project_ignores_legacy_drive_selection_until_download(self) -> None:
        storage_root = Path(self._db_dir.name) / "alternate-drive"
        with (
            patch.object(main.media, "preview_url", return_value={
                "title": "Stored on D",
                "duration": 12.5,
                "thumbnail": None,
            }),
            patch.object(main, "storage_root_for_drive", return_value=storage_root),
        ):
            payload = asyncio.run(
                main.create_project(
                    title=None,
                    language="zh",
                    style="drama",
                    source_type="url",
                    url="https://example.com/video.mp4",
                    rights_confirmed=True,
                    storage_drive="D:",
                )
            )
        project = payload["project"]
        self.assertEqual(Path(project["storage_root"]), Path(self._db_dir.name) / "temp")
        self.assertEqual(project_dir(project["id"]), main._temp_project_folder(project["id"]))
        db.delete_project(project["id"])

    def test_export_download_supports_byte_ranges(self) -> None:
        project = db.create_project(title="Range", source_type="upload", language="zh")
        out = main.exports_dir(project["id"])
        archive = out / "range.zip"
        archive.write_bytes(b"0123456789")
        db.update_project(project["id"], export_path=archive.name, status="exported")
        request = Request({
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": "/download",
            "raw_path": b"/download",
            "query_string": b"",
            "headers": [(b"range", b"bytes=2-5")],
            "client": ("127.0.0.1", 1),
            "server": ("127.0.0.1", 8000),
        })
        response = main.download_export(project["id"], "zip", request)
        self.assertEqual(response.status_code, 206)
        self.assertEqual(response.headers["content-range"], "bytes 2-5/10")

        async def body() -> bytes:
            return b"".join([chunk async for chunk in response.body_iterator])

        self.assertEqual(asyncio.run(body()), b"2345")
        main.cleanup_project_workspace(db.get_project(project["id"]))
        db.delete_project(project["id"])

    def test_edit_invalidates_voice_and_export_downloads_updated_subtitles(self) -> None:
        project = db.create_project(title="Edited export", source_type="upload", language="zh")
        project_id = project["id"]
        clip = project_dir(project_id) / "tts" / "seg_000.wav"
        clip.parent.mkdir(parents=True, exist_ok=True)
        clip.write_bytes(b"old audio")
        db.insert_segments(
            project_id,
            [{
                "idx": 0,
                "start": 0,
                "end": 2,
                "text_zh": "hello",
                "text_km_final": "អត្ថបទចាស់",
                "tts_path": main.project_media_ref(project_id, clip),
                "tts_duration": 3.0,
                "tts_status": "ready",
            }],
        )
        segment_id = db.get_segments(project_id)[0]["id"]

        updated = main.patch_segment(
            segment_id,
            main.SegmentPatch(text_km_final="អត្ថបទដែលបានកែ"),
        )
        self.assertEqual(updated["text_km_final"], "អត្ថបទដែលបានកែ")
        self.assertIsNone(updated["tts_path"])
        self.assertIsNone(updated["tts_duration"])
        self.assertIsNone(updated["audio_url"])
        self.assertEqual(updated["tts_status"], "pending")

        with self.assertRaises(main.HTTPException) as missing_audio:
            main.export_project(project_id, main.ExportBody(format="bundle", include_source=False))
        self.assertEqual(missing_audio.exception.status_code, 409)

        clip.unlink()
        db.update_segment(
            segment_id,
            tts_path=main.project_media_ref(project_id, clip),
            tts_status="ready",
        )
        with self.assertRaises(main.HTTPException) as missing_file:
            main.export_project(project_id, main.ExportBody(format="bundle", include_source=False))
        self.assertEqual(missing_file.exception.status_code, 409)

        _write_loud_wav(clip)
        db.update_segment(
            segment_id,
            tts_path=main.project_media_ref(project_id, clip),
            tts_status="ready",
        )

        def fake_render(_project, _segments, _body):
            video = main.exports_dir(project_id) / "khmerdub_dub.mp4"
            video.write_bytes(b"test video")
            return video

        with patch.object(main, "_render_mp4", side_effect=fake_render):
            exported = main.export_project(
                project_id,
                main.ExportBody(format="bundle", include_source=False),
            )
        self.assertTrue(exported["video_rendered"])

        request = Request({
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": "/download",
            "raw_path": b"/download",
            "query_string": b"",
            "headers": [],
            "client": ("127.0.0.1", 1),
            "server": ("127.0.0.1", 8000),
        })

        async def read_body(response) -> bytes:
            return b"".join([chunk async for chunk in response.body_iterator])

        archive_response = main.download_export(project_id, "zip", request)
        archive_data = asyncio.run(read_body(archive_response))
        with zipfile.ZipFile(io.BytesIO(archive_data)) as archive:
            subtitle = archive.read("subtitles/khmerdub_km.srt").decode("utf-8")
            self.assertIn("អត្ថបទដែលបានកែ", subtitle)
            self.assertIn("audio/seg_000.wav", archive.namelist())
            self.assertNotIn("video/khmerdub_dub.mp4", archive.namelist())
            self.assertFalse(main.ExportBody().include_source)

        video_response = main.download_export(project_id, "video", request)
        self.assertEqual(asyncio.run(read_body(video_response)), b"test video")
        main.cleanup_project_workspace(db.get_project(project_id))
        db.delete_project(project_id)

    def test_manual_refinement_invalidates_old_audio(self) -> None:
        project = db.create_project(title="Refined audio", source_type="upload", language="zh")
        project_id = project["id"]
        clip = project_dir(project_id) / "tts" / "seg_000.wav"
        clip.parent.mkdir(parents=True, exist_ok=True)
        clip.write_bytes(b"old audio")
        db.insert_segments(
            project_id,
            [{
                "idx": 0,
                "start": 0,
                "end": 2,
                "text_zh": "你好",
                "text_km_final": "សួស្តី",
                "tts_path": main.project_media_ref(project_id, clip),
                "tts_duration": 2.5,
                "tts_status": "ready",
            }],
        )
        segment_id = db.get_segments(project_id)[0]["id"]

        with patch.object(
            main, "refine_one", new_callable=AsyncMock, return_value="ជំរាបសួរ"
        ):
            updated = asyncio.run(
                main.refine_segment(segment_id, main.RefineBody())
            )

        self.assertEqual(updated["text_km_final"], "ជំរាបសួរ")
        self.assertIsNone(updated["tts_path"])
        self.assertIsNone(updated["tts_duration"])
        self.assertEqual(updated["tts_status"], "pending")
        db.delete_project(project_id)

    def test_timing_stage_backfills_existing_clip_duration(self) -> None:
        project = db.create_project(title="Timing metadata", source_type="upload", language="zh")
        project_id = project["id"]
        clip = project_dir(project_id) / "tts" / "seg_000.wav"
        clip.parent.mkdir(parents=True, exist_ok=True)
        _write_loud_wav(clip)
        db.insert_segments(
            project_id,
            [{
                "idx": 0,
                "start": 0,
                "end": 2,
                "text_zh": "你好",
                "text_km_final": "សួស្តី",
                "tts_path": main.project_media_ref(project_id, clip),
                "tts_status": "ready",
            }],
        )
        with patch.object(timing_pipeline.media, "clip_duration", return_value=1.25):
            asyncio.run(
                timing_pipeline.run({"id": project_id}, AsyncMock())
            )

        self.assertEqual(db.get_segments(project_id)[0]["tts_duration"], 1.25)
        db.delete_project(project_id)

    def test_storage_browser_lists_folder_and_creates_temp_folder(self) -> None:
        parent = Path(self._db_dir.name) / "browse"
        parent.mkdir()
        (parent / "child").mkdir()
        result = main.browse_storage(str(parent))
        self.assertEqual(result["folders"][0]["name"], "child")
        created = main.create_storage_folder(main.CreateStorageFolderBody(parent=str(parent)))
        self.assertTrue(Path(created["path"]).is_dir())

    def test_storage_snapshot_counts_only_managed_project_files(self) -> None:
        temp_root = Path(self._db_dir.name) / "selected-drive-root"
        temp_root.mkdir()
        (temp_root / "unrelated-file.bin").write_bytes(b"outside the app workspace")
        project_id = "prj_0123456789"
        workspace = temp_root / "projects" / project_id
        workspace.mkdir(parents=True)
        (workspace / "source.mp4").write_bytes(b"managed")
        result = storage_snapshot(temp_root, [{"id": project_id}])
        self.assertEqual(result["used_bytes"], len(b"managed"))
        self.assertEqual(result["projects"], [{"project_id": project_id, "used_bytes": len(b"managed")}])

    def test_storage_snapshot_reports_missing_folder_without_creating_it(self) -> None:
        missing = Path(self._db_dir.name) / "not-created"
        result = storage_snapshot(missing, [])
        self.assertFalse(result["exists"])
        self.assertFalse(result["writable"])
        self.assertFalse(missing.exists())
        self.assertGreater(result["free_bytes"], 0)

    def test_settings_read_recovers_when_saved_folder_is_missing(self) -> None:
        original = db.get_settings()["temp_dir"]
        missing = Path(self._db_dir.name) / "disconnected-folder"
        try:
            db.save_settings({"temp_dir": str(missing)})
            with patch.object(main, "_health_data", new=AsyncMock(return_value={})):
                result = asyncio.run(main.get_settings())
            self.assertEqual(result["settings"]["temp_dir"], str(missing))
            self.assertFalse(result["storage"]["exists"])
            self.assertFalse(result["storage"]["writable"])
            self.assertFalse(missing.exists())
        finally:
            db.save_settings({"temp_dir": original})

    def test_settings_put_persists_values_across_reads(self) -> None:
        original = db.get_settings()["llm_rpm"]
        try:
            result = main.put_settings(main.SettingsBody(llm_rpm=37))
            self.assertEqual(result["settings"]["llm_rpm"], 37)
            self.assertEqual(db.get_settings()["llm_rpm"], 37)
        finally:
            db.save_settings({"llm_rpm": original})

    def test_settings_can_save_other_values_with_missing_temp_folder(self) -> None:
        original = db.get_settings()
        try:
            db.save_settings({"temp_dir": str(Path(self._db_dir.name) / "disconnected-folder")})
            result = main.put_settings(main.SettingsBody(llm_rpm=37))
            self.assertTrue(result["ok"])
            self.assertEqual(db.get_settings()["llm_rpm"], 37)
            self.assertEqual(
                db.get_settings()["temp_dir"],
                str(Path(self._db_dir.name) / "disconnected-folder"),
            )
        finally:
            db.save_settings(original)

    @unittest.skipUnless(sys.platform == "win32", "Windows drive-letter behaviour")
    def test_settings_temp_drive_root_uses_app_folder(self) -> None:
        original = db.get_settings()["temp_dir"]
        try:
            with patch.object(main, "ensure_writable_directory", side_effect=lambda path: Path(path).resolve()):
                result = main.put_settings(main.SettingsBody(temp_dir="E:\\"))
            self.assertEqual(Path(result["settings"]["temp_dir"]), Path("E:\\KhmerDubData"))
            self.assertEqual(Path(db.get_settings()["temp_dir"]), Path("E:\\KhmerDubData"))
        finally:
            db.save_settings({"temp_dir": original})

    @unittest.skipUnless(sys.platform == "win32", "Windows drive-letter behaviour")
    def test_drive_root_permission_denial_uses_writable_app_data_on_same_drive(self) -> None:
        root_storage = Path("D:\\KhmerDubData")
        fallback = Path(main.config.DATA_DIR) / "temporary" / root_storage.name

        def deny_drive_root(path: Path) -> Path:
            if Path(path) == root_storage:
                raise PermissionError("access denied at drive root")
            return Path(path)

        with patch.object(main, "ensure_writable_directory", side_effect=deny_drive_root):
            actual, used_fallback = main._ensure_storage_directory(root_storage, drive_root="D:")

        self.assertEqual(actual, fallback)
        self.assertTrue(used_fallback)

    @unittest.skipUnless(sys.platform == "win32", "Windows drive-letter behaviour")
    def test_drive_root_permission_denial_uses_user_temp_on_selected_drive(self) -> None:
        root_storage = Path("C:\\KhmerDubData")
        user_temp = Path("C:\\Users\\test\\AppData\\Local\\Temp\\khmerdub")
        fallback = user_temp / root_storage.name

        def deny_drive_root(path: Path) -> Path:
            if Path(path) == root_storage:
                raise PermissionError("access denied at drive root")
            return Path(path)

        with (
            patch.object(main.config, "DATA_DIR", Path("D:\\Cam_Studio\\data")),
            patch.object(main.config, "TEMP_DIR", user_temp),
            patch.object(main, "ensure_writable_directory", side_effect=deny_drive_root),
        ):
            actual, used_fallback = main._ensure_storage_directory(root_storage, drive_root="C:")

        self.assertEqual(actual, fallback)
        self.assertTrue(used_fallback)

    def test_preview_hides_raw_network_exception_details(self) -> None:
        import yt_dlp

        with patch.object(yt_dlp, "YoutubeDL") as youtube_dl:
            youtube_dl.return_value.__enter__.return_value.extract_info.side_effect = OSError(
                "WinError 10013 access permissions and urllib3 traceback"
            )
            with self.assertRaises(ValueError) as raised:
                media.preview_url("https://youtu.be/example")
        self.assertIn("Codex sandbox", str(raised.exception))
        self.assertNotIn("urllib3 traceback", str(raised.exception))

    def test_patch_segment_rejects_foreign_speaker(self) -> None:
        project_a = db.create_project(title="A", source_type="upload", language="zh")
        project_b = db.create_project(title="B", source_type="upload", language="zh")
        db.insert_speakers(project_a["id"], [{"id": "spk_a", "label": "A", "voice": "km-KH-PisethNeural"}])
        db.insert_speakers(project_b["id"], [{"id": "spk_b", "label": "B", "voice": "km-KH-PisethNeural"}])
        db.insert_segments(project_a["id"], [{"idx": 0, "start": 0, "end": 1, "text_zh": "hi", "speaker_id": "spk_a"}])
        seg_id = db.get_segments(project_a["id"])[0]["id"]
        with self.assertRaises(Exception):
            main.patch_segment(seg_id, main.SegmentPatch(speaker_id="spk_b"))
        db.delete_project(project_a["id"])
        db.delete_project(project_b["id"])

    def test_female_speaker_uses_female_voice_and_invalidates_old_audio(self) -> None:
        project = db.create_project(
            title="Female voice assignment", source_type="upload", language="zh"
        )
        db.insert_speakers(
            project["id"],
            [{
                "id": "spk_female_test",
                "label": "Speaker",
                "gender": "unknown",
                "voice": "km-KH-PisethNeural",
            }],
        )
        db.insert_segments(
            project["id"],
            [{
                "idx": 0,
                "start": 0,
                "end": 1,
                "text_zh": "hello",
                "text_km_final": "សួស្តី",
                "speaker_id": "spk_female_test",
                "tts_path": "projects/old.mp3",
                "tts_duration": 1.2,
                "tts_status": "ready",
            }],
        )
        with patch.object(main.jobs, "is_running", return_value=False):
            speaker = main.patch_speaker(
                "spk_female_test", main.SpeakerBody(gender="female")
            )
        segment = db.get_segments(project["id"])[0]

        self.assertEqual(speaker["gender"], "female")
        self.assertEqual(speaker["voice"], "km-KH-SreymomNeural")
        self.assertIsNone(segment["tts_path"])
        self.assertIsNone(segment["tts_duration"])
        self.assertEqual(segment["tts_status"], "pending")
        with self.assertRaises(main.HTTPException) as mismatch:
            main.patch_speaker(
                "spk_female_test",
                main.SpeakerBody(
                    gender="female",
                    voice="km-KH-PisethNeural",
                ),
            )
        self.assertEqual(mismatch.exception.status_code, 422)
        db.delete_project(project["id"])

    def test_resume_interrupted_skips_queued_projects(self) -> None:
        project = db.create_project(title="Queued", source_type="upload", language="zh")
        db.update_project(project["id"], status="queued")
        result = jobs.resume_interrupted()
        self.assertNotIn(project["id"], result)
        db.delete_project(project["id"])

    def test_project_preflight_requires_speaker_matching_dependencies(self) -> None:
        project = db.create_project(
            title="Diarization prerequisite", source_type="upload", language="zh"
        )
        health_data = {
            "start_blockers": [],
            "checks": {
                "diarization": {
                    "ok": False,
                    "detail": "SpeechBrain and scikit-learn are required",
                    "fix_cmd": "install backend requirements",
                }
            },
            "temp_free_bytes": 10 * 1024**3,
        }
        with patch.object(
            main, "_health_data", new=AsyncMock(return_value=health_data)
        ):
            with self.assertRaises(main.HTTPException) as raised:
                asyncio.run(main._project_start_health(project))

        self.assertEqual(raised.exception.status_code, 409)
        self.assertEqual(
            raised.exception.detail["checks"][0]["key"], "diarization"
        )
        db.delete_project(project["id"])

    def test_resume_running_project_skips_health_probe(self) -> None:
        project = db.create_project(title="Already running", source_type="upload", language="zh")
        with (
            patch.object(main.jobs, "is_running", return_value=True),
            patch.object(main, "_project_start_health", new_callable=AsyncMock) as health_check,
        ):
            result = asyncio.run(main.resume_project(project["id"]))

        # Resume also reports where it would restart from; the point of
        # this test is that an already-running project skips the probe.
        self.assertEqual(result["ok"], False)
        self.assertEqual(result["status"], "already-running")
        self.assertIn("resumed_from", result)
        self.assertIn("skipped_stages", result)
        health_check.assert_not_awaited()
        db.delete_project(project["id"])

    def test_continue_can_restart_from_a_requested_stage(self) -> None:
        project = db.create_project(title="Restart from refine", source_type="upload")
        with (
            patch.object(main.jobs, "is_running", return_value=False),
            patch.object(
                main, "_project_start_health", new_callable=AsyncMock, return_value={}
            ),
            patch.object(main.jobs, "reset_from") as reset_from,
            patch.object(main.jobs, "start", return_value=True) as start,
        ):
            result = asyncio.run(
                main.continue_project(
                    project["id"], main.ContinueBody(from_stage="refine")
                )
            )

        self.assertEqual(result, {"ok": True, "status": "queued"})
        reset_from.assert_called_once_with(project["id"], "refine")
        start.assert_called_once_with(project["id"], resume=True)
        db.delete_project(project["id"])

    def test_detect_language_handles_malformed_json(self) -> None:
        project = db.create_project(title="Broken", source_type="upload", language="zh")
        db.update_project(project["id"], detected_language="not-json")
        result = main.detect_language(project["id"])
        self.assertEqual(result["ok"], False)
        self.assertEqual(result["result"]["lang"], "zh")
        db.delete_project(project["id"])

    def test_export_coverage_gate_honours_setting_and_override(self) -> None:
        project = db.create_project(title="Coverage gate", source_type="upload")
        db.insert_segments(
            project["id"],
            [{
                "idx": 0,
                "start": 0,
                "end": 2,
                "text_zh": "你好",
                "text_km_final": "សួស្តី",
            }],
        )
        segment_id = db.get_segments(project["id"])[0]["id"]
        db.add_flag(segment_id, project["id"], "meaning", "ត្រូវពិនិត្យ")
        with self.assertRaises(main.HTTPException) as blocked:
            main.export_project(project["id"], main.ExportBody(format="bundle"))
        self.assertEqual(blocked.exception.status_code, 409)
        self.assertIn("100%", blocked.exception.detail)

        with self.assertRaises(main.HTTPException) as overridden:
            main.export_project(
                project["id"], main.ExportBody(format="bundle", override_coverage=True)
            )
        self.assertEqual(overridden.exception.status_code, 409)
        self.assertIn("សំឡេងខ្មែរ", overridden.exception.detail)

        with patch.object(
            main.db,
            "get_settings",
            return_value={"require_coverage": False, "temp_dir": str(Path(self._db_dir.name) / "temp")},
        ):
            with self.assertRaises(main.HTTPException) as disabled:
                main.export_project(project["id"], main.ExportBody(format="bundle"))
        self.assertIn("សំឡេងខ្មែរ", disabled.exception.detail)
        db.delete_project(project["id"])

    def test_diarize_worker_native_cuda_crash_falls_back_to_cpu(self) -> None:
        windows = [
            ({"start": 0.0, "end": 1.0}, np.ones(8000, dtype=np.float32)),
            ({"start": 1.0, "end": 2.0}, np.zeros(12000, dtype=np.float32)),
        ]
        expected = np.ones((2, 192), dtype=np.float32)
        calls: list[tuple[str, bool]] = []

        def fake_worker(
            input_path: Path,
            _output_path: Path,
            _cache_dir: Path,
            device: str,
            *,
            disable_cudnn: bool = False,
        ) -> np.ndarray:
            from pipeline import diarize_worker

            loaded = diarize_worker._load_windows(input_path)
            self.assertEqual([len(audio) for _, audio in loaded], [8000, 12000])
            calls.append((device, disable_cudnn))
            if device == "cuda:0" and not disable_cudnn:
                raise RuntimeError("Could not load symbol cudnnGetLibConfig")
            if device == "cuda:0" and disable_cudnn:
                raise RuntimeError("CUDA driver unavailable")
            return expected

        with patch.object(diarize_pipeline, "_run_diarize_worker", side_effect=fake_worker):
            result = diarize_pipeline._encode_windows_isolated(
                windows,
                Path("cache"),
                "cuda:0",
                work_dir=Path(self._db_dir.name),
            )

        np.testing.assert_array_equal(result, expected)
        self.assertEqual(calls, [("cuda:0", False), ("cuda:0", True), ("cpu", False)])

    def test_register_nvidia_runtime_dirs_prefers_torch_cudnn_once(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            torch_lib = root / "torch" / "lib"
            torch_lib.mkdir(parents=True)
            (torch_lib / "cudnn64_9.dll").write_bytes(b"stub")
            nvidia_cublas = root / "nvidia" / "cublas" / "bin"
            nvidia_cudnn = root / "nvidia" / "cudnn" / "bin"
            nvidia_cublas.mkdir(parents=True)
            nvidia_cudnn.mkdir(parents=True)

            added_dirs: list[str] = []
            loaded_dlls: list[str] = []
            orig_registered = stt_provider._DLL_DIRS_REGISTERED
            orig_preloaded = stt_provider._TORCH_CUDNN_PRELOADED
            orig_handles = list(stt_provider._DLL_DIRECTORY_HANDLES)
            orig_dlls = list(stt_provider._CUDA_DLL_HANDLES)
            try:
                stt_provider._DLL_DIRS_REGISTERED = False
                stt_provider._TORCH_CUDNN_PRELOADED = False
                with (
                    patch.object(sys, "path", [str(root)]),
                    patch.object(stt_provider.os, "name", "nt"),
                    patch.object(
                        stt_provider.os,
                        "add_dll_directory",
                        side_effect=lambda p: added_dirs.append(p) or p,
                        create=True,
                    ),
                    patch("ctypes.WinDLL", side_effect=lambda p: loaded_dlls.append(p) or p, create=True),
                ):
                    stt_provider._register_nvidia_runtime_dirs()
                    stt_provider._register_nvidia_runtime_dirs()
            finally:
                stt_provider._DLL_DIRS_REGISTERED = orig_registered
                stt_provider._TORCH_CUDNN_PRELOADED = orig_preloaded
                stt_provider._DLL_DIRECTORY_HANDLES[:] = orig_handles
                stt_provider._CUDA_DLL_HANDLES[:] = orig_dlls

            self.assertEqual(added_dirs, [str(torch_lib), str(nvidia_cublas)])
            self.assertEqual(loaded_dlls, [str(torch_lib / "cudnn64_9.dll")])
            self.assertNotIn(str(nvidia_cudnn), added_dirs)

    def test_verify_stage_respects_disabled_require_coverage_setting(self) -> None:
        project = db.create_project(title="Verify setting", source_type="upload")
        db.insert_segments(
            project["id"],
            [{
                "idx": 0,
                "start": 0,
                "end": 2,
                "text_zh": "你好",
                "text_km_final": "",
            }],
        )

        async def _noop(_pct: float, **_kwargs: object) -> None:
            return None

        with (
            patch.object(verify_pipeline, "_llm_check", new_callable=AsyncMock),
            patch.object(
                verify_pipeline, "get_settings", return_value={"require_coverage": False}
            ),
        ):
            asyncio.run(verify_pipeline.run(project, _noop))
        self.assertEqual(db.get_project(project["id"])["coverage"], 0.0)
        db.delete_project(project["id"])


if __name__ == "__main__":
    unittest.main()
