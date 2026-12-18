import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Always load backend/.env regardless of the current working directory
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const DEFAULT_PORT = 4000;
const DEFAULT_FRONTEND_URL = 'http://localhost:5173,http://localhost:5174';
const DEFAULT_AWS_REGION = 'ap-southeast-2';

const REGION_NOVA_PROFILES = {
  ap: 'apac.amazon.nova-lite-v1:0',
  us: 'us.amazon.nova-lite-v1:0',
  eu: 'eu.amazon.nova-lite-v1:0',
};

function resolveDefaultNovaModelId(region) {
  const prefix = region.split('-')[0];
  return REGION_NOVA_PROFILES[prefix] || 'amazon.nova-lite-v1:0';
}

function parseAllowedOrigins(rawValue) {
  return rawValue
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

const parsedPort = Number.parseInt(process.env.PORT ?? '', 10);
const envAwsRegion = process.env.AWS_REGION?.trim();
const resolvedAwsRegion = envAwsRegion || DEFAULT_AWS_REGION;
const envBedrockRegion = process.env.BEDROCK_REGION?.trim();
const resolvedBedrockRegion = envBedrockRegion || resolvedAwsRegion;
const envBedrockApiKey =
  process.env.BEDROCK_API_KEY?.trim() ||
  process.env.AWS_BEARER_TOKEN_BEDROCK?.trim() ||
  '';
const envNovaModelId =
  process.env.VISION_MODEL_ID?.trim() || process.env.NOVA_MODEL_ID?.trim();
const DEFAULT_MANTLE_VISION_MODEL = 'qwen.qwen3-vl-235b-a22b-instruct';

export const config = {
  port: Number.isNaN(parsedPort) ? DEFAULT_PORT : parsedPort,
  frontendOrigins: parseAllowedOrigins(
    process.env.FRONTEND_URL || DEFAULT_FRONTEND_URL
  ),
  awsRegion: resolvedAwsRegion,
  awsRegionSource: envAwsRegion ? 'AWS_REGION env' : 'default',
  bedrockRegion: resolvedBedrockRegion,
  bedrockRegionSource: envBedrockRegion
    ? 'BEDROCK_REGION env'
    : envAwsRegion
      ? 'AWS_REGION env'
      : 'default',
  bedrockApiKey: envBedrockApiKey,
  bedrockTransport: envBedrockApiKey ? 'mantle' : 'runtime',
  novaModelId:
    envNovaModelId ||
    (envBedrockApiKey
      ? DEFAULT_MANTLE_VISION_MODEL
      : resolveDefaultNovaModelId(resolvedBedrockRegion)),
};
