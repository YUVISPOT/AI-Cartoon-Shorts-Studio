import type { BlenderEngine, BlenderQualityPreset, BlenderResolution } from './types';

export interface QualityPresetSpec {
  id: BlenderQualityPreset;
  label: string;
  description: string;
  eeveeSamples: number;
  cyclesSamples: number;
  resolution: BlenderResolution;
}

export const BLENDER_QUALITY_PRESETS: Record<BlenderQualityPreset, QualityPresetSpec> = {
  draft: {
    id: 'draft',
    label: 'Draft (Recommended Start)',
    description: 'Conservative test default · 540×960 · EEVEE 16 samples · low VRAM',
    eeveeSamples: 16,
    cyclesSamples: 24,
    resolution: '540x960',
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    description: '8GB RAM / RTX 2050 HD · 720×1280 · EEVEE 32 samples',
    eeveeSamples: 32,
    cyclesSamples: 48,
    resolution: '720x1280',
  },
  high: {
    id: 'high',
    label: 'High Quality',
    description: 'Full 1080×1920 · 64+ samples',
    eeveeSamples: 64,
    cyclesSamples: 96,
    resolution: '1080x1920',
  },
};

export function resolvePresetSettings(
  preset: BlenderQualityPreset,
  engine: BlenderEngine
): { samples: number; resolution: BlenderResolution } {
  const spec = BLENDER_QUALITY_PRESETS[preset] || BLENDER_QUALITY_PRESETS.draft;
  return {
    samples: engine === 'CYCLES' ? spec.cyclesSamples : spec.eeveeSamples,
    resolution: spec.resolution,
  };
}

export function recommendPresetForHardware(ramGb?: number | null): BlenderQualityPreset {
  if (typeof ramGb === 'number' && ramGb > 12) {
    return 'balanced';
  }
  return 'draft';
}
