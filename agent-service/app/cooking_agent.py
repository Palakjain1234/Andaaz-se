"""
Autonomous Cooking Intelligence Agent for Andaaz Se.

Coordinates multimodal frame analysis and bilingual (Hindi + English) recipe
generation using AWS Strands Agents SDK + Amazon Bedrock OpenAI-compatible
endpoint (qwen.qwen3-vl-235b-a22b-instruct in ap-southeast-2).

Product invariants:
- Never asks Dadi or the person recording any questions.
- Never invents exact measurements, weights, or timings when uncertain.
- Always preserves verbatim original spoken transcripts (Hindi, English, mixed)
  and exact timestamps as separate evidence.
- Preserves confidence, uncertainty notes, and visual evidence frame IDs.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
from typing import Any

from strands import Agent
from strands.models.openai import OpenAIModel

from .analysis_interface import (
    build_strands_frame_content_blocks,
    prepare_qwen_analysis_payload,
)
from .config import settings
from .frame_extractor import (
    DEFAULT_BACKEND_DATA_ROOT,
    extract_session_frames,
    format_timestamp,
)


def deduplicate_uncertainty_markers(
    observations: list[dict[str, Any]],
    merge_window_sec: float = 5.0,
) -> list[dict[str, Any]]:
    """
    Passive uncertainty tracker inspired by PR #1's 5-second time-window
    deduplication — tracks confidence & uncertainty markers chronologically
    without ever asking Dadi or the user any questions.
    """
    markers: list[dict[str, Any]] = []
    for obs in sorted(observations, key=lambda o: float(o.get("timestamp_start", 0.0))):
        ts = float(obs.get("timestamp_start", 0.0))
        notes = list(obs.get("uncertainty_notes") or [])
        for q in obs.get("quantities") or []:
            if q.get("confidence") == "low" and q.get("uncertainty_note"):
                notes.append(f"{q.get('ingredient', 'quantity')}: {q['uncertainty_note']}")

        for note in notes:
            clean = str(note or "").strip()
            if not clean:
                continue
            key = clean.lower()[:48]
            duplicate = next(
                (
                    m
                    for m in markers
                    if m["_key"] == key and abs(m["timestamp_sec"] - ts) <= merge_window_sec
                ),
                None,
            )
            if duplicate:
                if obs.get("observation_id") not in duplicate["observation_ids"]:
                    duplicate["observation_ids"].append(obs.get("observation_id"))
                continue
            markers.append(
                {
                    "_key": key,
                    "timestamp_sec": round(ts, 3),
                    "timestamp_formatted": format_timestamp(ts),
                    "note": clean,
                    "observation_ids": [obs.get("observation_id")],
                }
            )

    for m in markers:
        m.pop("_key", None)
    return markers


def _build_qwen_model(max_tokens: int = 1200) -> OpenAIModel:
    token = os.getenv("AWS_BEARER_TOKEN_BEDROCK", "").strip()
    if not token:
        raise RuntimeError(
            "AWS_BEARER_TOKEN_BEDROCK is not configured in the environment."
        )
    return OpenAIModel(
        client_args={
            "api_key": token,
            "base_url": settings.bedrock_openai_base_url,
        },
        model_id=settings.bedrock_model_id,
        params={
            "max_tokens": max_tokens,
            "temperature": 0.2,
        },
    )


def _extract_json_object(raw_text: str) -> dict[str, Any]:
    """Safely extracts a JSON object from an LLM response (handles fenced code blocks)."""
    text = str(raw_text or "").strip()
    fence_match = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.DOTALL)
    if fence_match:
        text = fence_match.group(1)
    else:
        start = text.find("{")
        end = text.rfind("}")
        if start != -1 and end != -1 and end > start:
            text = text[start : end + 1]
    return json.loads(text)


def _group_frames_into_moments(
    extracted_frames: list[dict[str, Any]],
    window_sec: float = 4.5,
) -> list[list[dict[str, Any]]]:
    """Groups chronologically ordered extracted frames into compact moment bundles."""
    if not extracted_frames:
        return []

    ordered = sorted(extracted_frames, key=lambda f: float(f.get("timestamp", 0.0)))
    groups: list[list[dict[str, Any]]] = [[ordered[0]]]

    for frame in ordered[1:]:
        prev_ts = float(groups[-1][-1].get("timestamp", 0.0))
        curr_ts = float(frame.get("timestamp", 0.0))
        if (curr_ts - prev_ts) <= window_sec and len(groups[-1]) < 4:
            groups[-1].append(frame)
        else:
            groups.append([frame])

    return groups


def analyze_frame_group_with_qwen(
    frame_group: list[dict[str, Any]],
    transcript_segments: list[dict[str, Any]],
    *,
    recipe_name: str = "",
    cook_name: str = "Dadi",
    model: OpenAIModel | None = None,
) -> dict[str, Any]:
    """
    Uses Strands Agent + Qwen3-VL to analyze 1-4 selected frames from a single
    cooking moment alongside its aligned verbatim transcript segments.
    """
    start_ts = min(float(f["timestamp"]) for f in frame_group)
    end_ts = max(float(f["timestamp"]) for f in frame_group)

    # Collect unique verbatim transcript segments associated with these frames
    seg_by_id = {str(s.get("id")): s for s in transcript_segments if s.get("id")}
    associated_ids: list[str] = []
    uncertainties: set[str] = set()
    for f in frame_group:
        uncertainties.add(f.get("association_uncertainty", "no_overlapping_speech"))
        for sid in f.get("associated_transcript_segment_ids") or []:
            if sid not in associated_ids:
                associated_ids.append(sid)

    associated_transcripts = [
        seg_by_id[sid] for sid in associated_ids if sid in seg_by_id
    ]
    verbatim_lines = [
        f"[{seg.get('timestampFormatted', seg.get('timestampSeconds', ''))}] {seg.get('text', '')}"
        for seg in associated_transcripts
    ]

    speech_block = (
        "\n".join(verbatim_lines)
        if verbatim_lines
        else "(No overlapping speech during this visual moment.)"
    )

    prompt = (
        f"Recipe context: {recipe_name or 'Traditional home dish'} cooked by {cook_name or 'Dadi'}.\n"
        f"Moment window: {format_timestamp(start_ts)}–{format_timestamp(end_ts)} ({start_ts:.1f}s to {end_ts:.1f}s).\n"
        f"Verbatim spoken transcript (do NOT translate or alter):\n{speech_block}\n\n"
        "STRICT GROUNDING RULE: Only report ingredients, utensils, gestures, quantities, and actions "
        "that are ACTUALLY VISIBLE in the frames or explicitly spoken. If something mentioned in speech "
        "cannot be visually verified in the pixels (e.g. obscured vessel, blurry frame), do NOT invent "
        "visual details — record it honestly in uncertainty_notes.\n\n"
        "Inspect the attached cooking frames carefully and return ONLY a valid JSON object "
        "with these exact keys:\n"
        "{\n"
        '  "summary": "Short factual observation of what is visibly happening and spoken",\n'
        '  "ingredients": ["visible or explicitly mentioned ingredient names"],\n'
        '  "utensils": ["visible utensils/vessels e.g. kadhai, ladle, katori, spoon"],\n'
        '  "gestures": ["visible hand/cooking gestures e.g. pinching, pouring, stirring, scooping"],\n'
        '  "quantities": [\n'
        "    {\n"
        '      "ingredient": "name",\n'
        '      "raw_phrase": "exact spoken phrase or null",\n'
        '      "approximate_estimate": "visually supported conservative range or null (NEVER invent exact grams/ml)",\n'
        '      "confidence": "low" | "medium" | "high",\n'
        '      "uncertainty_note": "why this estimate is approximate or uncertain"\n'
        "    }\n"
        "  ],\n"
        '  "actions": ["e.g. pouring, stirring, roasting, pinching"],\n'
        '  "texture": "observed texture or null",\n'
        '  "colour": "observed colour or colour change or null",\n'
        '  "doneness_cue": "beginner-friendly visual cue for this stage, or null",\n'
        '  "cooking_state": "e.g. heating ghee, simmering, thickening, browning, prep, or unknown",\n'
        '  "implicit_instructions": ["unspoken visual cues like medium flame, continuous stirring, golden hue"],\n'
        '  "uncertainty_notes": ["any visual occlusion, ambiguity, or missing quantity details"]\n'
        "}\n"
        "Rules: Never invent exact measurements or timings. Never ask questions."
    )

    active_model = model or _build_qwen_model(max_tokens=900)
    agent = Agent(
        model=active_model,
        system_prompt=(
            "You are Andaaz Se's autonomous culinary vision analyst. "
            "You observe cooking frames and verbatim Hindi/English/mixed speech to document "
            "traditional home cooking accurately. Never invent missing quantities or timings, "
            "always record uncertainty honestly, never ask questions, and respond ONLY with valid JSON."
        ),
    )

    content_blocks = build_strands_frame_content_blocks(frame_group, prompt)
    raw_response = str(agent(content_blocks))

    try:
        parsed = _extract_json_object(raw_response)
    except Exception:
        parsed = {
            "summary": raw_response.strip()[:300],
            "ingredients": [],
            "quantities": [],
            "actions": [],
            "texture": None,
            "colour": None,
            "cooking_state": "unknown",
            "implicit_instructions": [],
            "uncertainty_notes": ["Model returned unstructured visual summary."],
        }

    return {
        "timestamp_start": round(start_ts, 3),
        "timestamp_end": round(end_ts, 3),
        "timestamp_formatted": f"{format_timestamp(start_ts)}–{format_timestamp(end_ts)}",
        "evidence_frame_ids": [f["frame_id"] for f in frame_group],
        "evidence_frames": [
            {
                "frame_id": f["frame_id"],
                "timestamp": f["timestamp"],
                "timestamp_formatted": f.get("timestamp_formatted") or format_timestamp(f["timestamp"]),
                "role": f.get("role", "during"),
                "filename": Path(f["image_path"]).name,
            }
            for f in frame_group
        ],
        "associated_transcript_segment_ids": associated_ids,
        "original_transcripts": [
            {
                "id": str(seg.get("id")),
                "text": seg.get("text", ""),
                "timestampSeconds": seg.get("timestampSeconds"),
                "timestampFormatted": seg.get("timestampFormatted")
                or format_timestamp(seg.get("timestampSeconds") or seg.get("startTime") or 0),
            }
            for seg in associated_transcripts
        ],
        "speech_alignment_status": (
            "exact_overlap"
            if "exact_overlap" in uncertainties
            else "nearby_window"
            if "nearby_window" in uncertainties
            else "no_overlapping_speech"
        ),
        "summary": parsed.get("summary") or "",
        "ingredients": list(parsed.get("ingredients") or []),
        "utensils": list(parsed.get("utensils") or []),
        "gestures": list(parsed.get("gestures") or []),
        "quantities": list(parsed.get("quantities") or []),
        "actions": list(parsed.get("actions") or []),
        "texture": parsed.get("texture"),
        "colour": parsed.get("colour"),
        "doneness_cue": parsed.get("doneness_cue"),
        "cooking_state": parsed.get("cooking_state") or "unknown",
        "implicit_instructions": list(parsed.get("implicit_instructions") or []),
        "uncertainty_notes": list(parsed.get("uncertainty_notes") or []),
        "analyzed_at": datetime.now(timezone.utc).isoformat(),
    }


def generate_bilingual_recipe_with_qwen(
    *,
    session_id: str,
    recipe_name: str,
    cook_name: str,
    observations: list[dict[str, Any]],
    transcript_segments: list[dict[str, Any]],
    model: OpenAIModel | None = None,
) -> dict[str, Any]:
    """
    Synthesizes a structured bilingual (Hindi and English) recipe strictly from
    chronological cooking observations and verbatim transcripts.
    Never invents exact measurements or asks questions.
    """
    evidence_bundle = {
        "recipe_name": recipe_name or "Family Recipe",
        "cook_name": cook_name or "Dadi",
        "verbatim_transcripts": [
            {
                "id": seg.get("id"),
                "timestamp": seg.get("timestampFormatted") or seg.get("timestampSeconds"),
                "text": seg.get("text", ""),
            }
            for seg in transcript_segments
        ],
        "chronological_observations": [
            {
                "observation_id": obs.get("observation_id"),
                "time_range_sec": [obs.get("timestamp_start"), obs.get("timestamp_end")],
                "summary": obs.get("summary"),
                "ingredients": obs.get("ingredients"),
                "quantities": obs.get("quantities"),
                "actions": obs.get("actions"),
                "texture": obs.get("texture"),
                "colour": obs.get("colour"),
                "cooking_state": obs.get("cooking_state"),
                "implicit_instructions": obs.get("implicit_instructions"),
                "uncertainty_notes": obs.get("uncertainty_notes"),
                "evidence_frame_ids": obs.get("evidence_frame_ids"),
            }
            for obs in observations
        ],
    }

    prompt = (
        "Using ONLY the chronological observations and verbatim transcripts below, "
        "generate a structured recipe in BOTH Hindi (Devanagari) and English.\n\n"
        f"Session Evidence JSON:\n{json.dumps(evidence_bundle, ensure_ascii=False, indent=2)}\n\n"
        "Return ONLY a valid JSON object with this exact structure:\n"
        "{\n"
        '  "hindi": {\n'
        '    "title": "Hindi recipe title",\n'
        '    "summary": "Short warm 1-2 sentence overview in Hindi",\n'
        '    "ingredients": [\n'
        '      { "name": "सामग्री", "quantity": "अंदाज़ / approximate amount or अस्पष्ट (not specified)", "confidence": "low"|"medium"|"high", "note": "optional cue" }\n'
        "    ],\n"
        '    "steps": [\n'
        '      { "step_number": 1, "instruction": "Clear step in Hindi preserving visual cues", "visual_cues": "colour/texture cue or null", "timestamp_sec": 0.0, "evidence_frame_ids": [] }\n'
        "    ],\n"
        '    "tips": ["Traditional tips & implicit techniques in Hindi"],\n'
        '    "uncertainties": ["Uncertain quantities/timings noted honestly in Hindi"]\n'
        "  },\n"
        '  "english": {\n'
        '    "title": "English recipe title",\n'
        '    "summary": "Short warm 1-2 sentence overview in English",\n'
        '    "ingredients": [\n'
        '      { "name": "Ingredient", "quantity": "approximate range or not specified", "confidence": "low"|"medium"|"high", "note": "optional cue" }\n'
        "    ],\n"
        '    "steps": [\n'
        '      { "step_number": 1, "instruction": "Clear step in English preserving visual cues", "visual_cues": "colour/texture cue or null", "timestamp_sec": 0.0, "evidence_frame_ids": [] }\n'
        "    ],\n"
        '    "tips": ["Traditional tips & implicit techniques in English"],\n'
        '    "uncertainties": ["Uncertain quantities/timings noted honestly in English"]\n'
        "  }\n"
        "}\n"
        "Strict rules:\n"
        "- NEVER invent exact measurements, temperatures, or cooking durations not present in the evidence.\n"
        "- If a quantity is vague (e.g. 'थोड़ा सा'), keep it approximate and explain the uncertainty.\n"
        "- NEVER ask questions to Dadi or the user.\n"
        "- Preserve chronological order."
    )

    active_model = model or _build_qwen_model(max_tokens=2200)
    agent = Agent(
        model=active_model,
        system_prompt=(
            "You are Andaaz Se's bilingual culinary archivist. You synthesize accurate, "
            "evidence-grounded Hindi and English recipes from chronological cooking observations "
            "and verbatim transcripts. Never fabricate missing measurements, never ask questions, "
            "and output ONLY valid JSON."
        ),
    )

    raw_response = str(agent(prompt))
    parsed = _extract_json_object(raw_response)

    # Enrich each recipe step deterministically with formatted timestamps,
    # verified evidence frame filenames, and original verbatim speech excerpts.
    frame_lookup: dict[str, dict[str, Any]] = {}
    for obs in observations:
        for ef in obs.get("evidence_frames") or []:
            frame_lookup[ef["frame_id"]] = ef

    def enrich_steps(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
        enriched = []
        for idx, step in enumerate(steps or [], start=1):
            ts_sec = float(step.get("timestamp_sec") or 0.0)
            frame_ids = [
                fid for fid in (step.get("evidence_frame_ids") or []) if fid in frame_lookup
            ]
            evidence_frames = [frame_lookup[fid] for fid in frame_ids]
            # Attach verbatim speech excerpts within ±4s of this step's timestamp
            excerpts = []
            for seg in transcript_segments:
                seg_ts = float(
                    seg.get("startTime")
                    if seg.get("startTime") is not None
                    else seg.get("timestampSeconds", -999.0)
                )
                if abs(seg_ts - ts_sec) <= 4.0 and seg.get("text"):
                    excerpts.append(
                        {
                            "id": seg.get("id"),
                            "timestamp_formatted": seg.get("timestampFormatted")
                            or format_timestamp(seg_ts),
                            "text": seg.get("text"),
                        }
                    )
            enriched.append(
                {
                    **step,
                    "step_number": step.get("step_number") or idx,
                    "timestamp_sec": round(ts_sec, 3),
                    "timestamp_formatted": format_timestamp(ts_sec),
                    "evidence_frame_ids": frame_ids,
                    "evidence_frames": evidence_frames,
                    "original_speech_excerpts": excerpts,
                }
            )
        return enriched

    hindi_doc = parsed.get("hindi") or {
        "title": recipe_name,
        "ingredients": [],
        "steps": [],
        "tips": [],
        "uncertainties": [],
    }
    english_doc = parsed.get("english") or {
        "title": recipe_name,
        "ingredients": [],
        "steps": [],
        "tips": [],
        "uncertainties": [],
    }
    hindi_doc["steps"] = enrich_steps(hindi_doc.get("steps") or [])
    english_doc["steps"] = enrich_steps(english_doc.get("steps") or [])

    return {
        "session_id": session_id,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "model_id": settings.bedrock_model_id,
        "original_transcript_preserved": True,
        "uncertainty_markers": deduplicate_uncertainty_markers(observations),
        "hindi": hindi_doc,
        "english": english_doc,
    }


def _session_output_dir(session_id: str, data_root: Path) -> Path:
    out_dir = data_root / "sessions" / session_id
    out_dir.mkdir(parents=True, exist_ok=True)
    return out_dir


def run_autonomous_observations(
    session_id: str,
    *,
    recipe_name: str = "",
    cook_name: str = "Dadi",
    transcript_segments: list[dict[str, Any]] | None = None,
    data_root: Path | str = DEFAULT_BACKEND_DATA_ROOT,
    max_moment_groups: int = 8,
    model: OpenAIModel | None = None,
) -> dict[str, Any]:
    """
    Autonomously extracts meaningful frames from the current ordered video chunks,
    analyzes each candidate moment with Qwen3-VL, aligns verbatim transcripts,
    and saves chronological cooking observations to sessions/<session_id>/observations.json.
    """
    base_root = Path(data_root)
    extraction = extract_session_frames(
        session_id,
        transcript_segments=transcript_segments,
        data_root=base_root,
    )

    extracted_frames = extraction["extracted_frames"]
    tmp_meta_path = base_root / "tmp" / session_id / "metadata.json"
    effective_transcripts = transcript_segments
    if effective_transcripts is None and tmp_meta_path.exists():
        meta = json.loads(tmp_meta_path.read_text(encoding="utf-8"))
        effective_transcripts = meta.get("transcript_segments", [])
        recipe_name = recipe_name or meta.get("recipe_name", "")
        cook_name = cook_name or meta.get("cook_name", "Dadi")
    effective_transcripts = effective_transcripts or []

    groups = _group_frames_into_moments(extracted_frames)[:max_moment_groups]
    active_model = model or (_build_qwen_model(max_tokens=900) if groups else None)

    observations: list[dict[str, Any]] = []
    for idx, group in enumerate(groups, start=1):
        obs = analyze_frame_group_with_qwen(
            group,
            effective_transcripts,
            recipe_name=recipe_name,
            cook_name=cook_name,
            model=active_model,
        )
        obs["observation_id"] = f"obs_{idx:03d}"
        observations.append(obs)

    observations.sort(key=lambda o: float(o.get("timestamp_start", 0.0)))

    out_dir = _session_output_dir(session_id, base_root)
    obs_payload = {
        "session_id": session_id,
        "recipe_name": recipe_name,
        "cook_name": cook_name,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "extracted_frames": extracted_frames,
        "observations": observations,
        "original_transcripts": effective_transcripts,
        "analysis_ready_payload": prepare_qwen_analysis_payload(
            session_id, extracted_frames, effective_transcripts
        ),
    }
    (out_dir / "observations.json").write_text(
        json.dumps(obs_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return obs_payload


def run_autonomous_finalize_recipe(
    session_id: str,
    *,
    recipe_name: str = "",
    cook_name: str = "Dadi",
    transcript_segments: list[dict[str, Any]] | None = None,
    data_root: Path | str = DEFAULT_BACKEND_DATA_ROOT,
    model: OpenAIModel | None = None,
) -> dict[str, Any]:
    """
    Runs complete post-session autonomous documentation:
    1. Final frame extraction + Qwen3-VL chronological cooking observations.
    2. Automatic bilingual (Hindi + English) recipe generation.
    3. Saves complete evidence-grounded session.json (preserving verbatim transcripts,
       observations, frame references, and recipe).
    """
    base_root = Path(data_root)
    tmp_meta_path = base_root / "tmp" / session_id / "metadata.json"
    meta = (
        json.loads(tmp_meta_path.read_text(encoding="utf-8"))
        if tmp_meta_path.exists()
        else {}
    )
    effective_transcripts = (
        transcript_segments
        if transcript_segments is not None
        else meta.get("transcript_segments", [])
    )
    effective_recipe_name = recipe_name or meta.get("recipe_name", "")
    effective_cook_name = cook_name or meta.get("cook_name", "Dadi")

    observations_result = None
    has_video = bool(meta.get("chunks"))
    if has_video:
        observations_result = run_autonomous_observations(
            session_id,
            recipe_name=effective_recipe_name,
            cook_name=effective_cook_name,
            transcript_segments=effective_transcripts,
            data_root=base_root,
            max_moment_groups=12,
            model=model,
        )
        observations = observations_result["observations"]
        extracted_frames = observations_result["extracted_frames"]
    else:
        observations = []
        extracted_frames = []

    recipe = generate_bilingual_recipe_with_qwen(
        session_id=session_id,
        recipe_name=effective_recipe_name,
        cook_name=effective_cook_name,
        observations=observations,
        transcript_segments=effective_transcripts,
        model=model,
    )

    out_dir = _session_output_dir(session_id, base_root)
    session_bundle = {
        "session_id": session_id,
        "recipe_name": effective_recipe_name,
        "cook_name": effective_cook_name,
        "completed_at": datetime.now(timezone.utc).isoformat(),
        "original_transcript_preserved": True,
        "original_transcripts": effective_transcripts,
        "extracted_frames": extracted_frames,
        "observations": observations,
        "recipe": recipe,
    }
    (out_dir / "session.json").write_text(
        json.dumps(session_bundle, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return session_bundle
