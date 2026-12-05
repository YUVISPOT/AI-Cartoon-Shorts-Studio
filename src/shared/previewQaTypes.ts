export type QaFixActionType =
  | 'camera.pullBack'
  | 'camera.pushIn'
  | 'camera.changeShotType'
  | 'actor.move'
  | 'actor.changePose'
  | 'actor.changeExpression'
  | 'object.move'
  | 'object.remove'
  | 'object.replace'
  | 'crowd.changeRole'
  | 'landmark.offset'
  | 'transition.shorten'
  | 'shot.swapOrder';

export const QA_FIX_ACTION_TYPES: ReadonlySet<QaFixActionType> = new Set<QaFixActionType>([
  'camera.pullBack',
  'camera.pushIn',
  'camera.changeShotType',
  'actor.move',
  'actor.changePose',
  'actor.changeExpression',
  'object.move',
  'object.remove',
  'object.replace',
  'crowd.changeRole',
  'landmark.offset',
  'transition.shorten',
  'shot.swapOrder',
]);

export interface QaFixAction {
  type: QaFixActionType;
  shotIndex: number;
  params?: Record<string, unknown>;
  reason?: string;
}

export type PreviewQaCategory =
  | 'geometry'
  | 'framing'
  | 'caption'
  | 'motion'
  | 'blur'
  | 'continuity'
  | 'crowd'
  | 'story'
  | 'composition';

export interface PreviewQaIssue {
  shotIndex: number;
  frame: number;
  severity: 'error' | 'warning';
  code: string;
  evidence: string;
  fixAction: QaFixAction;
  shotId?: string;
  category?: PreviewQaCategory;
  source?: 'layer_a' | 'layer_b' | 'human';
}

export type PreviewSampleLabel = 'start' | '25%' | '50%' | '75%' | 'end';

export interface SampledFrameInfo {
  sampleIndex: number;
  label: PreviewSampleLabel;
  frame: number;
  width: number;
  height: number;
  filePath?: string;
  byteLength: number;
}

export interface ShotStartEndPixelDiff {
  frame0: number;
  frame4: number;
  meanAbsDiff: number; // normalized 0..1 across RGB channels
  changedFraction: number; // fraction 0..1 of pixels with channel diff > threshold
  maxChannelDiff: number; // 0..1
}

export interface SampledShotPreview {
  shotIndex: number;
  shotId: string;
  title: string;
  narration: string;
  frames: SampledFrameInfo[];
  startEndPixelDiff?: ShotStartEndPixelDiff;
}

export interface PreviewContactSheet {
  sheetIndex: number;
  shotRange: [number, number]; // 0-based inclusive start..end shotIndex
  width: number;
  height: number;
  cols: number;
  rows: number;
  filePath?: string;
  jpegBase64?: string;
}

export interface PreviewSampleResult {
  projectId: string;
  width: number;
  height: number;
  elapsedMs: number;
  shots: SampledShotPreview[];
  contactSheets: PreviewContactSheet[];
  frameBuffers?: Map<string, Buffer>; // key `${shotIndex}:${sampleIndex}`
}

export interface LayerADeterministicReport {
  passed: boolean;
  errorCount: number;
  warningCount: number;
  score: number;
  issues: PreviewQaIssue[];
  checksRun: string[];
  blurCoverageFraction: number;
  summary: string;
}
