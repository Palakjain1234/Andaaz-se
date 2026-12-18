import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { parseFrameInput } from '../src/adapters/frameInputAdapter.js';
import {
  converseWithBedrock,
  BedrockServiceError,
} from '../src/services/bedrockClient.js';
import {
  analyzeCookingFrame,
  VisualAnalysisError,
} from '../src/services/visualAnalysisService.js';

const SAMPLE_JPEG_BASE64 = Buffer.from('fake-jpeg-bytes').toString('base64');

describe('frameInputAdapter (Head)', () => {
  it('parses a dataUrl payload with flexible context keys', () => {
    const result = parseFrameInput({
      dataUrl: `data:image/jpeg;base64,${SAMPLE_JPEG_BASE64}`,
      recipeName: 'Gajar ka Halwa',
      transcriptText: 'Itna sa gajar le lo',
      detectedGesture: 'pouring',
      description: 'Grated carrots in kadhai',
      timestampSeconds: 42,
    });

    assert.equal(result.mimeType, 'image/jpeg');
    assert.ok(result.imageBytes instanceof Uint8Array);
    assert.equal(Buffer.from(result.imageBytes).toString(), 'fake-jpeg-bytes');
    assert.deepEqual(result.context, {
      recipeName: 'Gajar ka Halwa',
      spokenText: 'Itna sa gajar le lo',
      gesture: 'pouring',
      stageNote: 'Grated carrots in kadhai',
      timestampSeconds: 42,
    });
  });

  it('parses raw imageBase64 with explicit mimeType and nested context', () => {
    const result = parseFrameInput({
      imageBase64: SAMPLE_JPEG_BASE64,
      mimeType: 'image/png',
      context: { spokenText: 'Thoda ghee daalo' },
    });

    assert.equal(result.mimeType, 'image/png');
    assert.deepEqual(result.context, { spokenText: 'Thoda ghee daalo' });
  });

  it('rejects payloads missing image data', () => {
    assert.throws(
      () => parseFrameInput({ recipeName: 'Dal' }),
      (err) => err instanceof VisualAnalysisError && err.code === 'MISSING_IMAGE'
    );
  });
});

describe('visualAnalysisService (Body)', () => {
  it('analyzes pure visual frames and strips fenced JSON from Nova', async () => {
    let capturedRequest = null;
    const mockConverse = async (req) => {
      capturedRequest = req;
      return {
        modelId: 'apac.amazon.nova-lite-v1:0',
        region: 'ap-southeast-2',
        stopReason: 'end_turn',
        usage: { inputTokens: 120, outputTokens: 80 },
        text: [
          '```json',
          JSON.stringify({
            summary: 'Grated carrots sautéing in ghee.',
            ingredients: [
              {
                name: 'grated carrots',
                estimatedQuantity: 'approx. 4 cups',
                confidence: 'medium',
                notes: 'Bright orange, starting to soften',
              },
            ],
            visualState: 'Glossy orange strands, minimal surface moisture',
            donenessCue: 'Carrots shrink slightly and smell sweet before milk is added',
            detectedActions: ['stirring'],
            uncertainties: [],
          }),
          '```',
        ].join('\n'),
      };
    };

    const result = await analyzeCookingFrame(
      {
        imageBytes: new Uint8Array([1, 2, 3]),
        mimeType: 'image/jpeg',
      },
      { converseFn: mockConverse }
    );

    assert.equal(result.analysis.summary, 'Grated carrots sautéing in ghee.');
    assert.equal(result.analysis.ingredients[0].estimatedQuantity, 'approx. 4 cups');
    assert.equal(result.meta.hasContext, false);
    assert.equal(capturedRequest.messages[0].content[0].image.format, 'jpeg');
  });

  it('forwards optional speech and gesture context when present', async () => {
    let capturedPrompt = '';
    const mockConverse = async (req) => {
      capturedPrompt = req.messages[0].content[1].text;
      return {
        text: JSON.stringify({
          summary: 'Adding ghee with a spoon.',
          ingredients: [],
          visualState: 'Warm pan',
          donenessCue: null,
          detectedActions: ['pouring'],
          uncertainties: ['Exact spoon size unclear'],
        }),
      };
    };

    const result = await analyzeCookingFrame(
      {
        imageBytes: new Uint8Array([1, 2, 3]),
        mimeType: 'image/png',
        context: {
          recipeName: 'Gajar ka Halwa',
          spokenText: 'Itna sa ghee',
          gesture: 'spoon',
          timestampSeconds: 18,
        },
      },
      { converseFn: mockConverse }
    );

    assert.match(capturedPrompt, /Itna sa ghee/);
    assert.match(capturedPrompt, /Detected hand gesture: spoon/);
    assert.equal(result.meta.hasContext, true);
    assert.deepEqual(result.analysis.uncertainties, ['Exact spoon size unclear']);
  });

  it('rejects unsupported MIME types', async () => {
    await assert.rejects(
      () =>
        analyzeCookingFrame({
          imageBytes: new Uint8Array([1, 2, 3]),
          mimeType: 'image/tiff',
        }),
      (err) =>
        err instanceof VisualAnalysisError &&
        err.code === 'UNSUPPORTED_IMAGE_FORMAT'
    );
  });
});

describe('bedrockClient', () => {
  it('extracts text content and normalizes AWS errors', async () => {
    const fakeClient = {
      async send() {
        return {
          output: { message: { content: [{ text: '{"ok":true}' }] } },
          stopReason: 'end_turn',
          usage: { inputTokens: 10, outputTokens: 5 },
        };
      },
    };

    const ok = await converseWithBedrock(
      {
        modelId: 'apac.amazon.nova-lite-v1:0',
        region: 'ap-southeast-2',
        messages: [{ role: 'user', content: [{ text: 'hi' }] }],
      },
      { client: fakeClient }
    );
    assert.equal(ok.text, '{"ok":true}');

    const failingClient = {
      async send() {
        const err = new Error('denied');
        err.name = 'AccessDeniedException';
        throw err;
      },
    };

    await assert.rejects(
      () =>
        converseWithBedrock(
          {
            modelId: 'apac.amazon.nova-lite-v1:0',
            region: 'ap-southeast-2',
            messages: [{ role: 'user', content: [{ text: 'hi' }] }],
          },
          { client: failingClient }
        ),
      (err) =>
        err instanceof BedrockServiceError &&
        err.code === 'AccessDeniedException' &&
        err.statusCode === 502
    );
  });

  it('routes through Bedrock Mantle when apiKey is provided', async () => {
    let calledUrl = '';
    let sentBody = null;
    const mockFetch = async (url, init) => {
      calledUrl = url;
      sentBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            model: 'qwen.qwen3-vl-235b-a22b-instruct',
            choices: [
              { finish_reason: 'stop', message: { content: '{"summary":"ok"}' } },
            ],
            usage: { total_tokens: 12 },
          };
        },
      };
    };

    const res = await converseWithBedrock(
      {
        apiKey: 'ABSK-test',
        modelId: 'qwen.qwen3-vl-235b-a22b-instruct',
        region: 'ap-southeast-2',
        system: [{ text: 'sys' }],
        messages: [
          {
            role: 'user',
            content: [
              { image: { format: 'png', source: { bytes: new Uint8Array([1, 2]) } } },
              { text: 'analyze' },
            ],
          },
        ],
      },
      { fetchFn: mockFetch }
    );

    assert.equal(
      calledUrl,
      'https://bedrock-mantle.ap-southeast-2.api.aws/v1/chat/completions'
    );
    assert.equal(sentBody.messages[0].role, 'system');
    assert.equal(sentBody.messages[1].content[0].type, 'image_url');
    assert.equal(res.text, '{"summary":"ok"}');
  });
});

describe('POST /api/visual/analyze route', () => {
  it('returns 400 with structured error code when image is missing', async () => {
    const app = createApp();
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));

    try {
      const { port } = server.address();
      const response = await fetch(
        `http://127.0.0.1:${port}/api/visual/analyze`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ recipeName: 'Gajar ka Halwa' }),
        }
      );
      const body = await response.json();

      assert.equal(response.status, 400);
      assert.equal(body.code, 'MISSING_IMAGE');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
