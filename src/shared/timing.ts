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
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w in NUM_SYL) return NUM_SYL[w];
  const parts = word.toLowerCase().split('-');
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
  const cleaned = text.trim().replace(/\s+/g, ' ');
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
  };
}
