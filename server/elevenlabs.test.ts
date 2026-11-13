import assert from 'node:assert/strict';
import test from 'node:test';
import { ELEVENLABS_VOICES, getElevenLabsApiKey, isElevenLabsConfigured, parseElevenLabsError } from './elevenlabs';

test('ELEVENLABS_VOICES provides valid narrator presets', () => {
  assert.ok(ELEVENLABS_VOICES.length >= 6);
  for (const v of ELEVENLABS_VOICES) {
    assert.ok(v.id.length > 8);
    assert.ok(v.name.length > 0);
  }
});

test('getElevenLabsApiKey throws clear error when ELEVENLABS_API_KEY is missing or placeholder', () => {
  const prev = process.env.ELEVENLABS_API_KEY;
  delete process.env.ELEVENLABS_API_KEY;
  try {
    assert.equal(isElevenLabsConfigured(), false);
    assert.throws(() => getElevenLabsApiKey(), /ELEVENLABS_API_KEY is not configured/);
    process.env.ELEVENLABS_API_KEY = 'MY_ELEVENLABS_API_KEY';
    assert.equal(isElevenLabsConfigured(), false);
    assert.throws(() => getElevenLabsApiKey(), /ELEVENLABS_API_KEY is not configured/);
  } finally {
    if (prev === undefined) delete process.env.ELEVENLABS_API_KEY;
    else process.env.ELEVENLABS_API_KEY = prev;
  }
});

test('parseElevenLabsError extracts nested ElevenLabs JSON error details cleanly', () => {
  const msg1 = parseElevenLabsError(401, JSON.stringify({ detail: { status: 'invalid_api_key', message: 'Invalid API key' } }));
  assert.equal(msg1, 'ElevenLabs (401): Invalid API key');

  const msg2 = parseElevenLabsError(429, JSON.stringify({ detail: 'Quota exceeded' }));
  assert.equal(msg2, 'ElevenLabs (429): Quota exceeded');
});
