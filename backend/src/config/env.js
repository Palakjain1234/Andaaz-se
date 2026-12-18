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
const DEFAULT_AGENT_SERVICE_URL = 'http://127.0.0.1:8001';

function parseAllowedOrigins(rawValue) {
  return rawValue
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

const parsedPort = Number.parseInt(process.env.PORT ?? '', 10);
const envAwsRegion = process.env.AWS_REGION?.trim();

export const config = {
  port: Number.isNaN(parsedPort) ? DEFAULT_PORT : parsedPort,
  frontendOrigins: parseAllowedOrigins(
    process.env.FRONTEND_URL || DEFAULT_FRONTEND_URL
  ),
  awsRegion: envAwsRegion || DEFAULT_AWS_REGION,
  awsRegionSource: envAwsRegion ? 'AWS_REGION env' : 'default',
  agentServiceUrl:
    process.env.AGENT_SERVICE_URL?.trim() || DEFAULT_AGENT_SERVICE_URL,
};
