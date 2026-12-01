import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { Type, type Part } from '@google/genai';
import { validateShotPlanQuality } from '../src/engine/qcValidators';
import {
  categoryToSubsystem,
  formatSceneId,
  formatTimestampRange,
} from '../src/shared/autonomousQc';
import { buildSubtitleChunks } from '../src/shared/timing';
import type {
  AutonomousQcCategory,
  AutonomousQcIssue,
  AutonomousQcSeverity,
  AutonomousQcStageLabel,
  Project,
  QcIssue,
} from '../src/shared/types';
import { getFfmpegExecutable } from './desktopConfig';
import { getAiClient, parseJsonFromGeminiResponse, withGeminiRetry } from './gemini';
import { projectPaths } from './storage';

const execFileAsync = promisify(execFile);

export interface AgentInspectionOutput {
  agentName: string;
  category: AutonomousQcCategory;
  score: number;
  summary: string;
  issues: AutonomousQcIssue[];
  continuityPassed: boolean;
  inspectedSceneIndices: number[];
}

export interface FullGeminiInspectionResult {
  issues: AutonomousQcIssue[];
  agentSummaries: Array<{
    agent: string;
    category: AutonomousQcCategory;
    score: number;
    issueCount: number;
    summary: string;
  }>;
  continuityPassed: boolean;
  inspectedSceneIndices: number[];
  extractedFrameCount: number;
  extractedSuspiciousTimestampsSec: number[];
  attachedSpriteCount: number;
  modelsUsed: string[];
}

interface GeminiAgentRawResponse {
  agentSummary: string;
  score: number;
  continuityPassed: boolean;
  inspectedSceneNumbers: number[];
  issues: Array<{
    sceneNumber: number;
    timestamp: string;
    startSec: number;
    endSec: number;
    severity: AutonomousQcSeverity;
    description: string;
    expectedResult: string;
    recommendedCorrection: string;
    autoRepairable: boolean;
  }>;
}

const AGENT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    agentSummary: { type: Type.STRING },
    score: { type: Type.NUMBER },
    continuityPassed: { type: Type.BOOLEAN },
    inspectedSceneNumbers: {
      type: Type.ARRAY,
      items: { type: Type.INTEGER },
    },
    issues: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          sceneNumber: { type: Type.INTEGER },
          timestamp: { type: Type.STRING },
          startSec: { type: Type.NUMBER },
          endSec: { type: Type.NUMBER },
          severity: {
            type: Type.STRING,
            enum: ['Critical', 'High', 'Medium', 'Low'],
          },
          description: { type: Type.STRING },
          expectedResult: { type: Type.STRING },
          recommendedCorrection: { type: Type.STRING },
          autoRepairable: { type: Type.BOOLEAN },
        },
        required: [
          'sceneNumber',
          'timestamp',
          'startSec',
          'endSec',
          'severity',
          'description',
          'expectedResult',
          'recommendedCorrection',
          'autoRepairable',
        ],
      },
    },
  },
  required: ['agentSummary', 'score', 'continuityPassed', 'inspectedSceneNumbers', 'issues'],
};

interface ExtractedFrameItem {
  timestampSec: number;
  sceneIndex: number;
  label: string;
  base64Jpeg: string;
}

export async function extractInspectionFramesFromMp4(
  project: Project,
  mp4Path: string,
  suspiciousTimestampsSec: number[],
  targetSceneIndices?: number[]
): Promise<ExtractedFrameItem[]> {
  const shots = project.shotPlan?.shots || [];
  const fps = project.shotPlan?.fps || 30;
  const ffmpegBin = await getFfmpegExecutable();
  const paths = projectPaths(project.id);
  const tmpDir = path.join(paths.dir, `.qc_frames_${Date.now()}`);
  await fs.mkdir(tmpDir, { recursive: true });

  type ProbePoint = { ts: number; sceneIndex: number; label: string; priority: number };
  const points: ProbePoint[] = [];
  const sceneRange =
    targetSceneIndices && targetSceneIndices.length > 0
      ? targetSceneIndices
      : shots.map((_, idx) => idx);

  // Priority 1: All suspicious timestamps flagged by technical validator (never dropped by frame cap)
  for (const susTs of suspiciousTimestampsSec) {
    const scIdx = shots.findIndex(
      (s) => susTs >= s.startFrame / fps - 0.1 && susTs <= s.endFrame / fps + 0.1
    );
    const resolvedIdx = scIdx >= 0 ? scIdx : 0;
    const rounded = Number(Math.max(0, susTs).toFixed(2));
    if (!points.some((p) => Math.abs(p.ts - rounded) < 0.25)) {
      points.push({
        ts: rounded,
        sceneIndex: resolvedIdx,
        label: `Suspicious timestamp ${rounded.toFixed(2)}s (Scene ${formatSceneId(resolvedIdx)})`,
        priority: 1,
      });
    }
  }

  // Priority 2: Every scene in range gets its exact midpoint frame guaranteed
  for (const idx of sceneRange) {
    const shot = shots[idx];
    if (!shot) continue;
    const sStart = shot.startFrame / fps;
    const sEnd = shot.endFrame / fps;
    const sMid = Number(((sStart + sEnd) * 0.5).toFixed(2));
    if (!points.some((p) => Math.abs(p.ts - sMid) < 0.25)) {
      points.push({
        ts: sMid,
        sceneIndex: idx,
        label: `Scene ${formatSceneId(idx)} midpoint (${sMid.toFixed(2)}s)`,
        priority: 2,
      });
    }
  }

  // Priority 3: Early/late intra-scene frames for longer scenes or targeted subset inspections
  for (const idx of sceneRange) {
    const shot = shots[idx];
    if (!shot) continue;
    const sStart = shot.startFrame / fps;
    const sEnd = shot.endFrame / fps;
    if (targetSceneIndices?.length || sEnd - sStart >= 3.2) {
      const early = Number((sStart + (sEnd - sStart) * 0.2).toFixed(2));
      const late = Number((sStart + (sEnd - sStart) * 0.82).toFixed(2));
      if (!points.some((p) => Math.abs(p.ts - early) < 0.25)) {
        points.push({
          ts: early,
          sceneIndex: idx,
          label: `Scene ${formatSceneId(idx)} early (${early.toFixed(2)}s)`,
          priority: 3,
        });
      }
      if (!points.some((p) => Math.abs(p.ts - late) < 0.25)) {
        points.push({
          ts: late,
          sceneIndex: idx,
          label: `Scene ${formatSceneId(idx)} late (${late.toFixed(2)}s)`,
          priority: 3,
        });
      }
    }
  }

  // Keep up to 24 frames ordered chronologically AFTER priority selection so suspicious & late scenes are never dropped
  const cap = Math.max(24, points.filter((p) => p.priority <= 2).length);
  const selected = points
    .sort((a, b) => a.priority - b.priority || a.ts - b.ts)
    .slice(0, cap)
    .sort((a, b) => a.ts - b.ts);
  const extracted: ExtractedFrameItem[] = [];

  try {
    for (let i = 0; i < selected.length; i++) {
      const pt = selected[i];
      const outPath = path.join(tmpDir, `probe_${i}.jpg`);
      try {
        await execFileAsync(
          ffmpegBin,
          [
            '-y',
            '-v',
            'error',
            '-ss',
            String(Math.max(0, pt.ts)),
            '-i',
            mp4Path,
            '-frames:v',
            '1',
            '-vf',
            'scale=360:-2',
            '-q:v',
            '4',
            outPath,
          ],
          { timeout: 10000 }
        );
        const buf = await fs.readFile(outPath);
        if (buf.length > 500) {
          extracted.push({
            timestampSec: pt.ts,
            sceneIndex: pt.sceneIndex,
            label: pt.label,
            base64Jpeg: buf.toString('base64'),
          });
        }
      } catch {
        // fallback to already rendered frame on disk if ffmpeg seek fails near EOF
        const fIdx = Math.min(
          Math.max(0, (project.shotPlan?.totalFrames || 1) - 1),
          Math.round(pt.ts * fps)
        );
        const fallbackJpg = path.join(paths.framesDir, `f${String(fIdx).padStart(4, '0')}.jpg`);
        const buf = await fs.readFile(fallbackJpg).catch(() => null);
        if (buf && buf.length > 500) {
          extracted.push({
            timestampSec: pt.ts,
            sceneIndex: pt.sceneIndex,
            label: pt.label,
            base64Jpeg: buf.toString('base64'),
          });
        }
      }
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }

  return extracted;
}

export async function loadCharacterSpriteParts(project: Project): Promise<Array<{ label: string; part: Part }>> {
  const paths = projectPaths(project.id);
  const chars = project.shotPlan?.characters || [];
  const results: Array<{ label: string; part: Part }> = [];
  for (const ch of chars.slice(0, 6)) {
    const safeId = String(ch.id || ch.name || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const meta = project.spriteSheets?.[ch.id] || project.spriteSheets?.[safeId];
    const bibleEntry = (project.characterBible || []).find((b) => b.characterId === ch.id || b.name === ch.name);

    const candidateFiles = [
      meta?.localFileName ? path.join(paths.spritesDir, path.basename(meta.localFileName)) : null,
      safeId ? path.join(paths.spritesDir, `${safeId}_sheet.png`) : null,
      ch.id ? path.join(paths.spritesDir, `${ch.id}_sheet.png`) : null,
      safeId ? path.join(paths.spritesDir, `${safeId}.png`) : null,
      ch.modelImageUrl && !ch.modelImageUrl.startsWith('data:')
        ? path.join(paths.spritesDir, path.basename(ch.modelImageUrl.split('?')[0]))
        : null,
      bibleEntry?.referenceImageUrl && !bibleEntry.referenceImageUrl.startsWith('data:')
        ? path.join(paths.spritesDir, path.basename(bibleEntry.referenceImageUrl.split('?')[0]))
        : null,
    ].filter((p): p is string => Boolean(p));

    let buf: Buffer | null = null;
    for (const candidate of candidateFiles) {
      const read = await fs.readFile(candidate).catch(() => null);
      if (read && read.length >= 200) {
        buf = read;
        break;
      }
    }
    if (!buf) continue;
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
    results.push({
      label: `Character Reference Sprite: ${ch.name} (${ch.id}, species=${ch.outfit?.species || 'human'}, role=${ch.role})`,
      part: {
        inlineData: {
          mimeType: isJpeg ? 'image/jpeg' : 'image/png',
          data: buf.toString('base64'),
        },
      },
    });
  }
  return results;
}

function buildProductionContextBlock(project: Project, focusSceneIndices?: number[]): string {
  const plan = project.shotPlan;
  const fps = plan?.fps || 30;
  const shots = plan?.shots || [];
  const subtitles = buildSubtitleChunks(project.timing, shots, fps);

  const castSummary = (plan?.characters || [])
    .map(
      (c) =>
        `- ${c.id}: name="${c.name}", role=${c.role}, species=${c.outfit?.species || 'human'}, preset=${c.outfitKey}, hair=${c.outfit?.hair || 'default'}, jacket=${c.outfit?.jacket || c.outfit?.top || 'default'}, hat=${c.outfit?.hat || 'none'}`
    )
    .join('\n');

  const sceneSummary = shots
    .map((s, idx) => {
      const startSec = (s.startFrame / fps).toFixed(2);
      const endSec = (s.endFrame / fps).toFixed(2);
      const actors = (s.actors || [])
        .map((a) => `${a.characterId}(mode=${a.mode},expr=${a.expression},prop=${a.prop || 'none'})`)
        .join(', ');
      const objs = (s.sceneObjects || []).map((o) => `${o.kind}`).join(', ');
      const focusTag =
        focusSceneIndices && focusSceneIndices.includes(idx) ? ' [REINSPECT TARGET]' : '';
      return `Scene ${formatSceneId(idx)}${focusTag} [${formatTimestampRange(Number(startSec), Number(endSec))} / ${startSec}s-${endSec}s]: title="${s.title}", biome=${s.environment}, lighting=${s.lighting}, cam=${s.cameraMovement}/${s.shotType || 'auto'}, speaker=${s.speakerId || 'narrator'}, actors=[${actors}], objects=[${objs}], crowds=${s.crowds?.length || 0}, script="${s.narration}", description="${s.sceneDescription}"`;
    })
    .join('\n');

  const subtitleSummary = subtitles
    .slice(0, 35)
    .map((c) => `[${c.start.toFixed(2)}s-${c.end.toFixed(2)}s] "${c.text.replace(/\n/g, ' / ')}"`)
    .join('\n');

  return [
    `Title: ${project.title}`,
    `Genre: ${project.genre} | Primary Biome: ${plan?.biome || 'unknown'} | FPS: ${fps} | Total Frames: ${plan?.totalFrames || 0}`,
    `Original Full Script:\n"""\n${project.script.trim()}\n"""`,
    `Art Direction Prompt: ${project.artDirectionLock?.stylePrompt || 'Hybrid 2D cartoon characters in stylized 3D world, vertical 9:16'}`,
    `Established Characters (MUST keep exact species, face, clothing & proportions across all scenes):\n${castSummary || 'None defined'}`,
    `Planned Scenes Timeline (inspect ALL scenes start to finish):\n${sceneSummary}`,
    `Generated Subtitle Track:\n${subtitleSummary || 'None'}`,
  ].join('\n\n');
}

interface SpecialisedAgentSpec {
  id: string;
  name: string;
  category: AutonomousQcCategory;
  stageLabel: AutonomousQcStageLabel;
  instructions: string;
}

const SPECIALISED_AGENTS: SpecialisedAgentSpec[] = [
  {
    id: 'character',
    name: 'Character Consistency Inspector',
    category: 'character_consistency',
    stageLabel: 'Analysing Characters',
    instructions: `You are Inspector A: Character Consistency Inspector.
Check the ENTIRE rendered video and extracted frames against the Character Reference Sprites and Cast specification:
1. Check whether every character maintains the same face, clothing, colors, proportions, and 2D cartoon art style across all shots.
2. Detect characters randomly changing appearance, outfits, hair, or proportions between shots.
3. Detect missing required characters that are mentioned in a scene's script/description.
4. Check that animal characters remain their exact species (e.g. pigs stay pigs, humans stay humans).
5. Verify character appearances visually match their established reference sprites.`,
  },
  {
    id: 'environment',
    name: 'Environment Inspector',
    category: 'environment',
    stageLabel: 'Checking Environments',
    instructions: `You are Inspector B: Environment Inspector.
Check the ENTIRE rendered video against every scene's script & description:
1. Check whether the rendered 3D environment matches the script and biome.
2. Detect missing key objects, buildings, crowds, vehicles/ships, or props explicitly required by the script.
3. Detect incorrect historical periods, architecture, or mismatched surroundings.
4. Detect unnecessary or unrelated floating/anachronistic objects.`,
  },
  {
    id: 'animation',
    name: 'Animation Inspector',
    category: 'animation',
    stageLabel: 'Checking Animation',
    instructions: `You are Inspector C: Animation Inspector.
Inspect movement across the ENTIRE video:
1. Detect frozen characters, dead poses, unnatural clipping/teleportation, or broken animation.
2. Check walking, running, gestures, arm poses, and facial expressions.
3. Check whether characters move appropriately during dialogue and do NOT flap mouths during narrator-only voiceover.
4. Detect incorrect body positioning or terrain clipping.`,
  },
  {
    id: 'cinematography',
    name: 'Cinematography Inspector',
    category: 'cinematography',
    stageLabel: 'Inspecting Video',
    instructions: `You are Inspector D: Cinematography Inspector.
Inspect camera work across the ENTIRE vertical 9:16 video:
1. Check camera framing, close-ups, wide shots, and establishing shots.
2. Detect poorly composed shots, head cutoffs, or primary subjects/props outside the frame.
3. Check camera transitions and camera movement smoothness.
4. Identify repetitive camera angles across 3+ consecutive scenes.
5. Check whether key story moments and twists receive clear visual emphasis.`,
  },
  {
    id: 'audio_lipsync',
    name: 'Audio and Lip-Sync Inspector',
    category: 'audio_lipsync',
    stageLabel: 'Analysing Audio',
    instructions: `You are Inspector E: Audio and Lip-Sync Inspector.
Analyze the audio track and character mouth/speaker timing across the ENTIRE video, and strictly DISTINGUISH:
1. Missing audio / unexpected silence (no speech waveform where dialogue/narration is scripted) vs incorrect dialogue (wrong words spoken compared to the script/scene).
2. Incorrect speaker assignment (voice plays for Character A while Character B is speaking/featured on screen) vs incorrect lip-sync timing (right speaker, but mouth open/close doesn't match speech rhythm, OR character mouth flaps during narrator-only voiceover).
3. Check music and sound effect synchronization with on-screen action.
4. Detect audio clipping, distortion, or excessive volume imbalances.`,
  },
  {
    id: 'subtitles',
    name: 'Subtitle Inspector',
    category: 'subtitles',
    stageLabel: 'Inspecting Video',
    instructions: `You are Inspector F: Subtitle Inspector.
Inspect subtitles and generated captions against the spoken audio and vertical 9:16 layout, and strictly DISTINGUISH:
1. Missing subtitles for any spoken scene.
2. Incorrect subtitle text / spelling / wrong words compared to spoken audio & script vs subtitle timing drift (right words, wrong start/end timestamps or early/late display).
3. Ensure subtitles fit cleanly inside the vertical 9:16 safe area without clipping off left/right/bottom edges.
4. Detect caption text overlapping important visual focal subjects or faces.`,
  },
  {
    id: 'story',
    name: 'Story Accuracy Inspector',
    category: 'story_accuracy',
    stageLabel: 'Inspecting Video',
    instructions: `You are Inspector G: Story Accuracy Inspector.
Compare EVERY scene of the rendered video from start to finish against the original script:
1. Identify missing story events, skipped beats, or incorrectly represented actions.
2. Check character interactions and emotional beats match the story.
3. Detect scenes that contradict the script or swap scene order.
4. Verify the narrative progresses cleanly in chronological script order with a coherent ending.`,
  },
];

function deterministicIssuesToAutonomous(
  project: Project,
  round: number
): AutonomousQcIssue[] {
  const plan = project.shotPlan;
  if (!plan?.shots?.length) return [];
  const fps = plan.fps || 30;
  const detReport = validateShotPlanQuality(plan);
  const out: AutonomousQcIssue[] = [];

  for (const qi of detReport.issues as QcIssue[]) {
    if (qi.severity === 'info' || qi.cartoonExaggeration) continue;
    const shot = plan.shots[qi.shotIndex];
    const startSec = shot ? Number((shot.startFrame / fps).toFixed(2)) : 0;
    const endSec = shot ? Number((shot.endFrame / fps).toFixed(2)) : startSec + 2;
    let category: AutonomousQcCategory = 'technical_video';
    let severity: AutonomousQcSeverity = qi.severity === 'error' ? 'High' : 'Medium';
    let expectedResult = 'Clean scene composition and valid animation framing.';
    let correction = 'Regenerate affected scene with valid framing and grounded placement.';

    if (qi.category === 'scene') {
      category = 'environment';
      expectedResult = 'Actors and props grounded on terrain without overlapping obstacles or water clipping.';
      correction = `Adjust actor/prop placement in Scene ${formatSceneId(qi.shotIndex)} so all elements stay grounded and collision-free.`;
    } else if (qi.category === 'camera') {
      category = 'cinematography';
      if (qi.code === 'CAMERA_UNDERGROUND' || qi.code === 'CAMERA_WALL_INTERSECTION') {
        severity = 'Critical';
      }
      expectedResult = 'Primary subjects and story objects cleanly framed inside vertical 9:16 viewport without terrain/wall intersection.';
      correction = `Reposition camera start/end coordinates in Scene ${formatSceneId(qi.shotIndex)} above terrain and re-center subject framing.`;
    } else if (qi.category === 'animation') {
      category = 'animation';
      if (qi.code === 'ACTOR_NAN_POSITION' || qi.code === 'RIG_POSE_NAN') severity = 'Critical';
      expectedResult = 'Smooth character gait and valid finite pose parameters matching script motion.';
      correction = `Repair actor locomotion/pose parameters in Scene ${formatSceneId(qi.shotIndex)} and re-render affected frames.`;
    }

    out.push({
      id: `det-${qi.id}-r${round}`,
      sceneId: formatSceneId(qi.shotIndex),
      sceneIndex: qi.shotIndex,
      timestamp: formatTimestampRange(startSec, endSec),
      startSec,
      endSec,
      category,
      severity,
      description: qi.message,
      expectedResult,
      recommendedCorrection: correction,
      subsystem: categoryToSubsystem(category),
      autoRepairable: true,
      status: 'detected',
      detectedInRound: round,
      inspectorAgent: 'Deterministic Geometry & Motion Cross-Check',
    });
  }
  return out;
}

export async function runSevenSpecialisedGeminiInspectors(params: {
  project: Project;
  round: number;
  suspiciousTimestampsSec: number[];
  targetSceneIndices?: number[];
  onStageChange?: (stageLabel: AutonomousQcStageLabel) => Promise<void> | void;
}): Promise<FullGeminiInspectionResult> {
  const { project, round, suspiciousTimestampsSec, targetSceneIndices, onStageChange } = params;
  const shots = project.shotPlan?.shots || [];
  const fps = project.shotPlan?.fps || 30;
  const paths = projectPaths(project.id);

  const ai = getAiClient('v1beta', { timeoutMs: 120_000 }); // Fails loudly if GEMINI_API_KEY is missing!
  const stat = await fs.stat(paths.finalMp4);

  // Extract frames across EVERY scene + suspicious timestamps
  const extractedFrames = await extractInspectionFramesFromMp4(
    project,
    paths.finalMp4,
    suspiciousTimestampsSec,
    targetSceneIndices
  );
  const spriteParts = await loadCharacterSpriteParts(project);
  const contextText = buildProductionContextBlock(project, targetSceneIndices);

  let uploadedFileName: string | null = null;
  let videoPart: Part;

  if (stat.size <= 9 * 1024 * 1024) {
    const mp4Buf = await fs.readFile(paths.finalMp4);
    videoPart = {
      inlineData: {
        mimeType: 'video/mp4',
        data: mp4Buf.toString('base64'),
      },
    };
  } else {
    const uploaded = await ai.files.upload({
      file: paths.finalMp4,
      config: { mimeType: 'video/mp4' },
    });
    uploadedFileName = uploaded.name || null;
    let fileState = uploaded.state;
    let fileUri = uploaded.uri;
    for (let wait = 0; wait < 45 && fileState === 'PROCESSING' && uploadedFileName; wait++) {
      await new Promise((r) => setTimeout(r, 2000));
      const check = await ai.files.get({ name: uploadedFileName });
      fileState = check.state;
      fileUri = check.uri;
    }
    if (!fileUri || fileState !== 'ACTIVE') {
      throw new Error(
        `Gemini File API failed to become ACTIVE for multimodal inspection (state=${fileState || 'UNKNOWN'}).`
      );
    }
    videoPart = {
      fileData: {
        fileUri,
        mimeType: 'video/mp4',
      },
    };
  }

  const sharedMediaParts: Part[] = [videoPart];
  for (const sp of spriteParts) {
    sharedMediaParts.push({ text: sp.label }, sp.part);
  }
  for (const ef of extractedFrames) {
    sharedMediaParts.push(
      { text: `Extracted Video Frame — ${ef.label}:` },
      { inlineData: { mimeType: 'image/jpeg', data: ef.base64Jpeg } }
    );
  }

  const allIssues: AutonomousQcIssue[] = [];
  const agentSummaries: FullGeminiInspectionResult['agentSummaries'] = [];
  const inspectedSceneSet = new Set<number>();
  const modelsUsedSet = new Set<string>();
  let continuityPassed = true;

  try {
    for (const spec of SPECIALISED_AGENTS) {
      if (onStageChange) {
        await onStageChange(spec.stageLabel);
      }

      const focusNote =
        targetSceneIndices && targetSceneIndices.length > 0
          ? `FOCUS MODE: Re-inspect Scenes ${targetSceneIndices.map((i) => formatSceneId(i)).join(', ')} AND check neighboring continuity with adjacent scenes across the full video.`
          : `Inspect the ENTIRE rendered video from 00:00 to the final frame across all ${shots.length} scenes.`;

      const promptText = `${spec.instructions}

${focusNote}

STRICT REPORTING RULES:
- Never generate vague feedback such as "improve animation" or "make scene better".
- Every single issue MUST pinpoint the exact sceneNumber (1..${shots.length}), exact timestamp range ("MM:SS–MM:SS" + startSec/endSec), exact visual/audio evidence observed in the rendered video, expectedResult, specific actionable recommendedCorrection, and whether autoRepairable is true/false.
- Use severity "Critical" for broken video, missing main scene/character, species flip, unreadable/missing required story beat, or dead audio; "High" for outfit/appearance inconsistency, missing required prop/environment element, frozen scene, out-of-frame speaker, bad lip-sync, or off-screen captions; "Medium" for minor timing/framing polish; "Low" for subtle aesthetic suggestions.
- Only flag genuine problems actually visible/audible in the rendered MP4 and extracted frames! If a category has zero real defects, return issues: [] and a high score (95-100).

PRODUCTION REFERENCE DATA:
${contextText}`;

      const { raw, usedModel } = await withGeminiRetry(
        `qcAgent[${spec.id}]`,
        async (_attempt, model) => {
          const response = await ai.models.generateContent({
            model,
            contents: [{ text: promptText }, ...sharedMediaParts],
            config: {
              responseMimeType: 'application/json',
              responseSchema: AGENT_RESPONSE_SCHEMA,
            },
          });
          const parsed = parseJsonFromGeminiResponse<GeminiAgentRawResponse>(response);
          if (!parsed.data) {
            throw new Error(
              `${spec.name} returned empty JSON (${parsed.blockReason || parsed.finishReason || 'unknown'}).`
            );
          }
          return { raw: parsed.data, usedModel: model };
        },
        { maxAttempts: 3, maxNonRateLimitAttempts: 2 }
      );
      modelsUsedSet.add(usedModel);

      if (raw.continuityPassed === false) continuityPassed = false;
      for (const sn of raw.inspectedSceneNumbers || []) {
        if (sn >= 1 && sn <= shots.length) inspectedSceneSet.add(sn - 1);
      }
      // If Gemini reviewed the full video, count covered target or all scenes when valid response returned
      if (targetSceneIndices?.length) {
        for (const ti of targetSceneIndices) inspectedSceneSet.add(ti);
      } else if ((raw.inspectedSceneNumbers || []).length === 0) {
        for (let i = 0; i < shots.length; i++) inspectedSceneSet.add(i);
      }

      const mappedIssues: AutonomousQcIssue[] = (raw.issues || []).map((iss, idx) => {
        const clampedSceneIdx = Math.max(
          0,
          Math.min(shots.length - 1, (Number(iss.sceneNumber) || 1) - 1)
        );
        const shot = shots[clampedSceneIdx];
        const fallbackStart = shot ? shot.startFrame / fps : 0;
        const fallbackEnd = shot ? shot.endFrame / fps : fallbackStart + 2;
        const startSec = Number.isFinite(iss.startSec) ? Math.max(0, Number(iss.startSec.toFixed(2))) : fallbackStart;
        const endSec = Number.isFinite(iss.endSec)
          ? Math.max(startSec, Number(iss.endSec.toFixed(2)))
          : fallbackEnd;
        const ts =
          iss.timestamp && /^\d{2}:\d{2}[–-]\d{2}:\d{2}$/.test(iss.timestamp.trim())
            ? iss.timestamp.trim().replace('-', '–')
            : formatTimestampRange(startSec, endSec);

        return {
          id: `${spec.id}-${clampedSceneIdx}-${idx}-r${round}`,
          sceneId: formatSceneId(clampedSceneIdx),
          sceneIndex: clampedSceneIdx,
          timestamp: ts,
          startSec,
          endSec,
          category: spec.category,
          severity: iss.severity || 'Medium',
          description: iss.description.trim(),
          expectedResult: iss.expectedResult.trim(),
          recommendedCorrection: iss.recommendedCorrection.trim(),
          subsystem: categoryToSubsystem(spec.category),
          autoRepairable: Boolean(iss.autoRepairable),
          status: 'detected',
          detectedInRound: round,
          inspectorAgent: spec.name,
        };
      });

      allIssues.push(...mappedIssues);
      agentSummaries.push({
        agent: spec.name,
        category: spec.category,
        score: Math.max(0, Math.min(100, Math.round(raw.score ?? 100))),
        issueCount: mappedIssues.length,
        summary: raw.agentSummary || `${spec.name} completed.`,
      });
    }
  } finally {
    if (uploadedFileName) {
      await ai.files.delete({ name: uploadedFileName }).catch(() => undefined);
    }
  }

  // Merge deterministic geometry/camera/motion cross-checks for scenes in scope
  const detIssues = deterministicIssuesToAutonomous(project, round).filter((di) =>
    targetSceneIndices?.length ? targetSceneIndices.includes(di.sceneIndex) : true
  );
  for (const di of detIssues) {
    const duplicate = allIssues.some(
      (aiIssue) =>
        aiIssue.sceneIndex === di.sceneIndex &&
        aiIssue.category === di.category &&
        (aiIssue.severity === di.severity || aiIssue.description.toLowerCase().includes(di.description.slice(0, 18).toLowerCase()))
    );
    if (!duplicate) {
      allIssues.push(di);
    }
  }

  return {
    issues: allIssues,
    agentSummaries,
    continuityPassed,
    inspectedSceneIndices: Array.from(inspectedSceneSet).sort((a, b) => a - b),
    extractedFrameCount: extractedFrames.length,
    extractedSuspiciousTimestampsSec: extractedFrames
      .filter((ef) => ef.label.startsWith('Suspicious timestamp'))
      .map((ef) => ef.timestampSec),
    attachedSpriteCount: spriteParts.length,
    modelsUsed: Array.from(modelsUsedSet),
  };
}
