import {
  BedrockRuntimeClient,
  ConverseCommand,
} from '@aws-sdk/client-bedrock-runtime';
import { config } from '../config/env.js';

const clientCache = new Map();

const ERROR_MESSAGES = {
  CredentialsProviderError:
    'AWS credentials could not be resolved for Bedrock. Verify your local AWS CLI or environment configuration.',
  AccessDeniedException:
    'AWS denied Bedrock access. Check IAM permissions (bedrock:InvokeModel) and model access in the target region.',
  ResourceNotFoundException:
    'Requested Bedrock model was not found in the configured region. Check NOVA_MODEL_ID and BEDROCK_REGION.',
  ThrottlingException:
    'Amazon Bedrock rate limit reached. Retry shortly.',
  ValidationException:
    'Amazon Bedrock rejected the request parameters or model identifier.',
};

export class BedrockServiceError extends Error {
  /** Represents a normalized Bedrock invocation error with an HTTP status hint. */
  constructor(code, message, statusCode = 502) {
    super(message);
    this.name = 'BedrockServiceError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function getBedrockClient(region) {
  if (!clientCache.has(region)) {
    clientCache.set(region, new BedrockRuntimeClient({ region }));
  }
  return clientCache.get(region);
}

function formatBedrockError(err) {
  const code = err?.name || 'BedrockError';
  const statusCode =
    code === 'ValidationException'
      ? 400
      : code === 'ThrottlingException'
        ? 429
        : 502;
  const baseMessage = ERROR_MESSAGES[code];
  const detail = err?.message?.trim();
  const message = baseMessage
    ? detail
      ? `${baseMessage} (${detail})`
      : baseMessage
    : detail || 'Amazon Bedrock invocation failed.';
  return new BedrockServiceError(code, message, statusCode);
}

function extractTextContent(response) {
  const blocks = response?.output?.message?.content;
  if (!Array.isArray(blocks)) return '';
  return blocks
    .map((block) => block.text)
    .filter((text) => typeof text === 'string' && text.length > 0)
    .join('\n')
    .trim();
}

function toMantleMessages(system, messages) {
  const mapped = [];
  if (Array.isArray(system) && system.length > 0) {
    const sysText = system
      .map((item) => item?.text)
      .filter(Boolean)
      .join('\n');
    if (sysText) {
      mapped.push({ role: 'system', content: sysText });
    }
  }

  for (const msg of messages) {
    const parts = (msg.content || []).map((block) => {
      if (block.image?.source?.bytes) {
        const format = block.image.format || 'jpeg';
        const base64 = Buffer.from(block.image.source.bytes).toString('base64');
        return {
          type: 'image_url',
          image_url: { url: `data:image/${format};base64,${base64}` },
        };
      }
      return { type: 'text', text: block.text || '' };
    });
    mapped.push({ role: msg.role, content: parts });
  }
  return mapped;
}

async function converseViaMantle({
  apiKey,
  modelId,
  region,
  system,
  messages,
  inferenceConfig,
  fetchFn = fetch,
}) {
  const endpoint = `https://bedrock-mantle.${region}.api.aws/v1/chat/completions`;
  const response = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: modelId,
      messages: toMantleMessages(system, messages),
      ...(inferenceConfig?.maxTokens ? { max_tokens: inferenceConfig.maxTokens } : {}),
      ...(inferenceConfig?.temperature !== undefined
        ? { temperature: inferenceConfig.temperature }
        : {}),
    }),
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const errMsg =
      data?.error?.message || `Bedrock Mantle returned HTTP ${response.status}.`;
    const errCode = data?.error?.code || 'MantleRequestError';
    const statusCode = response.status === 429 ? 429 : response.status >= 400 && response.status < 500 ? 400 : 502;
    throw new BedrockServiceError(errCode, errMsg, statusCode);
  }

  const choice = data?.choices?.[0];
  return {
    text: (choice?.message?.content || '').trim(),
    stopReason: choice?.finish_reason ?? null,
    usage: data?.usage ?? null,
    modelId: data?.model || modelId,
    region,
  };
}

/** Sends a Converse request via Bedrock Mantle (when API key is set) or Bedrock Runtime IAM. */
export async function converseWithBedrock(
  {
    modelId = config.novaModelId,
    region = config.bedrockRegion,
    apiKey = config.bedrockApiKey,
    system,
    messages,
    inferenceConfig,
  },
  { client, fetchFn } = {}
) {
  if (!client && apiKey) {
    return converseViaMantle({
      apiKey,
      modelId,
      region,
      system,
      messages,
      inferenceConfig,
      fetchFn,
    });
  }

  const runtimeClient = client || getBedrockClient(region);
  const commandInput = {
    modelId,
    messages,
    ...(system ? { system } : {}),
    ...(inferenceConfig ? { inferenceConfig } : {}),
  };

  try {
    const response = await runtimeClient.send(new ConverseCommand(commandInput));
    return {
      text: extractTextContent(response),
      stopReason: response?.stopReason ?? null,
      usage: response?.usage ?? null,
      modelId,
      region,
    };
  } catch (err) {
    if (err instanceof BedrockServiceError) throw err;
    throw formatBedrockError(err);
  }
}
