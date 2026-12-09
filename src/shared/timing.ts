import type { PhraseTiming, TimingSummary, WordTiming } from './types';

export const TIMING_SR = 16000;

const NUM_SYL: Record<string, number> = {
  nineteen: 2,
  sixty: 2,
  twenty: 2,
  fifty: 2,
  fifteen: 2,
  seventy: 3,
  eleven: 3,
  seven: 2,
};

/** Exact port of timing.py syl(word) */
export function syl(word: string): number {
  const rawLower = String(word || '').toLowerCase();
  const w = rawLower.replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w in NUM_SYL) return NUM_SYL[w];
  const parts = rawLower.split('-');
  if (parts.length > 1) {
    return parts.reduce((sum, p) => sum + syl(p), 0);
  }
  const v = w.match(/[aeiouy]+/g);
  let n = v ? v.length : 0;
  if (w.endsWith('e') && !/(le|ee|ye)$/.test(w) && n > 1) {
    n -= 1;
  }
  if (w.endsWith('es') && n > 1 && !/(ss|sh|ch|x|z|ce|ge|se)es$/.test(w)) {
    n -= 1;
  }
  if (w.endsWith('ed') && n > 1 && !/[td]ed$/.test(w)) {
    n -= 1;
  }
  return Math.max(1, n);
}

export interface ParsedPhrase {
  text: string;
  words: string[];
  syl: number[];
  sentenceEnd: boolean;
  comma: boolean;
}

/** Exact port of timing.py phrases_of(text) */
export function phrasesOf(text: string): ParsedPhrase[] {
  const cleaned = String(text || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return [];
  const matches = cleaned.match(/[^.,!?;:—]+[.,!?;:—]*/g) || [];
  const out: ParsedPhrase[] = [];
  for (const raw of matches) {
    const s = raw.trim();
    if (!/[A-Za-z0-9]/.test(s)) continue;
    const last = s[s.length - 1];
    const end = '.,!?;:—'.includes(last) ? last : '';
    const words = s.split(/\s+/);
    out.push({
      text: s,
      words,
      syl: words.map(syl),
      sentenceEnd: '.!?'.includes(end),
      comma: ',;:—'.includes(end),
    });
  }
  return out;
}

function percentile(arr: number[], q: number): number {
  if (arr.length === 0) return -90;
  const sorted = [...arr].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * (q / 100);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Exact port of timing.py segments(x, hop=0.01, min_sil=0.18, rel_db=-30.0) */
export function detectSpeechSegments(
  pcm16kMono: Float32Array,
  hop = 0.01,
  minSil = 0.18,
  relDb = -30.0
): { segments: [number, number][]; thresholdDb: number } {
  const n = Math.round(hop * TIMING_SR);
  const numFrames = Math.floor(pcm16kMono.length / n);
  if (numFrames === 0) {
    return { segments: [[0, Math.max(0.5, pcm16kMono.length / TIMING_SR)]], thresholdDb: -40 };
  }
  const db: number[] = new Array(numFrames);
  for (let i = 0; i < numFrames; i++) {
    let sumSq = 0;
    const off = i * n;
    for (let j = 0; j < n; j++) {
      const s = pcm16kMono[off + j];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / n);
    db[i] = 20 * Math.log10(rms + 1e-9);
  }
  const thr = Math.max(percentile(db, 95) + relDb, percentile(db, 5) + 8);
  const sp = db.map((v) => v > thr);

  const segs: [number, number][] = [];
  let i = 0;
  while (i < numFrames) {
    if (sp[i]) {
      let j = i;
      while (true) {
        while (j < numFrames && sp[j]) j++;
        let k = j;
        while (k < numFrames && !sp[k]) k++;
        if (k < numFrames && (k - j) * hop < minSil) {
          j = k;
          continue;
        }
        break;
      }
      if ((j - i) * hop >= 0.08) {
        segs.push([i * hop, j * hop]);
      }
      i = j;
    } else {
      i++;
    }
  }

  if (segs.length === 0) {
    const dur = pcm16kMono.length / TIMING_SR;
    return { segments: [[0, Math.max(0.2, dur)]], thresholdDb: thr };
  }
  return { segments: segs, thresholdDb: thr };
}

export type AlignmentGroup = [number, number, number, number];

/** Exact port of timing.py align(P, S) */
export function alignPhrasesToSegments(
  P: ParsedPhrase[],
  S: [number, number][]
): { groups: AlignmentGroup[]; rate: number; cost: number } {
  const nP = P.length;
  const nS = S.length;
  if (nP === 0 || nS === 0) {
    return { groups: [], rate: 0, cost: 0 };
  }

  const totSyl = P.reduce((sum, p) => sum + p.syl.reduce((a, b) => a + b, 0), 0);
  const totSp = S.reduce((sum, [a, b]) => sum + (b - a), 0);
  const rate = totSyl / Math.max(totSp, 0.05);

  const INF = Number.POSITIVE_INFINITY;
  const best: number[][] = Array.from({ length: nP + 1 }, () => Array(nS + 1).fill(INF));
  const back: ([number, number] | null)[][] = Array.from({ length: nP + 1 }, () =>
    Array(nS + 1).fill(null)
  );
  best[0][0] = 0;

  const MAXK = Math.max(6, Math.ceil(Math.max(nP, nS) / Math.max(1, Math.min(nP, nS))) + 2);
  for (let i = 0; i <= nP; i++) {
    for (let j = 0; j <= nS; j++) {
      if (!Number.isFinite(best[i][j])) continue;
      for (let k = 1; k <= MAXK; k++) {
        for (let l = 1; l <= MAXK; l++) {
          if ((k > 1 && l > 1) || i + k > nP || j + l > nS) continue;
          const grp = P.slice(i, i + k);
          let sy = 0;
          for (const p of grp) {
            for (const sVal of p.syl) sy += sVal;
          }
          let sp = 0;
          for (let t = 0; t < l; t++) {
            sp += S[j + t][1] - S[j + t][0];
          }
          const sylRate = Math.max(sy, 0.5) / Math.max(sp, 0.05);
          let c = 3.0 * Math.log(sylRate / Math.max(rate, 0.1)) ** 2;
          for (let pi = 0; pi < grp.length - 1; pi++) {
            c += grp[pi].sentenceEnd ? 4.0 : 0.6;
          }
          for (let t = 0; t < l - 1; t++) {
            const gap = S[j + t + 1][0] - S[j + t][1];
            c += 0.8 + 6.0 * gap;
          }
          if (best[i][j] + c < best[i + k][j + l]) {
            best[i + k][j + l] = best[i][j] + c;
            back[i + k][j + l] = [i, j];
          }
        }
      }
    }
  }

  if (!Number.isFinite(best[nP][nS])) {
    // Fallback linear grouping if extreme mismatch
    return {
      groups: [[0, nP, 0, nS]],
      rate,
      cost: 999,
    };
  }

  const groups: AlignmentGroup[] = [];
  let i = nP;
  let j = nS;
  while (i !== 0 || j !== 0) {
    const prev = back[i][j]!;
    groups.push([prev[0], i, prev[1], j]);
    i = prev[0];
    j = prev[1];
  }
  groups.reverse();
  return { groups, rate, cost: best[nP][nS] };
}

export function buildTimings(
  durationSec: number,
  segments: [number, number][],
  thresholdDb: number,
  scriptText: string,
  fps = 30
): TimingSummary {
  const P = phrasesOf(scriptText);
  const { groups, rate, cost } = alignPhrasesToSegments(P, segments);
  const words: WordTiming[] = [];
  const phrases: PhraseTiming[] = [];

  for (const [p0, p1, s0, s1] of groups) {
    const segs = segments.slice(s0, s1);
    const sp = segs.reduce((acc, [a, b]) => acc + (b - a), 0);
    const syls = P.slice(p0, p1).flatMap((p) => p.syl);
    const tot = Math.max(1, syls.reduce((a, b) => a + b, 0));

    const at = (u: number): number => {
      let t = u * sp;
      for (const [a0, b0] of segs) {
        if (t <= b0 - a0 + 1e-9) {
          return a0 + t;
        }
        t -= b0 - a0;
      }
      return segs[segs.length - 1][1];
    };

    let acc = 0;
    for (let pi = p0; pi < p1; pi++) {
      const p = P[pi];
      const pst = at(acc / tot);
      for (let wi = 0; wi < p.words.length; wi++) {
        const w = p.words[wi];
        const s = p.syl[wi];
        const st = at(acc / tot);
        const en = at((acc + s) / tot);
        words.push({
          word: w,
          start: Number(st.toFixed(3)),
          end: Number(en.toFixed(3)),
          f: Math.round(st * fps),
        });
        acc += s;
      }
      const pen = at(acc / tot);
      phrases.push({
        text: p.text,
        start: Number(pst.toFixed(3)),
        end: Number(pen.toFixed(3)),
        f0: Math.round(pst * fps),
        f1: Math.round(pen * fps),
        segments: [s0, s1],
      });
    }
  }

  return {
    duration: Number(durationSec.toFixed(3)),
    frames: Math.round(durationSec * fps),
    segments,
    thresholdDb: Number(thresholdDb.toFixed(2)),
    rateSylPerSec: Number(rate.toFixed(2)),
    cost: Number(cost.toFixed(2)),
    words,
    phrases,
    alignmentEngine: 'rms_syllable_dp',
  };
}

export interface ShotPhraseWindow {
  index: number;
  text: string;
  startFrame: number;
  endFrame: number;
}

const SENTENCE_TERMINATOR_RE = /[.!?]["'”’)\]]*$/;

/**
 * Coalesces comma/semicolon/dash sub-clauses and micro-fragments from TimingSummary.phrases
 * into cohesive narrative shot beats (~2.2s–6.5s) so pasted scripts never shatter into
 * 3-frame flicker shots or context-starved fragments like "In 1925," or "twice.".
 */
export function coalescePhraseWindowsForShots(
  phrases: PhraseTiming[] | undefined | null,
  totalFrames: number,
  fps = 30
): ShotPhraseWindow[] {
  if (!phrases || phrases.length === 0) return [];
  const safeFps = Math.max(1, fps || 30);
  const maxVoiceFrame = Math.max(
    phrases.length,
    totalFrames,
    phrases[phrases.length - 1]?.f1 || 0
  );

  const bounds: number[] = [0];
  for (let i = 1; i < phrases.length; i++) {
    const mid = Math.round((phrases[i - 1].f1 + phrases[i].f0) * 0.5);
    bounds.push(Math.max(bounds[i - 1] + 1, mid));
  }
  bounds.push(Math.max(bounds[phrases.length - 1] + 1, maxVoiceFrame));

  const raw: ShotPhraseWindow[] = phrases.map((p, idx) => ({
    index: idx,
    text: String(p.text || '').trim(),
    startFrame: bounds[idx],
    endFrame: bounds[idx + 1],
  }));

  const countWords = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

  // Pass 1: Merge sub-clauses belonging to the same sentence (.!? terminates a sentence).
  // Only keep a mid-sentence split when BOTH halves are substantial independent clauses
  // (>= 2.2s and >= 6 words) and merging them would exceed ~6.2s.
  const merged: ShotPhraseWindow[] = [];
  for (const w of raw) {
    if (!merged.length) {
      merged.push({ ...w });
      continue;
    }
    const prev = merged[merged.length - 1];
    const prevEndsSentence = SENTENCE_TERMINATOR_RE.test(prev.text);
    if (!prevEndsSentence) {
      const prevDurSec = (prev.endFrame - prev.startFrame) / safeFps;
      const curDurSec = (w.endFrame - w.startFrame) / safeFps;
      const combinedDurSec = (w.endFrame - prev.startFrame) / safeFps;
      const prevWords = countWords(prev.text);
      const curWords = countWords(w.text);
      const keepSplit =
        curWords > 2 &&
        combinedDurSec > 6.2 &&
        prevDurSec >= 2.2 &&
        curDurSec >= 2.2 &&
        prevWords >= 6 &&
        curWords >= 6;
      if (!keepSplit) {
        prev.text = `${prev.text} ${w.text}`.trim();
        prev.endFrame = Math.max(prev.endFrame, w.endFrame);
        continue;
      }
    }
    merged.push({ ...w });
  }

  // Pass 2: Merge any surviving ultra-short micro-fragments (< 0.55s, or <= 2 words & < 0.9s)
  // so no visual shot flickers faster than viewers can read/perceive.
  let changed = true;
  while (changed && merged.length > 1) {
    changed = false;
    for (let i = 0; i < merged.length; i++) {
      const w = merged[i];
      const durSec = (w.endFrame - w.startFrame) / safeFps;
      const words = countWords(w.text);
      const isMicro = durSec < 0.55 || (words <= 2 && durSec < 0.9);
      if (!isMicro) continue;

      if (i > 0 && (!SENTENCE_TERMINATOR_RE.test(merged[i - 1].text) || i === merged.length - 1)) {
        merged[i - 1].text = `${merged[i - 1].text} ${w.text}`.trim();
        merged[i - 1].endFrame = w.endFrame;
        merged.splice(i, 1);
        changed = true;
        break;
      } else if (i + 1 < merged.length) {
        const prevDur = i > 0 ? merged[i - 1].endFrame - merged[i - 1].startFrame : Infinity;
        const nextDur = merged[i + 1].endFrame - merged[i + 1].startFrame;
        if (i > 0 && prevDur <= nextDur && (w.endFrame - merged[i - 1].startFrame) / safeFps <= 7.0) {
          merged[i - 1].text = `${merged[i - 1].text} ${w.text}`.trim();
          merged[i - 1].endFrame = w.endFrame;
        } else {
          merged[i + 1].text = `${w.text} ${merged[i + 1].text}`.trim();
          merged[i + 1].startFrame = w.startFrame;
        }
        merged.splice(i, 1);
        changed = true;
        break;
      }
    }
  }

  // Enforce clean monotonic frame coverage and re-index
  const minFrames = Math.min(18, Math.max(4, Math.floor(maxVoiceFrame / Math.max(1, merged.length))));
  for (let i = 0; i < merged.length; i++) {
    merged[i].index = i;
    if (i === 0) merged[i].startFrame = 0;
    else merged[i].startFrame = merged[i - 1].endFrame;

    if (i === merged.length - 1) {
      merged[i].endFrame = Math.max(merged[i].startFrame + minFrames, maxVoiceFrame);
    } else {
      const remainingMin = (merged.length - 1 - i) * minFrames;
      const ceiling = Math.max(merged[i].startFrame + minFrames, maxVoiceFrame - remainingMin);
      merged[i].endFrame = Math.max(merged[i].startFrame + minFrames, Math.min(merged[i].endFrame, ceiling));
    }
  }

  return merged;
}

export interface TimedWord {
  word: string;
  start: number;
  end: number;
}

export interface SubtitleChunk {
  text: string;
  words: TimedWord[];
  start: number;
  end: number;
}

export interface ActiveSubtitle {
  text: string;
  words: { word: string; active: boolean; age?: number }[];
  start: number;
  end: number;
  age?: number;
}

export interface CaptionStyleSpec {
  mode: 'word_pop';
  fontFamily: string;
  fontWeight: number;
  maxWordsPerChunk: number;
  maxCharsPerChunk: number;
  activeColor: string;
  baseColor: string;
  outlineColor: string;
  popScaleMax: number;
  popDurationSec: number;
}

export interface BuildSubtitleChunksOptions {
  maxWords?: number;
  maxChars?: number;
  pauseSplitSec?: number;
  bridgeGapSec?: number;
}

export type CaptionStyleMode = 'chunk' | 'word_pop';

/**
 * Resolves caption style mode ('chunk' | 'word_pop') or typography/palette tokens for a shot plan.
 */
export function captionStyleForPlan(plan: { artDirectionLock: { artStyle?: string } | null }): CaptionStyleSpec;
export function captionStyleForPlan(
  plan?: { artDirection?: { visualStyle?: string; captionStyle?: CaptionStyleMode } | null } | null
): CaptionStyleMode;
export function captionStyleForPlan(
  plan?: {
    artDirection?: { visualStyle?: string; captionStyle?: CaptionStyleMode } | null;
    artDirectionLock?: { artStyle?: string } | null;
  } | null
): CaptionStyleSpec | CaptionStyleMode {
  if (plan && 'artDirectionLock' in plan && plan.artDirectionLock !== undefined && !('artDirection' in plan)) {
    const artStyle = plan.artDirectionLock?.artStyle || 'toon_short';
    if (artStyle === 'noir_ink_cartoon') {
      return {
        mode: 'word_pop',
        fontFamily: '"Plus Jakarta Sans", "Inter", system-ui, sans-serif',
        fontWeight: 900,
        maxWordsPerChunk: 3,
        maxCharsPerChunk: 18,
        activeColor: '#facc15',
        baseColor: '#f8fafc',
        outlineColor: '#030303',
        popScaleMax: 1.15,
        popDurationSec: 0.14,
      };
    }
    if (artStyle === 'vintage_cel') {
      return {
        mode: 'word_pop',
        fontFamily: '"Plus Jakarta Sans", "Inter", system-ui, sans-serif',
        fontWeight: 900,
        maxWordsPerChunk: 3,
        maxCharsPerChunk: 18,
        activeColor: '#fbbf24',
        baseColor: '#fffbeb',
        outlineColor: '#161210',
        popScaleMax: 1.13,
        popDurationSec: 0.15,
      };
    }
    return {
      mode: 'word_pop',
      fontFamily: '"Plus Jakarta Sans", "Inter", system-ui, sans-serif',
      fontWeight: 900,
      maxWordsPerChunk: 3,
      maxCharsPerChunk: 18,
      activeColor: '#fbbf24',
      baseColor: '#ffffff',
      outlineColor: '#07090e',
      popScaleMax: 1.14,
      popDurationSec: 0.14,
    };
  }

  const ad = plan?.artDirection;
  if (ad?.captionStyle === 'chunk' || ad?.captionStyle === 'word_pop') {
    return ad.captionStyle;
  }
  if (ad?.visualStyle === 'ink_explainer_3d') {
    return 'word_pop';
  }
  return 'chunk';
}

export interface LipSyncState {
  speaking: boolean;
  mouth: 'dash' | 'smile' | 'o' | 'O' | 'grin';
  openness: number;
}

export interface ShotWindowLike {
  narration?: string;
  startFrame: number;
  endFrame: number;
}

function distributeWordsAcrossWindow(text: string, start: number, end: number): TimedWord[] {
  const rawWords = text
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!rawWords.length || end <= start) return [];
  const weights = rawWords.map((w) => Math.max(1, syl(w)));
  const totalW = weights.reduce((a, b) => a + b, 0) || 1;
  const dur = Math.max(0.05, end - start);
  let cur = start;
  return rawWords.map((word, i) => {
    const wDur = (weights[i] / totalW) * dur;
    const wStart = cur;
    const wEnd = i === rawWords.length - 1 ? end : cur + wDur;
    cur = wEnd;
    return {
      word,
      start: Number(wStart.toFixed(3)),
      end: Number(wEnd.toFixed(3)),
    };
  });
}

/**
 * Builds crisp vertical-short subtitle chunks from word timings, phrase timings, or shot narrations.
 * Supports 'word_pop' (max 2 words / 12 chars, never pairing across punctuation) and default 'chunk' (max 3 words).
 */
export function buildSubtitleChunks(
  timing: TimingSummary | null | undefined,
  shots: ShotWindowLike[] = [],
  fps = 30,
  optionsOrMaxWords?: CaptionStyleMode | number | BuildSubtitleChunksOptions | CaptionStyleSpec
): SubtitleChunk[] {
  let maxWords = 3;
  let maxChars = 18;
  let pauseSplitSec = 0.45;
  let bridgeGapSec = 0.28;
  let isWordPop = false;

  if (optionsOrMaxWords === 'word_pop') {
    isWordPop = true;
    maxWords = 2;
    maxChars = 12;
  } else if (optionsOrMaxWords === 'chunk') {
    isWordPop = false;
  } else if (typeof optionsOrMaxWords === 'number' && Number.isFinite(optionsOrMaxWords)) {
    maxWords = Math.max(1, Math.round(optionsOrMaxWords));
  } else if (optionsOrMaxWords && typeof optionsOrMaxWords === 'object') {
    if ('maxWordsPerChunk' in optionsOrMaxWords) {
      maxWords = Math.max(1, Math.round(optionsOrMaxWords.maxWordsPerChunk));
      maxChars = Math.max(8, Math.round(optionsOrMaxWords.maxCharsPerChunk));
    } else {
      if (typeof optionsOrMaxWords.maxWords === 'number' && Number.isFinite(optionsOrMaxWords.maxWords)) {
        maxWords = Math.max(1, Math.round(optionsOrMaxWords.maxWords));
      }
      if (typeof optionsOrMaxWords.maxChars === 'number' && Number.isFinite(optionsOrMaxWords.maxChars)) {
        maxChars = Math.max(8, Math.round(optionsOrMaxWords.maxChars));
      }
      if (typeof optionsOrMaxWords.pauseSplitSec === 'number' && Number.isFinite(optionsOrMaxWords.pauseSplitSec)) {
        pauseSplitSec = Math.max(0.05, optionsOrMaxWords.pauseSplitSec);
      }
      if (typeof optionsOrMaxWords.bridgeGapSec === 'number' && Number.isFinite(optionsOrMaxWords.bridgeGapSec)) {
        bridgeGapSec = Math.max(0, optionsOrMaxWords.bridgeGapSec);
      }
    }
  }

  let timedWords: TimedWord[] = [];

  if (timing?.words && timing.words.length > 0) {
    timedWords = timing.words.map((w) => ({
      word: w.word,
      start: w.start,
      end: Math.max(w.start + 0.06, w.end),
    }));
  } else if (timing?.phrases && timing.phrases.length > 0) {
    for (const ph of timing.phrases) {
      timedWords.push(...distributeWordsAcrossWindow(ph.text, ph.start, ph.end));
    }
  } else if (shots.length > 0) {
    const safeFps = fps || 30;
    for (const sh of shots) {
      if (!sh.narration?.trim()) continue;
      timedWords.push(
        ...distributeWordsAcrossWindow(sh.narration, sh.startFrame / safeFps, sh.endFrame / safeFps)
      );
    }
  }

  if (!timedWords.length) return [];

  const chunks: SubtitleChunk[] = [];
  let bucket: TimedWord[] = [];
  const flush = () => {
    if (!bucket.length) return;
    chunks.push({
      text: bucket.map((b) => b.word).join(' '),
      words: bucket,
      start: bucket[0].start,
      end: bucket[bucket.length - 1].end,
    });
    bucket = [];
  };

  for (let i = 0; i < timedWords.length; i++) {
    const w = timedWords[i];
    const prev = bucket[bucket.length - 1];
    if (prev && w.start - prev.end > pauseSplitSec) {
      flush();
    }
    if (isWordPop && bucket.length > 0) {
      const candidateTextLen = bucket.reduce((s, b) => s + b.word.length + 1, 0) + w.word.length;
      if (bucket.length >= maxWords || candidateTextLen > maxChars) {
        flush();
      }
    }
    bucket.push(w);
    const endsSentence = /[.!?]$/.test(w.word);
    const endsClause = /[,;:—]$/.test(w.word);
    const charLen = bucket.reduce((s, b) => s + b.word.length + 1, 0);
    if (
      bucket.length >= maxWords ||
      (isWordPop ? charLen - 1 >= maxChars : charLen >= maxChars) ||
      endsSentence ||
      (isWordPop ? endsClause : endsClause && bucket.length >= 2)
    ) {
      flush();
    }
  }
  flush();

  // Slightly extend chunk end across short inter-word pauses so captions don't flicker mid-sentence
  for (let i = 0; i < chunks.length - 1; i++) {
    const gap = chunks[i + 1].start - chunks[i].end;
    if (gap > 0 && gap <= bridgeGapSec) {
      chunks[i].end = chunks[i + 1].start - 0.01;
    }
  }

  return chunks;
}

export function getSubtitleAtFrame(
  chunks: SubtitleChunk[],
  frame: number,
  fps = 30
): ActiveSubtitle | null {
  if (!chunks.length) return null;
  const t = Math.max(0, frame) / (fps || 30);
  const chunk = chunks.find((c) => t >= c.start && t <= c.end);
  if (!chunk) return null;
  return {
    text: chunk.text,
    start: chunk.start,
    end: chunk.end,
    age: Math.max(0, Number((t - chunk.start).toFixed(4))),
    words: chunk.words.map((w, idx) => {
      const nextStart = chunk.words[idx + 1]?.start ?? chunk.end;
      const active = t >= w.start && t < Math.max(w.end, Math.min(chunk.end, nextStart));
      return {
        word: w.word,
        active,
        age: active ? Math.max(0, Number((t - w.start).toFixed(4))) : 0,
      };
    }),
  };
}

function formatSrtTime(sec: number): string {
  const msTotal = Math.max(0, Math.round(sec * 1000));
  const ms = msTotal % 1000;
  const totalSec = Math.floor(msTotal / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function generateSrt(chunks: SubtitleChunk[]): string {
  return chunks
    .map((c, idx) => `${idx + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${c.text}`)
    .join('\n\n')
    .concat(chunks.length ? '\n' : '');
}

const VISEME_CYCLE: LipSyncState['mouth'][] = ['o', 'grin', 'O', 'smile', 'dash', 'grin', 'o'];

export const SILENT_LIP: LipSyncState = { speaking: false, mouth: 'dash', openness: 0 };

/** Spreads words across a time window weighted by syllable count. */
export function spreadWords(text: string, start: number, end: number): TimedWord[] {
  return distributeWordsAcrossWindow(text, start, end);
}

/** Finds the word being spoken at time t (seconds), or null during inter-word pauses. */
export function activeWordAt(words: TimedWord[], t: number): TimedWord | null {
  if (!words || !words.length) return null;
  for (const w of words) {
    const wEnd = Math.max(w.start + 0.05, w.end);
    if (t >= w.start && t <= wEnd) return w;
  }
  return null;
}

/** Computes syllable-driven mouth shape for a single timed word at time t (seconds). */
export function mouthForWord(activeWord: TimedWord, t: number): LipSyncState {
  const clean = String(activeWord?.word || '').toLowerCase().replace(/[^a-z]/g, '');
  const dur = Math.max(0.08, activeWord.end - activeWord.start);
  const u = Math.min(0.999, Math.max(0, (t - activeWord.start) / dur));
  const nSyl = Math.max(1, syl(activeWord.word));
  const phase = (u * nSyl) % 1;
  if (phase < 0.14 || phase > 0.88) {
    return { speaking: true, mouth: 'smile', openness: 0.25 };
  }
  if (/[ou]/i.test(clean) && !/[ae]/i.test(clean)) {
    return { speaking: true, mouth: phase > 0.35 && phase < 0.7 ? 'O' : 'o', openness: 0.75 };
  }
  if (/[aei]/i.test(clean)) {
    return { speaking: true, mouth: phase > 0.3 && phase < 0.75 ? 'grin' : 'O', openness: 0.9 };
  }
  return { speaking: true, mouth: 'o', openness: 0.6 };
}

/**
 * Computes syllable-driven, frame-quantized mouth shapes synchronized to spoken words or speech segments.
 */
export function getLipSyncAtFrame(
  timing: TimingSummary | null | undefined,
  shots: ShotWindowLike[] = [],
  frame: number,
  fps = 30
): LipSyncState {
  const safeFps = fps || 30;
  const t = Math.max(0, frame) / safeFps;

  // 1. Check active word if available
  const activeWord = timing?.words?.find((w) => t >= w.start && t <= Math.max(w.start + 0.06, w.end));
  if (activeWord) {
    return mouthForWord(activeWord, t);
  }

  // 2. Fallback: active speech segment or phrase/shot narration when word-level timings are absent
  let speaking = false;
  if (timing?.segments && timing.segments.length > 0) {
    speaking = timing.segments.some(([a, b]) => t >= a && t <= b);
  } else if (timing?.phrases && timing.phrases.length > 0) {
    speaking = timing.phrases.some((p) => t >= p.start && t <= p.end);
  } else if (shots.length > 0) {
    const sh = shots.find((s) => frame >= s.startFrame && frame < s.endFrame);
    speaking = Boolean(sh?.narration?.trim());
  }

  if (!speaking) {
    return { speaking: false, mouth: 'dash', openness: 0 };
  }

  // Quantize to ~10Hz steps so billboard canvas redraws stay crisp and smooth
  const step = Math.floor(frame / Math.max(2, Math.round(safeFps / 10)));
  const mouth = VISEME_CYCLE[step % VISEME_CYCLE.length];
  const openness = mouth === 'O' || mouth === 'grin' ? 0.9 : mouth === 'o' ? 0.65 : mouth === 'smile' ? 0.3 : 0.05;
  return { speaking: true, mouth, openness };
}

export interface WordCueEvent {
  word: string;
  cleanWord: string;
  cueFrame: number;
  endFrame: number;
  kind: 'shock' | 'laugh' | 'sad' | 'look' | 'action' | 'emphasis';
}

const SHOCK_WORD_RE = /^(shock|gasp|suddenly|never|impossible|shattered|broke|crash|crashed|crack|cracked|crushed|boom|shot|fired|dead|gone|exploded|smashed|struck|panic|wait|stop|no|what)$/i;
const LAUGH_WORD_RE = /^(laugh|laughed|laughing|mock|mocked|joke|fool|crazy|madman|insane|smiling|smile|joy|cheer|won|victory|celebrate)$/i;
const SAD_WORD_RE = /^(died|loss|lost|alone|quiet|tears|cried|pain|tragic|grief|dark|night|shadow|fell|fallen|suffer|broken)$/i;
const LOOK_WORD_RE = /^(look|looked|stared|watched|saw|seen|spotted|turned|noticed|glanced|point|pointed)$/i;
const ACTION_WORD_RE = /^(swung|hit|hammer|hammered|chisel|carved|ran|rushed|charged|grabbed|stole|signed|pushed|built|gave|twenty|two|one|until|finally|secret|truth|instead|because|then)$/i;

/**
 * Extracts word-level visual reaction and emphasis-camera cue frames from timing.words
 * (or synthesized syllable-timed words from shot narration/dialogue when timing.words is absent).
 */
export function extractShotWordCueEvents(
  shot: {
    startFrame: number;
    endFrame: number;
    narration?: string;
    dialogue?: string;
    isTwist?: boolean;
  },
  timing: TimingSummary | null | undefined,
  fps = 30
): WordCueEvent[] {
  const safeFps = Math.max(1, fps || 30);
  const a = shot.startFrame;
  const b = Math.max(a + 2, shot.endFrame);
  const inShot: { word: string; f: number; endF: number }[] = [];

  if (timing?.words && timing.words.length > 0) {
    for (const w of timing.words) {
      const f = Number.isFinite(w.f) ? Math.round(w.f) : Math.round(w.start * safeFps);
      if (f >= a && f < b) {
        inShot.push({
          word: w.word,
          f,
          endF: Math.max(f + 2, Math.round(w.end * safeFps)),
        });
      }
    }
  }

  if (inShot.length === 0) {
    const text = (shot.dialogue || shot.narration || '').trim();
    if (text) {
      const distributed = distributeWordsAcrossWindow(text, a / safeFps, b / safeFps);
      for (const w of distributed) {
        inShot.push({
          word: w.word,
          f: Math.round(w.start * safeFps),
          endF: Math.max(Math.round(w.start * safeFps) + 2, Math.round(w.end * safeFps)),
        });
      }
    }
  }

  if (!inShot.length) return [];

  const events: WordCueEvent[] = [];
  let lastCueFrame = -999;

  for (const w of inShot) {
    const clean = w.word.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!clean) continue;
    let kind: WordCueEvent['kind'] | null = null;
    if (SHOCK_WORD_RE.test(clean)) kind = 'shock';
    else if (LAUGH_WORD_RE.test(clean)) kind = 'laugh';
    else if (SAD_WORD_RE.test(clean)) kind = 'sad';
    else if (LOOK_WORD_RE.test(clean)) kind = 'look';
    else if (ACTION_WORD_RE.test(clean) || /[!?]$/.test(w.word)) kind = 'action';
    else if (clean.length >= 7) kind = 'emphasis';

    if (kind && w.f - lastCueFrame >= 10) {
      const clampedFrame = Math.min(b - 1, Math.max(a + 2, w.f));
      events.push({
        word: w.word,
        cleanWord: clean,
        cueFrame: clampedFrame,
        endFrame: Math.min(b, Math.max(clampedFrame + 2, w.endF)),
        kind,
      });
      lastCueFrame = clampedFrame;
    }
  }

  // Ensure every spoken shot with 3+ words has at least one timed emphasis beat on its anchor word
  if (events.length === 0 && inShot.length >= 2) {
    const pick = inShot[Math.min(inShot.length - 1, Math.floor(inShot.length * (shot.isTwist ? 0.55 : 0.45)))];
    const clean = pick.word.toLowerCase().replace(/[^a-z0-9]/g, '') || pick.word;
    const clampedFrame = Math.min(b - 1, Math.max(a + 2, pick.f));
    events.push({
      word: pick.word,
      cleanWord: clean,
      cueFrame: clampedFrame,
      endFrame: Math.min(b, Math.max(clampedFrame + 2, pick.endF)),
      kind: shot.isTwist ? 'shock' : 'emphasis',
    });
  }

  return events;
}

