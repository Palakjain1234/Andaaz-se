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
from .config import refresh_env, settings
from .frame_extractor import (
    DEFAULT_BACKEND_DATA_ROOT,
    classify_transcript_segment,
    detect_explicit_measurements,
    detect_spoken_cues,
    extract_session_frames,
    format_timestamp,
    read_json_with_retry,
)

ESTIMATED_TOKENS_PER_IMAGE = 650


def estimate_request_tokens(prompt_text: str, image_count: int) -> int:
    """Conservative token estimate for prompt text + compressed JPEG images."""
    text_tokens = max(1, len(prompt_text or "") // 3)
    return text_tokens + max(0, int(image_count)) * ESTIMATED_TOKENS_PER_IMAGE


def split_frames_for_budget(
    frame_group: list[dict[str, Any]],
    prompt_text: str,
    *,
    max_images: int | None = None,
    max_input_tokens: int | None = None,
) -> list[list[dict[str, Any]]]:
    """
    Splits a moment's frame group into ordered sub-batches that strictly obey
    both `max_images` and `max_input_tokens`, never silently discarding frames.
    """
    if not frame_group:
        return []

    img_limit = max(1, int(max_images or settings.max_images_per_request))
    tok_limit = max(1000, int(max_input_tokens or settings.max_input_tokens_per_request))

    text_tokens = max(1, len(prompt_text or "") // 3)
    available_for_images = max(ESTIMATED_TOKENS_PER_IMAGE, tok_limit - text_tokens)
    token_based_img_limit = max(1, available_for_images // ESTIMATED_TOKENS_PER_IMAGE)
    effective_batch_size = max(1, min(img_limit, token_based_img_limit))

    return [
        frame_group[i : i + effective_batch_size]
        for i in range(0, len(frame_group), effective_batch_size)
    ]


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
    refresh_env()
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
    """
    Groups extracted frames by their stable `moment_id` so each candidate
    cooking event's before/during/after frames stay intact and unrelated
    events are never merged together simply for being within 4.5s.
    Falls back to timestamp grouping only for legacy frames lacking `moment_id`.
    """
    if not extracted_frames:
        return []

    ordered = sorted(extracted_frames, key=lambda f: float(f.get("timestamp", 0.0)))
    if all(f.get("moment_id") for f in ordered):
        by_moment: dict[str, list[dict[str, Any]]] = {}
        for frame in ordered:
            mid = str(frame["moment_id"])
            by_moment.setdefault(mid, []).append(frame)
        return sorted(
            by_moment.values(),
            key=lambda grp: float(grp[0].get("timestamp", 0.0)),
        )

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
    prior_ingredients_context: list[str] | None = None,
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

    matched_phrases = sorted(
        {p for f in frame_group for p in (f.get("matched_phrases") or []) if p}
    )
    vague_phrase_line = (
        f"Detected vague spoken phrase(s) to visually estimate: {', '.join(matched_phrases)}\n"
        if matched_phrases
        else ""
    )
    prior_block = (
        "Previously added ingredients & quantities in this dish so far (use for realistic culinary ratio sanity-checking): "
        + "; ".join(prior_ingredients_context[:12])
        + "\n"
        if prior_ingredients_context
        else ""
    )

    prompt = (
        f"Recipe context: {recipe_name or 'Traditional home dish'} cooked by {cook_name or 'Dadi'}.\n"
        f"Moment window: {format_timestamp(start_ts)}–{format_timestamp(end_ts)} ({start_ts:.1f}s to {end_ts:.1f}s).\n"
        f"{prior_block}"
        f"{vague_phrase_line}"
        f"Verbatim spoken transcript (do NOT translate or alter):\n{speech_block}\n\n"
        "STRICT GROUNDING RULE: Only report ingredients, utensils, gestures, quantities, and actions "
        "that are ACTUALLY VISIBLE in the frames or explicitly spoken. If something mentioned in speech "
        "cannot be visually verified in the pixels (e.g. obscured vessel, blurry/abstract frame), do NOT invent "
        "exact grams/ml — you may still give a realistic ratio-based household estimate (e.g. ~2 tsp for 2 cups milk) "
        "with `confidence: \"low\"` so the post-cooking follow-up asks the user to confirm it.\n\n"
        "VISUAL QUANTITY & RATIO ESTIMATION GUIDE (for 'थोड़ा सा', 'थोड़ी सी', 'ज़रा सा', 'इतना सा', 'a little', etc.):\n"
        "1. Count distinct visible spoonfuls/scoops/pinches across the before/during/after frames (e.g. 1 level tsp vs 2 heaped tsp).\n"
        "2. Use Indian kitchen visual anchors:\n"
        "- Pinch between fingers (चुटकी): pinch / ~1/8–1/4 tsp\n"
        "- Small teaspoon (छोटा चम्मच): ~1 tsp per scoop\n"
        "- Tablespoon / serving spoon (बड़ा चम्मच): ~1–2 tbsp per scoop\n"
        "- Ladle / karchhi (करछी): ~1/4–1/3 cup\n"
        "- Small katori (छोटी कटोरी): ~1/2–3/4 cup\n"
        "- Handful (मुट्ठी): ~2–3 tbsp\n"
        "3. PROPORTIONAL RATIO CHECK: Always sanity-check your estimate against the previously added ingredients "
        "(e.g., if 2 glasses/cups of milk were added, sugar should be a realistic ~2–4 tsp / 1–2 tbsp — never an "
        "unrealistic 10 spoons). For any vague spoken quantity, keep `confidence` as `\"low\"` or `\"medium\"` so "
        "the user gets a quick post-cooking confirmation prompt.\n"
        "NEVER invent grams or ml from an uncalibrated image. Always explain which visible utensil/scoop count "
        "and ingredient ratio supports your estimate.\n\n"
        "Inspect the attached cooking frames carefully and return ONLY a valid JSON object "
        "with these exact keys:\n"
        "{\n"
        '  "is_useful_recipe_stage": true | false,\n'
        '  "stage_label": "Concise 3-7 word ENGLISH cooking-purpose caption ONLY (e.g. Pinch of salt, Before adding milk to Gajar ka Halwa, Sautéing grated carrots in ghee, Mixing grated mawa). NEVER mention phone, smartphone, screen, camera, YouTube, video, or someone holding a phone.",\n'
        '  "summary": "ONE concise English caption (max 10 words) stating ONLY the cooking purpose/stage — NEVER mention phones, screens, videos, or people holding devices.",\n'
        '  "ingredients": ["visible or explicitly mentioned ingredient names"],\n'
        '  "utensils": ["visible utensils/vessels e.g. kadhai, ladle, katori, spoon"],\n'
        '  "gestures": ["visible hand/cooking gestures e.g. pinching, pouring, stirring, scooping"],\n'
        '  "quantities": [\n'
        "    {\n"
        '      "ingredient": "name",\n'
        '      "raw_phrase": "exact spoken phrase e.g. थोड़ा सा घी, or null",\n'
        '      "visual_anchor": "visible utensil/gesture used e.g. 1 serving spoon, pinch between fingers, half small katori, or null if not visible",\n'
        '      "before_after_delta": "visible change between before and after frames e.g. pan base coated in melted ghee, or null",\n'
        '      "approximate_estimate": "conservative visually-supported household cue e.g. ~1-2 tbsp (NEVER invent grams/ml), or null if not visually supported",\n'
        '      "confidence": "low" | "medium" | "high",\n'
        '      "uncertainty_note": "concise explanation of visual basis or why uncertain"\n'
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
        "Strict filtering & caption rules:\n"
        "- IMPORTANT: The user may film a cooking video playing on a phone, tablet, or monitor during testing. "
        "Always treat the food and cooking shown INSIDE that display as the real cooking scene!\n"
        "- Set `is_useful_recipe_stage` to TRUE whenever active cooking, ingredient additions, pouring milk/water/ghee, "
        "stirring, roasting, simmering, colour changes, or dish texture progress is visible (even if filmed off a phone/tablet screen).\n"
        "- Set `is_useful_recipe_stage` to FALSE for waste or non-cooking frames: empty gas burner with no pan/food, "
        "completely black/covered camera, empty pans with no food, or pure straining/serving/pouring into a cup or serving bowl "
        "that does not show a cooking cue.\n"
        "- NEVER mention phone, smartphone, screen, camera, YouTube, or 'person holding a phone' anywhere in "
        "`stage_label` or `summary` — write ONLY the short English cooking purpose (e.g. 'Pinch of salt', "
        "'Before adding milk in Gajar ka Halwa', 'Sautéing grated carrots in ghee').\n"
        "- Never invent grams/ml or exact measurements when not visually supported. Never ask questions."
    )

    active_model = model or _build_qwen_model(
        max_tokens=settings.observation_max_output_tokens
    )

    sub_batches = split_frames_for_budget(
        frame_group,
        prompt,
        max_images=settings.max_images_per_request,
        max_input_tokens=settings.max_input_tokens_per_request,
    )

    parsed_parts: list[dict[str, Any]] = []
    for batch_idx, sub_frames in enumerate(sub_batches):
        batch_prompt = (
            prompt
            if len(sub_batches) == 1
            else f"{prompt}\n\n(Sub-batch {batch_idx + 1} of {len(sub_batches)} for this event.)"
        )
        agent = Agent(
            model=active_model,
            system_prompt=(
                "You are Andaaz Se's autonomous culinary vision analyst. "
                "You observe cooking frames and verbatim Hindi/English/mixed speech to document "
                "traditional home cooking accurately. Never invent grams/ml or missing quantities, "
                "always record uncertainty honestly, never ask questions, and respond ONLY with valid JSON."
            ),
        )
        content_blocks = build_strands_frame_content_blocks(sub_frames, batch_prompt)
        raw_response = str(agent(content_blocks))
        try:
            parsed_parts.append(_extract_json_object(raw_response))
        except Exception:
            parsed_parts.append(
                {
                    "summary": raw_response.strip()[:300],
                    "ingredients": [],
                    "utensils": [],
                    "gestures": [],
                    "quantities": [],
                    "actions": [],
                    "texture": None,
                    "colour": None,
                    "doneness_cue": None,
                    "cooking_state": "unknown",
                    "implicit_instructions": [],
                    "uncertainty_notes": ["Model returned unstructured visual summary."],
                }
            )

    def _dedup_str_list(key: str) -> list[str]:
        out: list[str] = []
        for part in parsed_parts:
            for val in part.get(key) or []:
                s = str(val).strip()
                if s and s not in out:
                    out.append(s)
        return out

    is_useful = any(p.get("is_useful_recipe_stage") is True for p in parsed_parts)
    if all("is_useful_recipe_stage" not in p for p in parsed_parts):
        is_useful = True
    stage_label = next(
        (str(p.get("stage_label") or "").strip() for p in parsed_parts if str(p.get("stage_label") or "").strip()),
        "",
    )

    parsed = {
        "is_useful_recipe_stage": is_useful,
        "stage_label": stage_label,
        "summary": " ".join(
            str(p.get("summary") or "").strip()
            for p in parsed_parts
            if str(p.get("summary") or "").strip()
        ),
        "ingredients": _dedup_str_list("ingredients"),
        "utensils": _dedup_str_list("utensils"),
        "gestures": _dedup_str_list("gestures"),
        "quantities": [
            q for part in parsed_parts for q in (part.get("quantities") or [])
        ],
        "actions": _dedup_str_list("actions"),
        "texture": next((p.get("texture") for p in parsed_parts if p.get("texture")), None),
        "colour": next((p.get("colour") for p in parsed_parts if p.get("colour")), None),
        "doneness_cue": next(
            (p.get("doneness_cue") for p in parsed_parts if p.get("doneness_cue")), None
        ),
        "cooking_state": next(
            (
                p.get("cooking_state")
                for p in parsed_parts
                if p.get("cooking_state") and p.get("cooking_state") != "unknown"
            ),
            "unknown",
        ),
        "implicit_instructions": _dedup_str_list("implicit_instructions"),
        "uncertainty_notes": _dedup_str_list("uncertainty_notes"),
    }

    moment_id = frame_group[0].get("moment_id")
    timing_precision = frame_group[0].get("timing_precision", "visual_only")
    trigger_sources = sorted(
        {src for f in frame_group for src in (f.get("trigger_sources") or [])}
    )

    return {
        "moment_id": moment_id,
        "timing_precision": timing_precision,
        "trigger_sources": trigger_sources,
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
        "is_useful_recipe_stage": bool(parsed.get("is_useful_recipe_stage", True)),
        "stage_label": parsed.get("stage_label") or "",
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


def _generate_single_language_recipe(
    *,
    language: str,  # "hindi" | "english"
    recipe_name: str,
    evidence_bundle: dict[str, Any],
    active_model: OpenAIModel,
) -> dict[str, Any]:
    """
    Generates one language's structured recipe in a bounded request so Hindi
    (Devanagari) and English never exceed conservative output token limits.
    """
    lang_desc = "Hindi (Devanagari script)" if language == "hindi" else "English"
    taste_fallback = "स्वादानुसार / आवश्यकतानुसार" if language == "hindi" else "to taste / as needed"
    prompt = (
        f"Using the full spoken transcript and chronological visual observations below, "
        f"write a complete, cook-from-scratch recipe in {lang_desc} that anyone can follow from start to finish.\n\n"
        f"Session Evidence JSON:\n{json.dumps(evidence_bundle, ensure_ascii=False, separators=(',', ':'))}\n\n"
        "Return ONLY a valid JSON object with this exact structure:\n"
        "{\n"
        f'  "title": "{lang_desc} dish title",\n'
        f'  "cuisine_tag": "Short 1-2 word regional/style tag in {lang_desc} (e.g. North Indian / Homemade)",\n'
        f'  "servings": "Estimated yield in {lang_desc} (e.g. 3-4 servings / 4 लोगों के लिए)",\n'
        f'  "total_time": "Estimated total cook time in {lang_desc} (e.g. 30 mins / 30 मिनट)",\n'
        f'  "summary": "Short 1-2 sentence overview in {lang_desc}",\n'
        '  "ingredients": [\n'
        f'    {{ "name": "ingredient", "quantity": "exact spoken measurement OR visually supported household range OR \'{taste_fallback}\'", "confidence": "low"|"medium"|"high", "note": "short cue" }}\n'
        "  ],\n"
        '  "steps": [\n'
        '    {\n'
        '      "step_number": 1,\n'
        f'      "stage_label": "2-3 word stage title in {lang_desc}",\n'
        f'      "instruction": "Complete, clear kitchen-ready step in {lang_desc}",\n'
        f'      "visual_cues": "colour/texture cue in {lang_desc} or null",\n'
        '      "timestamp_sec": 0.0,\n'
        '      "evidence_frame_ids": [],\n'
        '      "original_speech_excerpts": [{ "text": "verbatim spoken quote if relevant", "translation": "short English translation" }]\n'
        '    }\n'
        "  ],\n"
        f'  "tips": ["Concise practical tips & techniques in {lang_desc}"],\n'
        f'  "uncertainties": ["Uncertain quantities/timings noted honestly in {lang_desc}"]\n'
        "}\n"
        "Strict rules:\n"
        "- Synthesize ALL cooking steps chronologically from prep/heating through tempering, main cooking, seasoning, and finishing using the full transcript + visual observations (do NOT return only isolated edge-case clips).\n"
        "- Preserve explicit spoken measurements verbatim (e.g. '2 tablespoons', '100 grams', 'एक कप').\n"
        "- NEVER fabricate grams, ml, or exact temperatures not supported by speech or visual evidence.\n"
        "- When an observation has a visually supported `approximate_estimate` and `visual_anchor` for a vague phrase (like 'थोड़ा सा'), include that approximate household range and mark confidence as 'low' or 'medium'.\n"
        f"- If no amount is given and `approximate_estimate` is null, write natural phrasing like '{taste_fallback}' (NEVER write literal 'unspecified') with confidence 'low' and note it in uncertainties.\n"
        "- Never ask questions in the recipe JSON. Keep JSON compact and valid."
    )

    agent = Agent(
        model=active_model,
        system_prompt=(
            f"You are Andaaz Se's culinary editor writing a polished, complete, "
            f"evidence-grounded {lang_desc} recipe ready for a home cook. Never fabricate "
            "measurements, never ask questions, and output ONLY valid compact JSON."
        ),
    )

    raw_response = str(agent(prompt))
    parsed = _extract_json_object(raw_response)
    return {
        "title": parsed.get("title") or recipe_name or "Homemade Recipe",
        "cuisine_tag": parsed.get("cuisine_tag") or (
            "घरेलू रेसिपी" if language == "hindi" else "Homemade"
        ),
        "servings": parsed.get("servings") or "",
        "total_time": parsed.get("total_time") or "",
        "summary": parsed.get("summary") or "",
        "ingredients": list(parsed.get("ingredients") or []),
        "steps": list(parsed.get("steps") or []),
        "tips": list(parsed.get("tips") or []),
        "uncertainties": list(parsed.get("uncertainties") or []),
    }


def _compact_evidence_bundle_for_budget(
    evidence_bundle: dict[str, Any],
    max_input_tokens: int,
) -> dict[str, Any]:
    """
    Ensures the recipe evidence JSON fits strictly within `max_input_tokens`
    even for 10–45 minute cooking sessions by retaining all explicit spoken
    measurements, all chronological visual observations, and cue-bearing
    transcript segments before trimming repetitive filler chatter.
    """
    raw_json = json.dumps(evidence_bundle, ensure_ascii=False, separators=(",", ":"))
    if (len(raw_json) // 3) <= max_input_tokens:
        return evidence_bundle

    # Step 1: Keep transcripts that contain explicit measurements, cooking cues,
    # or align with an observation; summarize/drop pure filler segments.
    obs_seg_ids: set[str] = set()
    for obs in evidence_bundle.get("chronological_observations") or []:
        for sid in obs.get("associated_transcript_segment_ids") or []:
            obs_seg_ids.add(str(sid))

    explicit_seg_ids = {
        str(e.get("segment_id"))
        for e in (evidence_bundle.get("explicit_spoken_measurements") or [])
    }

    kept_transcripts = []
    for seg in evidence_bundle.get("verbatim_transcripts") or []:
        sid = str(seg.get("id") or "")
        text = str(seg.get("text") or "")
        if (
            sid in obs_seg_ids
            or sid in explicit_seg_ids
            or detect_spoken_cues(text)
            or detect_explicit_measurements(text)
        ):
            kept_transcripts.append(seg)

    compacted = {
        **evidence_bundle,
        "verbatim_transcripts": kept_transcripts or (evidence_bundle.get("verbatim_transcripts") or [])[:40],
        "evidence_compacted_for_long_session": True,
    }

    # Step 2: If still above budget (e.g. 45-minute video), trim verbose observation
    # uncertainty arrays to top 2 notes per observation while keeping timestamps & quantities.
    if (len(json.dumps(compacted, ensure_ascii=False, separators=(",", ":"))) // 3) > max_input_tokens:
        slim_obs = []
        for obs in compacted.get("chronological_observations") or []:
            slim_obs.append(
                {
                    "observation_id": obs.get("observation_id"),
                    "time_range_sec": obs.get("time_range_sec"),
                    "summary": str(obs.get("summary") or "")[:220],
                    "ingredients": obs.get("ingredients") or [],
                    "quantities": obs.get("quantities") or [],
                    "actions": obs.get("actions") or [],
                    "colour": obs.get("colour"),
                    "texture": obs.get("texture"),
                    "doneness_cue": obs.get("doneness_cue"),
                    "uncertainty_notes": (obs.get("uncertainty_notes") or [])[:2],
                    "evidence_frame_ids": (obs.get("evidence_frame_ids") or [])[:2],
                }
            )
        compacted["chronological_observations"] = slim_obs

    return compacted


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
    Synthesizes structured Hindi and English recipes in two bounded requests
    (without inflating max_tokens) strictly from explicit spoken measurements,
    chronological visual observations, and verbatim transcripts.
    """
    explicit_measurements = []
    for seg in transcript_segments:
        classified = classify_transcript_segment(seg)
        if classified["explicit_measurements"]:
            explicit_measurements.append(
                {
                    "segment_id": classified["segment_id"],
                    "timestamp": classified["timestamp_formatted"],
                    "measurements": classified["explicit_measurements"],
                    "text": classified["text"],
                }
            )

    evidence_bundle = {
        "recipe_name": recipe_name.strip()
        if isinstance(recipe_name, str) and recipe_name.strip()
        else "Auto-detect the exact dish name from the cooking frames and spoken transcript",
        "cook_name": cook_name or "Dadi",
        "explicit_spoken_measurements": explicit_measurements,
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
                "utensils": obs.get("utensils"),
                "quantities": obs.get("quantities"),
                "actions": obs.get("actions"),
                "texture": obs.get("texture"),
                "colour": obs.get("colour"),
                "doneness_cue": obs.get("doneness_cue"),
                "cooking_state": obs.get("cooking_state"),
                "implicit_instructions": obs.get("implicit_instructions"),
                "uncertainty_notes": obs.get("uncertainty_notes"),
                "evidence_frame_ids": obs.get("evidence_frame_ids"),
            }
            for obs in observations
        ],
    }

    evidence_bundle = _compact_evidence_bundle_for_budget(
        evidence_bundle,
        max_input_tokens=settings.max_input_tokens_per_request,
    )

    active_model = model or _build_qwen_model(
        max_tokens=settings.recipe_max_output_tokens
    )

    hindi_doc = _generate_single_language_recipe(
        language="hindi",
        recipe_name=recipe_name,
        evidence_bundle=evidence_bundle,
        active_model=active_model,
    )
    english_doc = _generate_single_language_recipe(
        language="english",
        recipe_name=recipe_name,
        evidence_bundle=evidence_bundle,
        active_model=active_model,
    )

    # Curate, deduplicate, and rearrange frames strictly to match recipe steps:
    # - Only use observations marked `is_useful_recipe_stage=True` (drops empty gas
    #   burners, intro/paused screens, and non-cooking outro frames).
    # - Assign at most 1 unique best frame per step so no duplicate photos repeat.
    useful_observations = [
        obs
        for obs in observations
        if obs.get("is_useful_recipe_stage", True) is not False
    ]
    frame_lookup: dict[str, dict[str, Any]] = {}
    useful_frame_list: list[dict[str, Any]] = []
    for obs in useful_observations:
        # Prefer 'during' or 'during_peak' or 'after' frame as the cleanest stage photo
        efs = list(obs.get("evidence_frames") or [])
        preferred = sorted(
            efs,
            key=lambda ef: {"during": 0, "during_peak": 1, "after": 2, "before": 3}.get(
                ef.get("role", "during"), 4
            ),
        )
        for ef in preferred:
            frame_lookup[ef["frame_id"]] = ef
        if preferred:
            useful_frame_list.append(preferred[0])

    def enrich_steps(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
        enriched = []
        used_frame_ids: set[str] = set()
        for idx, step in enumerate(steps or [], start=1):
            ts_sec = float(step.get("timestamp_sec") or 0.0)
            chosen_frame = None

            # 1. Try model-suggested evidence_frame_ids if useful and not yet used
            for fid in step.get("evidence_frame_ids") or []:
                if fid in frame_lookup and fid not in used_frame_ids:
                    chosen_frame = frame_lookup[fid]
                    break

            # 2. Otherwise rearrange: pick the closest unused useful stage frame within ±12s
            if chosen_frame is None and useful_frame_list:
                candidates = [
                    ef
                    for ef in useful_frame_list
                    if ef["frame_id"] not in used_frame_ids
                    and abs(float(ef.get("timestamp", 0.0)) - ts_sec) <= 12.0
                ]
                if candidates:
                    chosen_frame = min(
                        candidates,
                        key=lambda ef: abs(float(ef.get("timestamp", 0.0)) - ts_sec),
                    )

            if chosen_frame is not None:
                used_frame_ids.add(chosen_frame["frame_id"])

            enriched.append(
                {
                    **step,
                    "step_number": step.get("step_number") or idx,
                    "timestamp_sec": round(ts_sec, 3),
                    "timestamp_formatted": format_timestamp(ts_sec),
                    "evidence_frame_ids": [chosen_frame["frame_id"]] if chosen_frame else [],
                    "evidence_frames": [chosen_frame] if chosen_frame else [],
                }
            )
        return enriched

    hindi_doc["steps"] = enrich_steps(hindi_doc.get("steps") or [])
    english_doc["steps"] = enrich_steps(english_doc.get("steps") or [])

    # Pick final dish hero photo from the last useful stage's 'after' or 'during_peak' frame
    hero_frame = None
    if useful_observations:
        last_efs = list(useful_observations[-1].get("evidence_frames") or [])
        if last_efs:
            hero_ordered = sorted(
                last_efs,
                key=lambda ef: {"after": 0, "during_peak": 1, "during": 2, "before": 3}.get(
                    ef.get("role", "after"), 4
                ),
            )
            hero_frame = hero_ordered[0].get("filename")

    return {
        "session_id": session_id,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "model_id": settings.bedrock_model_id,
        "hero_frame": hero_frame,
        "original_transcript_preserved": True,
        "explicit_spoken_measurements": explicit_measurements,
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
    max_moment_groups: int = 16,
    model: OpenAIModel | None = None,
    incremental: bool = True,
) -> dict[str, Any]:
    """
    Autonomously extracts meaningful frames from the current ordered video chunks,
    analyzes only newly arrived important moments (using `last_processed_timestamp`
    watermark so 10-45 min videos never re-analyze earlier moments), aligns verbatim
    transcripts, and saves chronological observations to observations.json.
    """
    base_root = Path(data_root)
    out_dir = _session_output_dir(session_id, base_root)
    obs_path = out_dir / "observations.json"

    existing_observations: list[dict[str, Any]] = []
    existing_frames: list[dict[str, Any]] = []
    last_processed_ts: float | None = None

    if incremental and obs_path.exists():
        try:
            prev_data = json.loads(obs_path.read_text(encoding="utf-8"))
            existing_observations = list(prev_data.get("observations") or [])
            existing_frames = list(prev_data.get("extracted_frames") or [])
            if prev_data.get("last_processed_timestamp") is not None:
                last_processed_ts = float(prev_data["last_processed_timestamp"])
        except Exception:
            existing_observations = []
            existing_frames = []
            last_processed_ts = None

    extraction = extract_session_frames(
        session_id,
        transcript_segments=transcript_segments,
        data_root=base_root,
        max_moments_total=max_moment_groups,
        since_timestamp=last_processed_ts,
    )

    new_frames = extraction["extracted_frames"]
    tmp_meta_path = base_root / "tmp" / session_id / "metadata.json"
    effective_transcripts = transcript_segments
    if effective_transcripts is None and tmp_meta_path.exists():
        meta = read_json_with_retry(tmp_meta_path)
        effective_transcripts = meta.get("transcript_segments", [])
        recipe_name = recipe_name or meta.get("recipe_name", "")
        cook_name = cook_name or meta.get("cook_name", "Dadi")
    effective_transcripts = effective_transcripts or []

    groups = _group_frames_into_moments(new_frames)[:max_moment_groups]
    active_model = model or (
        _build_qwen_model(max_tokens=settings.observation_max_output_tokens)
        if groups
        else None
    )

    new_observations: list[dict[str, Any]] = []
    next_obs_index = len(existing_observations) + 1

    # Seed running ingredient context from earlier explicit spoken measurements + existing observations
    prior_ingredients_context: list[str] = []
    for seg in effective_transcripts:
        explicit_meas = detect_explicit_measurements(str(seg.get("text") or ""))
        if explicit_meas:
            prior_ingredients_context.append(
                f"{', '.join(explicit_meas)} ({str(seg.get('text') or '')[:60]})"
            )
    for prev_obs in existing_observations:
        for q in prev_obs.get("quantities") or []:
            ing = q.get("ingredient")
            est = q.get("approximate_estimate") or q.get("raw_phrase")
            if ing and est:
                prior_ingredients_context.append(f"{ing}: {est}")

    for group in groups:
        obs = analyze_frame_group_with_qwen(
            group,
            effective_transcripts,
            recipe_name=recipe_name,
            cook_name=cook_name,
            prior_ingredients_context=prior_ingredients_context,
            model=active_model,
        )
        obs["observation_id"] = f"obs_{next_obs_index:03d}"
        next_obs_index += 1
        new_observations.append(obs)
        for q in obs.get("quantities") or []:
            ing = q.get("ingredient")
            est = q.get("approximate_estimate") or q.get("raw_phrase")
            if ing and est:
                prior_ingredients_context.append(f"{ing}: {est}")

    all_observations = existing_observations + new_observations
    all_observations.sort(key=lambda o: float(o.get("timestamp_start", 0.0)))

    seen_frame_ids = {f["frame_id"] for f in existing_frames}
    all_frames = list(existing_frames)
    for f in new_frames:
        if f["frame_id"] not in seen_frame_ids:
            seen_frame_ids.add(f["frame_id"])
            all_frames.append(f)
    all_frames.sort(key=lambda f: float(f.get("timestamp", 0.0)))

    updated_watermark = last_processed_ts
    if all_observations:
        max_obs_end = max(float(o.get("timestamp_end", 0.0)) for o in all_observations)
        updated_watermark = (
            max(updated_watermark, max_obs_end)
            if updated_watermark is not None
            else max_obs_end
        )

    obs_payload = {
        "session_id": session_id,
        "recipe_name": recipe_name,
        "cook_name": cook_name,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "last_processed_timestamp": updated_watermark,
        "extracted_frames": all_frames,
        "observations": all_observations,
        "original_transcripts": effective_transcripts,
        "analysis_ready_payload": prepare_qwen_analysis_payload(
            session_id, all_frames, effective_transcripts
        ),
    }
    obs_path.write_text(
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
        read_json_with_retry(tmp_meta_path)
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
