# Andaaz Se

Convert spoken Hindi or English cooking videos into structured bilingual recipes with timestamped video evidence and interactive quantity clarification across a React frontend, Node.js/Express backend, and Python FastAPI Strands agent service.

![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)
![Backend: v0.1.0](https://img.shields.io/badge/backend-0.1.0-green?style=flat-square)
![Frontend: v0.1.0](https://img.shields.io/badge/frontend-0.1.0-green?style=flat-square)
![Agent Service: v0.1.0](https://img.shields.io/badge/agent--service-0.1.0-green?style=flat-square)

## Problem Statement

> **Andaaz Se**
> Record your dadi making gajar ka halwa and turn her running commentary into a recipe a first-timer can follow. Keep the cues that matter, like how the carrots should look before the milk goes in.
>
> **The hard part:** Lining up what she says with what she does, especially when "thoda sa" comes with a gesture the microphone can't capture.

## Screenshots

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/01-upload.png" alt="1. Upload and Process screen" width="440" />
      <br /><sub>1. Upload &amp; Process</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/02-recipe-hero.png" alt="2. Recipe header and final dish hero photo" width="440" />
      <br /><sub>2. Recipe Header &amp; Final Dish Photo</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/03-recipe-steps.png" alt="3. Ingredients and numbered preparation steps" width="440" />
      <br /><sub>3. Ingredients &amp; Preparation Steps</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/04-video-proof.png" alt="4. Video and Transcript Proof workspace" width="440" />
      <br /><sub>4. Video &amp; Transcript Proof</sub>
    </td>
  </tr>
</table>

## What We Solve 

### How do we measure "thoda sa" or "itna sa" when the cook never says a number?
- **Problem:** Home cooks rarely measure oil, salt, or spices with spoons. They say "thoda sa" while pouring by eye, leaving audio-only transcripts completely unusable for beginners.
- **How we solve it:** Our Hindi/Hinglish cue detector flags vague phrases with word-level timestamps, pulls video frames around that pour, estimates a household range via Bedrock Qwen3-VL, and queues uncertain amounts in **Needs confirmation** for one-click approval or override.

### How does a first-timer know how food should look before the next step?
- **Problem:** Timing alone fails in home cooking because burner heat and pan thickness vary. Beginners cannot tell when carrots are properly roasted before pouring in milk.
- **How we solve it:** We extract timestamped before, during, and after frames around each cooking transition so readers can verify texture, color, and doneness inside **Video & Proof**, while placing one final dish photo above the clean **Recipe** tab.

### What happens when the cook stays silent during boiling, simmering, or slow frying?
- **Problem:** Long stretches of a cooking video contain zero speech while oil heats, milk reduces, or vegetables steam. Transcript-triggered pipelines miss those visual stages entirely.
- **How we solve it:** Frame extraction combines spoken cues with visual-transition detection so silent cooking changes still produce keyframes and observations. In live recording mode, cooks can pause during long boils and resume without losing earlier transcript segments.

### How do we line up what the cook says with what happens on camera?
- **Problem:** Cooks often explain an ingredient seconds before or after touching the pan. Plain transcripts drift away from the video, forcing readers to scrub manually forever.
- **How we solve it:** AWS Transcribe word-level timestamps stay attached to every spoken line, extracted frame, and recipe step. Clicking any timestamp in **Recipe**, **Ingredients detected**, or **Transcript** switches to **Video & Proof** and jumps directly to that exact second.

### How do we keep the final recipe readable while still keeping video proof?
- **Problem:** Mixing raw transcripts, confidence warnings, and mid-step video snapshots into one page makes cooking exhausting. A user in the kitchen needs plain steps without visual clutter.
- **How we solve it:** We split the output into two tabs. **Recipe** shows only the title, dish photo, time, servings, ingredients, numbered preparation steps, and print-ready PDF export. **Video & Proof** holds the player, frames, transcript, and confirmation controls.

### How do we control AI cost when processing full cooking videos?
- **Problem:** Sending every frame of a fifteen-minute cooking video to a multimodal LLM drains token budgets quickly, increases latency, and often triggers output truncation failures.
- **How we solve it:** Our agent extracts only key event-driven frames, enforces `MAX_IMAGES_PER_QWEN_REQUEST` and `MAX_INPUT_TOKENS_PER_QWEN_REQUEST` compaction budgets before calling Bedrock Qwen3-VL, and keeps `RECIPE_MAX_OUTPUT_TOKENS` at `4096` so complete Hindi and English recipes finish without truncation.

## Architecture & Data Flow

```mermaid
flowchart LR
    subgraph A["01. VIDEO INPUT"]
        direction TB
        UPLOAD["Upload Video"]
        LIVE["Live Camera + Mic"]
    end

    subgraph B["02. SPEECH & FRAME EXTRACTION"]
        direction TB
        TRANSCRIBE["AWS Transcribe<br/>Timestamped Text"]
        FRAMES["OpenCV + FFmpeg<br/>Key Frames"]
    end

    subgraph C["03. MULTIMODAL ANALYSIS"]
        direction TB
        QWEN["AWS Bedrock<br/>Qwen3-VL"]
        QUEUE["Needs Confirmation<br/>Queue"]
    end

    subgraph D["04. FINAL OUTPUT"]
        direction TB
        RECIPE["Clean Recipe<br/>+ PDF Export"]
        PROOF["Video + Frames<br/>+ Transcript Proof"]
    end

    UPLOAD --> TRANSCRIBE
    LIVE --> TRANSCRIBE
    UPLOAD --> FRAMES
    LIVE --> FRAMES

    TRANSCRIBE --> QWEN
    FRAMES --> QWEN

    QWEN --> QUEUE
    QUEUE --> RECIPE
    QWEN --> RECIPE

    TRANSCRIBE --> PROOF
    FRAMES --> PROOF
```

- **Bilingual generation cost**: `generate_bilingual_recipe_with_qwen` executes two sequential LLM calls (`hindi` and `english`). Setting `RECIPE_MAX_OUTPUT_TOKENS` to `4096` prevents Devanagari JSON truncation (`MaxTokensReachedException`), at higher completion-token cost per run.
- **Event-driven frame budget**: Frame extraction targets spoken vague-phrase timestamps and visual transitions instead of uploading full video streams to Bedrock. `MAX_IMAGES_PER_QWEN_REQUEST` and `MAX_INPUT_TOKENS_PER_QWEN_REQUEST` bound per-request cost.
- **Local-first storage**: Session chunks, transcripts, extracted frames, and `session.json` persist locally under `backend/.local-data`. S3 upload support is isolated behind `videoStorageAdapter.js`.
- **Uploaded video playback scope**: The backend does not expose a `GET /:sessionId/video` route; the Video & Proof player streams the local browser object URL (`URL.createObjectURL`) for the current session and falls back to extracted frame stills when no local video blob exists.
- **Out of scope**: User authentication, multi-user cloud persistence, CI/CD pipelines, and automated deployment manifests are not included in this repository.

## Prerequisites

- **Node.js** `24.19.0` (verified in this workspace; earlier versions with ESM and `node --watch` / `node --test` support are untested — `TODO`)
- **Python** `3.13.7` (verified in `agent-service/.venv`) with `pip`
- **FFmpeg**: bundled automatically via `imageio-ffmpeg>=0.5.1` in `agent-service`, or override with `FFMPEG_PATH` on `backend`
- **AWS account and credentials** in `backend/.env`:
  - `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` with Amazon Transcribe Streaming access (`@aws-sdk/client-transcribe-streaming`)
  - `AWS_BEARER_TOKEN_BEDROCK` for Amazon Bedrock OpenAI-compatible Mantle inference (`bedrock-mantle.<region>.api.aws/v1`, default model `qwen.qwen3-vl-235b-a22b-instruct`)
- **OS assumptions**: Commands below show Windows PowerShell syntax; adjust venv activation path (`.venv/bin/python`) on Linux/macOS.

> [!IMPORTANT]
> Amazon Transcribe Streaming and Amazon Bedrock Mantle use separate credentials. A Bedrock bearer token (`AWS_BEARER_TOKEN_BEDROCK`) does not authenticate Transcribe calls.

## Quickstart

Install dependencies for all three services:

```powershell
# 1. Root dependency (@aws-sdk/client-transcribe-streaming)
npm install

# 2. Backend & frontend dependencies
npm install --prefix backend
npm install --prefix frontend

# 3. Python Strands agent service
python -m venv agent-service\.venv
& ".\agent-service\.venv\Scripts\pip.exe" install -r agent-service\requirements.txt
```

Create `backend/.env` with at least:

```env
PORT=4000
FRONTEND_URL=http://localhost:5173,http://localhost:5174
AWS_REGION=ap-southeast-2
AGENT_SERVICE_URL=http://127.0.0.1:8001
AWS_ACCESS_KEY_ID=<your-iam-access-key>
AWS_SECRET_ACCESS_KEY=<your-iam-secret-key>
AWS_BEARER_TOKEN_BEDROCK=<your-bedrock-mantle-bearer-token>
```

Start the three services in separate terminals:

```powershell
# Terminal 1: Python Strands agent service (port 8001)
Push-Location agent-service
& ".\.venv\Scripts\python.exe" -m uvicorn app.main:app --host 127.0.0.1 --port 8001
Pop-Location

# Terminal 2: Node.js/Express backend + WebSocket server (port 4000)
npm run dev --prefix backend

# Terminal 3: React/Vite frontend (port 5173)
npm run dev --prefix frontend
```

Smoke-test the running services:

```powershell
# Health checks
Invoke-RestMethod http://localhost:4000/health
Invoke-RestMethod http://127.0.0.1:8001/health

# Expected backend output: { "status": "ok" }
# Expected agent-service output: status="ok", service="andaaz-se-agent-service", strands_available=true

# Bedrock multimodal smoke test (sends an in-memory 64x64 PNG to Qwen3-VL)
Push-Location agent-service
& ".\.venv\Scripts\python.exe" smoke_test.py
Pop-Location
```

## Usage & API Reference

### Frontend Routes (`http://localhost:5173`)

| URL | Purpose |
| --- | --- |
| `/` | Upload & Process workspace (drag-and-drop video upload, speech language toggle, progress bar, collapsible transcript accordion, `or record live` entry point) |
| `/?preview=recipe` | Sample `Aloo Gobhi Masala` Recipe view using static assets in `frontend/public/preview/` (no backend session required) |
| `/?preview=proof` | Sample Video & Proof view showing extracted frames, ingredients timeline, confirmation card, and transcript |

### Backend HTTP API (`http://localhost:4000`)

`/api/sessions` is mounted as an alias to `/api/video-sessions`.

| Method | Path | Body / Headers | Behavior |
| --- | --- | --- | --- |
| `GET` | `/health` | none | Returns `{ "status": "ok" }` (`200`) |
| `POST` | `/api/video-sessions` | JSON `{ session_id?, recipe_name?, cook_name?, mime_type? }` | Creates session metadata under `backend/.local-data` (`201`) |
| `POST` | `/api/video-sessions/:sessionId/upload` | Raw video binary (`<= 150 MB`); headers `x-recipe-name`, `x-cook-name`, `x-file-name`, `x-mime-type`, `x-language-code` (`hi-IN` default); query `auto_transcribe`, `auto_finalize` | Saves uploaded video, streams audio to Transcribe Streaming, finalizes session, and triggers recipe generation |
| `POST` | `/api/video-sessions/:sessionId/chunks` | Raw video chunk binary (`<= 25 MB`); headers `x-sequence-number`, `x-start-timestamp`, `x-end-timestamp`, `x-mime-type` | Saves sequenced chunk for live recording mode |
| `POST` | `/api/video-sessions/:sessionId/audio` | Raw audio clip binary (`<= 50 MB`); headers `x-clip-index`, `x-mime-type` | Saves recorded audio evidence clip |
| `POST` | `/api/video-sessions/:sessionId/finalize` | JSON body | Assembles recorded chunks and triggers bilingual recipe generation |
| `GET` | `/api/video-sessions/:sessionId/results` | none | Returns `transcript_segments`, `observations`, `recipe`, `follow_ups`, `analysis_status`, `analysis_error` |
| `GET` | `/api/video-sessions/:sessionId/follow-ups` | none | Returns queued clarification tickets for uncertain quantities |
| `POST` | `/api/video-sessions/:sessionId/doubts` | JSON body | Adds a clarification doubt ticket |
| `POST` | `/api/video-sessions/:sessionId/follow-ups/:ticketId/answer` | JSON `{ answer }` | Resolves ticket and updates the bilingual recipe |
| `GET` | `/api/video-sessions/:sessionId/frames/:filename` | none | Serves extracted JPEG frame from session storage |
| `GET` | `/api/video-sessions/:sessionId` | none | Returns session metadata |

WebSocket endpoint: `ws://localhost:4000/ws/transcribe` for live PCM audio streaming to Amazon Transcribe Streaming.

### Agent Service HTTP API (`http://127.0.0.1:8001`)

| Method | Path | Request Body | Behavior |
| --- | --- | --- | --- |
| `GET` | `/health` | none | Returns service status, `aws_region`, `bedrock_model_id`, and `strands_available` |
| `POST` | `/v1/sessions/{session_id}/extract-frames` | `{ transcript_segments?, event_timestamps?, before_sec?, after_sec?, target_max_dim?, jpeg_quality?, max_frames_total? }` | Extracts frames around transcript cues or explicit timestamps |
| `POST` | `/v1/sessions/{session_id}/process-observations` | `{ recipe_name?, cook_name?, transcript_segments?, max_moment_groups? }` | Extracts frames and analyzes moment groups with Qwen3-VL |
| `POST` | `/v1/sessions/{session_id}/finalize-recipe` | `{ recipe_name?, cook_name?, transcript_segments? }` | Runs observations (if video chunks exist), generates bilingual Hindi + English recipe JSON with `cuisine_tag`, `servings`, `total_time`, `hero_frame`, and `original_speech_excerpts`, and writes `session.json` |

### Transcript-Only Smoke Test (No Video or Transcribe Required)

```powershell
$body = @{
  recipe_name = ""
  cook_name = ""
  transcript_segments = @(
    @{ id = "seg-1"; timestampSeconds = 10; timestampFormatted = "00:10"; text = "Today we are making dry Aloo Gobhi with 2 medium potatoes and 1 small cauliflower." },
    @{ id = "seg-2"; timestampSeconds = 25; timestampFormatted = "00:25"; text = "Heat 2 tbsp mustard oil, add 1 tsp cumin seeds and a little salt to taste." }
  )
} | ConvertTo-Json -Depth 5

$res = Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:8001/v1/sessions/dummy-test-1/finalize-recipe" `
  -ContentType "application/json; charset=utf-8" `
  -Body ([System.Text.Encoding]::UTF8.GetBytes($body))

$res.recipe.english | ConvertTo-Json -Depth 6
```

## Configuration

| Variable / Flag | Type | Required | Default | Behavior |
| --- | --- | --- | --- | --- |
| `PORT` | int | No | `4000` | Express backend HTTP/WebSocket listen port (`backend/src/config/env.js`) |
| `FRONTEND_URL` | comma-separated string | No | `http://localhost:5173,http://localhost:5174` | Allowed CORS origins for Express (`backend/src/config/env.js`) |
| `AGENT_SERVICE_URL` | URL string | No | `http://127.0.0.1:8001` | Base URL for backend calls to `agent-service` (`backend/src/config/env.js`) |
| `VIDEO_STORAGE_PROVIDER` | string | No | `local` | Upload storage backend (`local` or S3 adapter via `putObjectFn`) (`backend/src/adapters/videoStorageAdapter.js`) |
| `FFMPEG_PATH` | file path | No | auto-detected | Overrides FFmpeg binary path for audio extraction (`backend/src/services/videoUploadTranscriber.js`) |
| `AWS_REGION` | string | No | `ap-southeast-2` | AWS region for Transcribe Streaming and Bedrock Mantle URL (`env.js`, `transcribeService.js`, `config.py`) |
| `AWS_ACCESS_KEY_ID` | string | Yes (for Transcribe) | none | IAM access key read by AWS SDK for Transcribe Streaming |
| `AWS_SECRET_ACCESS_KEY` | string | Yes (for Transcribe) | none | IAM secret key read by AWS SDK for Transcribe Streaming |
| `AWS_BEARER_TOKEN_BEDROCK` | string | Yes (for recipe LLM) | none | Bearer token read by `agent-service/app/cooking_agent.py` via `refresh_env()` |
| `BEDROCK_MODEL_ID` | string | No | `qwen.qwen3-vl-235b-a22b-instruct` | Bedrock Mantle vision/text model ID (`agent-service/app/config.py`) |
| `BEDROCK_OPENAI_BASE_URL` | URL string | No | `https://bedrock-mantle.<AWS_REGION>.api.aws/v1` | OpenAI-compatible Bedrock Mantle base URL (`agent-service/app/config.py`) |
| `AGENT_SERVICE_HOST` | string | No | `127.0.0.1` | Host stored in `Settings` (`agent-service/app/config.py`) |
| `AGENT_SERVICE_PORT` | int | No | `8001` | Port stored in `Settings` (`agent-service/app/config.py`) |
| `MAX_IMAGES_PER_QWEN_REQUEST` | int | No | `4` | Max images per Qwen3-VL observation call (`agent-service/app/config.py`) |
| `MAX_INPUT_TOKENS_PER_QWEN_REQUEST` | int (min `1000`) | No | `6000` | Token budget before transcript compaction runs (`agent-service/app/config.py`) |
| `OBSERVATION_MAX_OUTPUT_TOKENS` | int (min `256`) | No | `900` | Max completion tokens per moment observation (`agent-service/app/config.py`) |
| `RECIPE_MAX_OUTPUT_TOKENS` | int (min `512`) | No | `4096` | Max completion tokens per single-language recipe call (`agent-service/app/config.py`) |
| `VITE_BACKEND_URL` | URL string | No | `http://localhost:4000` | Backend API base URL for React frontend (`CookingSession.jsx`, `useVideoRecorder.js`) |
| `VITE_TRANSCRIBE_WS_URL` | WebSocket URL string | No | `ws://localhost:4000/ws/transcribe` | Live transcription WebSocket URL (`useLiveTranscription.js`) |

> [!NOTE]
> `agent-service/app/config.py` calls `refresh_env()` with `load_dotenv(..., override=True)` on both `backend/.env` and `agent-service/.env` before building the Qwen model, so rotated keys in `.env` take effect without clearing shell variables.

## Failure Modes & Troubleshooting

| Symptom | Root Cause | Recovery |
| --- | --- | --- |
| `SubscriptionRequiredException: The AWS Access Key Id needs a subscription for the service` | AWS account has not activated Amazon Transcribe Streaming or completed billing verification | Open Amazon Transcribe once in the AWS Console for `AWS_REGION` (`ap-southeast-2`), verify payment preferences, or open an AWS Support case (`Account and billing` -> `Account` -> `Account Activation`). While waiting, test recipe generation directly with `POST /v1/sessions/{id}/finalize-recipe` (transcript-only). |
| `MaxTokensReachedException` during recipe generation | Hindi Devanagari JSON exceeds output token cap | Ensure `RECIPE_MAX_OUTPUT_TOKENS` is at least `4096` (default in `agent-service/app/config.py`) and restart `agent-service`. |
| `Origin not allowed by CORS` (`403`) | Frontend runs on an origin not listed in `FRONTEND_URL` | Add the origin to `FRONTEND_URL` (comma-separated) in `backend/.env` and restart `backend`. |
| `Automatic recipe generation could not complete` in UI | `agent-service` is stopped or unreachable at `AGENT_SERVICE_URL` | Start uvicorn on port `8001` and confirm `Invoke-RestMethod http://127.0.0.1:8001/health` returns `status: "ok"`. |
| `No audio track detected` or FFmpeg spawn failure | Source video lacks an audio stream or `ffmpeg` is unavailable | Use a video with an audio track, or set `FFMPEG_PATH` in `backend/.env` to a valid `ffmpeg` executable. |
| Uploaded video preview blank after page reload in `Video & Proof` | No backend `GET /:sessionId/video` route exists; only in-memory object URLs are played | Keep the tab open during review or inspect extracted frame stills served via `/api/video-sessions/:sessionId/frames/:filename`. |

> [!WARNING]
> Do not commit `backend/.env`, `agent-service/.env`, or AWS access/bearer tokens.

## Development & Verification

```powershell
# Backend unit tests (Node built-in test runner)
node --test backend/tests/*.test.js

# Python agent-service unit tests (note: pytest is not installed in .venv; use unittest)
Push-Location agent-service
& ".\.venv\Scripts\python.exe" -m unittest discover -s tests -v
Pop-Location

# Frontend production build
npm run build --prefix frontend

# Frontend build preview (optional)
npm run preview --prefix frontend
```

Current test caveats:
- `backend/package.json` does not define an `npm test` script; invoke `node --test backend/tests/*.test.js` directly.
- No linter, formatter, TypeScript typecheck, or GitHub Actions CI workflow is configured in this repository (`TODO` if adding CI).
- `test_live_autonomous_observations_and_bilingual_recipe` performs a live Bedrock Qwen3-VL call and requires a valid `AWS_BEARER_TOKEN_BEDROCK`.
- `test_case_6_long_3min_session_bilingual_recipe_fits_conservative_token_budget` skips automatically when the local 3-minute regression fixture is absent.

## License & Contributing

Licensed under the [MIT License](LICENSE) (`Copyright (c) 2026 Palak Jain`). No `CONTRIBUTING.md` or `SECURITY.md` file exists in this repository.
