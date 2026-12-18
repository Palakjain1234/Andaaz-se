"""
Deterministic event-driven local video frame extraction module for Andaaz Se.

Responsibilities:
- Read stored temporary video chunks in strict sequence order from
  backend/.local-data/tmp/<session_id>/.
- Maintain a bounded rolling video frame buffer with exact session timestamps
  so full videos are never held in memory.
- Detect important cooking events independently from TWO sources:
  1. Spoken cues (Hindi/English/mixed): vague quantities (थोड़ा सा, ज़्यादा, कम, आधा),
     ingredient additions, cooking transitions, and timing/texture references.
  2. Visual events: motion spikes (adding/stirring) and HSV colour/texture changes.
- Retrieve sharp, non-redundant before/during/after frames around each event.
- Resize selected frames to ~768-1024 px and compress as JPEG into permanent
  backend/.local-data/sessions/<session_id>/frames/.
- Preserve exact session-relative timestamps (numeric + MM:SS) and associate
  transcript segment IDs strictly by timestamp overlap (never inventing links).
"""

from __future__ import annotations

from collections import deque
from dataclasses import asdict, dataclass
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unicodedata
from typing import Any

import cv2
import imageio_ffmpeg
import numpy as np

DEFAULT_BACKEND_DATA_ROOT = (
    Path(__file__).resolve().parent.parent.parent / "backend" / ".local-data"
)

# Extensible spoken cue rules (matched using Unicode NFD so precomposed/decomposed
# Devanagari like ड़/ड+़ and ज़/ज+़ both match reliably without mutating original text)
SPOKEN_CUE_CATALOG: list[tuple[str, str]] = [
    # Vague quantities
    ("थोड़ा सा", "spoken_vague_quantity"),
    ("थोड़ी सी", "spoken_vague_quantity"),
    ("थोड़े से", "spoken_vague_quantity"),
    ("थोडा सा", "spoken_vague_quantity"),
    ("थोड़ा", "spoken_vague_quantity"),
    ("ज़रा सा", "spoken_vague_quantity"),
    ("जरा सा", "spoken_vague_quantity"),
    ("ज़्यादा", "spoken_vague_quantity"),
    ("ज्यादा", "spoken_vague_quantity"),
    ("कम", "spoken_vague_quantity"),
    ("आधा", "spoken_vague_quantity"),
    ("आधी", "spoken_vague_quantity"),
    ("स्वादानुसार", "spoken_vague_quantity"),
    ("जरूरत के हिसाब से", "spoken_vague_quantity"),
    ("ज़रूरत के हिसाब से", "spoken_vague_quantity"),
    ("a little", "spoken_vague_quantity"),
    ("some amount", "spoken_vague_quantity"),
    ("half", "spoken_vague_quantity"),
    ("to taste", "spoken_vague_quantity"),
    ("as required", "spoken_vague_quantity"),
    # Ingredient additions
    ("डालें", "spoken_ingredient_addition"),
    ("डालो", "spoken_ingredient_addition"),
    ("डाल दो", "spoken_ingredient_addition"),
    ("मिलाएं", "spoken_ingredient_addition"),
    ("मिलाओ", "spoken_ingredient_addition"),
    ("add", "spoken_ingredient_addition"),
    ("pour", "spoken_ingredient_addition"),
    ("mix", "spoken_ingredient_addition"),
    # Cooking transitions & instructions
    ("भूनें", "spoken_cooking_transition"),
    ("भूनो", "spoken_cooking_transition"),
    ("उबालें", "spoken_cooking_transition"),
    ("धीमी आंच", "spoken_cooking_transition"),
    ("तेज़ आंच", "spoken_cooking_transition"),
    ("चलाते रहें", "spoken_cooking_transition"),
    ("fry", "spoken_cooking_transition"),
    ("roast", "spoken_cooking_transition"),
    ("simmer", "spoken_cooking_transition"),
    ("stir", "spoken_cooking_transition"),
    # Timing & texture/colour references
    ("पकने तक", "spoken_timing_texture"),
    ("गलने तक", "spoken_timing_texture"),
    ("सुनहरा", "spoken_timing_texture"),
    ("गाढ़ा", "spoken_timing_texture"),
    ("मिनट", "spoken_timing_texture"),
    ("until done", "spoken_timing_texture"),
    ("golden", "spoken_timing_texture"),
    ("thick", "spoken_timing_texture"),
    ("minutes", "spoken_timing_texture"),
]

_NORMALIZED_SPOKEN_CUES: list[tuple[str, str]] = [
    (unicodedata.normalize("NFD", phrase).lower(), cue_type)
    for phrase, cue_type in SPOKEN_CUE_CATALOG
]


def format_timestamp(seconds: float) -> str:
    safe = max(0, int(round(seconds or 0.0)))
    mm, ss = divmod(safe, 60)
    return f"{mm:02d}:{ss:02d}"


def detect_spoken_cues(text: str) -> list[str]:
    """Returns deduplicated spoken cue categories detected in a verbatim transcript."""
    if not text:
        return []
    norm = unicodedata.normalize("NFD", text).lower()
    found: set[str] = set()
    for needle, cue_type in _NORMALIZED_SPOKEN_CUES:
        if needle in norm:
            found.add(cue_type)
    return sorted(found)


@dataclass
class ExtractedFrameRecord:
    frame_id: str
    session_id: str
    timestamp: float
    timestamp_formatted: str
    role: str  # "before" | "during" | "after"
    image_path: str
    width: int
    height: int
    associated_transcript_segment_ids: list[str]
    association_uncertainty: str  # "exact_overlap" | "nearby_window" | "no_overlapping_speech"
    trigger_sources: list[str]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _read_session_metadata(tmp_session_dir: Path) -> dict[str, Any]:
    meta_path = tmp_session_dir / "metadata.json"
    if not meta_path.exists():
        raise FileNotFoundError(f"Session metadata not found: {meta_path}")
    return json.loads(meta_path.read_text(encoding="utf-8"))


def _get_ordered_chunk_entries(metadata: dict[str, Any]) -> list[dict[str, Any]]:
    chunks_map = metadata.get("chunks") or {}
    return sorted(
        chunks_map.values(),
        key=lambda entry: int(entry["sequence_number"]),
    )


def _materialize_readable_video(
    tmp_session_dir: Path,
    metadata: dict[str, Any],
    work_dir: Path,
) -> tuple[Path, float]:
    """
    Produces a readable local video file from ordered chunks (or assembled.webm)
    without mutating or blocking live chunk writes.
    Returns (video_path, session_time_offset_sec).
    """
    ordered_chunks = _get_ordered_chunk_entries(metadata)
    if not ordered_chunks:
        raise ValueError("No video chunks available for frame extraction.")

    time_offset = float(ordered_chunks[0].get("start_timestamp", 0.0))

    assembled_raw = metadata.get("assembled_video_path")
    if assembled_raw and Path(assembled_raw).exists():
        source_path = Path(assembled_raw)
    else:
        concat_path = work_dir / "ordered_snapshot.webm"
        expected_seq = 0
        with concat_path.open("wb") as out_fh:
            for chunk in ordered_chunks:
                seq = int(chunk["sequence_number"])
                if seq != expected_seq:
                    break
                chunk_path = tmp_session_dir / chunk["relative_path"]
                if not chunk_path.exists():
                    break
                with chunk_path.open("rb") as in_fh:
                    shutil.copyfileobj(in_fh, out_fh)
                expected_seq += 1

        if expected_seq == 0:
            raise ValueError("Initial chunk (sequence 0) is missing; cannot decode video.")
        source_path = concat_path

    cap = cv2.VideoCapture(str(source_path))
    can_read = cap.isOpened() and cap.read()[0]
    cap.release()
    if can_read:
        return source_path, time_offset

    ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    remuxed_path = work_dir / "decoded_working.mp4"
    cmd = [
        ffmpeg_exe,
        "-y",
        "-i",
        str(source_path),
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-an",
        str(remuxed_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0 or not remuxed_path.exists():
        raise RuntimeError(
            f"FFmpeg could not decode session video: {proc.stderr[-300:]}"
        )
    return remuxed_path, time_offset


def _compute_hsv_hist(bgr_frame: np.ndarray) -> np.ndarray:
    hsv = cv2.cvtColor(bgr_frame, cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist([hsv], [0, 1], None, [16, 16], [0, 180, 0, 256])
    cv2.normalize(hist, hist)
    return hist.flatten()


def _sharpness_score(bgr_frame: np.ndarray) -> float:
    gray = cv2.cvtColor(bgr_frame, cv2.COLOR_BGR2GRAY)
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def _resize_for_vision(
    bgr_frame: np.ndarray,
    target_max_dim: int = 960,
    min_max_dim: int = 768,
    max_max_dim: int = 1024,
) -> np.ndarray:
    target = max(min_max_dim, min(max_max_dim, target_max_dim))
    h, w = bgr_frame.shape[:2]
    longest = max(h, w)
    if longest == 0 or (min_max_dim <= longest <= max_max_dim):
        return bgr_frame

    scale = target / float(longest)
    new_w = max(1, int(round(w * scale)))
    new_h = max(1, int(round(h * scale)))
    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC
    return cv2.resize(bgr_frame, (new_w, new_h), interpolation=interp)


def _merge_candidate_moments(
    candidates: list[tuple[float, str]],
    merge_window_sec: float = 3.0,
) -> list[dict[str, Any]]:
    if not candidates:
        return []

    ordered = sorted(candidates, key=lambda item: item[0])
    merged: list[dict[str, Any]] = []

    for ts, source in ordered:
        if not merged or (ts - merged[-1]["timestamp"]) > merge_window_sec:
            merged.append({"timestamp": ts, "sources": {source}})
        else:
            merged[-1]["sources"].add(source)

    return [
        {
            "timestamp": round(m["timestamp"], 3),
            "timestamp_formatted": format_timestamp(m["timestamp"]),
            "sources": sorted(m["sources"]),
        }
        for m in merged
    ]


def _associate_transcripts(
    frame_timestamp: float,
    transcript_segments: list[dict[str, Any]],
    nearby_window_sec: float = 3.0,
) -> tuple[list[str], str]:
    if not transcript_segments:
        return [], "no_overlapping_speech"

    exact_ids: list[str] = []
    nearby_ids: list[str] = []

    for seg in transcript_segments:
        seg_id = str(seg.get("id") or "")
        if not seg_id:
            continue
        start_ts = float(
            seg.get("startTime")
            if seg.get("startTime") is not None
            else seg.get("timestampSeconds", 0.0)
        )
        end_ts = float(
            seg.get("endTime")
            if seg.get("endTime") is not None
            else start_ts + 2.5
        )
        if start_ts <= frame_timestamp <= end_ts:
            exact_ids.append(seg_id)
        elif (start_ts - nearby_window_sec) <= frame_timestamp <= (
            end_ts + nearby_window_sec
        ):
            nearby_ids.append(seg_id)

    if exact_ids:
        return exact_ids, "exact_overlap"
    if nearby_ids:
        return nearby_ids, "nearby_window"
    return [], "no_overlapping_speech"


def extract_session_frames(
    session_id: str,
    *,
    transcript_segments: list[dict[str, Any]] | None = None,
    event_timestamps: list[float] | None = None,
    data_root: Path | str = DEFAULT_BACKEND_DATA_ROOT,
    before_sec: float = 2.0,
    after_sec: float = 2.5,
    target_max_dim: int = 960,
    jpeg_quality: int = 80,
    max_frames_total: int = 40,
    rolling_buffer_sec: float = 10.0,
) -> dict[str, Any]:
    """
    Event-driven rolling-buffer frame extractor:
    - Streams decoded frames through a bounded rolling ring-buffer (`deque`).
    - Detects spoken cues AND visual motion/colour events independently.
    - Extracts sharp, non-redundant before/during/after JPEGs (768-1024 px)
      with exact session-relative timestamps.
    """
    base_root = Path(data_root)
    tmp_session_dir = base_root / "tmp" / session_id
    out_frames_dir = base_root / "sessions" / session_id / "frames"
    out_frames_dir.mkdir(parents=True, exist_ok=True)

    metadata = _read_session_metadata(tmp_session_dir)
    effective_transcripts = (
        transcript_segments
        if transcript_segments is not None
        else metadata.get("transcript_segments", [])
    )

    with tempfile.TemporaryDirectory(prefix="andaaz_extract_") as tmp_dir_str:
        work_dir = Path(tmp_dir_str)
        video_path, time_offset = _materialize_readable_video(
            tmp_session_dir, metadata, work_dir
        )

        # Pass 1 (lightweight metrics only — no full frames stored in memory)
        cap = cv2.VideoCapture(str(video_path))
        if not cap.isOpened():
            raise RuntimeError(f"Unable to open video for reading: {video_path}")

        fps = cap.get(cv2.CAP_PROP_FPS)
        if not fps or fps <= 0 or fps > 120:
            fps = 15.0

        sample_stride = max(1, int(round(fps / 5.0)))
        metric_timeline: list[dict[str, float]] = []
        prev_gray: np.ndarray | None = None
        prev_hist: np.ndarray | None = None

        frame_idx = 0
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if frame_idx % sample_stride == 0:
                pos_msec = cap.get(cv2.CAP_PROP_POS_MSEC)
                rel_ts = (
                    pos_msec / 1000.0 if pos_msec and pos_msec > 0 else frame_idx / fps
                )
                session_ts = round(time_offset + rel_ts, 3)

                small = cv2.resize(frame, (320, 180), interpolation=cv2.INTER_AREA)
                gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
                hist = _compute_hsv_hist(small)

                motion_score = (
                    float(np.mean(cv2.absdiff(gray, prev_gray)))
                    if prev_gray is not None
                    else 0.0
                )
                color_drift = (
                    float(1.0 - cv2.compareHist(prev_hist, hist, cv2.HISTCMP_CORREL))
                    if prev_hist is not None
                    else 0.0
                )
                metric_timeline.append(
                    {
                        "timestamp": session_ts,
                        "motion": motion_score,
                        "color_drift": color_drift,
                    }
                )
                prev_gray = gray
                prev_hist = hist
            frame_idx += 1
        cap.release()

        if not metric_timeline:
            return {
                "session_id": session_id,
                "candidate_moments": [],
                "extracted_frames": [],
                "total_sampled_frames": 0,
            }

        # Detect independent visual events (motion spikes + colour/texture shifts)
        candidates: list[tuple[float, str]] = []
        motions = [m["motion"] for m in metric_timeline[1:]] or [0.0]
        drifts = [m["color_drift"] for m in metric_timeline[1:]] or [0.0]
        motion_thresh = max(8.0, float(np.mean(motions) + 1.25 * np.std(motions)))
        drift_thresh = max(0.08, float(np.mean(drifts) + 1.25 * np.std(drifts)))

        for entry in metric_timeline[1:]:
            if entry["motion"] >= motion_thresh:
                candidates.append((entry["timestamp"], "visual_motion"))
            if entry["color_drift"] >= drift_thresh:
                candidates.append((entry["timestamp"], "visual_color_change"))

        # Detect independent spoken cues (vague quantities, additions, transitions, timing/texture)
        for seg in effective_transcripts:
            ts = seg.get("startTime")
            if ts is None:
                ts = seg.get("timestampSeconds")
            if ts is None:
                continue
            cue_types = detect_spoken_cues(str(seg.get("text") or ""))
            if cue_types:
                for cue in cue_types:
                    candidates.append((float(ts), cue))
            else:
                candidates.append((float(ts), "speech_event"))

        for ts in event_timestamps or []:
            candidates.append((float(ts), "explicit_event"))

        merged_moments = _merge_candidate_moments(candidates, merge_window_sec=3.0)
        if not merged_moments:
            mid_ts = metric_timeline[len(metric_timeline) // 2]["timestamp"]
            merged_moments = [
                {
                    "timestamp": mid_ts,
                    "timestamp_formatted": format_timestamp(mid_ts),
                    "sources": ["adaptive_fallback"],
                }
            ]

        # Pass 2: Stream video through a bounded rolling frame buffer (`deque`)
        # and harvest sharp before/during/after frames as each event window completes.
        max_buffer_items = max(15, int(round(rolling_buffer_sec * 5.0)))
        rolling_buffer: deque[dict[str, Any]] = deque(maxlen=max_buffer_items)

        selected_records: list[ExtractedFrameRecord] = []
        kept_hists: list[np.ndarray] = []
        kept_timestamps: list[float] = []
        frame_counter = 0
        pending_moments = list(merged_moments)

        def is_redundant(candidate_entry: dict[str, Any]) -> bool:
            for prev_ts, prev_h in zip(kept_timestamps, kept_hists):
                if abs(candidate_entry["timestamp"] - prev_ts) < 0.4:
                    return True
                sim = float(
                    cv2.compareHist(prev_h, candidate_entry["hist"], cv2.HISTCMP_CORREL)
                )
                if sim > 0.992 and abs(candidate_entry["timestamp"] - prev_ts) < 1.5:
                    return True
            return False

        def harvest_moment(moment: dict[str, Any]) -> None:
            nonlocal frame_counter
            t = moment["timestamp"]
            slots = [
                ("before", t - before_sec, t - 0.35),
                ("during", t - 0.35, t + 0.65),
                ("after", t + 0.65, t + after_sec),
            ]
            for role, w_start, w_end in slots:
                if len(selected_records) >= max_frames_total:
                    return
                in_win = [
                    item
                    for item in rolling_buffer
                    if w_start <= item["timestamp"] <= w_end
                ]
                if not in_win:
                    continue
                best = max(in_win, key=lambda item: item["sharpness"])
                if is_redundant(best):
                    continue

                resized = _resize_for_vision(
                    best["frame"], target_max_dim=target_max_dim
                )
                frame_counter += 1
                frame_id = f"frame_{frame_counter:04d}"
                out_file = out_frames_dir / f"{frame_id}_{role}.jpg"
                if not cv2.imwrite(
                    str(out_file),
                    resized,
                    [int(cv2.IMWRITE_JPEG_QUALITY), int(jpeg_quality)],
                ):
                    continue

                assoc_ids, uncertainty = _associate_transcripts(
                    best["timestamp"], effective_transcripts
                )
                h, w = resized.shape[:2]
                selected_records.append(
                    ExtractedFrameRecord(
                        frame_id=frame_id,
                        session_id=session_id,
                        timestamp=best["timestamp"],
                        timestamp_formatted=format_timestamp(best["timestamp"]),
                        role=role,
                        image_path=str(out_file),
                        width=int(w),
                        height=int(h),
                        associated_transcript_segment_ids=assoc_ids,
                        association_uncertainty=uncertainty,
                        trigger_sources=moment["sources"],
                    )
                )
                kept_hists.append(best["hist"])
                kept_timestamps.append(best["timestamp"])

        cap = cv2.VideoCapture(str(video_path))
        frame_idx = 0
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if frame_idx % sample_stride == 0:
                pos_msec = cap.get(cv2.CAP_PROP_POS_MSEC)
                rel_ts = (
                    pos_msec / 1000.0 if pos_msec and pos_msec > 0 else frame_idx / fps
                )
                session_ts = round(time_offset + rel_ts, 3)

                small = cv2.resize(frame, (320, 180), interpolation=cv2.INTER_AREA)
                rolling_buffer.append(
                    {
                        "timestamp": session_ts,
                        "frame": frame,
                        "hist": _compute_hsv_hist(small),
                        "sharpness": _sharpness_score(small),
                    }
                )

                # Harvest any moments whose `after_sec` window has now passed
                while (
                    pending_moments
                    and session_ts >= pending_moments[0]["timestamp"] + after_sec
                ):
                    harvest_moment(pending_moments.pop(0))
            frame_idx += 1
        cap.release()

        # Harvest any remaining moments near the end of the clip
        for remaining in pending_moments:
            harvest_moment(remaining)

        return {
            "session_id": session_id,
            "candidate_moments": merged_moments,
            "extracted_frames": [r.to_dict() for r in selected_records],
            "total_sampled_frames": len(metric_timeline),
        }
