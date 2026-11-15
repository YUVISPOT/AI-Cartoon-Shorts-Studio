/**
 * Character dialogue → lip-sync.
 *
 * CORE RULE: narration is NOT character dialogue.
 *  - A character's mouth may only move while a DialogueSegment whose `speakerId` is EXACTLY that
 *    character's id is active.
 *  - Nothing here reads the narration/voiceover track, the script, shot narration text, or which
 *    characters are visible. The speaker is never guessed.
 *  - With no dialogue (narration-only), every function returns the resting mouth.
 */
import { SILENT_LIP, activeWordAt, mouthForWord, spreadWords, type LipSyncState, type TimedWord } from './timing';
import type { CharacterDef, DialogueSegment } from './types';

const MIN_SEGMENT_SEC = 0.1;

const isValidWindow = (d: DialogueSegment): boolean =>
  Number.isFinite(d.startSec) && Number.isFinite(d.endSec) && d.endSec - d.startSec >= MIN_SEGMENT_SEC;

/** Word timings for one dialogue line: its own explicit words, else its text spread over its own window. */
export function getDialogueWords(seg: DialogueSegment): TimedWord[] {
  if (seg.words && seg.words.length > 0) return seg.words;
  return spreadWords(seg.text, seg.startSec, seg.endSec);
}

/** The dialogue segment `speakerId` is speaking at time `t` (seconds), or null. Exact id match only. */
export function getActiveDialogue(
  dialogue: DialogueSegment[] | undefined | null,
  speakerId: string | undefined | null,
  t: number
): DialogueSegment | null {
  if (!dialogue || dialogue.length === 0 || !speakerId) return null;
  for (const d of dialogue) {
    if (d.speakerId !== speakerId) continue;
    if (!d.text || !d.text.trim()) continue;
    if (!isValidWindow(d)) continue;
    if (t >= d.startSec && t <= d.endSec) return d;
  }
  return null;
}

/**
 * Mouth state for ONE character at `frame`. Speaking only while that character's own dialogue line is
 * active AND a word of that line is being said; between words and everywhere else it is the resting mouth.
 */
export function getDialogueLipSync(
  dialogue: DialogueSegment[] | undefined | null,
  speakerId: string | undefined | null,
  frame: number,
  fps = 30
): LipSyncState {
  const t = Math.max(0, frame) / (fps || 30);
  const seg = getActiveDialogue(dialogue, speakerId, t);
  if (!seg) return SILENT_LIP;
  const word = activeWordAt(getDialogueWords(seg), t);
  return word ? mouthForWord(word, t) : SILENT_LIP;
}

const SPEECH_LEAD_SEC = 0.12;
const SPEECH_TAIL_SEC = 0.3;
const smoothstep = (x: number): number => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

/**
 * Body-language envelope for the character who OWNS a dialogue line (never the mouth - the mouth is
 * `getDialogueLipSync`). `blend` eases 0→1 shortly before the line and back to 0 shortly after, so the
 * head settles in and out of speaking instead of snapping. `onset` is a short 0→1→0 pulse at each word start
 * (a soft nod). Both are 0 for any character without a dialogue line.
 */
export function getSpeechPulse(
  dialogue: DialogueSegment[] | undefined | null,
  speakerId: string | undefined | null,
  frame: number,
  fps = 30
): { blend: number; onset: number } {
  if (!dialogue || dialogue.length === 0 || !speakerId) return { blend: 0, onset: 0 };
  const t = Math.max(0, frame) / (fps || 30);
  let blend = 0;
  for (const d of dialogue) {
    if (d.speakerId !== speakerId || !d.text?.trim() || !isValidWindow(d)) continue;
    const rise = smoothstep((t - (d.startSec - SPEECH_LEAD_SEC)) / SPEECH_LEAD_SEC);
    const fall = 1 - smoothstep((t - d.endSec) / SPEECH_TAIL_SEC);
    blend = Math.max(blend, Math.min(rise, fall));
  }
  let onset = 0;
  const seg = getActiveDialogue(dialogue, speakerId, t);
  if (seg) {
    const w = activeWordAt(getDialogueWords(seg), t);
    if (w) onset = (1 - Math.min(1, (t - w.start) / 0.16)) * blend;
  }
  return { blend, onset };
}

/** True when `speakerId` has an active dialogue line at `frame` (used to hold the speaker's pose/focus). */
export function isSpeakingDialogue(
  dialogue: DialogueSegment[] | undefined | null,
  speakerId: string | undefined | null,
  frame: number,
  fps = 30
): boolean {
  return getActiveDialogue(dialogue, speakerId, Math.max(0, frame) / (fps || 30)) !== null;
}

/**
 * Validates dialogue coming from storage / the API / the UI.
 * Segments whose `speakerId` is not EXACTLY an existing character id are dropped — they are never
 * re-assigned by name, order or visibility (that would be guessing the speaker).
 */
export function sanitizeDialogue(raw: unknown, characters: CharacterDef[]): DialogueSegment[] {
  if (!Array.isArray(raw)) return [];
  const ids = new Set(characters.map((c) => c.id));
  const out: DialogueSegment[] = [];
  raw.forEach((item, i) => {
    if (!item || typeof item !== 'object') return;
    const d = item as Partial<DialogueSegment>;
    if (typeof d.speakerId !== 'string' || !ids.has(d.speakerId)) return;
    if (typeof d.text !== 'string' || !d.text.trim()) return;
    if (typeof d.startSec !== 'number' || typeof d.endSec !== 'number') return;
    const seg: DialogueSegment = {
      id: typeof d.id === 'string' && d.id ? d.id : `dlg_${i}`,
      speakerId: d.speakerId,
      text: d.text.trim(),
      startSec: Math.max(0, d.startSec),
      endSec: d.endSec,
    };
    if (!isValidWindow(seg)) return;
    if (Array.isArray(d.words)) {
      const words = d.words
        .filter(
          (w) =>
            w &&
            typeof w.word === 'string' &&
            Number.isFinite(w.start) &&
            Number.isFinite(w.end) &&
            w.end > w.start &&
            w.start >= seg.startSec - 1e-6 &&
            w.end <= seg.endSec + 1e-6
        )
        .map((w) => ({ word: w.word, start: w.start, end: w.end }));
      if (words.length > 0) seg.words = words;
    }
    out.push(seg);
  });
  return out.sort((a, b) => a.startSec - b.startSec);
}
