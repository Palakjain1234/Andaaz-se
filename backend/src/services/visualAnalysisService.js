import { converseWithBedrock } from './bedrockClient.js';

const MIME_TO_BEDROCK_FORMAT = {
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const VALID_CONFIDENCE = new Set(['high', 'medium', 'low']);

const SYSTEM_PROMPT = [
  {
    text: [
      'You are a culinary visual analyst for Andaaz Se, helping convert home cooking into beginner-friendly recipes.',
      'STRICT GROUNDING RULE: Only report ingredients, quantities, utensils, and actions that are ACTUALLY VISIBLE in the image.',
      'If optional spoken/gesture context mentions something you cannot clearly verify in the pixels (e.g. obscured bowl, blank/blurry frame, look-alike white powder), do NOT invent visual details—add it to "uncertainties" and write a short Hindi/English question in "suggestedQuestion".',
      'Respond ONLY with valid JSON matching this exact schema:',
      '{',
      '  "summary": "1-sentence plain summary of what is visibly happening in the frame",',
      '  "ingredients": [{ "name": "string", "estimatedQuantity": "string or null", "confidence": "high|medium|low", "notes": "string" }],',
      '  "visualState": "concise description of visible colour, texture, moisture, and pan state",',
      '  "donenessCue": "beginner-friendly cue describing what the dish should look like at this stage, or null",',
      '  "detectedActions": ["string"],',
      '  "uncertainties": ["string"],',
      '  "suggestedQuestion": "short clarifying question for the cook if uncertain, or null"',
      '}',
    ].join('\n'),
  },
];

export class VisualAnalysisError extends Error {
  /** Represents a validation or parsing error during visual frame analysis. */
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = 'VisualAnalysisError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function buildContextPrompt(context = {}) {
  const lines = ['Analyze this cooking stage frame.'];
  if (context.recipeName) lines.push(`Recipe: ${context.recipeName}`);
  if (Number.isFinite(context.timestampSeconds)) {
    lines.push(`Session time: ${context.timestampSeconds}s`);
  }
  if (context.spokenText) {
    lines.push(`Cook said around this moment: "${context.spokenText}"`);
  }
  if (context.gesture) {
    lines.push(`Detected hand gesture: ${context.gesture}`);
  }
  if (context.stageNote) {
    lines.push(`Operator note: ${context.stageNote}`);
  }
  return lines.join('\n');
}

function parseJsonResponse(rawText) {
  if (!rawText) {
    throw new VisualAnalysisError(
      'EMPTY_MODEL_RESPONSE',
      'Amazon Nova returned an empty response.',
      502
    );
  }

  // Strip optional markdown code fences returned by foundation models
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        // Fall through to structured error below
      }
    }
    throw new VisualAnalysisError(
      'INVALID_MODEL_JSON',
      'Amazon Nova returned a non-JSON visual analysis response.',
      502
    );
  }
}

function normalizeAnalysis(parsed) {
  const ingredients = Array.isArray(parsed?.ingredients)
    ? parsed.ingredients
        .filter((item) => item && typeof item.name === 'string' && item.name.trim())
        .map((item) => ({
          name: item.name.trim(),
          estimatedQuantity:
            typeof item.estimatedQuantity === 'string' &&
            item.estimatedQuantity.trim()
              ? item.estimatedQuantity.trim()
              : null,
          confidence: VALID_CONFIDENCE.has(item.confidence)
            ? item.confidence
            : 'low',
          notes: typeof item.notes === 'string' ? item.notes.trim() : '',
        }))
    : [];

  return {
    summary:
      typeof parsed?.summary === 'string' ? parsed.summary.trim() : '',
    ingredients,
    visualState:
      typeof parsed?.visualState === 'string' ? parsed.visualState.trim() : '',
    donenessCue:
      typeof parsed?.donenessCue === 'string' && parsed.donenessCue.trim()
        ? parsed.donenessCue.trim()
        : null,
    detectedActions: Array.isArray(parsed?.detectedActions)
      ? parsed.detectedActions.filter((a) => typeof a === 'string' && a.trim())
      : [],
    uncertainties: Array.isArray(parsed?.uncertainties)
      ? parsed.uncertainties.filter((u) => typeof u === 'string' && u.trim())
      : [],
    suggestedQuestion:
      typeof parsed?.suggestedQuestion === 'string' &&
      parsed.suggestedQuestion.trim()
        ? parsed.suggestedQuestion.trim()
        : null,
  };
}

/**
 * Core visual analysis service ("Body").
 * Decoupled from HTTP/transport formats; accepts normalized image bytes + optional context.
 */
export async function analyzeCookingFrame(
  { imageBytes, mimeType, context = {} },
  { converseFn = converseWithBedrock, modelId, region } = {}
) {
  if (!(imageBytes instanceof Uint8Array) || imageBytes.byteLength === 0) {
    throw new VisualAnalysisError(
      'INVALID_IMAGE_BYTES',
      'Image bytes must be a non-empty binary buffer.'
    );
  }

  if (imageBytes.byteLength > MAX_IMAGE_BYTES) {
    throw new VisualAnalysisError(
      'IMAGE_TOO_LARGE',
      `Image exceeds ${MAX_IMAGE_BYTES} byte limit.`
    );
  }

  const normalizedMime = typeof mimeType === 'string' ? mimeType.toLowerCase().trim() : '';
  const format = MIME_TO_BEDROCK_FORMAT[normalizedMime];
  if (!format) {
    throw new VisualAnalysisError(
      'UNSUPPORTED_IMAGE_FORMAT',
      `Unsupported image MIME type: ${mimeType || 'unknown'}.`
    );
  }

  const messages = [
    {
      role: 'user',
      content: [
        {
          image: {
            format,
            source: { bytes: imageBytes },
          },
        },
        {
          text: buildContextPrompt(context),
        },
      ],
    },
  ];

  const modelResponse = await converseFn({
    modelId,
    region,
    system: SYSTEM_PROMPT,
    messages,
    inferenceConfig: {
      maxTokens: 700,
      temperature: 0.2,
    },
  });

  const parsed = parseJsonResponse(modelResponse.text);
  const analysis = normalizeAnalysis(parsed);

  return {
    analysis,
    meta: {
      modelId: modelResponse.modelId ?? null,
      region: modelResponse.region ?? null,
      stopReason: modelResponse.stopReason ?? null,
      usage: modelResponse.usage ?? null,
      hasContext: Boolean(
        context.spokenText || context.gesture || context.stageNote || context.recipeName
      ),
    },
  };
}
