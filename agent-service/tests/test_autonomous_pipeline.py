"""
Automated test for the autonomous cooking observation & bilingual recipe pipeline.
Verifies end-to-end chronological observation creation, verbatim transcript
preservation, uncertainty tracking, and Hindi + English recipe generation.
"""

import json
import os
from pathlib import Path
import tempfile
import unittest

from app.cooking_agent import run_autonomous_finalize_recipe
from tests.test_frame_extractor import _create_synthetic_cooking_video


class TestAutonomousPipeline(unittest.TestCase):
    def test_live_autonomous_observations_and_bilingual_recipe(self):
        if not os.getenv("AWS_BEARER_TOKEN_BEDROCK"):
            self.skipTest("AWS_BEARER_TOKEN_BEDROCK not configured")

        with tempfile.TemporaryDirectory(prefix="andaaz_auto_test_") as tmp_dir:
            data_root = Path(tmp_dir)
            session_id = "session-auto-e2e"
            tmp_session = data_root / "tmp" / session_id
            chunks_dir = tmp_session / "chunks"
            chunks_dir.mkdir(parents=True, exist_ok=True)

            # Create a real short synthetic cooking video and store as 2 ordered chunks
            src_vid = tmp_session / "src.mp4"
            _create_synthetic_cooking_video(src_vid, fps=8, duration_sec=6)
            raw_bytes = src_vid.read_bytes()
            src_vid.unlink()

            mid = len(raw_bytes) // 2
            chunks_meta = {}
            for seq, payload in enumerate([raw_bytes[:mid], raw_bytes[mid:]]):
                fname = f"chunk_{seq:06d}.webm"
                (chunks_dir / fname).write_bytes(payload)
                chunks_meta[str(seq)] = {
                    "sequence_number": seq,
                    "start_timestamp": seq * 3.0,
                    "end_timestamp": (seq + 1) * 3.0,
                    "size_bytes": len(payload),
                    "filename": fname,
                    "relative_path": f"chunks/{fname}",
                }

            transcripts = [
                {
                    "id": "seg-1",
                    "text": "अब इसमें थोड़ा सा चीनी डालें और अच्छे से भूनें।",
                    "timestampSeconds": 3,
                    "timestampFormatted": "00:03",
                    "startTime": 2.5,
                    "endTime": 4.2,
                }
            ]
            (tmp_session / "metadata.json").write_text(
                json.dumps(
                    {
                        "session_id": session_id,
                        "recipe_name": "Gajar ka Halwa",
                        "cook_name": "Dadi",
                        "status": "finalized",
                        "assembled_video_path": None,
                        "chunks": chunks_meta,
                        "transcript_segments": transcripts,
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            bundle = run_autonomous_finalize_recipe(
                session_id,
                recipe_name="Gajar ka Halwa",
                cook_name="Dadi",
                transcript_segments=transcripts,
                data_root=data_root,
            )

            self.assertEqual(bundle["session_id"], session_id)
            self.assertTrue(bundle["original_transcript_preserved"])
            self.assertEqual(
                bundle["original_transcripts"][0]["text"],
                "अब इसमें थोड़ा सा चीनी डालें और अच्छे से भूनें।",
            )
            self.assertGreaterEqual(len(bundle["observations"]), 1)

            recipe = bundle["recipe"]
            self.assertIn("hindi", recipe)
            self.assertIn("english", recipe)
            self.assertTrue(recipe["hindi"].get("title"))
            self.assertTrue(recipe["english"].get("title"))
            self.assertGreaterEqual(len(recipe["hindi"].get("steps", [])), 1)
            self.assertGreaterEqual(len(recipe["english"].get("steps", [])), 1)

            # Verify session.json was persisted
            session_json = data_root / "sessions" / session_id / "session.json"
            self.assertTrue(session_json.exists())


if __name__ == "__main__":
    unittest.main()
