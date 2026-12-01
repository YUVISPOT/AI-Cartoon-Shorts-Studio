import type { BlenderEngine, BlenderQualityPreset } from './types';

export type RenderFrameStep = 1 | 2;

export interface FrameCopyPair {
  src: number;
  dst: number;
}

export interface FrameRenderPlan {
  rangeStart: number;
  rangeEnd: number;
  frameStep: RenderFrameStep;
  renderFrames: number[];
  copyPairs: FrameCopyPair[];
  /** Number of unique frames actually rendered by Blender/WebGL */
  uniqueCount: number;
  /** Total output frames in range including copied step frames */
  totalCount: number;
}

export interface BlenderEngineOptimizationProfile {
  usePersistentData: boolean;
  motionBlurEnabled: boolean;
  cyclesMaxBounces: number;
  cyclesDiffuseBounces: number;
  cyclesGlossyBounces: number;
  cyclesTransmissionBounces: number;
  cyclesVolumeBounces: number;
  cyclesTransparentMaxBounces: number;
  cyclesAdaptiveThreshold: number;
  cyclesSampleClampIndirect: number;
  cyclesCaustics: boolean;
  cyclesPreferOptixDenoiser: boolean;
  eeveeUseRaytracing: boolean;
  eeveeUseGtao: boolean;
  eeveeShadowRayCount: number;
  eeveeShadowStepCount: number;
  eeveeTaaSamples: number;
  terrainNoiseDetail: number;
}

export function normalizeFrameStep(raw: unknown, fallback: RenderFrameStep = 2): RenderFrameStep {
  if (raw === 1 || raw === '1') return 1;
  if (raw === 2 || raw === '2') return 2;
  return fallback;
}

/**
 * Plans which frames need to be actively rendered vs copied from the preceding
 * rendered frame within the same shot ("On-2s" cartoon cadence).
 *
 * Shot start frames are always rendered fresh so camera cuts and scene changes
 * never smear across shot boundaries, and skipped runs are bounded to 1 copied
 * frame (2 total frames = 0.066s @ 30fps) so FFmpeg freezedetect never triggers.
 */
export function planFrameRenderIndices(
  totalFrames: number,
  shots: ReadonlyArray<{ startFrame: number; endFrame: number }> = [],
  frameStep: number = 2,
  frameStart = -1,
  frameEnd = -1
): FrameRenderPlan {
  const safeTotal = Math.max(1, Math.floor(totalFrames || 1));
  const step: RenderFrameStep = frameStep >= 2 ? 2 : 1;
  const rStart = frameStart >= 0 ? Math.min(safeTotal - 1, Math.floor(frameStart)) : 0;
  const rEnd = frameEnd >= 0 ? Math.min(safeTotal - 1, Math.max(rStart, Math.floor(frameEnd))) : safeTotal - 1;
  const totalCount = Math.max(1, rEnd - rStart + 1);

  if (step === 1) {
    const renderFrames: number[] = [];
    for (let f = rStart; f <= rEnd; f++) {
      renderFrames.push(f);
    }
    return {
      rangeStart: rStart,
      rangeEnd: rEnd,
      frameStep: 1,
      renderFrames,
      copyPairs: [],
      uniqueCount: renderFrames.length,
      totalCount,
    };
  }

  const shotStarts = new Set<number>();
  const sortedShots = [...shots].sort((a, b) => a.startFrame - b.startFrame);
  for (const s of sortedShots) {
    const sf = Math.floor(s.startFrame);
    if (sf >= 0 && sf < safeTotal) shotStarts.add(sf);
  }

  const resolveShotStart = (f: number): number => {
    for (const s of sortedShots) {
      if (f >= s.startFrame && f < s.endFrame) return Math.floor(s.startFrame);
    }
    return rStart;
  };

  const renderFrames: number[] = [];
  const copyPairs: FrameCopyPair[] = [];
  let lastRendered: number | null = null;

  for (let f = rStart; f <= rEnd; f++) {
    const isBoundary = f === rStart || shotStarts.has(f);
    const shotBase = resolveShotStart(f);
    const shouldRender = isBoundary || lastRendered === null || (f - shotBase) % 2 === 0;

    if (shouldRender || lastRendered === null) {
      renderFrames.push(f);
      lastRendered = f;
    } else {
      copyPairs.push({ src: lastRendered, dst: f });
    }
  }

  return {
    rangeStart: rStart,
    rangeEnd: rEnd,
    frameStep: 2,
    renderFrames,
    copyPairs,
    uniqueCount: renderFrames.length,
    totalCount,
  };
}

export function resolveBlenderEngineOptimization(params: {
  engine: BlenderEngine;
  qualityPreset: BlenderQualityPreset;
  samples: number;
  motionBlurEnabled?: boolean;
}): BlenderEngineOptimizationProfile {
  const { qualityPreset, samples, motionBlurEnabled = false } = params;
  const isHigh = qualityPreset === 'high';
  const isDraft = qualityPreset === 'draft';

  return {
    usePersistentData: true,
    motionBlurEnabled: Boolean(motionBlurEnabled),
    cyclesMaxBounces: isHigh ? 3 : 2,
    cyclesDiffuseBounces: 1,
    cyclesGlossyBounces: 1,
    cyclesTransmissionBounces: 1,
    cyclesVolumeBounces: 0,
    cyclesTransparentMaxBounces: 4,
    cyclesAdaptiveThreshold: isHigh ? 0.035 : isDraft ? 0.055 : 0.045,
    cyclesSampleClampIndirect: 3.0,
    cyclesCaustics: false,
    cyclesPreferOptixDenoiser: true,
    eeveeUseRaytracing: isHigh,
    eeveeUseGtao: !isDraft,
    eeveeShadowRayCount: isHigh ? 2 : 1,
    eeveeShadowStepCount: isHigh ? 6 : 4,
    eeveeTaaSamples: Math.max(4, isDraft ? Math.min(16, Math.round(samples)) : Math.round(samples)),
    terrainNoiseDetail: 2.5,
  };
}
