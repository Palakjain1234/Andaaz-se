import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createTranscribeSession } from './transcribeService.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2; // 16-bit signed PCM mono
const CHUNK_BYTES = 3200; // 100 ms of 16 kHz mono PCM

let cachedFfmpegPath = null;

/** Resolves ffmpeg from FFMPEG_PATH, PATH, or agent-service's bundled imageio-ffmpeg. */
export async function resolveFfmpegPath() {
  if (cachedFfmpegPath) return cachedFfmpegPath;

  const envPath = process.env.FFMPEG_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    cachedFfmpegPath = envPath;
    return cachedFfmpegPath;
  }

  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 });
    cachedFfmpegPath = 'ffmpeg';
    return cachedFfmpegPath;
  } catch {
    // Fall through to agent-service's bundled imageio-ffmpeg executable
  }

  const repoRoot = path.resolve(__dirname, '../../..');
  const pythonCandidates = [
    path.join(repoRoot, 'agent-service', '.venv', 'Scripts', 'python.exe'),
    path.join(repoRoot, 'agent-service', '.venv', 'bin', 'python'),
    'python',
  ];

  for (const py of pythonCandidates) {
    if (py !== 'python' && !fs.existsSync(py)) continue;
    try {
      const { stdout } = await execFileAsync(
        py,
        ['-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'],
        { timeout: 10000 }
      );
      const resolved = stdout.trim();
      if (resolved && fs.existsSync(resolved)) {
        cachedFfmpegPath = resolved;
        return cachedFfmpegPath;
      }
    } catch {
      // Try next candidate
    }
  }

  throw new Error(
    'ffmpeg executable not found. Install ffmpeg or set FFMPEG_PATH in backend/.env.'
  );
}

/**
 * Extracts a 16 kHz mono signed 16-bit little-endian PCM track from a video file.
 * Returns { hasAudio: false } when the video contains no decodable audio stream.
 */
export async function extractPcm16kMono({
  videoPath,
  outputPcmPath,
  ffmpegPath,
  spawnFn = spawn,
}) {
  const binary = ffmpegPath || (await resolveFfmpegPath());
  await fsp.mkdir(path.dirname(outputPcmPath), { recursive: true });

  const args = [
    '-y',
    '-i',
    videoPath,
    '-vn',
    '-ac',
    '1',
    '-ar',
    String(DEFAULT_SAMPLE_RATE),
    '-f',
    's16le',
    outputPcmPath,
  ];

  const { code, stderr } = await new Promise((resolve, reject) => {
    const child = spawnFn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let errText = '';
    child.stderr?.on('data', (chunk) => {
      errText += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (exitCode) => resolve({ code: exitCode, stderr: errText }));
  });

  if (code !== 0) {
    if (/does not contain any stream|Output file .* does not contain any stream/i.test(stderr)) {
      await fsp.rm(outputPcmPath, { force: true }).catch(() => {});
      return { hasAudio: false, pcmPath: null, durationSeconds: 0, sizeBytes: 0 };
    }
    throw new Error(`ffmpeg audio extraction failed: ${stderr.slice(-300).trim()}`);
  }

  const stat = await fsp.stat(outputPcmPath).catch(() => null);
  if (!stat || stat.size === 0) {
    await fsp.rm(outputPcmPath, { force: true }).catch(() => {});
    return { hasAudio: false, pcmPath: null, durationSeconds: 0, sizeBytes: 0 };
  }

  const durationSeconds = Number(
    (stat.size / (DEFAULT_SAMPLE_RATE * BYTES_PER_SAMPLE)).toFixed(3)
  );
  return {
    hasAudio: true,
    pcmPath: outputPcmPath,
    durationSeconds,
    sizeBytes: stat.size,
  };
}

/**
 * Streams a local 16 kHz mono PCM file through the existing Amazon Transcribe Streaming
 * session to obtain word-level timestamped Hindi/English transcripts without S3.
 */
export async function transcribePcmFile({
  pcmPath,
  region,
  languageCode = 'hi-IN',
  chunkDelayMs = 25,
  onSegment = null,
  transcribeSessionFactory = createTranscribeSession,
}) {
  const segments = [];
  const seenIds = new Set();
  let lastError = null;

  const session = transcribeSessionFactory({
    region,
    languageCode,
    sampleRateHertz: DEFAULT_SAMPLE_RATE,
    onTranscript(result) {
      if (result.isPartial || !result.text) return;
      const key = result.resultId || `seg-${segments.length + 1}`;
      if (seenIds.has(key)) return;
      seenIds.add(key);

      const startTime =
        typeof result.startTime === 'number' && Number.isFinite(result.startTime)
          ? result.startTime
          : null;
      const segment = {
        id: key,
        text: result.text,
        startTime,
        endTime:
          typeof result.endTime === 'number' && Number.isFinite(result.endTime)
            ? result.endTime
            : null,
        items: Array.isArray(result.items) ? result.items : [],
        timestampSeconds: startTime !== null ? Math.floor(startTime) : 0,
      };
      segments.push(segment);
      if (typeof onSegment === 'function') {
        try {
          onSegment(segment);
        } catch {
          // Non-fatal callback error
        }
      }
    },
    onError(err) {
      lastError = {
        code: err?.code || 'TRANSCRIBE_ERROR',
        message: err?.message || 'Amazon Transcribe streaming failed.',
      };
    },
  });

  const pcmBuffer = await fsp.readFile(pcmPath);
  for (let offset = 0; offset < pcmBuffer.length; offset += CHUNK_BYTES) {
    if (lastError) break;
    const end = Math.min(offset + CHUNK_BYTES, pcmBuffer.length);
    session.pushAudioChunk(pcmBuffer.subarray(offset, end));
    // Pace uploads (~4x real-time) so transcribeService's 200-chunk buffer never drops audio
    if (chunkDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, chunkDelayMs));
    }
  }
  session.close();
  await session.done;

  if (lastError) {
    return {
      status: 'failed',
      segments,
      error: lastError,
    };
  }

  return {
    status: 'completed',
    segments,
    error: null,
  };
}

/**
 * Extracts audio from an uploaded video and transcribes it via Amazon Transcribe Streaming.
 * Always cleans up the temporary PCM file and degrades cleanly if transcription fails.
 */
export async function transcribeUploadedVideo({
  videoPath,
  workDir,
  region,
  languageCode = 'hi-IN',
  onSegment = null,
  extractFn = extractPcm16kMono,
  transcribePcmFn = transcribePcmFile,
}) {
  const pcmPath = path.join(workDir, `audio_${Date.now()}.pcm`);

  try {
    const audioInfo = await extractFn({ videoPath, outputPcmPath: pcmPath });
    if (!audioInfo.hasAudio) {
      return {
        status: 'no_audio',
        duration_seconds: 0,
        segment_count: 0,
        segments: [],
        error: null,
      };
    }

    const result = await transcribePcmFn({
      pcmPath: audioInfo.pcmPath,
      region,
      languageCode,
      onSegment,
    });

    return {
      status: result.status,
      duration_seconds: audioInfo.durationSeconds,
      segment_count: result.segments.length,
      segments: result.segments,
      error: result.error,
    };
  } catch (err) {
    return {
      status: 'failed',
      duration_seconds: 0,
      segment_count: 0,
      segments: [],
      error: {
        code: 'UPLOAD_TRANSCRIBE_ERROR',
        message: err?.message || 'Could not extract or transcribe uploaded video audio.',
      },
    };
  } finally {
    await fsp.rm(pcmPath, { force: true }).catch(() => {});
  }
}
