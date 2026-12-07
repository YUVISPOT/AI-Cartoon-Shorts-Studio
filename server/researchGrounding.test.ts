import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { GenerateContentResponse } from '@google/genai';
import { buildMyProject } from '../scripts/my-plan';
import {
  extractScriptFactCandidates,
  MAX_FACT_CLAIM_CHARS,
  MAX_VISUAL_NOTE_CHARS,
  sanitizeGroundedShortText,
} from '../src/engine/researchGrounding';
import type { Project } from '../src/shared/types';
import { buildShotPlanVisualReferenceSection } from './gemini';
import {
  analyzeAndPlanProject,
  getResearchModelId,
  runScriptResearch,
  type ResearchAiClient,
} from './research';

const tempDirs: string[] = [];

async function makeTempCacheDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'research-grounding-test-'));
  tempDirs.push(dir);
  return dir;
}

function make1925ParisProject(): Project {
  const proj = JSON.parse(JSON.stringify(buildMyProject())) as Project;
  proj.id = 'proj-research-1925';
  proj.title = 'The Man Who Sold the Eiffel Tower';
  proj.script =
    'In 1925 Paris, con artist Victor Lustig invited six scrap metal dealers to the Hotel de Crillon. He claimed the Eiffel Tower was scheduled for demolition and sold it to Andre Poisson for 70,000 francs.';
  proj.research = null;
  proj.geminiBudgets = { researchCalls: 0, researchLimit: 12 };
  return proj;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Feature 2: Search Grounding for Fact Check & Visual Reference Pack', () => {
  it('uses GEMINI_RESEARCH_MODEL env var, grounds dates/names/numbers/claims via googleSearch, caches by SHA-256 prompt hash, and sanitizes copyright/media', async () => {
    const cacheDir = await makeTempCacheDir();
    const prevModel = process.env.GEMINI_RESEARCH_MODEL;
    process.env.GEMINI_RESEARCH_MODEL = 'gemini-mock-research-4';

    let callCount = 0;
    let seenTools: unknown = null;
    let seenModel = '';
    const longParagraph = 'Copyrighted long passage '.repeat(25);
    const mockAi: ResearchAiClient = {
      models: {
        generateContent: async (params) => {
          callCount++;
          seenModel = String(params.model || '');
          seenTools = params.config?.tools || null;
          return {
            text: JSON.stringify({
              eraSummary: '1925 Paris — Roaring Twenties Third Republic',
              architectureNotes: `Haussmann limestone avenues with ironwork and <img src="https://evil.example.com/x.png"/> ${longParagraph}`,
              clothingNotes: 'Double-breasted wool suits, fedoras, cloche hats, leather trench coats ![ref](https://img.example.com/a.jpg)',
              vehicleNotes: '1920s Renault taxis, Citroen Type C coupes, open-platform trams',
              propNotes: 'Fountain pens, leather briefcases, stamped ministry stationery',
              lightingWeatherNotes: 'Crisp spring overcast afternoon along the Seine',
              verifiedFacts: ['Victor Lustig staged the Eiffel Tower scrap sale in Paris in May 1925.'],
              artisticInterpretations: ['Bold 2D cel silhouettes against painted Paris architecture.'],
              factChecks: [
                {
                  kind: 'date',
                  subject: '1925',
                  claim: 'Lustig staged the Eiffel Tower scam in Paris in 1925.',
                  verdict: 'supported',
                  explanation: 'Confirmed by historical Smithsonian & Britannica accounts.',
                  sourceIndex: 0,
                },
                {
                  kind: 'name',
                  subject: 'Victor Lustig',
                  claim: 'Victor Lustig invited scrap dealers pretending to be a French official.',
                  verdict: 'supported',
                  explanation: 'Documented alias used at the Hotel de Crillon.',
                  sourceIndex: 0,
                },
                {
                  kind: 'number',
                  subject: 'six',
                  claim: 'Six scrap metal dealers attended the secret Crillon meeting.',
                  verdict: 'supported',
                  explanation: 'Period accounts report six invited dealers.',
                  sourceIndex: 1,
                },
                {
                  kind: 'claim',
                  subject: '70,000 francs bribe',
                  claim: 'Poisson actually owned the tower permanently after paying.',
                  verdict: 'unsupported',
                  explanation: 'Poisson was swindled and had no legal title to the monument.',
                  sourceIndex: 1,
                },
              ],
              visualReferencePack: {
                era: '1925 Années Folles',
                location: 'Paris, France (Hotel de Crillon & Champ de Mars)',
                clothingNotes: [
                  {
                    label: 'Dealers & Lustig',
                    note: `Tailored three-piece wool suits, silk ties, fedoras, walking canes https://bad.example.com/suit.png ${longParagraph}`,
                    sourceIndex: 0,
                  },
                ],
                vehicleNotes: [
                  {
                    label: '1925 Paris Street Cars',
                    note: 'Renault KZ taxis and boxy 1920s French touring sedans on cobblestones.',
                    sourceIndex: 1,
                  },
                ],
                landmarkNotes: [
                  {
                    label: 'Eiffel Tower & Crillon',
                    note: 'Wrought-iron lattice tower overlooking Place de la Concorde limestone colonnade.',
                    sourceIndex: 0,
                  },
                ],
                propNotes: [
                  {
                    label: 'Forged Ministry Letterhead',
                    note: 'Cream embossed French government stationery, brass fountain pen, cash briefcase.',
                    sourceIndex: 0,
                  },
                ],
              },
              characterReferences: [
                {
                  characterId: 'victor_lustig',
                  name: 'Victor Lustig',
                  identityType: 'historical_figure',
                  eraAndRegion: '1925 Paris',
                  silhouetteNotes: 'Tailored dark wool suit and tilted felt fedora',
                  facialAndHairTraits: 'Slicked hair, trimmed moustache, composed grin',
                  clothingAndAccessories: 'Three-piece grey suit, cane, leather briefcase',
                  historicalAccuracyNotes: '1925 aristocratic con-man attire',
                  artisticInterpretationNotes: 'Crisp inked 2D cel contour',
                },
              ],
            }),
            candidates: [
              {
                groundingMetadata: {
                  groundingChunks: [
                    {
                      web: {
                        uri: 'https://www.britannica.com/biography/Victor-Lustig',
                        title: 'Britannica: Victor Lustig',
                      },
                    },
                    {
                      web: {
                        uri: 'https://www.smithsonianmag.com/history/man-who-sold-eiffel-tower',
                        title: 'Smithsonian Magazine: The Man Who Sold the Eiffel Tower',
                      },
                    },
                    {
                      web: {
                        uri: 'https://upload.wikimedia.org/evil-hotlink.jpg',
                        title: 'Should Be Stripped Image URL',
                      },
                    },
                  ],
                },
              },
            ],
          } as unknown as GenerateContentResponse;
        },
      },
    };

    try {
      assert.equal(getResearchModelId(), 'gemini-mock-research-4');
      const project = make1925ParisProject();

      const first = await runScriptResearch({
        title: project.title,
        script: project.script,
        cacheDir,
        aiClient: mockAi,
        project,
      });

      assert.equal(callCount, 1);
      assert.equal(seenModel, 'gemini-mock-research-4');
      assert.deepEqual(seenTools, [{ googleSearch: {} }]);
      assert.equal(first.research.cached, false);
      assert.equal(first.research.isGrounded, true);
      assert.equal(first.research.budgetUsed, 1);
      assert.equal(first.research.groundingSources.length, 2, 'Image URL chunk should be filtered out');

      // Check disk cache created
      const cachePath = path.join(cacheDir, `${first.research.promptHash}.json`);
      assert.equal(fsSync.existsSync(cachePath), true);

      // Fact checks must cover date, name, number, claim with verdicts and real URLs
      const checks = first.research.factChecks || [];
      assert.ok(checks.some((c) => c.kind === 'date' && c.subject.includes('1925') && c.verdict === 'supported' && c.sourceUrl?.includes('britannica.com')));
      assert.ok(checks.some((c) => c.kind === 'name' && c.subject.includes('Victor Lustig') && c.verdict === 'supported'));
      assert.ok(checks.some((c) => c.kind === 'number' && c.subject === 'six' && c.verdict === 'supported' && c.sourceUrl?.includes('smithsonianmag.com')));
      assert.ok(checks.some((c) => c.kind === 'claim' && c.verdict === 'unsupported'));

      // Copyright & image sanitization bounds enforced
      const pack = first.research.visualReferencePack!;
      assert.ok(pack);
      for (const note of [...pack.clothingNotes, ...pack.vehicleNotes, ...pack.landmarkNotes, ...pack.propNotes]) {
        assert.ok(note.note.length <= MAX_VISUAL_NOTE_CHARS, `Visual note exceeded max length: ${note.note.length}`);
        assert.ok(!/<img/i.test(note.note), 'HTML <img> must be stripped');
        assert.ok(!/!\[/.test(note.note), 'Markdown image syntax must be stripped');
        assert.ok(!/\.png|\.jpe?g/i.test(note.note), 'External image URLs must be stripped');
      }
      for (const fc of checks) {
        assert.ok(fc.claim.length <= MAX_FACT_CLAIM_CHARS);
        assert.ok(fc.explanation.length <= MAX_FACT_CLAIM_CHARS);
      }

      // Shot planning prompt injection must include 1925 Paris visual notes + domain attribution
      const promptBlock = buildShotPlanVisualReferenceSection({
        visualReferencePack: pack,
        research: first.research,
      });
      assert.ok(promptBlock.includes('1925'), 'Shot plan prompt must contain 1925 era context');
      assert.ok(promptBlock.includes('Paris'), 'Shot plan prompt must contain Paris location');
      assert.ok(promptBlock.includes('Renault KZ'), 'Shot plan prompt must include period vehicle notes');
      assert.ok(promptBlock.includes('britannica.com'), 'Shot plan prompt should cite verified source domain');

      // Second identical call hits SHA-256 disk cache with zero extra API calls
      const second = await runScriptResearch({
        title: project.title,
        script: project.script,
        cacheDir,
        aiClient: mockAi,
        project: { ...project, geminiBudgets: { researchCalls: 1, researchLimit: 12 } },
      });
      assert.equal(callCount, 1, 'Cache hit should avoid calling Gemini again');
      assert.equal(second.research.cached, true);
      assert.equal(second.research.budgetUsed, 1, 'Cache hit must not increment project call budget');
    } finally {
      if (prevModel === undefined) delete process.env.GEMINI_RESEARCH_MODEL;
      else process.env.GEMINI_RESEARCH_MODEL = prevModel;
    }
  });

  it('enforces per-project call budget and falls back cleanly without API key or on quota error with zero fabricated URLs', async () => {
    const cacheDir = await makeTempCacheDir();
    const project = make1925ParisProject();
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;

    try {
      // 1. Missing API key fallback
      const noKeyRes = await runScriptResearch({
        title: project.title,
        script: project.script,
        cacheDir,
        project,
      });
      assert.equal(noKeyRes.research.fallbackUsed, true);
      assert.equal(noKeyRes.research.isGrounded, false);
      assert.equal(noKeyRes.research.groundingSources.length, 0);
      assert.ok((noKeyRes.research.factChecks || []).length >= 3);
      for (const fc of noKeyRes.research.factChecks || []) {
        assert.equal(fc.verdict, 'unclear');
        assert.equal(fc.sourceUrl, undefined, 'Offline fallback must never invent URLs');
      }
      assert.ok(noKeyRes.research.visualReferencePack);

      // 2. Budget exceeded blocks remote Gemini call
      let mockCalls = 0;
      const countingAi: ResearchAiClient = {
        models: {
          generateContent: async () => {
            mockCalls++;
            throw Object.assign(new Error('429 RESOURCE_EXHAUSTED'), { status: 429 });
          },
        },
      };
      const overBudgetRes = await runScriptResearch({
        title: project.title,
        script: project.script,
        cacheDir,
        aiClient: countingAi,
        project: { ...project, geminiBudgets: { researchCalls: 2, researchLimit: 2 } },
        budgetLimit: 2,
      });
      assert.equal(mockCalls, 0, 'Budget-exhausted project must not invoke Gemini');
      assert.equal(overBudgetRes.research.budgetExceeded, true);
      assert.equal(overBudgetRes.research.fallbackUsed, true);

      // 3. Simulated 429 error falls back cleanly without crashing
      const rateLimitRes = await runScriptResearch({
        title: project.title,
        script: project.script,
        cacheDir,
        aiClient: countingAi,
        project,
      });
      assert.equal(mockCalls, 1);
      assert.equal(rateLimitRes.research.fallbackUsed, true);
      assert.equal(rateLimitRes.research.budgetExceeded, false);
    } finally {
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
    }
  });

  it('never alters script narration, timing phrases, or shot narrations inside analyzeAndPlanProject', async () => {
    const cacheDir = await makeTempCacheDir();
    const project = make1925ParisProject();
    project.timing = {
      duration: 12,
      frames: 360,
      segments: [[0, 12]],
      thresholdDb: -36,
      rateSylPerSec: 4.1,
      cost: 0,
      words: [],
      phrases: [{ text: project.script, start: 0, end: 12, f0: 0, f1: 360, segments: [0, 1] }],
      alignmentEngine: 'rms_syllable_dp',
    };
    const originalScript = project.script;
    const originalTimingJson = JSON.stringify(project.timing);
    const originalShotNarrations = (project.shotPlan?.shots || []).map((s) => s.narration);

    const updated = await analyzeAndPlanProject(project, {
      skipRemoteResearch: true,
      cacheDir,
    });

    assert.equal(updated.script, originalScript);
    assert.equal(JSON.stringify(updated.timing), originalTimingJson);
    assert.deepEqual(
      (updated.shotPlan?.shots || []).map((s) => s.narration),
      originalShotNarrations
    );
    assert.ok(updated.research?.factChecks?.length);
    assert.ok(updated.research?.visualReferencePack);
  });

  it('extracts date/name/number candidates and strips disallowed image tags cleanly', () => {
    const cands = extractScriptFactCandidates(
      'In 1925, Victor Lustig fooled six buyers at the Eiffel Tower in Paris.'
    );
    assert.ok(cands.some((c) => c.kind === 'date' && c.subject === '1925'));
    assert.ok(cands.some((c) => c.kind === 'name' && c.subject.includes('Victor Lustig')));
    assert.ok(cands.some((c) => c.kind === 'number' && c.subject.toLowerCase() === 'six'));

    const cleaned = sanitizeGroundedShortText(
      'Look ![tower](https://cdn.example.com/tower.png) <img src="x.jpg"> crisp ironwork https://raw.example.com/photo.webp today.',
      120
    );
    assert.ok(!cleaned.includes('<img'));
    assert.ok(!cleaned.includes('!['));
    assert.ok(!cleaned.includes('https://'));
    assert.ok(cleaned.includes('crisp ironwork'));
  });
});
