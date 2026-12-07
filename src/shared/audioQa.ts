import type { PreviewQaIssue } from './previewQaTypes';
import type {
  AudioQaIssue,
  AudioQaReport,
  AudioQaWordDiff,
  ShotPlan,
  TimingSummary,
} from './types';

export interface TranscribedWordInput {
  word: string;
  start?: number;
  end?: number;
}

export function normalizeSpokenToken(token: string): string {
  return String(token || '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^a-z0-9']/g, '')
    .replace(/^'+|'+$/g, '');
}

export function tokenizeScriptWords(script: string): string[] {
  return String(script || '')
    .trim()
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => normalizeSpokenToken(w).length > 0);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

function soundSkeleton(w: string): string {
  const s = normalizeSpokenToken(w);
  if (!s) return '';
  return s[0] + s.slice(1).replace(/[aeiouyh']/g, '').replace(/(.)\1+/g, '$1');
}

export function wordSimilarity(aRaw: string, bRaw: string): number {
  const a = normalizeSpokenToken(aRaw);
  const b = normalizeSpokenToken(bRaw);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  const levSim = Math.max(0, 1 - levenshtein(a, b) / maxLen);
  const sa = soundSkeleton(a);
  const sb = soundSkeleton(b);
  const skelSim = sa && sb ? Math.max(0, 1 - levenshtein(sa, sb) / Math.max(sa.length, sb.length)) : 0;
  return Math.max(levSim, skelSim * 0.9);
}

function resolveShotIndexForTiming(
  frame: number,
  wordIdx: number,
  totalWords: number,
  shotPlan?: ShotPlan | null
): number {
  const shots = shotPlan?.shots || [];
  if (shots.length === 0) return 0;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    if (frame >= s.startFrame && frame <= s.endFrame) {
      return i;
    }
  }
  if (totalWords > 0) {
    return Math.min(shots.length - 1, Math.max(0, Math.floor((wordIdx / totalWords) * shots.length)));
  }
  return 0;
}

export interface CompareScriptWithTranscriptParams {
  script: string;
  transcribedWords: TranscribedWordInput[];
  transcriptText?: string;
  timing?: TimingSummary | null;
  shotPlan?: ShotPlan | null;
  modelUsed: string;
  cached?: boolean;
  fallbackUsed?: boolean;
  fallbackReason?: string;
  chunksProcessed?: number;
  audioByteLength?: number;
}

/**
 * Word-by-word script vs transcription alignment using dynamic programming.
 * Detects exact matches, mispronunciations (1:1 similar/wrong word), missing script words,
 * and extra spoken words without ever modifying the script or timing.
 */
export function compareScriptWithTranscript(params: CompareScriptWithTranscriptParams): AudioQaReport {
  const fps = params.shotPlan?.fps || 30;
  const expectedRaw = tokenizeScriptWords(params.script);
  const actualRaw = (params.transcribedWords || []).filter((w) => normalizeSpokenToken(w.word).length > 0);
  const expNorm = expectedRaw.map(normalizeSpokenToken);
  const actNorm = actualRaw.map((w) => normalizeSpokenToken(w.word));

  const m = expNorm.length;
  const n = actNorm.length;
  const cols = n + 1;
  const dp = new Float64Array((m + 1) * cols);
  const op = new Uint8Array((m + 1) * cols); // 1=diag(ok/sub), 2=up(missing), 3=left(extra)

  for (let i = 1; i <= m; i++) {
    dp[i * cols] = i * 1.0;
    op[i * cols] = 2;
  }
  for (let j = 1; j <= n; j++) {
    dp[j] = j * 1.0;
    op[j] = 3;
  }

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const idx = i * cols + j;
      const eq = expNorm[i - 1] === actNorm[j - 1];
      let subCost = 0;
      if (!eq) {
        const sim = wordSimilarity(expNorm[i - 1], actNorm[j - 1]);
        // Treat single-slot replacements as mispronounced/wrong word rather than delete+insert
        // when they share phonetic structure or both sit tightly in the sequence.
        subCost = sim >= 0.35 ? 1.15 : 1.75;
      }
      const diag = dp[(i - 1) * cols + (j - 1)] + subCost;
      const del = dp[(i - 1) * cols + j] + 1.0;
      const ins = dp[i * cols + (j - 1)] + 1.0;

      if (diag <= del && diag <= ins) {
        dp[idx] = diag;
        op[idx] = 1;
      } else if (del <= ins) {
        dp[idx] = del;
        op[idx] = 2;
      } else {
        dp[idx] = ins;
        op[idx] = 3;
      }
    }
  }

  const aligned: Array<{ kind: AudioQaWordDiff['kind']; ei?: number; ai?: number }> = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    const code = op[i * cols + j];
    if (code === 1 && i > 0 && j > 0) {
      aligned.push({
        kind: expNorm[i - 1] === actNorm[j - 1] ? 'ok' : 'mispronounced',
        ei: i - 1,
        ai: j - 1,
      });
      i--;
      j--;
    } else if (code === 2 || j === 0) {
      aligned.push({ kind: 'missing', ei: i - 1 });
      i--;
    } else {
      aligned.push({ kind: 'extra', ai: j - 1 });
      j--;
    }
  }
  aligned.reverse();

  const diffs: AudioQaWordDiff[] = [];
  const issues: AudioQaIssue[] = [];
  let matchedCount = 0;

  for (let stepIdx = 0; stepIdx < aligned.length; stepIdx++) {
    const step = aligned[stepIdx];
    const expWord = typeof step.ei === 'number' ? expectedRaw[step.ei] : undefined;
    const actItem = typeof step.ai === 'number' ? actualRaw[step.ai] : undefined;
    const timedRef = typeof step.ei === 'number' ? params.timing?.words?.[step.ei] : undefined;

    const startSec = Number(
      (
        (typeof actItem?.start === 'number' && Number.isFinite(actItem.start)
          ? actItem.start
          : typeof timedRef?.start === 'number'
            ? timedRef.start
            : 0)
      ).toFixed(3)
    );
    const endSec = Number(
      Math.max(
        startSec + 0.05,
        typeof actItem?.end === 'number' && Number.isFinite(actItem.end)
          ? actItem.end
          : typeof timedRef?.end === 'number'
            ? timedRef.end
            : startSec + 0.25
      ).toFixed(3)
    );
    const frame = Math.max(0, Math.round(startSec * fps));
    const shotIndex = resolveShotIndexForTiming(
      frame,
      typeof step.ei === 'number' ? step.ei : stepIdx,
      Math.max(1, expectedRaw.length),
      params.shotPlan
    );

    diffs.push({
      kind: step.kind,
      ...(expWord !== undefined ? { expectedWord: expWord } : {}),
      ...(actItem?.word !== undefined ? { actualWord: actItem.word } : {}),
      startSec,
      endSec,
      frame,
      shotIndex,
    });

    if (step.kind === 'ok') {
      matchedCount++;
    } else if (step.kind === 'missing') {
      issues.push({
        id: `aqa_miss_${issues.length + 1}`,
        kind: 'missing',
        code: 'AUDIO_MISSING_WORD',
        severity: 'error',
        expectedWord: expWord,
        startSec,
        endSec,
        frame,
        shotIndex,
        evidence: `Missing word in voiceover at Shot #${shotIndex + 1} (${startSec.toFixed(2)}s): script expects "${expWord}", not heard in audio.`,
      });
    } else if (step.kind === 'mispronounced') {
      issues.push({
        id: `aqa_misp_${issues.length + 1}`,
        kind: 'mispronounced',
        code: 'AUDIO_MISPRONOUNCED_WORD',
        severity: 'warning',
        expectedWord: expWord,
        actualWord: actItem?.word,
        startSec,
        endSec,
        frame,
        shotIndex,
        evidence: `Possible mispronunciation at Shot #${shotIndex + 1} (${startSec.toFixed(2)}s): script says "${expWord}", transcribed as "${actItem?.word}".`,
      });
    } else if (step.kind === 'extra') {
      issues.push({
        id: `aqa_extra_${issues.length + 1}`,
        kind: 'extra',
        code: 'AUDIO_EXTRA_WORD',
        severity: 'warning',
        actualWord: actItem?.word,
        startSec,
        endSec,
        frame,
        shotIndex,
        evidence: `Extra spoken word in voiceover at Shot #${shotIndex + 1} (${startSec.toFixed(2)}s): heard "${actItem?.word}" which is not in the script.`,
      });
    }
  }

  const denom = Math.max(1, expectedRaw.length);
  const wordAccuracyPct = Number(Math.max(0, Math.min(100, (matchedCount / denom) * 100)).toFixed(1));
  const normalizedWords = actualRaw.map((w, idx) => ({
    word: w.word,
    start: Number((typeof w.start === 'number' && Number.isFinite(w.start) ? w.start : idx * 0.3).toFixed(3)),
    end: Number(
      Math.max(
        (typeof w.start === 'number' && Number.isFinite(w.start) ? w.start : idx * 0.3) + 0.05,
        typeof w.end === 'number' && Number.isFinite(w.end) ? w.end : idx * 0.3 + 0.25
      ).toFixed(3)
    ),
  }));

  return {
    checkedAt: new Date().toISOString(),
    modelUsed: params.modelUsed,
    cached: Boolean(params.cached),
    fallbackUsed: Boolean(params.fallbackUsed),
    ...(params.fallbackReason ? { fallbackReason: params.fallbackReason } : {}),
    chunksProcessed: Math.max(1, params.chunksProcessed ?? 1),
    audioByteLength: params.audioByteLength ?? 0,
    transcriptText:
      params.transcriptText?.trim() || normalizedWords.map((w) => w.word).join(' '),
    transcribedWords: normalizedWords,
    expectedWordCount: expectedRaw.length,
    transcribedWordCount: normalizedWords.length,
    wordAccuracyPct,
    diffs,
    issues,
  };
}

/**
 * Converts AudioQa issues to PreviewQaIssue objects for display in Preview QA.
 */
export function audioQaIssuesToPreviewIssues(report?: AudioQaReport | null): PreviewQaIssue[] {
  if (!report?.issues?.length) return [];
  return report.issues.map((issue) => ({
    shotIndex: issue.shotIndex,
    frame: issue.frame,
    severity: issue.severity,
    code: issue.code,
    evidence: issue.evidence,
    category: 'audio',
    source: 'audio_qa',
    fixAction: {
      type: 'actor.changeExpression',
      shotIndex: issue.shotIndex,
      params: { audioQaAdvisoryOnly: true },
      reason: 'Audio QA discrepancy — re-record voiceover or flag note without mutating timing/script.',
    },
  }));
}
