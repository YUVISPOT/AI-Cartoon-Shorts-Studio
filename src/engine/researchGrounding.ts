import type {
  FactCheckClaim,
  FactClaimKind,
  ResearchReport,
  ResearchSource,
  ScriptAnalysis,
  VisualReferenceNote,
  VisualReferencePack,
} from '../shared/types';

export const MAX_FACT_CLAIM_CHARS = 180;
export const MAX_VISUAL_NOTE_CHARS = 220;
export const MAX_VISUAL_PACK_PROMPT_CHARS = 1600;

const NUMBER_WORDS =
  /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|twenty|thirty|forty|fifty|hundred|thousand|million)\b/gi;

const COMMON_SENTENCE_STARTERS = new Set([
  'In',
  'On',
  'At',
  'By',
  'The',
  'A',
  'An',
  'Then',
  'When',
  'Meanwhile',
  'Soon',
  'After',
  'Before',
  'Inside',
  'Outside',
  'Across',
  'Behind',
  'Under',
  'Later',
  'Six',
  'Two',
  'Three',
  'Four',
  'Five',
  'One',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
]);

/**
 * Strips any HTML/script/image tags, markdown image syntax, data URIs,
 * or raw image URLs and bounds output length so copyright/media is never copied.
 */
export function sanitizeGroundedShortText(raw: unknown, maxChars = MAX_VISUAL_NOTE_CHARS): string {
  if (typeof raw !== 'string') return '';
  let text = raw
    // Markdown image links ![alt](url)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    // Markdown hyperlinks [label](url) -> label
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/gi, '$1')
    // HTML img/svg/iframe/script tags or any tag
    .replace(/<img\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    // Data URIs or inline base64 blobs
    .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, '')
    // Direct external image URLs
    .replace(/https?:\/\/\S+\.(?:png|jpe?g|webp|gif|svg|bmp|avif)(?:\?\S*)?/gi, '')
    // Remaining raw URLs inside prose (URLs belong strictly in sourceUrl)
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length > maxChars) {
    const sliced = text.slice(0, Math.max(24, maxChars - 1));
    const lastSpace = sliced.lastIndexOf(' ');
    text = (lastSpace > Math.floor(maxChars * 0.6) ? sliced.slice(0, lastSpace) : sliced).trim() + '…';
  }
  return text;
}

export function sanitizeGroundedUrl(
  rawUrl: unknown,
  allowedSources: ResearchSource[]
): { sourceUrl?: string; sourceTitle?: string } {
  if (typeof rawUrl !== 'string') return {};
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return {};
  if (/\.(?:png|jpe?g|webp|gif|svg|bmp|avif)(?:\?|$)/i.test(trimmed)) return {};
  const exact = allowedSources.find((s) => s.uri === trimmed);
  if (exact) {
    return {
      sourceUrl: exact.uri,
      sourceTitle: sanitizeGroundedShortText(exact.title || exact.uri, 90) || exact.uri,
    };
  }
  try {
    const host = new URL(trimmed).hostname.replace(/^www\./, '');
    const domainMatch = allowedSources.find((s) => {
      try {
        return new URL(s.uri).hostname.replace(/^www\./, '') === host;
      } catch {
        return false;
      }
    });
    if (domainMatch) {
      return {
        sourceUrl: domainMatch.uri,
        sourceTitle: sanitizeGroundedShortText(domainMatch.title || host, 90) || host,
      };
    }
  } catch {
    return {};
  }
  return {};
}

export function extractScriptFactCandidates(script: string): FactCheckClaim[] {
  const clean = (script || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  const out: FactCheckClaim[] = [];
  const seen = new Set<string>();
  const sentences = clean
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const pushClaim = (kind: FactClaimKind, subject: string, sentence: string) => {
    const normSubj = sanitizeGroundedShortText(subject, 64);
    if (!normSubj) return;
    const key = `${kind}:${normSubj.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      id: `fc_${kind}_${out.length + 1}`,
      kind,
      subject: normSubj,
      claim: sanitizeGroundedShortText(sentence, MAX_FACT_CLAIM_CHARS),
      verdict: 'unclear',
      explanation: 'Offline heuristic extraction (run grounded Search check to verify against sources).',
    });
  };

  for (const sent of sentences) {
    // Dates: years like 1925, or Month DD / Month YYYY
    const yearMatches = sent.match(/\b(1[0-9]{3}|20[0-9]{2})\b/g) || [];
    for (const yr of yearMatches) {
      pushClaim('date', yr, sent);
    }
    const monthMatches =
      sent.match(
        /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}(?:,?\s+\d{4})?\b/gi
      ) || [];
    for (const m of monthMatches) {
      pushClaim('date', m, sent);
    }

    // Proper names & places (2+ word capitalized phrases or known standalone capitalized entity not at start)
    const multiCap = sent.match(/\b[A-Z][a-z]+(?:\s+(?:of|the|de|du|la)?\s*[A-Z][a-z]+)+\b/g) || [];
    for (const nm of multiCap) {
      pushClaim('name', nm, sent);
    }
    const singleCaps = sent.match(/(?<!^|\.\s)\b[A-Z][a-z]{2,}\b/g) || [];
    for (const cap of singleCaps) {
      if (!COMMON_SENTENCE_STARTERS.has(cap)) {
        const covered = Array.from(seen).some((k) => k.startsWith('name:') && k.includes(cap.toLowerCase()));
        if (!covered) pushClaim('name', cap, sent);
      }
    }

    // Numbers & quantities (skip years already added as dates)
    const numericQty = sent.match(/\b\d+(?:,\d{3})*(?:\.\d+)?(?:\s+(?:tons?|francs?|dollars?|percent|%|dealers?|men|women|soldiers?|ships?|days?|years?|meters?|feet))?\b/gi) || [];
    for (const num of numericQty) {
      if (/^(1[0-9]{3}|20[0-9]{2})$/.test(num.trim())) continue;
      pushClaim('number', num.trim(), sent);
    }
    const wordNums = sent.match(NUMBER_WORDS) || [];
    for (const wn of wordNums) {
      pushClaim('number', wn, sent);
    }
  }

  // Always include top concrete script claims even if a sentence has no date/name/number
  for (const sent of sentences.slice(0, 6)) {
    const firstWords = sent.split(/\s+/).slice(0, 4).join(' ');
    const alreadyHasSentence = out.some((item) => item.claim === sanitizeGroundedShortText(sent, MAX_FACT_CLAIM_CHARS));
    if (!alreadyHasSentence) {
      pushClaim('claim', firstWords, sent);
    }
  }

  return out.slice(0, 18);
}

export function buildProceduralVisualReferencePack(
  analysis: ScriptAnalysis,
  research: Pick<
    ResearchReport,
    'eraSummary' | 'countryRegion' | 'architectureNotes' | 'clothingNotes' | 'vehicleNotes' | 'propNotes'
  >
): VisualReferencePack {
  const era = sanitizeGroundedShortText(research.eraSummary || analysis.eraLabel, 120);
  const location = sanitizeGroundedShortText(`${analysis.setting} (${research.countryRegion || analysis.countryRegion})`, 120);

  const clothingNotes: VisualReferenceNote[] = [
    {
      category: 'clothing',
      label: `${analysis.eraLabel} Wardrobe`,
      note: sanitizeGroundedShortText(research.clothingNotes, MAX_VISUAL_NOTE_CHARS),
    },
  ];
  for (const c of analysis.characters.slice(0, 4)) {
    if (!c.eraDetails) continue;
    clothingNotes.push({
      category: 'clothing',
      label: sanitizeGroundedShortText(c.name, 48),
      note: sanitizeGroundedShortText(c.eraDetails, MAX_VISUAL_NOTE_CHARS),
    });
  }

  const vehicleNotes: VisualReferenceNote[] = (
    analysis.vehicles.length ? analysis.vehicles : ['period transport']
  )
    .slice(0, 4)
    .map((v) => ({
      category: 'vehicle' as const,
      label: sanitizeGroundedShortText(String(v).replace(/_/g, ' '), 48),
      note: sanitizeGroundedShortText(
        `${analysis.eraLabel} ${String(v).replace(/_/g, ' ')} — ${research.vehicleNotes}`,
        MAX_VISUAL_NOTE_CHARS
      ),
    }));

  const landmarkList = [...(analysis.buildings || []), ...(analysis.structures || [])];
  const landmarkNotes: VisualReferenceNote[] = (
    landmarkList.length ? landmarkList : [analysis.setting]
  )
    .slice(0, 4)
    .map((lm) => ({
      category: 'landmark' as const,
      label: sanitizeGroundedShortText(String(lm).replace(/_/g, ' '), 48),
      note: sanitizeGroundedShortText(research.architectureNotes, MAX_VISUAL_NOTE_CHARS),
    }));

  const propItems = [...(analysis.keyProps || []), ...(analysis.importantObjects || [])];
  const propNotes: VisualReferenceNote[] = (propItems.length ? propItems : ['period storytelling props'])
    .slice(0, 5)
    .map((p) => ({
      category: 'prop' as const,
      label: sanitizeGroundedShortText(String(p).replace(/_/g, ' '), 48),
      note: sanitizeGroundedShortText(research.propNotes, MAX_VISUAL_NOTE_CHARS),
    }));

  const pack: VisualReferencePack = {
    era,
    location,
    clothingNotes,
    vehicleNotes,
    landmarkNotes,
    propNotes,
  };
  pack.summaryPromptBlock = buildVisualReferencePromptBlock(pack);
  return pack;
}

export function buildVisualReferencePromptBlock(
  pack?: VisualReferencePack | null,
  research?: ResearchReport | null
): string {
  if (!pack && !research) return '';
  const resolvedPack =
    pack ||
    (research
      ? {
          era: research.eraSummary,
          location: research.countryRegion,
          clothingNotes: research.clothingNotes
            ? [{ category: 'clothing' as const, label: 'Era Clothing', note: research.clothingNotes }]
            : [],
          vehicleNotes: research.vehicleNotes
            ? [{ category: 'vehicle' as const, label: 'Era Vehicles', note: research.vehicleNotes }]
            : [],
          landmarkNotes: research.architectureNotes
            ? [{ category: 'landmark' as const, label: 'Architecture', note: research.architectureNotes }]
            : [],
          propNotes: research.propNotes
            ? [{ category: 'prop' as const, label: 'Props', note: research.propNotes }]
            : [],
        }
      : null);
  if (!resolvedPack) return '';

  const fmtNotes = (title: string, items: VisualReferenceNote[]) => {
    if (!items?.length) return '';
    const lines = items.slice(0, 4).map((item) => {
      const domain = item.sourceUrl
        ? (() => {
            try {
              return ` [source: ${new URL(item.sourceUrl).hostname.replace(/^www\./, '')}]`;
            } catch {
              return '';
            }
          })()
        : '';
      return `  * ${sanitizeGroundedShortText(item.label, 48)}: ${sanitizeGroundedShortText(item.note, 180)}${domain}`;
    });
    return `${title}:\n${lines.join('\n')}`;
  };

  const parts = [
    `Era & Setting: ${sanitizeGroundedShortText(resolvedPack.era, 120)} | Location: ${sanitizeGroundedShortText(resolvedPack.location, 120)}`,
    fmtNotes('Clothing & Costumes', resolvedPack.clothingNotes),
    fmtNotes('Period Vehicles', resolvedPack.vehicleNotes),
    fmtNotes('Landmarks & Architecture', resolvedPack.landmarkNotes),
    fmtNotes('Era Props', resolvedPack.propNotes),
  ].filter(Boolean);

  const joined = parts.join('\n').trim();
  if (joined.length <= MAX_VISUAL_PACK_PROMPT_CHARS) return joined;
  return joined.slice(0, MAX_VISUAL_PACK_PROMPT_CHARS - 1).trimEnd() + '…';
}
