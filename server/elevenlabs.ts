export interface ElevenLabsVoiceOption {
  id: string;
  name: string;
  description: string;
}

export const ELEVENLABS_VOICES: ElevenLabsVoiceOption[] = [
  { id: 'JBFqnCBsd6RMkjVDRZzb', name: 'George', description: 'Warm, resonant British storyteller' },
  { id: 'onwK4e9ZLuTAKqWW03F9', name: 'Daniel', description: 'Crisp, authoritative documentary narrator' },
  { id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel', description: 'Calm, expressive narrative voice' },
  { id: 'pNInz6obpgDQGcFmaJgB', name: 'Adam', description: 'Deep, dramatic cinematic narrator' },
  { id: 'EXAVITQu4vr4xnSDxMaL', name: 'Sarah', description: 'Warm, upbeat storytelling voice' },
  { id: 'ErXwobaYiN019PkySvjV', name: 'Antoni', description: 'Clear, balanced conversational narrator' },
  { id: 'TxGEqnHWrfWFTfGW9XjX', name: 'Josh', description: 'Energetic, engaging Shorts narrator' },
  { id: 'AZnzlk1XvdvUeBnXmlld', name: 'Domi', description: 'Bold, punchy hook delivery' },
];

export function isElevenLabsConfigured(): boolean {
  const key = process.env.ELEVENLABS_API_KEY?.trim();
  return Boolean(key && key !== 'MY_ELEVENLABS_API_KEY');
}

export function getElevenLabsApiKey(): string {
  const key = process.env.ELEVENLABS_API_KEY?.trim();
  if (!key || key === 'MY_ELEVENLABS_API_KEY') {
    throw new Error(
      'ELEVENLABS_API_KEY is not configured. Add ELEVENLABS_API_KEY in the Settings > Secrets panel (or .env) to generate ElevenLabs narrator voices.'
    );
  }
  return key;
}

export function parseElevenLabsError(status: number, bodyText: string): string {
  try {
    const parsed = JSON.parse(bodyText) as {
      detail?: { message?: string; status?: string } | string;
      message?: string;
    };
    if (typeof parsed.detail === 'string') return `ElevenLabs (${status}): ${parsed.detail}`;
    if (parsed.detail?.message) return `ElevenLabs (${status}): ${parsed.detail.message}`;
    if (parsed.message) return `ElevenLabs (${status}): ${parsed.message}`;
  } catch {
    // non-JSON body
  }
  return `ElevenLabs request failed (${status})${bodyText ? `: ${bodyText.slice(0, 220)}` : ''}`;
}

export async function listElevenLabsVoices(): Promise<{
  configured: boolean;
  voices: ElevenLabsVoiceOption[];
}> {
  const configured = isElevenLabsConfigured();
  if (!configured) {
    return { configured: false, voices: ELEVENLABS_VOICES };
  }
  try {
    const apiKey = getElevenLabsApiKey();
    const res = await fetch('https://api.elevenlabs.io/v1/voices', {
      headers: {
        'xi-api-key': apiKey,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      return { configured: true, voices: ELEVENLABS_VOICES };
    }
    const data = (await res.json()) as {
      voices?: { voice_id: string; name: string; labels?: Record<string, string>; category?: string }[];
    };
    if (!data.voices?.length) {
      return { configured: true, voices: ELEVENLABS_VOICES };
    }
    const merged: ElevenLabsVoiceOption[] = data.voices.slice(0, 30).map((v) => {
      const descParts = [v.labels?.accent, v.labels?.description, v.labels?.use_case, v.category].filter(Boolean);
      return {
        id: v.voice_id,
        name: v.name,
        description: descParts.join(' · ') || 'ElevenLabs voice',
      };
    });
    return { configured: true, voices: merged };
  } catch {
    return { configured: true, voices: ELEVENLABS_VOICES };
  }
}

export async function generateElevenLabsNarration(params: {
  script: string;
  voiceId?: string;
  modelId?: string;
  stability?: number;
  similarityBoost?: number;
  style?: number;
}): Promise<{ buffer: Buffer; ext: string; voiceName: string }> {
  const apiKey = getElevenLabsApiKey();
  const text = params.script.trim();
  if (!text) {
    throw new Error('Script is empty. Enter a script before generating ElevenLabs narration.');
  }

  const voiceId = params.voiceId?.trim() || ELEVENLABS_VOICES[0].id;
  const modelId = params.modelId?.trim() || 'eleven_multilingual_v2';
  const matched = ELEVENLABS_VOICES.find((v) => v.id === voiceId);

  const res = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
    {
      method: 'POST',
      headers: {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({
        text,
        model_id: modelId,
        voice_settings: {
          stability: params.stability ?? 0.45,
          similarity_boost: params.similarityBoost ?? 0.78,
          style: params.style ?? 0.2,
          use_speaker_boost: true,
        },
      }),
    }
  );

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(parseElevenLabsError(res.status, errBody));
  }

  const arrayBuf = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  if (buffer.length < 256) {
    throw new Error('ElevenLabs returned an empty audio buffer.');
  }

  return {
    buffer,
    ext: '.mp3',
    voiceName: matched?.name || voiceId,
  };
}
