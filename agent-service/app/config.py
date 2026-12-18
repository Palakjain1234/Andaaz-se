import os
from dataclasses import dataclass
from pathlib import Path
from dotenv import load_dotenv

# Load agent-service/.env first, then fall back to ../backend/.env (never commit .env files)
_SERVICE_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(_SERVICE_ROOT / ".env", override=False)
load_dotenv(_SERVICE_ROOT.parent / "backend" / ".env", override=False)

DEFAULT_AWS_REGION = "ap-southeast-2"
DEFAULT_BEDROCK_MODEL_ID = "qwen.qwen3-vl-235b-a22b-instruct"
DEFAULT_PORT = 8001


@dataclass(frozen=True)
class Settings:
    aws_region: str
    bedrock_model_id: str
    bedrock_openai_base_url: str
    port: int
    host: str


def load_settings() -> Settings:
    region = os.getenv("AWS_REGION", "").strip() or DEFAULT_AWS_REGION
    model_id = (
        os.getenv("BEDROCK_MODEL_ID", "").strip() or DEFAULT_BEDROCK_MODEL_ID
    )
    base_url = (
        os.getenv("BEDROCK_OPENAI_BASE_URL", "").strip()
        or f"https://bedrock-mantle.{region}.api.aws/v1"
    )
    raw_port = os.getenv("AGENT_SERVICE_PORT", "").strip()
    try:
        port = int(raw_port) if raw_port else DEFAULT_PORT
    except ValueError:
        port = DEFAULT_PORT
    host = os.getenv("AGENT_SERVICE_HOST", "127.0.0.1").strip() or "127.0.0.1"

    return Settings(
        aws_region=region,
        bedrock_model_id=model_id,
        bedrock_openai_base_url=base_url,
        port=port,
        host=host,
    )


settings = load_settings()
