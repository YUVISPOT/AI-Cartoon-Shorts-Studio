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
  | 'crowd.reduceCount'
  | 'crowd.moveAway'
  | 'landmark.offset'
  | 'transition.shorten'
  | 'shot.swapOrder';

export const QA_FIX_ACTION_LIST: readonly QaFixActionType[] = [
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
  'crowd.reduceCount',
  'crowd.moveAway',
  'landmark.offset',
  'transition.shorten',
  'shot.swapOrder',
];

export const QA_FIX_ACTION_TYPES: ReadonlySet<QaFixActionType> = new Set<QaFixActionType>(
  QA_FIX_ACTION_LIST
);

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
  | 'composition'
  | 'audio';

export interface PreviewQaIssue {
  shotIndex: number;
  frame: number;
  severity: 'error' | 'warning';
  code: string;
  evidence: string;
  fixAction: QaFixAction;
  shotId?: string;
  category?: PreviewQaCategory;
  source?: 'layer_a' | 'layer_b' | 'human' | 'audio_qa';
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

export interface LayerBDisagreement {
  shotIndex: number;
  category: PreviewQaCategory;
  evidence: string;
  layerAReason: string;
}

export interface LayerBReviewResult {
  issues: PreviewQaIssue[];
  disagreements: LayerBDisagreement[];
  rawResponseText: string;
  usedMock: boolean;
  elapsedMs: number;
}

export interface QaIterationRecord {
  iteration: number;
  score: number;
  errorCount: number;
  warningCount: number;
  issuesFound: number;
  issuesFixed: number;
  secondsSpent: number;
  reverted: boolean;
  snapshotVersionId?: string;
  summary: string;
}

export interface QaFixedIssueRecord extends PreviewQaIssue {
  fixedAtIteration: number;
  appliedAction: QaFixAction;
  description?: string;
}

export interface QaHumanNoteRecord {
  id: string;
  text: string;
  shotIndex?: number;
  createdAt: string;
  actions: QaFixAction[];
  lessonRule?: string;
  lessonId?: string;
}

export interface QaLesson {
  id: string;
  rule: string;
  note: string;
  projectId?: string;
  shotIndex?: number;
  category?: PreviewQaCategory;
  createdAt: string;
  updatedAt: string;
  usesCount: number;
}

export type PreviewQaStopReason =
  | 'score_threshold'
  | 'max_iterations'
  | 'no_improvement'
  | 'human_feedback';

export interface PreviewQaContactSheetMeta {
  sheetIndex: number;
  shotRange: [number, number];
  width: number;
  height: number;
  url: string;
}

export interface PreviewQaState {
  runAt: string;
  finalScore: number;
  errorCount: number;
  warningCount: number;
  passed: boolean;
  iterationsRun: number;
  stoppedReason: PreviewQaStopReason;
  bestVersionId?: string;
  contactSheets: PreviewQaContactSheetMeta[];
  iterationTable: QaIterationRecord[];
  fixedIssues: QaFixedIssueRecord[];
  openIssues: PreviewQaIssue[];
  openIssuesSummary?: string[];
  nextStepPrompt?: string;
  humanNotes: QaHumanNoteRecord[];
  disagreements: string[];
  elapsedMs: number;
}
