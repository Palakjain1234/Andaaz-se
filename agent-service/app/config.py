import os
from dataclasses import dataclass
from pathlib import Path
from dotenv import load_dotenv

# Load ../backend/.env and agent-service/.env (override=True so updated keys take effect immediately)
_SERVICE_ROOT = Path(__file__).resolve().parent.parent


def refresh_env() -> None:
    """Re-reads .env files with override=True so rotated Bedrock keys apply without stale shell vars."""
    backend_env = _SERVICE_ROOT.parent / "backend" / ".env"
    service_env = _SERVICE_ROOT / ".env"
    if backend_env.exists():
        load_dotenv(backend_env, override=True)
    if service_env.exists():
        load_dotenv(service_env, override=True)


refresh_env()

DEFAULT_AWS_REGION = "ap-southeast-2"
DEFAULT_BEDROCK_MODEL_ID = "qwen.qwen3-vl-235b-a22b-instruct"
DEFAULT_PORT = 8001
DEFAULT_MAX_IMAGES_PER_REQUEST = 4
DEFAULT_MAX_INPUT_TOKENS_PER_REQUEST = 6000
DEFAULT_OBSERVATION_MAX_OUTPUT_TOKENS = 900
DEFAULT_RECIPE_MAX_OUTPUT_TOKENS = 4096


@dataclass(frozen=True)
class Settings:
    aws_region: str
    bedrock_model_id: str
    bedrock_openai_base_url: str
    port: int
    host: str
    max_images_per_request: int
    max_input_tokens_per_request: int
    observation_max_output_tokens: int
    recipe_max_output_tokens: int


def _parse_int_env(name: str, default: int, min_val: int = 1) -> int:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        parsed = int(raw)
        return parsed if parsed >= min_val else default
    except ValueError:
        return default


def load_settings() -> Settings:
    region = os.getenv("AWS_REGION", "").strip() or DEFAULT_AWS_REGION
    model_id = (
        os.getenv("BEDROCK_MODEL_ID", "").strip() or DEFAULT_BEDROCK_MODEL_ID
    )
    base_url = (
        os.getenv("BEDROCK_OPENAI_BASE_URL", "").strip()
        or f"https://bedrock-mantle.{region}.api.aws/v1"
    )
    port = _parse_int_env("AGENT_SERVICE_PORT", DEFAULT_PORT)
    host = os.getenv("AGENT_SERVICE_HOST", "127.0.0.1").strip() or "127.0.0.1"

    return Settings(
        aws_region=region,
        bedrock_model_id=model_id,
        bedrock_openai_base_url=base_url,
        port=port,
        host=host,
        max_images_per_request=_parse_int_env(
            "MAX_IMAGES_PER_QWEN_REQUEST", DEFAULT_MAX_IMAGES_PER_REQUEST
        ),
        max_input_tokens_per_request=_parse_int_env(
            "MAX_INPUT_TOKENS_PER_QWEN_REQUEST",
            DEFAULT_MAX_INPUT_TOKENS_PER_REQUEST,
            min_val=1000,
        ),
        observation_max_output_tokens=_parse_int_env(
            "OBSERVATION_MAX_OUTPUT_TOKENS",
            DEFAULT_OBSERVATION_MAX_OUTPUT_TOKENS,
            min_val=256,
        ),
        recipe_max_output_tokens=_parse_int_env(
            "RECIPE_MAX_OUTPUT_TOKENS",
            DEFAULT_RECIPE_MAX_OUTPUT_TOKENS,
            min_val=512,
        ),
    )


settings = load_settings()
