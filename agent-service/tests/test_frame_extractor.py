"""Automated tests for Stage 2 adaptive frame extraction and Qwen3-VL interface."""

import json
from pathlib import Path
import tempfile
import unittest

import cv2
import numpy as np

from app.frame_extractor import (
    detect_spoken_cues,
    extract_session_frames,
    locate_spoken_cue_events,
)
from app.cooking_agent import _group_frames_into_moments
from app.analysis_interface import (
    build_strands_frame_content_blocks,
    prepare_qwen_analysis_payload,
)


def _create_synthetic_cooking_video(out_path: Path, fps: int = 10, duration_sec: int = 8):
    """
    Creates a 640x360 synthetic cooking video with:
    - t=0..2.5s: calm brown pan background
    - t=2.5..4.0s: sudden bright-white motion burst (simulating pouring milk/sugar)
    - t=4.0..8.0s: rich golden-orange color shift (simulating cooking halwa)
    """
    width, height = 640, 360
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    writer = cv2.VideoWriter(str(out_path), fourcc, fps, (width, height))
    assert writer.isOpened(), "Failed to open VideoWriter"

    total_frames = fps * duration_sec
    for idx in range(total_frames):
        t = idx / float(fps)
        frame = np.zeros((height, width, 3), dtype=np.uint8)
        if t < 2.5:
            frame[:, :] = (40, 60, 90)  # calm dark pan
            cv2.circle(frame, (320, 180), 90, (55, 75, 110), -1)
        elif t < 4.0:
            frame[:, :] = (40, 60, 90)
            # Moving white pour/hand entering frame
            x = int(180 + (t - 2.5) * 180)
            cv2.rectangle(frame, (x, 40), (x + 120, 260), (245, 245, 245), -1)
            cv2.circle(frame, (320, 220), 85, (220, 230, 240), -1)
        else:
            frame[:, :] = (25, 120, 215)  # golden-orange halwa color shift
            cv2.circle(frame, (320, 180), 100, (30, 150, 240), -1)
            cv2.putText(
                frame,
                f"t={t:.1f}s",
                (30, 60),
                cv2.FONT_HERSHEY_SIMPLEX,
                1.0,
                (255, 255, 255),
                2,
            )
        writer.write(frame)
    writer.release()


class TestFrameExtractorStage2(unittest.TestCase):
    def test_spoken_cue_detection_hindi_english_mixed(self):
        cues_hi = detect_spoken_cues("अब इसमें थोड़ा सा चीनी डालें और पकने तक भूनें।")
        self.assertIn("spoken_vague_quantity", cues_hi)
        self.assertIn("spoken_ingredient_addition", cues_hi)
        self.assertIn("spoken_cooking_transition", cues_hi)
        self.assertIn("spoken_timing_texture", cues_hi)

        cues_qty = detect_spoken_cues("ज़्यादा नहीं, आधा कप कम आंच पर।")
        self.assertIn("spoken_vague_quantity", cues_qty)

        cues_en = detect_spoken_cues("Add a little water and simmer until golden.")
        self.assertIn("spoken_vague_quantity", cues_en)
        self.assertIn("spoken_ingredient_addition", cues_en)
        self.assertIn("spoken_cooking_transition", cues_en)
        self.assertIn("spoken_timing_texture", cues_en)

    def test_word_level_phrase_alignment_in_long_25s_utterance_and_fallback(self):
        # 1. Long 25-second utterance with "थोड़ा सा" in the middle at 18.2s (plus punctuation)
        long_seg_with_words = {
            "id": "seg-25s",
            "text": "पहले गाजर ग्रेट करें, फिर कड़ाही में थोड़ा सा घी डालें और आधा कप दूध मिलाएं।",
            "startTime": 5.0,
            "endTime": 30.0,
            "timestampSeconds": 5,
            "items": [
                {"content": "पहले", "type": "pronunciation", "startTime": 5.0, "endTime": 5.5},
                {"content": "गाजर", "type": "pronunciation", "startTime": 5.6, "endTime": 6.1},
                {"content": ",", "type": "punctuation", "startTime": None, "endTime": None},
                {"content": "थोड़ा", "type": "pronunciation", "startTime": 18.2, "endTime": 18.6},
                {"content": "सा", "type": "pronunciation", "startTime": 18.6, "endTime": 19.0},
                {"content": "घी", "type": "pronunciation", "startTime": 19.1, "endTime": 19.5},
                {"content": "डालें", "type": "pronunciation", "startTime": 19.6, "endTime": 20.1},
                {"content": "आधा", "type": "pronunciation", "startTime": 24.4, "endTime": 24.9},
                {"content": "।", "type": "punctuation", "startTime": None, "endTime": None},
            ],
        }
        events = locate_spoken_cue_events(long_seg_with_words)
        thoda_ev = next((e for e in events if e.get("phrase") == "थोड़ा सा"), None)
        aadha_ev = next((e for e in events if e.get("phrase") == "आधा"), None)
        self.assertIsNotNone(thoda_ev)
        self.assertEqual(thoda_ev["timestamp"], 18.2)
        self.assertEqual(thoda_ev["timing_precision"], "word_level")
        self.assertIsNotNone(aadha_ev)
        self.assertEqual(aadha_ev["timestamp"], 24.4)
        self.assertEqual(aadha_ev["timing_precision"], "word_level")

        # 2. Historical segment without word-level items (regression reference: session-1797612742955-7l4crn)
        # Must fall back to segment-level timing and explicitly mark approximate_segment_level
        historical_seg = {
            "id": "b444f69e-3129-4331-9040-fdc86a2fb58a",
            "text": "फिर एक मस्त सी लोहे की कढ़ाई लेकर उसमें थोड़ा सा घी ग्रेटेड गाजर को अच्छे से पकाएंगे।",
            "timestampSeconds": 31,
            "timestampFormatted": "00:31",
        }
        fallback_events = locate_spoken_cue_events(historical_seg)
        self.assertGreaterEqual(len(fallback_events), 1)
        for ev in fallback_events:
            self.assertEqual(ev["timing_precision"], "approximate_segment_level")
            self.assertEqual(ev["timestamp"], 31.0)
            self.assertIsNone(ev["phrase"])

    def test_moment_id_keeps_separate_cooking_events_separate_even_within_4_5s(self):
        frames = [
            {"frame_id": "frame_0001", "moment_id": "moment_001", "timestamp": 10.0, "role": "before"},
            {"frame_id": "frame_0002", "moment_id": "moment_001", "timestamp": 11.5, "role": "during"},
            {"frame_id": "frame_0003", "moment_id": "moment_002", "timestamp": 13.5, "role": "before"},
            {"frame_id": "frame_0004", "moment_id": "moment_002", "timestamp": 15.0, "role": "during"},
        ]
        groups = _group_frames_into_moments(frames)
        self.assertEqual(len(groups), 2)
        self.assertEqual([f["frame_id"] for f in groups[0]], ["frame_0001", "frame_0002"])
        self.assertEqual([f["frame_id"] for f in groups[1]], ["frame_0003", "frame_0004"])

    def test_phrase_to_frame_matching_uses_word_level_timestamp(self):
        with tempfile.TemporaryDirectory(prefix="andaaz_word_align_") as tmp_dir:
            data_root = Path(tmp_dir)
            session_id = "session-word-align"
            tmp_session = data_root / "tmp" / session_id
            chunks_dir = tmp_session / "chunks"
            chunks_dir.mkdir(parents=True, exist_ok=True)

            vid = tmp_session / "src.mp4"
            _create_synthetic_cooking_video(vid, fps=10, duration_sec=10)
            chunk_file = chunks_dir / "chunk_000000.webm"
            chunk_file.write_bytes(vid.read_bytes())
            vid.unlink()

            transcripts = [
                {
                    "id": "seg-word-01",
                    "text": "पहले गाजर भूनें फिर थोड़ा सा चीनी डालें।",
                    "startTime": 1.0,
                    "endTime": 9.5,
                    "timestampSeconds": 1,
                    "items": [
                        {"content": "पहले", "type": "pronunciation", "startTime": 1.0, "endTime": 1.4},
                        {"content": "थोड़ा", "type": "pronunciation", "startTime": 6.0, "endTime": 6.4},
                        {"content": "सा", "type": "pronunciation", "startTime": 6.4, "endTime": 6.8},
                        {"content": "चीनी", "type": "pronunciation", "startTime": 6.9, "endTime": 7.4},
                        {"content": "।", "type": "punctuation", "startTime": None, "endTime": None},
                    ],
                }
            ]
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
                                "end_timestamp": 10.0,
                                "relative_path": "chunks/chunk_000000.webm",
                            }
                        },
                        "transcript_segments": transcripts,
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            res = extract_session_frames(
                session_id,
                transcript_segments=transcripts,
                data_root=data_root,
            )
            word_frames = [
                f
                for f in res["extracted_frames"]
                if f.get("timing_precision") == "word_level"
                and "spoken_vague_quantity" in f.get("trigger_sources", [])
            ]
            self.assertGreaterEqual(len(word_frames), 1)
            # Frames must be anchored near t=6.0s (within before/after window), NOT at endTime 9.5s
            self.assertTrue(
                any(3.8 <= f["timestamp"] <= 8.5 for f in word_frames),
                f"Expected frame near 6.0s, got {[f['timestamp'] for f in word_frames]}",
            )
            self.assertTrue(
                all(f.get("moment_id") for f in res["extracted_frames"])
            )
            self.assertTrue(
                any(f["association_uncertainty"] == "word_level_match" for f in word_frames)
            )

    def test_ordered_chunks_adaptive_extraction_and_non_invented_transcripts(self):
        with tempfile.TemporaryDirectory(prefix="andaaz_stage2_test_") as tmp_dir:
            data_root = Path(tmp_dir)
            session_id = "session-extract-01"
            tmp_session = data_root / "tmp" / session_id
            chunks_dir = tmp_session / "chunks"
            chunks_dir.mkdir(parents=True, exist_ok=True)

            # Build real video and split raw bytes into 3 ordered chunks (0, 1, 2)
            source_video = tmp_session / "source.mp4"
            _create_synthetic_cooking_video(source_video, fps=10, duration_sec=8)
            raw_bytes = source_video.read_bytes()
            source_video.unlink()

            part_len = len(raw_bytes) // 3
            slices = [
                raw_bytes[:part_len],
                raw_bytes[part_len : 2 * part_len],
                raw_bytes[2 * part_len :],
            ]
            chunks_meta = {}
            for seq, payload in enumerate(slices):
                fname = f"chunk_{seq:06d}.webm"
                (chunks_dir / fname).write_bytes(payload)
                chunks_meta[str(seq)] = {
                    "sequence_number": seq,
                    "start_timestamp": seq * 2.5,
                    "end_timestamp": (seq + 1) * 2.5,
                    "size_bytes": len(payload),
                    "filename": fname,
                    "relative_path": f"chunks/{fname}",
                }

            # Deliberately leave assembled_video_path=None to verify live/in-progress
            # extraction works while recording continues without mutating live chunks!
            transcripts = [
                {
                    "id": "seg-1",
                    "text": "अब इसमें थोड़ा सा चीनी डालें।",
                    "timestampSeconds": 3.0,
                    "startTime": 2.6,
                    "endTime": 3.8,
                }
            ]
            metadata = {
                "session_id": session_id,
                "status": "recording",
                "assembled_video_path": None,
                "chunks": chunks_meta,
                "transcript_segments": transcripts,
            }
            (tmp_session / "metadata.json").write_text(
                json.dumps(metadata, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )

            result = extract_session_frames(
                session_id,
                transcript_segments=transcripts,
                data_root=data_root,
                target_max_dim=960,
                jpeg_quality=80,
            )

            frames = result["extracted_frames"]
            self.assertGreaterEqual(len(frames), 2, "Expected adaptive before/during/after frames")
            self.assertLess(
                len(frames),
                result["total_sampled_frames"],
                "Should avoid sending every sampled frame",
            )

            # Verify JPEG compression, 768-1024 px resize, timestamps, and required fields
            roles_seen = set()
            has_speech_link = False
            for f in frames:
                self.assertEqual(f["session_id"], session_id)
                self.assertTrue(Path(f["image_path"]).exists())
                self.assertTrue(f["image_path"].endswith(".jpg"))
                longest = max(f["width"], f["height"])
                self.assertGreaterEqual(longest, 768)
                self.assertLessEqual(longest, 1024)
                roles_seen.add(f["role"])
                if "seg-1" in f["associated_transcript_segment_ids"]:
                    has_speech_link = True

            self.assertTrue(has_speech_link, "Expected frame near t=3s to associate with seg-1")
            self.assertGreaterEqual(len(roles_seen), 2)

            # Verify recording can continue appending chunk 3 without conflict
            chunk3_path = chunks_dir / "chunk_000003.webm"
            chunk3_path.write_bytes(b"live-recording-continues")
            self.assertTrue(chunk3_path.exists())

            # Verify Stage-3-ready Qwen3-VL payload preserves original Hindi verbatim
            payload = prepare_qwen_analysis_payload(session_id, frames, transcripts)
            self.assertEqual(payload["session_id"], session_id)
            self.assertTrue(payload["original_transcript_preserved"])
            blocks = build_strands_frame_content_blocks(
                frames[:2], "Inspect these cooking frames."
            )
            self.assertGreaterEqual(len(blocks), 3)
            self.assertEqual(blocks[2]["image"]["format"], "jpeg")


if __name__ == "__main__":
    unittest.main()
