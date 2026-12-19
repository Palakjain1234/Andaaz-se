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
import re
import shutil
import subprocess
import tempfile
import time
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
    ("इतना सा", "spoken_vague_quantity"),
    ("इतनी सी", "spoken_vague_quantity"),
    ("इतने से", "spoken_vague_quantity"),
    ("इतना ही", "spoken_vague_quantity"),
    ("इतना", "spoken_vague_quantity"),
    ("इतनी", "spoken_vague_quantity"),
    ("चुटकी भर", "spoken_vague_quantity"),
    ("चुटकी", "spoken_vague_quantity"),
    ("मुट्ठी भर", "spoken_vague_quantity"),
    ("मुट्ठी", "spoken_vague_quantity"),
    ("स्वादानुसार", "spoken_vague_quantity"),
    ("जरूरत के हिसाब से", "spoken_vague_quantity"),
    ("ज़रूरत के हिसाब से", "spoken_vague_quantity"),
    ("itna sa", "spoken_vague_quantity"),
    ("itni si", "spoken_vague_quantity"),
    ("itna", "spoken_vague_quantity"),
    ("thoda sa", "spoken_vague_quantity"),
    ("thodi si", "spoken_vague_quantity"),
    ("thoda", "spoken_vague_quantity"),
    ("this much", "spoken_vague_quantity"),
    ("a pinch", "spoken_vague_quantity"),
    ("pinch", "spoken_vague_quantity"),
    ("handful", "spoken_vague_quantity"),
    ("a little", "spoken_vague_quantity"),
    ("a bit", "spoken_vague_quantity"),
    ("some amount", "spoken_vague_quantity"),
    ("some", "spoken_vague_quantity"),
    ("half", "spoken_vague_quantity"),
    ("to taste", "spoken_vague_quantity"),
    ("as required", "spoken_vague_quantity"),
    ("as needed", "spoken_vague_quantity"),
    # Ingredient additions
    ("डालें", "spoken_ingredient_addition"),
    ("डालो", "spoken_ingredient_addition"),
    ("डाल दो", "spoken_ingredient_addition"),
    ("मिलाएं", "spoken_ingredient_addition"),
    ("मिलाओ", "spoken_ingredient_addition"),
    ("add", "spoken_ingredient_addition"),
    ("pour", "spoken_ingredient_addition"),
    ("mix", "spoken_ingredient_addition"),
    # Phonetic Devanagari-English ingredient additions (when hi-IN transcribes English)
    ("एड", "spoken_ingredient_addition"),
    ("पोर", "spoken_ingredient_addition"),
    ("मिक्स", "spoken_ingredient_addition"),
    ("स्मॉल पीस", "spoken_vague_quantity"),
    ("लेसर", "spoken_vague_quantity"),
    # Cooking transitions & instructions
    ("भूनें", "spoken_cooking_transition"),
    ("भूनो", "spoken_cooking_transition"),
    ("उबालें", "spoken_cooking_transition"),
    ("उबाल", "spoken_cooking_transition"),
    ("धीमी आंच", "spoken_cooking_transition"),
    ("तेज़ आंच", "spoken_cooking_transition"),
    ("चलाते रहें", "spoken_cooking_transition"),
    ("fry", "spoken_cooking_transition"),
    ("roast", "spoken_cooking_transition"),
    ("simmer", "spoken_cooking_transition"),
    ("stir", "spoken_cooking_transition"),
    ("boil", "spoken_cooking_transition"),
    ("boiling", "spoken_cooking_transition"),
    ("cook", "spoken_cooking_transition"),
    ("pound", "spoken_cooking_transition"),
    ("crush", "spoken_cooking_transition"),
    ("grate", "spoken_cooking_transition"),
    ("saute", "spoken_cooking_transition"),
    ("बॉयल", "spoken_cooking_transition"),
    ("पाउंड", "spoken_cooking_transition"),
    ("सिमर", "spoken_cooking_transition"),
    ("फ्राई", "spoken_cooking_transition"),
    ("रोस्ट", "spoken_cooking_transition"),
    # Timing & texture/colour references
    ("पकने तक", "spoken_timing_texture"),
    ("गलने तक", "spoken_timing_texture"),
    ("सुनहरा", "spoken_timing_texture"),
    ("गाढ़ा", "spoken_timing_texture"),
    ("मिनट", "spoken_timing_texture"),
    ("मिनिट्स", "spoken_timing_texture"),
    ("देखो", "spoken_timing_texture"),
    ("देखिए", "spoken_timing_texture"),
    ("ऐसा", "spoken_timing_texture"),
    ("रंग", "spoken_timing_texture"),
    ("कलर", "spoken_timing_texture"),
    ("खुशबू", "spoken_timing_texture"),
    ("dekho", "spoken_timing_texture"),
    ("look", "spoken_timing_texture"),
    ("like this", "spoken_timing_texture"),
    ("colour", "spoken_timing_texture"),
    ("color", "spoken_timing_texture"),
    ("until done", "spoken_timing_texture"),
    ("golden", "spoken_timing_texture"),
    ("thick", "spoken_timing_texture"),
    ("minutes", "spoken_timing_texture"),
    ("low flame", "spoken_timing_texture"),
    ("medium flame", "spoken_timing_texture"),
    ("high flame", "spoken_timing_texture"),
]

_NORMALIZED_SPOKEN_CUES: list[tuple[str, str]] = [
    (unicodedata.normalize("NFD", phrase).lower(), cue_type)
    for phrase, cue_type in SPOKEN_CUE_CATALOG
]

# Pre-tokenized word-level spoken cues sorted longest-first for exact phrase matching
_TOKENIZED_SPOKEN_CUES: list[tuple[list[str], str, str]] = sorted(
    [
        (
            [t for t in unicodedata.normalize("NFD", phrase).lower().split() if t],
            cue_type,
            phrase,
        )
        for phrase, cue_type in SPOKEN_CUE_CATALOG
    ],
    key=lambda entry: len(entry[0]),
    reverse=True,
)


def format_timestamp(seconds: float) -> str:
    safe = max(0, int(round(seconds or 0.0)))
    mm, ss = divmod(safe, 60)
    return f"{mm:02d}:{ss:02d}"


# Explicit measurement detector (English + Hindi + Hinglish numbers + concrete units)
_EXPLICIT_MEASUREMENT_RE = re.compile(
    r"(?<!\w)("
    r"(?:\d+(?:\.\d+)?(?:\s*/\s*\d+)?)"
    r"|one|two|three|four|five|six|seven|eight|nine|ten|half|quarter"
    r"|एक|दो|तीन|चार|पांच|पाँच|छह|सात|आठ|नौ|दस|आधा|आधी|डेढ़|ढाई"
    r")\s+("
    r"tablespoons?|tbsp|teaspoons?|tsp|cups?|grams?|gms?|gm|g|kg|kilograms?|ml|milliliters?|liters?|litres?|l|oz|ounces?|lbs?|pounds?|pinches?"
    r"|चम्मच|बड़े\s+चम्मच|बड़ा\s+चम्मच|छोटे\s+चम्मच|छोटा\s+चम्मच|कप|कटोरी|ग्राम|किलो|लीटर|मिली"
    r")(?=$|[\s,.;:!?।])",
    re.IGNORECASE,
)


def detect_explicit_measurements(text: str) -> list[str]:
    """
    Detects clearly stated measurements with explicit units (e.g. '2 tablespoons',
    '100 grams', 'एक कप', '50 ml') so Case A segments do not trigger unnecessary
    Qwen3-VL image analysis solely to verify quantity.
    """
    if not text:
        return []
    matches: list[str] = []
    for m in _EXPLICIT_MEASUREMENT_RE.finditer(text):
        phrase = m.group(0).strip()
        if phrase and phrase not in matches:
            matches.append(phrase)
    return matches


def classify_transcript_segment(segment: dict[str, Any]) -> dict[str, Any]:
    """
    Classifies a transcript segment into conditional visual-analysis cases:
    - Case A: Explicit measurement only -> preserve speech measurement, skip visual trigger.
    - Case B: Vague measurement -> high-priority visual trigger around phrase timestamp.
    - Case C: Cooking transition / texture / doneness -> medium-priority visual trigger.
    """
    text = str(segment.get("text") or "")
    explicit = detect_explicit_measurements(text)
    explicit_norm_blob = unicodedata.normalize("NFD", " ".join(explicit)).lower()

    raw_events = locate_spoken_cue_events(segment)
    vague_events: list[dict[str, Any]] = []
    transition_events: list[dict[str, Any]] = []

    for ev in raw_events:
        cue_type = ev.get("cue_type")
        phrase = ev.get("phrase") or ""
        phrase_norm = unicodedata.normalize("NFD", phrase).lower()

        if cue_type == "spoken_vague_quantity":
            # Do not treat an explicit unit like "आधा कप" or "half cup" as vague
            if phrase_norm and phrase_norm in {"आधा", "आधी", "half"} and phrase_norm in explicit_norm_blob:
                continue
            vague_events.append({**ev, "priority": 1})
        elif cue_type in {"spoken_cooking_transition", "spoken_timing_texture"}:
            transition_events.append({**ev, "priority": 2})
        elif cue_type == "spoken_ingredient_addition":
            # If the segment has an explicit measurement and NO vague/transition cues,
            # Case A applies: skip visual trigger solely for quantity verification.
            if not explicit:
                transition_events.append({**ev, "priority": 2})

    if vague_events:
        case = "case_b_vague_measurement"
        visual_triggers = vague_events + transition_events
    elif transition_events:
        case = "case_c_cooking_transition"
        visual_triggers = transition_events
    elif explicit:
        case = "case_a_explicit_measurement"
        visual_triggers = []
    else:
        case = "informational_speech"
        visual_triggers = []

    seg_start = segment.get("startTime")
    if seg_start is None:
        seg_start = segment.get("timestampSeconds", 0.0)

    return {
        "segment_id": str(segment.get("id") or ""),
        "case": case,
        "timestamp": round(float(seg_start or 0.0), 3),
        "timestamp_formatted": format_timestamp(float(seg_start or 0.0)),
        "text": text,
        "explicit_measurements": explicit,
        "needs_visual_analysis": len(visual_triggers) > 0,
        "visual_triggers": visual_triggers,
    }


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


def locate_spoken_cue_events(segment: dict[str, Any]) -> list[dict[str, Any]]:
    """
    Locates spoken cooking cues inside a transcript segment.
    - When AWS Transcribe word-level `items` with `startTime` are available,
      returns exact word-level phrase timestamps (`timing_precision="word_level"`),
      skipping punctuation items safely.
    - When word-level timestamps are unavailable, falls back to segment-level
      timing and explicitly marks `timing_precision="approximate_segment_level"`.
    """
    seg_id = str(segment.get("id") or "")
    text = str(segment.get("text") or "")
    raw_items = segment.get("items") or []

    # Filter pronunciation items with valid numeric startTime (punctuation skipped safely)
    word_items: list[dict[str, Any]] = []
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        if item.get("type") == "punctuation":
            continue
        content = str(item.get("content") or item.get("Content") or "").strip()
        start_val = item.get("startTime")
        if start_val is None:
            start_val = item.get("StartTime")
        end_val = item.get("endTime")
        if end_val is None:
            end_val = item.get("EndTime")
        if content and isinstance(start_val, (int, float)):
            word_items.append(
                {
                    "raw": content,
                    "norm": unicodedata.normalize("NFD", content).lower(),
                    "start": float(start_val),
                    "end": float(end_val)
                    if isinstance(end_val, (int, float))
                    else float(start_val) + 0.3,
                }
            )

    if word_items:
        events: list[dict[str, Any]] = []
        used_indices: set[int] = set()
        n_words = len(word_items)

        for cue_tokens, cue_type, _orig_rule in _TOKENIZED_SPOKEN_CUES:
            cue_len = len(cue_tokens)
            if cue_len == 0 or cue_len > n_words:
                continue
            for i in range(n_words - cue_len + 1):
                if any((i + k) in used_indices for k in range(cue_len)):
                    continue
                if all(
                    word_items[i + k]["norm"] == cue_tokens[k]
                    for k in range(cue_len)
                ):
                    for k in range(cue_len):
                        used_indices.add(i + k)
                    phrase_raw = " ".join(
                        word_items[i + k]["raw"] for k in range(cue_len)
                    )
                    events.append(
                        {
                            "timestamp": round(word_items[i]["start"], 3),
                            "end_timestamp": round(
                                word_items[i + cue_len - 1]["end"], 3
                            ),
                            "cue_type": cue_type,
                            "phrase": phrase_raw,
                            "segment_id": seg_id,
                            "timing_precision": "word_level",
                        }
                    )

        if events:
            return sorted(events, key=lambda e: e["timestamp"])

        # Segment has word timestamps but no specific cue keyword: anchor at segment start
        seg_start = word_items[0]["start"]
        return [
            {
                "timestamp": round(seg_start, 3),
                "end_timestamp": round(word_items[-1]["end"], 3),
                "cue_type": "speech_event",
                "phrase": None,
                "segment_id": seg_id,
                "timing_precision": "word_level",
            }
        ]

    # Fallback: no word-level timestamps available — use segment-level timing
    # and explicitly mark as approximate (never pretend exact phrase timing).
    seg_start = segment.get("startTime")
    if seg_start is None:
        seg_start = segment.get("timestampSeconds")
    if seg_start is None:
        return []
    seg_end = segment.get("endTime")
    cue_types = detect_spoken_cues(text) or ["speech_event"]
    return [
        {
            "timestamp": round(float(seg_start), 3),
            "end_timestamp": round(float(seg_end), 3)
            if isinstance(seg_end, (int, float))
            else round(float(seg_start) + 2.5, 3),
            "cue_type": cue_type,
            "phrase": None,
            "segment_id": seg_id,
            "timing_precision": "approximate_segment_level",
        }
        for cue_type in cue_types
    ]


@dataclass
class ExtractedFrameRecord:
    frame_id: str
    moment_id: str
    session_id: str
    timestamp: float
    timestamp_formatted: str
    role: str  # "before" | "during" | "after"
    image_path: str
    width: int
    height: int
    associated_transcript_segment_ids: list[str]
    association_uncertainty: str  # "word_level_match" | "exact_overlap" | "approximate_segment_overlap" | "nearby_window" | "no_overlapping_speech"
    timing_precision: str  # "word_level" | "approximate_segment_level" | "visual_only"
    trigger_sources: list[str]
    matched_phrases: list[str]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def read_json_with_retry(
    path: Path, *, retries: int = 6, base_delay_sec: float = 0.05
) -> dict[str, Any]:
    """
    Reads a JSON file with short retries to handle transient Windows file locks
    (Errno 13 PermissionError) while Node.js atomically renames metadata.json.
    """
    last_err: Exception | None = None
    for attempt in range(retries):
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (PermissionError, OSError, json.JSONDecodeError) as exc:
            if isinstance(exc, FileNotFoundError):
                raise
            last_err = exc
            if attempt < retries - 1:
                time.sleep(base_delay_sec * (attempt + 1))
    raise last_err or PermissionError(f"Could not read {path}")


def _read_session_metadata(tmp_session_dir: Path) -> dict[str, Any]:
    meta_path = tmp_session_dir / "metadata.json"
    if not meta_path.exists():
        raise FileNotFoundError(f"Session metadata not found: {meta_path}")
    return read_json_with_retry(meta_path)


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


def select_important_moments_across_timeline(
    moments: list[dict[str, Any]],
    *,
    max_moments: int = 16,
    total_duration_sec: float | None = None,
) -> list[dict[str, Any]]:
    """
    Selects the most important cooking moments distributed across the ENTIRE
    session timeline (whether 3 min, 10 min, or 45 min), so early prep moments
    never starve later cooking/finishing steps.

    Priority order:
      1. Vague spoken quantities (Case B: "थोड़ा सा", "आधा", etc.)
      2. Cooking transitions, additions & texture/doneness cues (Case C)
      3. High-salience independent visual events, balanced across time buckets
    """
    if len(moments) <= max_moments:
        return sorted(moments, key=lambda m: float(m["timestamp"]))

    duration = (
        total_duration_sec
        if total_duration_sec and total_duration_sec > 0
        else max(float(m["timestamp"]) for m in moments)
    )
    num_buckets = min(max_moments, max(4, int(duration // 90) + 1))
    bucket_span = max(1.0, duration / float(num_buckets))

    def moment_rank(m: dict[str, Any]) -> tuple[int, float]:
        sources = set(m.get("sources") or [])
        if "spoken_vague_quantity" in sources:
            return (1, -float(m.get("salience", 1.0)))
        if sources & {
            "spoken_cooking_transition",
            "spoken_timing_texture",
            "spoken_ingredient_addition",
            "explicit_event",
        }:
            return (2, -float(m.get("salience", 1.0)))
        return (3, -float(m.get("salience", 1.0)))

    selected_ids: set[str] = set()
    selected: list[dict[str, Any]] = []

    # Step 1: Guarantee at least 1 top-priority moment from every time bucket
    # across the entire video so late-stage cooking is never starved.
    buckets: dict[int, list[dict[str, Any]]] = {}
    for m in moments:
        b_idx = min(num_buckets - 1, int(float(m["timestamp"]) // bucket_span))
        buckets.setdefault(b_idx, []).append(m)

    for b_idx in sorted(buckets.keys()):
        if len(selected) >= max_moments:
            break
        best = min(buckets[b_idx], key=moment_rank)
        selected_ids.add(best["moment_id"])
        selected.append(best)

    # Step 2: Fill remaining slots by global priority (vague quantities first,
    # then transitions, then highest-salience visual events).
    remaining = [m for m in moments if m["moment_id"] not in selected_ids]
    remaining.sort(key=moment_rank)
    for m in remaining:
        if len(selected) >= max_moments:
            break
        selected_ids.add(m["moment_id"])
        selected.append(m)

    return sorted(selected, key=lambda m: float(m["timestamp"]))


def _merge_candidate_moments(
    candidates: list[dict[str, Any]],
    merge_window_sec: float = 2.0,
) -> list[dict[str, Any]]:
    """
    Merges co-occurring triggers into candidate moments with stable `moment_id`s
    while keeping distinct cooking events separate.
    """
    if not candidates:
        return []

    ordered = sorted(candidates, key=lambda item: float(item["timestamp"]))
    merged: list[dict[str, Any]] = []

    for item in ordered:
        ts = float(item["timestamp"])
        source = str(item["source"])
        precision = item.get("timing_precision", "visual_only")
        phrase = item.get("phrase")
        salience = float(item.get("salience", 1.0))

        can_merge = False
        if merged:
            prev = merged[-1]
            dt = ts - prev["timestamp"]
            # Keep distinct word-level spoken phrases separated if > 1.5s apart
            if phrase and prev["phrases"] and dt > 1.5:
                can_merge = False
            elif dt <= merge_window_sec:
                can_merge = True

        if not can_merge:
            merged.append(
                {
                    "timestamp": ts,
                    "sources": {source},
                    "precisions": {precision},
                    "phrases": [phrase] if phrase else [],
                    "salience": salience,
                }
            )
        else:
            prev = merged[-1]
            prev["sources"].add(source)
            prev["precisions"].add(precision)
            prev["salience"] = max(prev["salience"], salience)
            if phrase and phrase not in prev["phrases"]:
                prev["phrases"].append(phrase)

    result: list[dict[str, Any]] = []
    for idx, m in enumerate(merged, start=1):
        if "word_level" in m["precisions"]:
            resolved_precision = "word_level"
        elif "approximate_segment_level" in m["precisions"]:
            resolved_precision = "approximate_segment_level"
        else:
            resolved_precision = "visual_only"

        result.append(
            {
                "moment_id": f"moment_{idx:03d}",
                "timestamp": round(m["timestamp"], 3),
                "timestamp_formatted": format_timestamp(m["timestamp"]),
                "sources": sorted(m["sources"]),
                "timing_precision": resolved_precision,
                "matched_phrases": m["phrases"],
                "salience": round(m["salience"], 3),
            }
        )
    return result


def _associate_transcripts(
    frame_timestamp: float,
    transcript_segments: list[dict[str, Any]],
    nearby_window_sec: float = 3.0,
) -> tuple[list[str], str]:
    if not transcript_segments:
        return [], "no_overlapping_speech"

    word_level_ids: list[str] = []
    exact_ids: list[str] = []
    approx_ids: list[str] = []
    nearby_ids: list[str] = []

    for seg in transcript_segments:
        seg_id = str(seg.get("id") or "")
        if not seg_id:
            continue

        has_word_items = any(
            isinstance(it, dict)
            and it.get("type") != "punctuation"
            and isinstance(it.get("startTime"), (int, float))
            for it in (seg.get("items") or [])
        )
        has_segment_bounds = isinstance(
            seg.get("startTime"), (int, float)
        ) and isinstance(seg.get("endTime"), (int, float))

        start_ts = float(
            seg["startTime"]
            if isinstance(seg.get("startTime"), (int, float))
            else seg.get("timestampSeconds", 0.0)
        )
        end_ts = float(
            seg["endTime"]
            if isinstance(seg.get("endTime"), (int, float))
            else start_ts + 2.5
        )

        if start_ts <= frame_timestamp <= end_ts:
            if has_word_items:
                word_level_ids.append(seg_id)
            elif has_segment_bounds:
                exact_ids.append(seg_id)
            else:
                approx_ids.append(seg_id)
        elif (start_ts - nearby_window_sec) <= frame_timestamp <= (
            end_ts + nearby_window_sec
        ):
            nearby_ids.append(seg_id)

    if word_level_ids:
        return word_level_ids, "word_level_match"
    if exact_ids:
        return exact_ids, "exact_overlap"
    if approx_ids:
        return approx_ids, "approximate_segment_overlap"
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
    max_frames_total: int = 48,
    max_moments_total: int = 16,
    rolling_buffer_sec: float = 10.0,
    since_timestamp: float | None = None,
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

        # Pass 1 (lightweight metrics only — time-based ~5 FPS sampling that
        # handles Chrome WebM's 1000 Hz timebase cleanly without altering PTS)
        cap = cv2.VideoCapture(str(video_path))
        if not cap.isOpened():
            raise RuntimeError(f"Unable to open video for reading: {video_path}")

        reported_fps = cap.get(cv2.CAP_PROP_FPS)
        fallback_fps = (
            reported_fps if reported_fps and 1.0 <= reported_fps <= 120.0 else 30.0
        )
        sample_interval_sec = 0.2  # ~5 FPS adaptive scan
        metric_timeline: list[dict[str, float]] = []
        prev_gray: np.ndarray | None = None
        prev_hist: np.ndarray | None = None
        last_sampled_rel_ts = -1.0

        frame_idx = 0
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            pos_msec = cap.get(cv2.CAP_PROP_POS_MSEC)
            rel_ts = (
                pos_msec / 1000.0
                if pos_msec and pos_msec > 0
                else frame_idx / fallback_fps
            )
            if frame_idx == 0 or (rel_ts - last_sampled_rel_ts) >= sample_interval_sec:
                last_sampled_rel_ts = rel_ts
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

        # Detect independent visual events (motion spikes + colour/texture shifts),
        # filtered by salience so we do not send every minor visual fluctuation to Qwen.
        candidates: list[dict[str, Any]] = []
        explicit_measurement_events: list[dict[str, Any]] = []
        motions = [m["motion"] for m in metric_timeline[1:]] or [0.0]
        drifts = [m["color_drift"] for m in metric_timeline[1:]] or [0.0]
        motion_thresh = max(10.0, float(np.mean(motions) + 1.5 * np.std(motions)))
        drift_thresh = max(0.10, float(np.mean(drifts) + 1.5 * np.std(drifts)))

        visual_candidates: list[dict[str, Any]] = []
        for entry in metric_timeline[1:]:
            if entry["motion"] >= motion_thresh:
                visual_candidates.append(
                    {
                        "timestamp": entry["timestamp"],
                        "source": "visual_motion",
                        "timing_precision": "visual_only",
                        "priority": 3,
                        "salience": entry["motion"] / max(motion_thresh, 1e-6),
                    }
                )
            if entry["color_drift"] >= drift_thresh:
                visual_candidates.append(
                    {
                        "timestamp": entry["timestamp"],
                        "source": "visual_color_change",
                        "timing_precision": "visual_only",
                        "priority": 3,
                        "salience": entry["color_drift"] / max(drift_thresh, 1e-6),
                    }
                )

        # Conditional transcript gating (Case A explicit -> skip visual; Case B vague -> priority 1; Case C transition -> priority 2)
        for seg in effective_transcripts:
            classified = classify_transcript_segment(seg)
            if classified["explicit_measurements"]:
                explicit_measurement_events.append(
                    {
                        "segment_id": classified["segment_id"],
                        "timestamp": classified["timestamp"],
                        "timestamp_formatted": classified["timestamp_formatted"],
                        "text": classified["text"],
                        "explicit_measurements": classified["explicit_measurements"],
                        "visual_analysis_skipped": not classified["needs_visual_analysis"],
                    }
                )
            for cue_ev in classified["visual_triggers"]:
                candidates.append(
                    {
                        "timestamp": cue_ev["timestamp"],
                        "source": cue_ev["cue_type"],
                        "timing_precision": cue_ev["timing_precision"],
                        "phrase": cue_ev.get("phrase"),
                        "priority": cue_ev.get("priority", 2),
                    }
                )

        # Keep independent visual events (deduplicated & capped by salience so a
        # 3-minute video never floods Qwen with redundant low-value visual spikes)
        for vc in sorted(visual_candidates, key=lambda x: x["salience"], reverse=True)[:12]:
            candidates.append(vc)

        for ts in event_timestamps or []:
            candidates.append(
                {
                    "timestamp": float(ts),
                    "source": "explicit_event",
                    "timing_precision": "visual_only",
                    "priority": 2,
                }
            )

        merged_moments = _merge_candidate_moments(candidates, merge_window_sec=2.5)
        if since_timestamp is not None:
            merged_moments = [
                m for m in merged_moments if float(m["timestamp"]) > float(since_timestamp)
            ]

        total_duration_sec = (
            metric_timeline[-1]["timestamp"] - metric_timeline[0]["timestamp"]
            if len(metric_timeline) >= 2
            else 0.0
        )
        merged_moments = select_important_moments_across_timeline(
            merged_moments,
            max_moments=max_moments_total,
            total_duration_sec=total_duration_sec,
        )

        if not merged_moments and not explicit_measurement_events and since_timestamp is None:
            mid_ts = metric_timeline[len(metric_timeline) // 2]["timestamp"]
            merged_moments = [
                {
                    "moment_id": "moment_001",
                    "timestamp": mid_ts,
                    "timestamp_formatted": format_timestamp(mid_ts),
                    "sources": ["adaptive_fallback"],
                    "timing_precision": "visual_only",
                    "matched_phrases": [],
                    "salience": 1.0,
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
                if abs(candidate_entry["timestamp"] - prev_ts) < 0.8:
                    return True
                sim = float(
                    cv2.compareHist(prev_h, candidate_entry["hist"], cv2.HISTCMP_CORREL)
                )
                # Stronger deduplication to drop near-identical paused/static frames
                if sim > 0.94 and abs(candidate_entry["timestamp"] - prev_ts) < 6.0:
                    return True
                if sim > 0.975:
                    return True
            return False

        def harvest_moment(moment: dict[str, Any]) -> None:
            nonlocal frame_counter
            t = moment["timestamp"]
            is_vague_qty = "spoken_vague_quantity" in (moment.get("sources") or [])
            if is_vague_qty:
                # For vague quantities ("थोड़ा सा", "आधा", etc.), capture a tighter
                # 4-slot before/during/after sequence so Qwen3-VL sees the utensil/hand
                # action AND the visual delta in the pan.
                slots = [
                    ("before", t - before_sec, t - 0.5),
                    ("during", t - 0.5, t + 0.5),
                    ("during_peak", t + 0.5, t + 1.5),
                    ("after", t + 1.5, t + after_sec),
                ]
            else:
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
                        moment_id=moment["moment_id"],
                        session_id=session_id,
                        timestamp=best["timestamp"],
                        timestamp_formatted=format_timestamp(best["timestamp"]),
                        role=role,
                        image_path=str(out_file),
                        width=int(w),
                        height=int(h),
                        associated_transcript_segment_ids=assoc_ids,
                        association_uncertainty=uncertainty,
                        timing_precision=moment.get("timing_precision", "visual_only"),
                        trigger_sources=moment["sources"],
                        matched_phrases=list(moment.get("matched_phrases") or []),
                    )
                )
                kept_hists.append(best["hist"])
                kept_timestamps.append(best["timestamp"])

        cap = cv2.VideoCapture(str(video_path))
        frame_idx = 0
        last_sampled_rel_ts = -1.0
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            pos_msec = cap.get(cv2.CAP_PROP_POS_MSEC)
            rel_ts = (
                pos_msec / 1000.0
                if pos_msec and pos_msec > 0
                else frame_idx / fallback_fps
            )
            if frame_idx == 0 or (rel_ts - last_sampled_rel_ts) >= sample_interval_sec:
                last_sampled_rel_ts = rel_ts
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
            "explicit_measurement_events": explicit_measurement_events,
            "extracted_frames": [r.to_dict() for r in selected_records],
            "total_sampled_frames": len(metric_timeline),
        }
