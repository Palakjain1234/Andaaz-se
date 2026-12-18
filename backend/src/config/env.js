import 'dotenv/config';

const DEFAULT_PORT = 4000;
const DEFAULT_FRONTEND_URL = 'http://localhost:5173,http://localhost:5174';
const DEFAULT_AWS_REGION = 'ap-south-1';

function parseAllowedOrigins(rawValue) {
  return rawValue
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

const parsedPort = Number.parseInt(process.env.PORT ?? '', 10);

export const config = {
  port: Number.isNaN(parsedPort) ? DEFAULT_PORT : parsedPort,
  frontendOrigins: parseAllowedOrigins(
    process.env.FRONTEND_URL || DEFAULT_FRONTEND_URL
  ),
  awsRegion: process.env.AWS_REGION?.trim() || DEFAULT_AWS_REGION,
};
