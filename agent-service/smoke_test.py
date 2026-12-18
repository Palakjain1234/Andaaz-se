"""
Stage 1 minimal smoke test for AWS Strands Agents SDK + Amazon Bedrock
OpenAI-compatible endpoint (bedrock-mantle) in ap-southeast-2.

1. Verifies AWS_BEARER_TOKEN_BEDROCK is present (never printed) and lists
   available models at https://bedrock-mantle.<region>.api.aws/v1/models.
2. Runs a real Strands Agent + OpenAIModel multimodal call with a tiny
   in-memory sample PNG image to verify image + text reasoning end-to-end.
"""

import os
import struct
import sys
import zlib
import httpx
from strands import Agent
from strands.models.openai import OpenAIModel
from app.config import settings


def _make_sample_png(width: int = 64, height: int = 64) -> bytes:
    """Create a tiny solid warm-orange 64x64 PNG in memory (no Pillow required)."""
    raw_rows = b"".join(
        b"\x00" + bytes([217, 119, 6]) * width for _ in range(height)
    )

    def _chunk(chunk_type: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", zlib.compress(raw_rows))
        + _chunk(b"IEND", b"")
    )


def list_available_models(base_url: str, token: str) -> list[str]:
    response = httpx.get(
        f"{base_url}/models",
        headers={"Authorization": f"Bearer {token}"},
        timeout=15.0,
    )
    response.raise_for_status()
    payload = response.json()
    return [m["id"] for m in payload.get("data", []) if "id" in m]


def run_smoke_test() -> int:
    region = settings.aws_region
    model_id = settings.bedrock_model_id
    base_url = settings.bedrock_openai_base_url
    token = os.getenv("AWS_BEARER_TOKEN_BEDROCK", "").strip()

    print(f"[smoke-test] Target AWS Region: {region}")
    print(f"[smoke-test] Bedrock Endpoint: {base_url}")
    print(f"[smoke-test] Target Model ID: {model_id}")

    if not token:
        print(
            "[smoke-test] ERROR: AWS_BEARER_TOKEN_BEDROCK is not set in environment or .env."
        )
        return 1

    try:
        available_models = list_available_models(base_url, token)
        print(f"[smoke-test] Endpoint Verified: {len(available_models)} models available")
        if model_id not in available_models:
            print(
                f"[smoke-test] WARNING: {model_id} not in /models list; "
                f"sample models: {available_models[:5]}"
            )
    except Exception as exc:
        print(f"[smoke-test] FAILED ({type(exc).__name__}) while listing models: {exc}")
        return 2

    try:
        sample_png = _make_sample_png()
        model = OpenAIModel(
            client_args={
                "api_key": token,
                "base_url": base_url,
            },
            model_id=model_id,
            params={"max_tokens": 120},
        )
        agent = Agent(
            model=model,
            system_prompt=(
                "You are a concise visual assistant. Describe the provided image "
                "in one short sentence."
            ),
        )
        result = agent(
            [
                {"text": "Please describe this image in one short sentence."},
                {"image": {"format": "png", "source": {"bytes": sample_png}}},
            ]
        )
        print(f"\n[smoke-test] SUCCESS! Strands + Bedrock response:\n{result}")
        return 0
    except Exception as exc:
        print(f"[smoke-test] FAILED ({type(exc).__name__}) while invoking model: {exc}")
        return 2


if __name__ == "__main__":
    sys.exit(run_smoke_test())
