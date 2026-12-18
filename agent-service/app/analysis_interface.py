"""
Clean Stage-2 -> Stage-3 interface preparing extracted timestamped frames and
verbatim transcript segments for the existing Strands + Qwen3-VL agent.

Does NOT implement recipe generation yet and never invents measurements or
clarifications.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any


def prepare_qwen_analysis_payload(
    session_id: str,
    extracted_frames: list[dict[str, Any]],
    transcript_segments: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """
    Packages selected compressed frames and verbatim transcript segments into a
    structured payload ready to pass into the Strands + Qwen3-VL agent.
    """
    segments_by_id = {
        str(seg.get("id")): {
            "id": str(seg.get("id")),
            "text": seg.get("text", ""),
            "timestampSeconds": seg.get("timestampSeconds"),
            "startTime": seg.get("startTime"),
            "endTime": seg.get("endTime"),
        }
        for seg in (transcript_segments or [])
        if seg.get("id")
    }

    frame_items = []
    for frame in extracted_frames:
        assoc_ids = list(frame.get("associated_transcript_segment_ids") or [])
        matched_segments = [
            segments_by_id[sid] for sid in assoc_ids if sid in segments_by_id
        ]
        frame_items.append(
            {
                "frame_id": frame["frame_id"],
                "session_id": frame["session_id"],
                "timestamp": frame["timestamp"],
                "role": frame.get("role", "during"),
                "image_path": frame["image_path"],
                "associated_transcript_segment_ids": assoc_ids,
                "association_uncertainty": frame.get(
                    "association_uncertainty", "no_overlapping_speech"
                ),
                "associated_transcripts": matched_segments,
            }
        )

    return {
        "session_id": session_id,
        "frame_count": len(frame_items),
        "frames": frame_items,
        "original_transcript_preserved": True,
    }


def build_strands_frame_content_blocks(
    frame_records: list[dict[str, Any]],
    prompt_text: str,
) -> list[dict[str, Any]]:
    """
    Converts selected JPEG frame records on local disk into Strands multimodal
    content blocks compatible with OpenAIModel -> Qwen3-VL.
    """
    blocks: list[dict[str, Any]] = [{"text": prompt_text}]
    for frame in frame_records:
        image_path = Path(frame["image_path"])
        if not image_path.exists():
            continue
        blocks.append(
            {
                "text": (
                    f"[frame_id={frame['frame_id']} "
                    f"timestamp={frame['timestamp']}s "
                    f"role={frame.get('role', 'during')}]"
                )
            }
        )
        blocks.append(
            {
                "image": {
                    "format": "jpeg",
                    "source": {"bytes": image_path.read_bytes()},
                }
            }
        )
    return blocks
