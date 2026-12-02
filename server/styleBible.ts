import { Type } from '@google/genai';
import path from 'node:path';
import { harmonizeEnvironmentSpec, harmonizeProceduralModel } from '../src/engine/procedural3d';
import { createDefaultArtDirectionLock } from '../src/engine/scriptAnalysis';
import type { ArtDirectionLock, Project, StyleBible, StyleBibleReferenceImage } from '../src/shared/types';
import { syncCharacterBibleWithPlan } from './characterModels';
import { getAiClient } from './gemini';
import { atomicWriteFile } from './renderer';
import { ensureProjectDirs, getProject, saveProject } from './storage';

export const STYLE_PRESETS: Record<string, Omit<StyleBible, 'analyzedAt' | 'referenceImages' | 'source'>> = {
  toon_short: {
    summary:
      'Locked vertical cartoon short look: 2D bean-head characters (~0.94 h/w, 3.5-head adults, 0.055 stick limbs, dot hands, dark plum #241726 ink, 0.93 face brightness, zero blush/eye highlights) in a lit painted 3D world with #030303 silhouette ink.',
    paletteHex: ['#241726', '#030303', '#385F8C', '#D97706', '#E7D7B8'],
    outlineWeightPx: 3,
    contrastLevel: 'balanced',
    shadowSoftness: 1.4,
    lightingMood: 'Lit painted 3D key light with #030303 world silhouettes and 0.93 face brightness',
    proportionPreset: 'storybook_3_5_head',
    surfaceStyle: 'storybook_painted',
    captionPlacement: 'lower_third',
  },
  storybook_warm: {
    summary: 'Warm hand-painted 2D storybook characters grounded inside atmospheric 3D lighting.',
    paletteHex: ['#E59F52', '#2E435A', '#F2DFC4', '#8B4A2F', '#4A6E4E'],
    outlineWeightPx: 3,
    contrastLevel: 'balanced',
    shadowSoftness: 1.6,
    lightingMood: 'Warm golden key light with teal ambient bounce',
    proportionPreset: 'storybook_3_5_head',
    surfaceStyle: 'storybook_painted',
    captionPlacement: 'lower_third',
  },
  crisp_cel: {
    summary: 'Crisp high-contrast 2D cel-shaded sprites with bold ink outlines and clean 3D read.',
    paletteHex: ['#F7C948', '#1F2937', '#F9FAFB', '#D9483B', '#2B6CB0'],
    outlineWeightPx: 4,
    contrastLevel: 'high_contrast',
    shadowSoftness: 1.1,
    lightingMood: 'High-clarity three-point studio cartoon rim lighting',
    proportionPreset: 'classic_toon',
    surfaceStyle: 'crisp_hd_toon',
    captionPlacement: 'lower_third',
  },
  noir_ink: {
    summary: 'Atmospheric low-key chiaroscuro lighting with muted ochre highlights and bold charcoal ink.',
    paletteHex: ['#1A1D24', '#C88D48', '#5B6475', '#E2D4B7', '#7A302B'],
    outlineWeightPx: 4,
    contrastLevel: 'noir',
    shadowSoftness: 2.2,
    lightingMood: 'Dramatic practical key light paired with cool slate shadows',
    proportionPreset: 'heroic_4_head',
    surfaceStyle: 'cinematic_film',
    captionPlacement: 'bottom_center',
  },
};

export function createDefaultStyleBible(presetKey = 'toon_short'): StyleBible {
  const base = STYLE_PRESETS[presetKey] || STYLE_PRESETS.toon_short;
  return {
    ...base,
    analyzedAt: new Date().toISOString(),
    source: 'preset',
    referenceImages: [],
  };
}

export function syncStyleBibleToArtDirection(project: Project, styleBible: StyleBible): Project {
  const baseLock: ArtDirectionLock =
    project.artDirectionLock ||
    createDefaultArtDirectionLock(
      project.analysis?.eraLabel || 'Period Storyboard',
      project.analysis?.timeOfDay || 'day'
    );

  const isToonShort =
    styleBible.paletteHex?.some((hex) => hex.toUpperCase() === '#241726') &&
    styleBible.paletteHex?.some((hex) => hex.toUpperCase() === '#030303');
  const nextLock: ArtDirectionLock = {
    ...baseLock,
    locked: true,
    artStyle: isToonShort
      ? 'toon_short'
      : styleBible.contrastLevel === 'noir'
        ? 'noir_ink_cartoon'
        : styleBible.surfaceStyle === 'storybook_painted'
          ? '2d_cartoon_storybook'
          : 'vintage_cel',
    outlinePx: styleBible.outlineWeightPx,
    paletteHex: styleBible.paletteHex,
    lightingStyle: styleBible.lightingMood,
    proportionPreset: styleBible.proportionPreset,
    stylePrompt: styleBible.summary,
  };

  project.styleBible = styleBible;
  project.artDirectionLock = nextLock;

  if (project.propSpecs?.length) {
    project.propSpecs = project.propSpecs.map((p) =>
      p.modelSpec ? { ...p, modelSpec: harmonizeProceduralModel(p.modelSpec, nextLock) } : p
    );
  }
  if (project.environmentBlueprints?.length) {
    project.environmentBlueprints = project.environmentBlueprints.map((bp) =>
      bp.customEnvironment
        ? { ...bp, customEnvironment: harmonizeEnvironmentSpec(bp.customEnvironment, nextLock) }
        : bp
    );
  }

  if (project.shotPlan) {
    const tex = project.shotPlan.artDirection?.texture;
    project.shotPlan = {
      ...project.shotPlan,
      artDirectionLock: nextLock,
      customEnvironment: project.shotPlan.customEnvironment
        ? harmonizeEnvironmentSpec(project.shotPlan.customEnvironment, nextLock)
        : project.shotPlan.customEnvironment,
      proceduralModels: project.shotPlan.proceduralModels?.map((m) => harmonizeProceduralModel(m, nextLock)),
      artDirection: {
        ...project.shotPlan.artDirection,
        texture: {
          surfaceStyle: styleBible.surfaceStyle,
          microRelief: tex?.microRelief ?? 1.0,
          materialContrast: styleBible.contrastLevel === 'high_contrast' ? 1.25 : 1.0,
          inkWeight: Math.max(0.7, Math.min(1.6, styleBible.outlineWeightPx / 3)),
          fillLightBoost: tex?.fillLightBoost ?? 1.0,
          specularBoost: tex?.specularBoost ?? 1.0,
          warmthShift: tex?.warmthShift ?? 0,
          shadowSoftness: styleBible.shadowSoftness,
          ...tex,
        },
      },
    };
    project.characterBible = syncCharacterBibleWithPlan(project, project.shotPlan);
  }

  return project;
}

export async function analyzeStyleBibleFromUpload(params: {
  projectId: string;
  imageBuffer?: Buffer;
  fileName?: string;
  mimeType?: string;
  presetKey?: string;
  manualOverride?: Partial<StyleBible>;
}): Promise<Project> {
  let project = await getProject(params.projectId);
  if (!project) throw new Error('Project not found');

  const paths = await ensureProjectDirs(project.id);
  const now = new Date().toISOString();
  const existingRefs: StyleBibleReferenceImage[] = [...(project.styleBible?.referenceImages || [])];

  let refImageUrl: string | undefined;
  if (params.imageBuffer && params.imageBuffer.length > 0) {
    const safeExt = (path.extname(params.fileName || '.png') || '.png').toLowerCase().replace(/[^a-z0-9.]/g, '');
    const savedName = `style_ref_${Date.now().toString(36)}${safeExt || '.png'}`;
    await atomicWriteFile(path.join(paths.lookDevDir, savedName), params.imageBuffer);
    refImageUrl = `/api/projects/${encodeURIComponent(project.id)}/lookdev/${encodeURIComponent(savedName)}`;
    existingRefs.unshift({
      id: `ref-${Date.now().toString(36)}`,
      fileName: params.fileName || savedName,
      url: refImageUrl,
      uploadedAt: now,
    });
  }

  const presetKey = params.presetKey || 'toon_short';
  const presetBase = STYLE_PRESETS[presetKey] || STYLE_PRESETS.toon_short;
  let analyzedBible: StyleBible = {
    ...presetBase,
    ...project.styleBible,
    ...(params.presetKey ? presetBase : {}),
    analyzedAt: now,
    source: params.imageBuffer ? 'reference_screenshot' : params.presetKey ? 'preset' : 'manual',
    referenceImages: existingRefs.slice(0, 6),
    ...(params.manualOverride || {}),
  };

  if (params.imageBuffer && params.imageBuffer.length > 0 && process.env.GEMINI_API_KEY?.trim()) {
    try {
      const ai = getAiClient();
      const model = process.env.GEMINI_TEXT_MODEL?.trim() || 'gemini-4-hydrogen';
      const mime = params.mimeType && params.mimeType.startsWith('image/') ? params.mimeType : 'image/png';
      const resp = await ai.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: { mimeType: mime, data: params.imageBuffer.toString('base64') } },
              {
                text: `Analyze this cartoon style reference image and extract a cohesive Style Bible for a hybrid 2D-character / 3D-Blender-environment short film titled "${project.title}". Return exact hex colors, ink outline weight (2-5), contrast level, shadow softness (0.8-3.0), surface style, proportion preset, lighting mood, and concise summary.`,
              },
            ],
          },
        ],
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              paletteHex: { type: Type.ARRAY, items: { type: Type.STRING } },
              outlineWeightPx: { type: Type.NUMBER },
              contrastLevel: { type: Type.STRING },
              shadowSoftness: { type: Type.NUMBER },
              lightingMood: { type: Type.STRING },
              proportionPreset: { type: Type.STRING },
              surfaceStyle: { type: Type.STRING },
              captionPlacement: { type: Type.STRING },
            },
            required: ['summary', 'paletteHex', 'outlineWeightPx', 'lightingMood'],
          },
        },
      });
      const parsed = JSON.parse(resp.text || '{}') as Partial<StyleBible>;
      const validContrast =
        parsed.contrastLevel === 'soft' ||
        parsed.contrastLevel === 'balanced' ||
        parsed.contrastLevel === 'high_contrast' ||
        parsed.contrastLevel === 'noir'
          ? parsed.contrastLevel
          : analyzedBible.contrastLevel;
      const validProp =
        parsed.proportionPreset === 'storybook_3_5_head' ||
        parsed.proportionPreset === 'heroic_4_head' ||
        parsed.proportionPreset === 'classic_toon'
          ? parsed.proportionPreset
          : analyzedBible.proportionPreset;
      const validSurface =
        parsed.surfaceStyle === 'storybook_painted' ||
        parsed.surfaceStyle === 'crisp_hd_toon' ||
        parsed.surfaceStyle === 'weathered_natural' ||
        parsed.surfaceStyle === 'cinematic_film'
          ? parsed.surfaceStyle
          : analyzedBible.surfaceStyle;
      const validCap =
        parsed.captionPlacement === 'lower_third' ||
        parsed.captionPlacement === 'bottom_center' ||
        parsed.captionPlacement === 'top_safe'
          ? parsed.captionPlacement
          : analyzedBible.captionPlacement;

      const palette = Array.isArray(parsed.paletteHex)
        ? parsed.paletteHex.filter((h) => /^#[0-9a-f]{6}$/i.test(String(h))).slice(0, 6)
        : analyzedBible.paletteHex;

      analyzedBible = {
        analyzedAt: now,
        source: 'reference_screenshot',
        summary: parsed.summary?.trim() || analyzedBible.summary,
        paletteHex: palette.length >= 3 ? palette : analyzedBible.paletteHex,
        outlineWeightPx: Math.max(1, Math.min(6, Math.round(Number(parsed.outlineWeightPx) || analyzedBible.outlineWeightPx))),
        contrastLevel: validContrast,
        shadowSoftness: Math.max(0.8, Math.min(3.2, Number(parsed.shadowSoftness) || analyzedBible.shadowSoftness)),
        lightingMood: parsed.lightingMood?.trim() || analyzedBible.lightingMood,
        proportionPreset: validProp,
        surfaceStyle: validSurface,
        captionPlacement: validCap,
        referenceImages: existingRefs.slice(0, 6),
      };
    } catch (err) {
      console.warn(
        `[style-bible] Multimodal Gemini analysis fell back cleanly (${err instanceof Error ? err.message : String(err)})`
      );
    }
  }

  project = syncStyleBibleToArtDirection(project, analyzedBible);
  await saveProject(project);
  return project;
}
