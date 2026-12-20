"""
Tests for Event-Driven Frame Selection & Strict Qwen3-VL Token Budgeting:
1. A 3-minute video is never sent as a complete video to Qwen; only selected JPEG frames <= budget.
2. Explicit measurements ("2 tablespoons sugar", "100 grams of flour", "एक कप दूध") do NOT trigger visual quantity analysis.
3. Vague quantity ("थोड़ा सा घी") retrieves frames around the actual word-level spoken phrase.
4. A cooking action without a spoken cue still triggers lightweight independent visual event selection.
5. Repeated similar frames are deduplicated.
6. Long sessions are processed in bounded sub-requests without token-limit errors.
7. Missing visual evidence produces an unknown/uncertain observation rather than an invented quantity.
"""

import json
import os
from pathlib import Path
import tempfile
import unittest

import cv2
import numpy as np

from app.config import settings
from app.cooking_agent import (
    _compact_evidence_bundle_for_budget,
    estimate_request_tokens,
    generate_bilingual_recipe_with_qwen,
    split_frames_for_budget,
)
from app.frame_extractor import (
    classify_transcript_segment,
    detect_explicit_measurements,
    extract_session_frames,
    select_important_moments_across_timeline,
)
from app.analysis_interface import build_strands_frame_content_blocks
from tests.test_frame_extractor import _create_synthetic_cooking_video


class TestEventDrivenBudget(unittest.TestCase):
    def test_case_2_explicit_measurements_skip_visual_quantity_analysis(self):
        cases = [
            "Add 2 tablespoons of sugar.",
            "Take 100 grams of flour.",
            "एक कप दूध डालें।",
        ]
        for text in cases:
            explicit = detect_explicit_measurements(text)
            self.assertGreaterEqual(len(explicit), 1, f"Expected explicit measurement in: {text}")
            classified = classify_transcript_segment(
                {"id": "seg-exp", "text": text, "startTime": 10.0, "endTime": 12.0}
            )
            self.assertEqual(classified["case"], "case_a_explicit_measurement")
            self.assertFalse(classified["needs_visual_analysis"])
            self.assertEqual(classified["visual_triggers"], [])

    def test_case_3_vague_quantity_retrieves_frames_around_word_level_phrase(self):
        seg = {
            "id": "seg-vague",
            "text": "पहले पैन गरम करें फिर थोड़ा सा घी डालें।",
            "startTime": 2.0,
            "endTime": 12.0,
            "items": [
                {"content": "पहले", "type": "pronunciation", "startTime": 2.0, "endTime": 2.4},
                {"content": "थोड़ा", "type": "pronunciation", "startTime": 7.0, "endTime": 7.4},
                {"content": "सा", "type": "pronunciation", "startTime": 7.4, "endTime": 7.8},
                {"content": "घी", "type": "pronunciation", "startTime": 7.9, "endTime": 8.3},
            ],
        }
        classified = classify_transcript_segment(seg)
        self.assertEqual(classified["case"], "case_b_vague_measurement")
        self.assertTrue(classified["needs_visual_analysis"])
        vague = next(
            (e for e in classified["visual_triggers"] if e["cue_type"] == "spoken_vague_quantity"),
            None,
        )
        self.assertIsNotNone(vague)
        self.assertEqual(vague["timestamp"], 7.0)
        self.assertEqual(vague["phrase"], "थोड़ा सा")
        self.assertEqual(vague["timing_precision"], "word_level")

    def test_case_4_and_5_silent_visual_event_and_duplicate_frame_deduplication(self):
        with tempfile.TemporaryDirectory(prefix="andaaz_silent_vis_") as tmp_dir:
            data_root = Path(tmp_dir)
            session_id = "session-silent-visual"
            tmp_session = data_root / "tmp" / session_id
            chunks_dir = tmp_session / "chunks"
            chunks_dir.mkdir(parents=True, exist_ok=True)

            # Synthetic video with static frames + 1 strong visual motion/color event, NO speech at all
            vid = tmp_session / "src.mp4"
            _create_synthetic_cooking_video(vid, fps=10, duration_sec=8)
            (chunks_dir / "chunk_000000.webm").write_bytes(vid.read_bytes())
            vid.unlink()

            (tmp_session / "metadata.json").write_text(
                json.dumps(
                    {
                        "session_id": session_id,
                        "status": "finalized",
                        "assembled_video_path": None,
                        "chunks": {
                            "0": {
                                "sequence_number": 0,
                                "start_timestamp": 0.0,
                                "end_timestamp": 8.0,
                                "relative_path": "chunks/chunk_000000.webm",
                            }
                        },
                        "transcript_segments": [],
                    }
                ),
                encoding="utf-8",
            )

            res = extract_session_frames(
                session_id,
                transcript_segments=[],
                data_root=data_root,
            )
            # Case 4: Silent visual event still detected and frames extracted
            self.assertGreaterEqual(len(res["extracted_frames"]), 1)
            self.assertTrue(
                any(
                    "visual_motion" in f["trigger_sources"]
                    or "visual_color_change" in f["trigger_sources"]
                    for f in res["extracted_frames"]
                )
            )
            # Case 5: Deduplicated — extracted frames are far fewer than total sampled frames
            self.assertLess(len(res["extracted_frames"]), res["total_sampled_frames"] // 2)
            # Case 7: No speech -> explicitly marked no_overlapping_speech (never invented)
            for f in res["extracted_frames"]:
                self.assertEqual(f["associated_transcript_segment_ids"], [])
                self.assertEqual(f["association_uncertainty"], "no_overlapping_speech")

    def test_case_1_and_6_strict_image_and_token_budget_splits_large_groups(self):
        # Verify conservative output token limits are NOT inflated
        self.assertLessEqual(settings.observation_max_output_tokens, 1000)
        self.assertLessEqual(settings.recipe_max_output_tokens, 4096)
        self.assertLessEqual(settings.max_images_per_request, 4)

        # Simulate a 10-frame event exceeding max_images_per_request=4
        many_frames = [
            {"frame_id": f"frame_{i:04d}", "timestamp": float(i), "image_path": f"f_{i}.jpg"}
            for i in range(10)
        ]
        batches = split_frames_for_budget(
            many_frames,
            "Analyze these cooking frames.",
            max_images=4,
            max_input_tokens=6000,
        )
        # All 10 frames preserved across bounded batches (never silently discarded)
        self.assertEqual(sum(len(b) for b in batches), 10)
        for batch in batches:
            self.assertLessEqual(len(batch), 4)
            self.assertLessEqual(
                estimate_request_tokens("Analyze these cooking frames.", len(batch)),
                6000,
            )

        # Verify build_strands_frame_content_blocks sends ONLY JPEG image blocks, never video
        with tempfile.TemporaryDirectory(prefix="andaaz_jpg_only_") as tmp_dir:
            jpg = Path(tmp_dir) / "sample.jpg"
            cv2.imwrite(str(jpg), np.zeros((100, 100, 3), dtype=np.uint8))
            blocks = build_strands_frame_content_blocks(
                [{"frame_id": "f1", "timestamp": 1.0, "role": "during", "image_path": str(jpg)}],
                "Inspect",
            )
            image_blocks = [b for b in blocks if "image" in b]
            self.assertEqual(len(image_blocks), 1)
            self.assertEqual(image_blocks[0]["image"]["format"], "jpeg")

    def test_case_6_long_3min_session_bilingual_recipe_fits_conservative_token_budget(self):
        # Regression check on the real 3-minute session if present & token configured
        obs_path = (
            Path(__file__).resolve().parent.parent.parent
            / "backend"
            / ".local-data"
            / "sessions"
            / "session-1797615785700-gn0tx8"
            / "observations.json"
        )
        if not obs_path.exists() or not os.getenv("AWS_BEARER_TOKEN_BEDROCK"):
            self.skipTest("3-minute regression session or Bedrock token not present")

        obs_data = json.loads(obs_path.read_text(encoding="utf-8"))
        recipe = generate_bilingual_recipe_with_qwen(
            session_id="session-1797615785700-gn0tx8",
            recipe_name=obs_data.get("recipe_name", "Gajar ka Halwa"),
            cook_name=obs_data.get("cook_name", "Dadi"),
            observations=obs_data.get("observations", []),
            transcript_segments=obs_data.get("original_transcripts", []),
        )
        self.assertTrue(recipe["hindi"].get("title"))
        self.assertTrue(recipe["english"].get("title"))
        self.assertGreaterEqual(len(recipe["hindi"].get("steps", [])), 3)
        self.assertGreaterEqual(len(recipe["english"].get("steps", [])), 3)

    def test_long_30min_video_captures_important_moments_across_full_timeline_and_compacts_budget(self):
        # Simulate 45 candidate moments across a 30-minute (1800s) cooking session:
        # lots of early visual noise + 3 key vague-quantity moments at 1m, 15m, and 29m.
        moments = []
        for i in range(42):
            moments.append(
                {
                    "moment_id": f"moment_v_{i:03d}",
                    "timestamp": float(i * 40 + 10),
                    "sources": ["visual_motion"],
                    "salience": 1.1,
                }
            )
        key_moments = [
            {"moment_id": "moment_start_ghee", "timestamp": 60.0, "sources": ["spoken_vague_quantity"], "salience": 2.0},
            {"moment_id": "moment_mid_milk", "timestamp": 900.0, "sources": ["spoken_vague_quantity"], "salience": 2.0},
            {"moment_id": "moment_end_khoya", "timestamp": 1740.0, "sources": ["spoken_vague_quantity"], "salience": 2.0},
        ]
        selected = select_important_moments_across_timeline(
            moments + key_moments,
            max_moments=12,
            total_duration_sec=1800.0,
        )
        selected_ids = {m["moment_id"] for m in selected}
        self.assertEqual(len(selected), 12)
        # All 3 key vague-quantity moments (1m, 15m, 29m) MUST be kept — no early cutoff!
        self.assertIn("moment_start_ghee", selected_ids)
        self.assertIn("moment_mid_milk", selected_ids)
        self.assertIn("moment_end_khoya", selected_ids)
        # Chronological order preserved and late video covered
        self.assertGreaterEqual(selected[-1]["timestamp"], 1700.0)

        # Simulate a chatty 30-minute transcript (250 segments) -> compacted under 6000 tokens
        huge_transcripts = [
            {"id": f"filler-{i}", "timestamp": f"{i//60:02d}:{i%60:02d}", "text": "हां जी बस ऐसे ही चलाते रहना है और बात करते रहते हैं।"}
            for i in range(250)
        ] + [
            {"id": "exp-1", "timestamp": "05:00", "text": "2 tablespoons of sugar"},
            {"id": "vague-1", "timestamp": "15:00", "text": "थोड़ा सा घी डालें"},
        ]
        bundle = {
            "recipe_name": "Gajar ka Halwa",
            "cook_name": "Dadi",
            "explicit_spoken_measurements": [
                {"segment_id": "exp-1", "timestamp": "05:00", "measurements": ["2 tablespoons"], "text": "2 tablespoons of sugar"}
            ],
            "verbatim_transcripts": huge_transcripts,
            "chronological_observations": [],
        }
        compacted = _compact_evidence_bundle_for_budget(bundle, max_input_tokens=6000)
        self.assertTrue(compacted.get("evidence_compacted_for_long_session"))
        kept_ids = {s["id"] for s in compacted["verbatim_transcripts"]}
        self.assertIn("exp-1", kept_ids)
        self.assertIn("vague-1", kept_ids)
        self.assertLessEqual(
            len(json.dumps(compacted, ensure_ascii=False, separators=(",", ":"))) // 3,
            6000,
        )


if __name__ == "__main__":
    unittest.main()
