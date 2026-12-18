from contextlib import asynccontextmanager
import importlib.util
from typing import Any
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from .config import settings
from .frame_extractor import extract_session_frames
from .analysis_interface import prepare_qwen_analysis_payload
from .cooking_agent import (
    run_autonomous_finalize_recipe,
    run_autonomous_observations,
)


class ExtractFramesRequest(BaseModel):
    transcript_segments: list[dict[str, Any]] | None = None
    event_timestamps: list[float] = Field(default_factory=list)
    before_sec: float = 2.0
    after_sec: float = 2.5
    target_max_dim: int = 960
    jpeg_quality: int = 80
    max_frames_total: int = 40


class AutonomousProcessRequest(BaseModel):
    recipe_name: str = ""
    cook_name: str = "Dadi"
    transcript_segments: list[dict[str, Any]] | None = None
    max_moment_groups: int = 8


def _is_package_installed(package_name: str) -> bool:
    return importlib.util.find_spec(package_name) is not None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    print(
        f"[agent-service] Starting Andaaz Se Strands service "
        f"(region={settings.aws_region}, model={settings.bedrock_model_id})"
    )
    yield
    print("[agent-service] Shutting down Andaaz Se Strands service")


app = FastAPI(
    title="Andaaz Se Strands Agent Service",
    version="0.1.0",
    lifespan=lifespan,
)


@app.get("/health")
def health_check():
    return {
        "status": "ok",
        "service": "andaaz-se-agent-service",
        "aws_region": settings.aws_region,
        "bedrock_model_id": settings.bedrock_model_id,
        "strands_available": _is_package_installed("strands"),
    }


@app.post("/v1/sessions/{session_id}/extract-frames")
def extract_frames_endpoint(session_id: str, body: ExtractFramesRequest | None = None):
    req = body or ExtractFramesRequest()
    try:
        extraction = extract_session_frames(
            session_id,
            transcript_segments=req.transcript_segments,
            event_timestamps=req.event_timestamps,
            before_sec=req.before_sec,
            after_sec=req.after_sec,
            target_max_dim=req.target_max_dim,
            jpeg_quality=req.jpeg_quality,
            max_frames_total=req.max_frames_total,
        )
        analysis_payload = prepare_qwen_analysis_payload(
            session_id=session_id,
            extracted_frames=extraction["extracted_frames"],
            transcript_segments=req.transcript_segments,
        )
        return {
            "status": "ok",
            **extraction,
            "analysis_ready_payload": analysis_payload,
        }
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/v1/sessions/{session_id}/process-observations")
def process_observations_endpoint(
    session_id: str, body: AutonomousProcessRequest | None = None
):
    req = body or AutonomousProcessRequest()
    try:
        result = run_autonomous_observations(
            session_id,
            recipe_name=req.recipe_name,
            cook_name=req.cook_name,
            transcript_segments=req.transcript_segments,
            max_moment_groups=req.max_moment_groups,
        )
        return {"status": "ok", **result}
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/v1/sessions/{session_id}/finalize-recipe")
def finalize_recipe_endpoint(
    session_id: str, body: AutonomousProcessRequest | None = None
):
    req = body or AutonomousProcessRequest()
    try:
        result = run_autonomous_finalize_recipe(
            session_id,
            recipe_name=req.recipe_name,
            cook_name=req.cook_name,
            transcript_segments=req.transcript_segments,
        )
        return {"status": "ok", **result}
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
