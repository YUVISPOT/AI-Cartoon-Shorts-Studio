import assert from 'node:assert/strict';
import test from 'node:test';
import type { GenerateContentResponse } from '@google/genai';
import {
  formatGeminiAuthError,
  getAiClient,
  isAuthError,
  isRateLimitError,
  isZeroQuotaError,
  normalizeBatchShots,
  parseJsonFromGeminiResponse,
  parseRetryDelayMs,
  reconcileShotPlanResult,
  sanitizeApiKey,
  withGeminiRetry,
} from './gemini.ts';

test('getAiClient defaults to v1beta so speechConfig and speechMetadata are supported', () => {
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-dummy-key';
  try {
    const ai = getAiClient();
    const version = (ai as unknown as { apiClient: { getApiVersion: () => string } }).apiClient.getApiVersion();
    assert.equal(version, 'v1beta');
  } finally {
    if (prev === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prev;
  }
});

test('sanitizeApiKey strips quotes, Bearer prefix, and accidental GEMINI_API_KEY= prefix', () => {
  assert.equal(sanitizeApiKey('  "AIzaSyTest123"  '), 'AIzaSyTest123');
  assert.equal(sanitizeApiKey("'AIzaSyTest123'"), 'AIzaSyTest123');
  assert.equal(sanitizeApiKey('Bearer AIzaSyTest123'), 'AIzaSyTest123');
  assert.equal(sanitizeApiKey('GEMINI_API_KEY="AIzaSyTest123"'), 'AIzaSyTest123');
  assert.equal(sanitizeApiKey(''), '');
  assert.equal(sanitizeApiKey(undefined), '');
});

test('getAiClient throws clear 400 error when GEMINI_API_KEY is missing', () => {
  const prev = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    assert.throws(
      () => getAiClient(),
      (err: Error & { status?: number }) =>
        /GEMINI_API_KEY is not configured/.test(err.message) && err.status === 400
    );
  } finally {
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
  }
});

test('isAuthError, formatGeminiAuthError, and withGeminiRetry fail fast on 401 ACCESS_TOKEN_TYPE_UNSUPPORTED without retrying', async () => {
  const raw401 = Object.assign(
    new Error(
      '{"error":{"code":401,"message":"API key not valid. Please pass a valid API key.","status":"UNAUTHENTICATED","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"ACCESS_TOKEN_TYPE_UNSUPPORTED"}]}}'
    ),
    { status: 401 }
  );
  assert.equal(isAuthError(raw401), true);
  const formatted = formatGeminiAuthError(raw401);
  assert.equal(formatted.status, 401);
  assert.match(formatted.message, /ACCESS_TOKEN_TYPE_UNSUPPORTED/);
  assert.match(formatted.message, /Generative Language API/);

  let attempts = 0;
  await assert.rejects(
    () =>
      withGeminiRetry(
        'testAuthFailFast',
        async () => {
          attempts++;
          throw raw401;
        },
        { maxAttempts: 4, models: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'], pacing: false }
      ),
    (err: Error & { status?: number }) =>
      err.status === 401 && /ACCESS_TOKEN_TYPE_UNSUPPORTED/.test(err.message)
  );
  assert.equal(attempts, 1);
});

test('isRateLimitError, isZeroQuotaError, and parseRetryDelayMs detect 429/limit:0 and extract delay', () => {
  assert.equal(isRateLimitError(new Error('429 Too Many Requests: RESOURCE_EXHAUSTED')), true);
  assert.equal(isRateLimitError(Object.assign(new Error('rate'), { status: 429 })), true);
  assert.equal(isRateLimitError(new Error('Invalid JSON response')), false);

  assert.equal(
    isZeroQuotaError(new Error('429 RESOURCE_EXHAUSTED generate_content_free_tier_requests, limit: 0')),
    true
  );
  assert.equal(isZeroQuotaError(new Error('429 RESOURCE_EXHAUSTED retry in 2s')), false);

  assert.equal(parseRetryDelayMs(new Error('Please retry in 4.5s')), 4500);
  assert.equal(parseRetryDelayMs(new Error('{"retryDelay":"8s"}')), 8000);
  assert.equal(parseRetryDelayMs(new Error('Please retry in 120s')), 15000);
  assert.equal(parseRetryDelayMs(new Error('no delay hint')), null);
});

test('withGeminiRetry switches to fallback model on 429 and stops immediately on limit:0 zero-quota without fallback', async () => {
  const modelsTried: string[] = [];
  const okRes = await withGeminiRetry(
    'testFallback',
    async (_attempt, model) => {
      modelsTried.push(model);
      if (model === 'gemini-4-hydrogen') {
        throw new Error('429 RESOURCE_EXHAUSTED retry in 1s');
      }
      return 'ok-from-fallback';
    },
    {
      maxAttempts: 4,
      models: ['gemini-4-hydrogen', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
      pacing: false,
    }
  );
  assert.equal(okRes, 'ok-from-fallback');
  assert.deepEqual(modelsTried, ['gemini-4-hydrogen', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite']);

  await assert.rejects(
    () =>
      withGeminiRetry(
        'testExhausted',
        async () => {
          throw new Error('429 RESOURCE_EXHAUSTED retry in 1s');
        },
        { maxAttempts: 2, models: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'], pacing: false }
      ),
    (err: Error & { status?: number }) => err.status === 429 && /rate limit/i.test(err.message)
  );

  let zeroQuotaCalls = 0;
  await assert.rejects(
    () =>
      withGeminiRetry(
        'testZeroQuota',
        async () => {
          zeroQuotaCalls++;
          throw new Error('429 RESOURCE_EXHAUSTED generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0');
        },
        { maxAttempts: 3, models: ['gemini-3.1-flash-lite-image'], pacing: false }
      ),
    (err: Error & { status?: number; isQuotaZero?: boolean }) =>
      err.status === 429 && err.isQuotaZero === true && /paid-tier/i.test(err.message)
  );
  assert.equal(zeroQuotaCalls, 1);
});

test('parseJsonFromGeminiResponse strips markdown fences, skips thought parts, and captures finishReason', () => {
  const mockResp = {
    text: undefined,
    candidates: [
      {
        finishReason: 'STOP',
        content: {
          parts: [
            { thought: true, text: 'Let me think...' },
            { text: '```json\n{"shots":[{"index":0,"title":"Pig in Patch"}]}\n```' },
          ],
        },
      },
    ],
  } as unknown as GenerateContentResponse;

  const parsed = parseJsonFromGeminiResponse<{ shots: { index: number; title: string }[] }>(mockResp);
  assert.equal(parsed.finishReason, 'STOP');
  assert.equal(parsed.data?.shots.length, 1);
  assert.equal(parsed.data?.shots[0].title, 'Pig in Patch');
});

test('normalizeBatchShots maps relative batch indices cleanly onto global phrase window indices', () => {
  const batchWindows = [
    { index: 8, text: 'Soldiers arrived.', startFrame: 536, endFrame: 569 },
    { index: 9, text: 'Then warships.', startFrame: 580, endFrame: 609 },
  ];
  const relNormalized = normalizeBatchShots(batchWindows, [
    { index: 0, title: 'Soldiers march ashore' },
    { index: 1, title: 'Warships on the horizon' },
  ]);
  assert.deepEqual(
    relNormalized.map((s) => s.index),
    [8, 9]
  );

  const globalNormalized = normalizeBatchShots(batchWindows, [
    { index: 8, title: 'Soldiers march ashore' },
    { index: 9, title: 'Warships on the horizon' },
  ]);
  assert.deepEqual(
    globalNormalized.map((s) => s.index),
    [8, 9]
  );
});

test('reconcileShotPlanResult builds custom script characters with appearance overrides and aligns shots by index', () => {
  const plan = reconcileShotPlanResult({
    raw: {
      characters: [
        {
          id: 'detective_ray',
          name: 'Detective Ray',
          role: 'Sleuth',
          presetId: 'detective',
          appearance: { topColor: '#3b4a5e', hat: 'cap', hairColor: '#1d1d1f' },
        },
        {
          id: 'queen_lyra',
          name: 'Queen Lyra',
          role: 'Ruler',
          presetId: 'queen_royal',
          appearance: { hat: 'crown', dressColor: '#9b1c52' },
        },
      ],
      shots: [
        // Deliberately out of order to verify index alignment
        {
          index: 1,
          title: 'Royal confrontation',
          sceneDescription: 'Queen Lyra confronts Ray',
          lighting: 'night',
          fxHints: ['burst'],
          actors: [{ characterId: 'Queen Lyra', view: 'front', x: 0, z: 16, mode: 'stand', expression: 'stern' }],
        },
        {
          index: 0,
          title: 'Clue at dusk',
          sceneDescription: 'Detective Ray inspects the cobblestones',
          lighting: 'golden',
          actors: [{ characterId: 'detective_ray', view: 'side', x: -1, z: 15, mode: 'walk', expression: 'worried' }],
        },
      ],
    },
    existingCharacters: [
      {
        id: 'hero',
        name: 'Lead Character',
        role: 'Protagonist',
        outfitKey: 'gentleman',
        outfit: { jacket: '#31445c', pants: '#22262e', hat: 'tophat', hair: '#2a1d17' },
        seed: 7,
      },
    ],
    preserveExistingCharacters: false,
    phraseWindows: [
      { index: 0, text: 'Detective Ray searched the empty plaza.', startFrame: 0, endFrame: 45 },
      { index: 1, text: 'Queen Lyra demanded answers immediately.', startFrame: 45, endFrame: 90 },
    ],
    chosenBiome: 'town_square',
    musicMood: 'mystery_box',
  });

  assert.equal(plan.characters.length, 2);
  assert.equal(plan.characters[0].name, 'Detective Ray');
  assert.equal(plan.characters[0].outfit.hat, 'cap');
  assert.equal(plan.characters[0].outfit.jacket, '#3b4a5e');
  assert.equal(plan.characters[1].outfit.hat, 'crown');
  assert.equal(plan.characters[1].outfit.dress, '#9b1c52');

  assert.equal(plan.shots[0].title, 'Clue at dusk');
  assert.equal(plan.shots[0].narration, 'Detective Ray searched the empty plaza.');
  assert.equal(plan.shots[0].actors[0].characterId, 'detective_ray');

  assert.equal(plan.shots[1].title, 'Royal confrontation');
  assert.equal(plan.shots[1].actors[0].characterId, 'queen_lyra');
  assert.equal(plan.shots[1].lighting, 'night');
});

test('reconcileShotPlanResult preserves locked existing user characters when preserveExistingCharacters is true', () => {
  const locked = [
    {
      id: 'mira',
      name: 'Mira',
      role: 'Botanist',
      outfitKey: 'modern_woman',
      outfit: { dress: '#2d8a68', hat: 'long_hair' as const, hair: '#4a2b18' },
      seed: 12,
    },
  ];
  const plan = reconcileShotPlanResult({
    raw: {
      characters: [{ id: 'mira', name: 'Mira', role: 'Botanist', presetId: 'bonnet_lady' }],
      shots: [{ index: 0, title: 'Examining flora', actors: [{ characterId: 'mira', view: 'front', x: 0, z: 4, mode: 'stand', expression: 'soft' }] }],
    },
    existingCharacters: locked,
    preserveExistingCharacters: true,
    phraseWindows: [{ index: 0, text: 'Mira smiled at the glowing sprout.', startFrame: 0, endFrame: 60 }],
    chosenBiome: 'lab_workshop',
    musicMood: 'workshop_tick',
  });

  assert.equal(plan.characters[0].outfit.dress, '#2d8a68');
  assert.equal(plan.characters[0].outfit.hat, 'long_hair');
});

