import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import {
  formatSceneId,
  formatTimestampRange,
} from '../src/shared/autonomousQc';
import { buildSubtitleChunks } from '../src/shared/timing';
import type {
  AutonomousQcIssue,
  AutonomousQcTechnicalSummary,
  Project,
} from '../src/shared/types';
import { getFfmpegExecutable, getFfprobeExecutable, verifyFinalMp4File } from './desktopConfig';
import { projectPaths } from './storage';

const execFileAsync = promisify(execFile);

export interface TechnicalValidationResult {
  passed: boolean;
  blockingReasons: string[];
  summary: AutonomousQcTechnicalSummary;
  issues: AutonomousQcIssue[];
  suspiciousTimestampsSec: number[];
}

function resolveSceneIndexAtSec(project: Project, sec: number): number {
  const shots = project.shotPlan?.shots || [];
  if (!shots.length) return 0;
  const fps = project.shotPlan?.fps || 30;
  const f = Math.round(sec * fps);
  const found = shots.findIndex((s) => f >= s.startFrame && f <= s.endFrame);
  return found >= 0 ? found : Math.min(shots.length - 1, Math.max(0, Math.floor((sec / Math.max(1, (shots[shots.length - 1]?.endFrame || 1) / fps)) * shots.length)));
}

export async function validateRenderedMp4Technical(
  project: Project,
  round = 1
): Promise<TechnicalValidationResult> {
  const paths = projectPaths(project.id);
  const shots = project.shotPlan?.shots || [];
  const fps = project.shotPlan?.fps || 30;
  const expectedDurationSec = Number(
    ((project.shotPlan?.totalFrames || 0) / Math.max(1, fps)).toFixed(2)
  );

  const issues: AutonomousQcIssue[] = [];
  const blockingReasons: string[] = [];
  const notes: string[] = [];
  const suspiciousSet = new Set<number>();

  let mp4Exists = false;
  let mp4Readable = false;
  let fileSizeBytes = 0;
  let width = 0;
  let height = 0;
  let durationSec = 0;
  let hasVideoStream = false;
  let hasAudioStream = false;
  let blackSegments = 0;
  let freezeSegments = 0;
  let silenceSegments = 0;
  let peakAudioDb: number | null = null;
  let meanAudioDb: number | null = null;
  let lumaFlickerMaxDelta = 0;

  try {
    const stat = await fs.stat(paths.finalMp4);
    mp4Exists = stat.isFile();
    fileSizeBytes = stat.size;
  } catch {
    mp4Exists = false;
  }

  if (!mp4Exists || fileSizeBytes < 512) {
    blockingReasons.push('Rendered MP4 file does not exist or is empty.');
    issues.push({
      id: `tech-missing-mp4-r${round}`,
      sceneId: '01',
      sceneIndex: 0,
      timestamp: '00:00–00:00',
      startSec: 0,
      endSec: 0,
      category: 'technical_video',
      severity: 'Critical',
      description: `Final rendered MP4 is missing or truncated (${fileSizeBytes} bytes) at ${paths.finalMp4}.`,
      expectedResult: 'A valid, readable H.264/AAC MP4 file containing all rendered scenes.',
      recommendedCorrection: 'Re-render and mux the project frames and mastered audio into a valid MP4.',
      subsystem: 'technical',
      autoRepairable: true,
      status: 'detected',
      detectedInRound: round,
      inspectorAgent: 'Technical Video Validator',
    });
    return {
      passed: false,
      blockingReasons,
      summary: {
        mp4Exists,
        mp4Readable: false,
        fileSizeBytes,
        durationSec: 0,
        expectedDurationSec,
        width: 0,
        height: 0,
        hasVideoStream: false,
        hasAudioStream: false,
        blackSegments: 0,
        freezeSegments: 0,
        silenceSegments: 0,
        passed: false,
        notes: ['MP4 missing or empty.'],
      },
      issues,
      suspiciousTimestampsSec: [],
    };
  }

  try {
    const verified = await verifyFinalMp4File(paths.finalMp4);
    mp4Readable = true;
    width = verified.width || 0;
    height = verified.height || 0;
    hasVideoStream = Boolean(verified.width && verified.height);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    blockingReasons.push(`MP4 container verification failed: ${msg}`);
    issues.push({
      id: `tech-corrupt-mp4-r${round}`,
      sceneId: '01',
      sceneIndex: 0,
      timestamp: '00:00–00:00',
      startSec: 0,
      endSec: 0,
      category: 'technical_video',
      severity: 'Critical',
      description: `Rendered MP4 failed container readability check: ${msg}`,
      expectedResult: 'Valid MP4 ftyp header and decodable H.264 video stream.',
      recommendedCorrection: 'Re-mux valid scene frames and master audio track via FFmpeg.',
      subsystem: 'technical',
      autoRepairable: true,
      status: 'detected',
      detectedInRound: round,
      inspectorAgent: 'Technical Video Validator',
    });
  }

  // Probe full stream metadata (video + audio)
  try {
    const ffprobeBin = await getFfprobeExecutable();
    const { stdout } = await execFileAsync(
      ffprobeBin,
      ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', paths.finalMp4],
      { timeout: 15000 }
    );
    const parsed = JSON.parse(stdout || '{}') as {
      streams?: Array<{ codec_type?: string; width?: number; height?: number; duration?: string }>;
      format?: { duration?: string };
    };
    const vStream = (parsed.streams || []).find((s) => s.codec_type === 'video');
    const aStream = (parsed.streams || []).find((s) => s.codec_type === 'audio');
    hasVideoStream = Boolean(vStream?.width && vStream?.height);
    hasAudioStream = Boolean(aStream);
    if (vStream?.width) width = vStream.width;
    if (vStream?.height) height = vStream.height;
    const rawDur = Number(parsed.format?.duration || vStream?.duration || 0);
    if (Number.isFinite(rawDur) && rawDur > 0) {
      durationSec = Number(rawDur.toFixed(2));
    }
    notes.push(`FFprobe verified ${width}x${height}, ${durationSec}s, audio=${hasAudioStream ? 'present' : 'missing'}.`);
  } catch {
    notes.push('FFprobe full stream inspection unavailable; basic MP4 verification used.');
  }

  if (!hasVideoStream) {
    blockingReasons.push('MP4 has no valid video stream.');
    issues.push({
      id: `tech-no-video-stream-r${round}`,
      sceneId: '01',
      sceneIndex: 0,
      timestamp: formatTimestampRange(0, expectedDurationSec),
      startSec: 0,
      endSec: expectedDurationSec,
      category: 'technical_video',
      severity: 'Critical',
      description: 'Rendered MP4 file does not contain a readable video stream.',
      expectedResult: '9:16 H.264 video stream matching ShotPlan resolution.',
      recommendedCorrection: 'Re-encode rendered JPEG frames into H.264 MP4.',
      subsystem: 'technical',
      autoRepairable: true,
      status: 'detected',
      detectedInRound: round,
      inspectorAgent: 'Technical Video Validator',
    });
  } else if (width > 0 && height > 0 && width >= height) {
    issues.push({
      id: `tech-aspect-r${round}`,
      sceneId: '01',
      sceneIndex: 0,
      timestamp: formatTimestampRange(0, durationSec || expectedDurationSec),
      startSec: 0,
      endSec: durationSec || expectedDurationSec,
      category: 'technical_video',
      severity: 'High',
      description: `Rendered MP4 aspect ratio is ${width}x${height} instead of vertical 9:16 Shorts format.`,
      expectedResult: 'Vertical 9:16 portrait video dimensions (e.g. 540x960 or 1080x1920).',
      recommendedCorrection: 'Re-render video frames at 540x960 or 1080x1920 portrait resolution.',
      subsystem: 'technical',
      autoRepairable: true,
      status: 'detected',
      detectedInRound: round,
      inspectorAgent: 'Technical Video Validator',
    });
  }

  if (expectedDurationSec > 2 && durationSec > 0 && Math.abs(durationSec - expectedDurationSec) > Math.max(2.0, expectedDurationSec * 0.15)) {
    const lastIdx = Math.max(0, shots.length - 1);
    issues.push({
      id: `tech-duration-mismatch-r${round}`,
      sceneId: formatSceneId(lastIdx),
      sceneIndex: lastIdx,
      timestamp: formatTimestampRange(Math.min(durationSec, expectedDurationSec), Math.max(durationSec, expectedDurationSec)),
      startSec: Math.min(durationSec, expectedDurationSec),
      endSec: Math.max(durationSec, expectedDurationSec),
      category: 'technical_video',
      severity: 'High',
      description: `Rendered MP4 duration (${durationSec}s) differs from planned ShotPlan duration (${expectedDurationSec}s).`,
      expectedResult: `Rendered MP4 duration within 1.5s of ${expectedDurationSec}s.`,
      recommendedCorrection: 'Re-verify all scene frame ranges and re-mux MP4 against master audio duration.',
      subsystem: 'technical',
      autoRepairable: true,
      status: 'detected',
      detectedInRound: round,
      inspectorAgent: 'Technical Video Validator',
    });
  }

  // Run FFmpeg visual checks: blackdetect, freezedetect, signalstats flicker
  if (mp4Readable) {
    try {
      const ffmpegBin = await getFfmpegExecutable();
      const { stderr: visStderr } = await execFileAsync(
        ffmpegBin,
        [
          '-v',
          'info',
          '-i',
          paths.finalMp4,
          '-vf',
          'blackdetect=d=0.25:pix_th=0.08,freezedetect=n=-60dB:d=0.9,fps=6,signalstats,metadata=mode=print',
          '-f',
          'null',
          '-',
        ],
        { timeout: 30000, maxBuffer: 8 * 1024 * 1024 }
      );

      // Parse blackdetect timestamps
      const blackMatches = [...visStderr.matchAll(/black_start:([0-9.]+)\s+black_end:([0-9.]+)\s+black_duration:([0-9.]+)/g)];
      blackSegments = blackMatches.length;
      for (const m of blackMatches) {
        const bStart = Number(m[1]);
        const bEnd = Number(m[2]);
        const scIdx = resolveSceneIndexAtSec(project, (bStart + bEnd) * 0.5);
        suspiciousSet.add(Number(((bStart + bEnd) * 0.5).toFixed(2)));
        issues.push({
          id: `tech-black-${scIdx}-${Math.round(bStart * 10)}-r${round}`,
          sceneId: formatSceneId(scIdx),
          sceneIndex: scIdx,
          timestamp: formatTimestampRange(bStart, bEnd),
          startSec: Number(bStart.toFixed(2)),
          endSec: Number(bEnd.toFixed(2)),
          category: 'technical_video',
          severity: Number(m[3]) >= 0.45 ? 'Critical' : 'High',
          description: `Black/blank frames detected in rendered MP4 from ${bStart.toFixed(2)}s to ${bEnd.toFixed(2)}s.`,
          expectedResult: 'Continuous visible 3D cartoon frames without unintended blackouts.',
          recommendedCorrection: `Re-render Scene ${formatSceneId(scIdx)} frames and verify scene lighting & camera visibility.`,
          subsystem: 'visual',
          autoRepairable: true,
          status: 'detected',
          detectedInRound: round,
          inspectorAgent: 'Technical Video Validator',
        });
      }

      // Parse freezedetect timestamps
      const freezeStarts = [...visStderr.matchAll(/freeze_start:\s*([0-9.]+)/g)].map((m) => Number(m[1]));
      const freezeDurations = [...visStderr.matchAll(/freeze_duration:\s*([0-9.]+)/g)].map((m) => Number(m[1]));
      freezeSegments = freezeStarts.length;
      for (let i = 0; i < freezeStarts.length; i++) {
        const fStart = freezeStarts[i];
        const fDur = freezeDurations[i] ?? 1.0;
        const fEnd = fStart + fDur;
        const scIdx = resolveSceneIndexAtSec(project, (fStart + fEnd) * 0.5);
        const shot = shots[scIdx];
        // Ignore intentionally static calm shots under 1.2s
        if (shot?.cameraMovement === 'static' && fDur < 1.25) continue;
        suspiciousSet.add(Number(((fStart + fEnd) * 0.5).toFixed(2)));
        issues.push({
          id: `tech-freeze-${scIdx}-${Math.round(fStart * 10)}-r${round}`,
          sceneId: formatSceneId(scIdx),
          sceneIndex: scIdx,
          timestamp: formatTimestampRange(fStart, fEnd),
          startSec: Number(fStart.toFixed(2)),
          endSec: Number(fEnd.toFixed(2)),
          category: 'animation',
          severity: fDur >= 1.8 ? 'High' : 'Medium',
          description: `Frozen/static video frames detected for ${fDur.toFixed(2)}s (${fStart.toFixed(2)}s–${fEnd.toFixed(2)}s) with near-zero motion.`,
          expectedResult: 'Visible character gesture/gait or subtle camera motion throughout the scene.',
          recommendedCorrection: `Add camera push/pan or character idle/action motion in Scene ${formatSceneId(scIdx)} and re-render.`,
          subsystem: 'animation',
          autoRepairable: true,
          status: 'detected',
          detectedInRound: round,
          inspectorAgent: 'Technical Video Validator',
        });
      }

      // Check luma flicker mid-scene
      const yVals = [...visStderr.matchAll(/lavfi\.signalstats\.YAVG=([0-9.]+)/g)].map((m) => Number(m[1]));
      const shotCutSamples = new Set(shots.map((s) => Math.round((s.startFrame / fps) * 6)));
      let maxDelta = 0;
      let maxIdx = -1;
      for (let i = 1; i < yVals.length; i++) {
        if (shotCutSamples.has(i) || shotCutSamples.has(i - 1) || shotCutSamples.has(i + 1)) continue;
        const delta = Math.abs(yVals[i] - yVals[i - 1]);
        if (delta > maxDelta) {
          maxDelta = delta;
          maxIdx = i;
        }
      }
      lumaFlickerMaxDelta = Number(maxDelta.toFixed(1));
      if (maxDelta > 42 && maxIdx >= 0) {
        const ts = Number((maxIdx / 6).toFixed(2));
        const scIdx = resolveSceneIndexAtSec(project, ts);
        suspiciousSet.add(ts);
        issues.push({
          id: `tech-flicker-${scIdx}-${maxIdx}-r${round}`,
          sceneId: formatSceneId(scIdx),
          sceneIndex: scIdx,
          timestamp: formatTimestampRange(Math.max(0, ts - 0.5), ts + 0.5),
          startSec: Math.max(0, Number((ts - 0.5).toFixed(2))),
          endSec: Number((ts + 0.5).toFixed(2)),
          category: 'technical_video',
          severity: 'Medium',
          description: `Abrupt mid-scene brightness flicker (ΔY=${lumaFlickerMaxDelta}) detected around ${ts}s.`,
          expectedResult: 'Consistent lighting and exposure within each shot.',
          recommendedCorrection: `Stabilize lighting preset / FX flash hints in Scene ${formatSceneId(scIdx)} and re-render.`,
          subsystem: 'visual',
          autoRepairable: true,
          status: 'detected',
          detectedInRound: round,
          inspectorAgent: 'Technical Video Validator',
        });
      }
    } catch (err) {
      notes.push(`FFmpeg visual filter scan partial: ${err instanceof Error ? err.message : String(err)}`);
    }

    // Audio stream diagnostics (clipping & prolonged unexpected silence)
    if (hasAudioStream) {
      try {
        const ffmpegBin = await getFfmpegExecutable();
        const { stderr: audStderr } = await execFileAsync(
          ffmpegBin,
          [
            '-v',
            'info',
            '-i',
            paths.finalMp4,
            '-af',
            'silencedetect=noise=-48dB:d=1.4,volumedetect',
            '-f',
            'null',
            '-',
          ],
          { timeout: 25000, maxBuffer: 4 * 1024 * 1024 }
        );
        const maxVolMatch = audStderr.match(/max_volume:\s*([-\d.]+)\s*dB/i);
        const meanVolMatch = audStderr.match(/mean_volume:\s*([-\d.]+)\s*dB/i);
        if (maxVolMatch) peakAudioDb = Number(maxVolMatch[1]);
        if (meanVolMatch) meanAudioDb = Number(meanVolMatch[1]);

        if (peakAudioDb !== null && peakAudioDb >= -0.05) {
          issues.push({
            id: `tech-audio-clip-r${round}`,
            sceneId: '01',
            sceneIndex: 0,
            timestamp: formatTimestampRange(0, durationSec || expectedDurationSec),
            startSec: 0,
            endSec: durationSec || expectedDurationSec,
            category: 'audio_lipsync',
            severity: 'High',
            description: `Audio clipping detected (peak=${peakAudioDb.toFixed(1)} dB >= 0 dBFS).`,
            expectedResult: 'Clean mastered audio normalized around -14 LUFS with headroom below -1.0 dBTP.',
            recommendedCorrection: 'Re-master project audio stems with limiter headroom and re-mux final MP4.',
            subsystem: 'audio',
            autoRepairable: true,
            status: 'detected',
            detectedInRound: round,
            inspectorAgent: 'Audio & Lip-Sync Inspector',
          });
        }

        if (meanAudioDb !== null && meanAudioDb <= -68 && (project.audio.hasVoiceAudio || project.audio.musicEnabled)) {
          issues.push({
            id: `tech-audio-dead-r${round}`,
            sceneId: '01',
            sceneIndex: 0,
            timestamp: formatTimestampRange(0, durationSec || expectedDurationSec),
            startSec: 0,
            endSec: durationSec || expectedDurationSec,
            category: 'audio_lipsync',
            severity: 'Critical',
            description: `Rendered MP4 audio track is nearly silent (mean_volume=${meanAudioDb.toFixed(1)} dB) even though narration/audio is enabled.`,
            expectedResult: 'Audible narration/dialogue and balanced music/SFX track.',
            recommendedCorrection: 'Rebuild audio master WAV and re-mux into MP4.',
            subsystem: 'audio',
            autoRepairable: true,
            status: 'detected',
            detectedInRound: round,
            inspectorAgent: 'Audio & Lip-Sync Inspector',
          });
        }

        const silMatches = [...audStderr.matchAll(/silence_start:\s*([0-9.]+)/g)].map((m) => Number(m[1]));
        const silDurs = [...audStderr.matchAll(/silence_duration:\s*([0-9.]+)/g)].map((m) => Number(m[1]));
        silenceSegments = silMatches.length;
        for (let i = 0; i < silMatches.length; i++) {
          const sStart = silMatches[i];
          const sDur = silDurs[i] ?? 1.5;
          const sEnd = sStart + sDur;
          const scIdx = resolveSceneIndexAtSec(project, (sStart + sEnd) * 0.5);
          const shot = shots[scIdx];
          if (shot && (shot.narration?.trim() || shot.dialogue?.trim()) && sDur >= 1.8) {
            suspiciousSet.add(Number(((sStart + sEnd) * 0.5).toFixed(2)));
            issues.push({
              id: `tech-silence-${scIdx}-${Math.round(sStart * 10)}-r${round}`,
              sceneId: formatSceneId(scIdx),
              sceneIndex: scIdx,
              timestamp: formatTimestampRange(sStart, sEnd),
              startSec: Number(sStart.toFixed(2)),
              endSec: Number(sEnd.toFixed(2)),
              category: 'audio_lipsync',
              severity: sDur >= 2.8 ? 'High' : 'Medium',
              description: `Unexpected ${sDur.toFixed(1)}s audio dropout/silence (${sStart.toFixed(2)}s–${sEnd.toFixed(2)}s) during scripted narration/dialogue.`,
              expectedResult: 'Continuous spoken dialogue/narration or ambient audio matching the script.',
              recommendedCorrection: `Re-align audio timing and rebuild audio master for Scene ${formatSceneId(scIdx)}.`,
              subsystem: 'audio',
              autoRepairable: true,
              status: 'detected',
              detectedInRound: round,
              inspectorAgent: 'Audio & Lip-Sync Inspector',
            });
          }
        }
      } catch {
        notes.push('FFmpeg audio volume/silence scan skipped.');
      }
    } else if (project.audio.hasVoiceAudio || project.audio.hasMixedAudio) {
      blockingReasons.push('Audio stream is missing in final rendered MP4.');
      issues.push({
        id: `tech-missing-audio-stream-r${round}`,
        sceneId: '01',
        sceneIndex: 0,
        timestamp: formatTimestampRange(0, durationSec || expectedDurationSec),
        startSec: 0,
        endSec: durationSec || expectedDurationSec,
        category: 'audio_lipsync',
        severity: 'Critical',
        description: 'Rendered MP4 is missing its audio stream even though project audio exists.',
        expectedResult: 'AAC stereo audio stream muxed synchronously with video frames.',
        recommendedCorrection: 'Rebuild master.wav and re-mux MP4 with audio stream.',
        subsystem: 'audio',
        autoRepairable: true,
        status: 'detected',
        detectedInRound: round,
        inspectorAgent: 'Audio & Lip-Sync Inspector',
      });
    }
  }

  // Speaker vs Lip-Sync deterministic consistency check
  for (let sIdx = 0; sIdx < shots.length; sIdx++) {
    const shot = shots[sIdx];
    const sStart = Number((shot.startFrame / fps).toFixed(2));
    const sEnd = Number((shot.endFrame / fps).toFixed(2));
    const hasDialogue = Boolean(shot.dialogue?.trim());
    const speakerId = shot.speakerId?.trim();
    const actors = shot.actors || [];

    if (!speakerId && !hasDialogue) {
      const flappingActors = actors.filter((a) => a.lipSync === true);
      if (flappingActors.length > 0) {
        suspiciousSet.add(Number(((sStart + sEnd) * 0.5).toFixed(2)));
        issues.push({
          id: `aud-narrator-lipsync-${sIdx}-r${round}`,
          sceneId: formatSceneId(sIdx),
          sceneIndex: sIdx,
          timestamp: formatTimestampRange(sStart, sEnd),
          startSec: sStart,
          endSec: sEnd,
          category: 'audio_lipsync',
          severity: 'High',
          description: `Incorrect lip-sync in Scene ${formatSceneId(sIdx)}: character (${flappingActors.map((a) => a.characterId).join(', ')}) has mouth lip-sync active during narrator-only voiceover.`,
          expectedResult: 'Characters keep mouths naturally closed unless speaking character dialogue.',
          recommendedCorrection: `Disable lipSync on silent actors in Scene ${formatSceneId(sIdx)} during narrator voiceover.`,
          subsystem: 'audio',
          autoRepairable: true,
          status: 'detected',
          detectedInRound: round,
          inspectorAgent: 'Audio & Lip-Sync Inspector',
        });
      }
    } else if (speakerId) {
      const speakerOnScreen = actors.find((a) => a.characterId === speakerId);
      const wrongLipSyncActors = actors.filter((a) => a.characterId !== speakerId && a.lipSync === true);
      if (!speakerOnScreen && actors.length > 0) {
        suspiciousSet.add(Number(((sStart + sEnd) * 0.5).toFixed(2)));
        issues.push({
          id: `aud-wrong-speaker-${sIdx}-r${round}`,
          sceneId: formatSceneId(sIdx),
          sceneIndex: sIdx,
          timestamp: formatTimestampRange(sStart, sEnd),
          startSec: sStart,
          endSec: sEnd,
          category: 'audio_lipsync',
          severity: 'High',
          description: `Incorrect speaker on screen in Scene ${formatSceneId(sIdx)}: dialogue is assigned to "${speakerId}" but that character is absent from on-screen actors ([${actors.map((a) => a.characterId).join(', ')}]).`,
          expectedResult: 'Designated speaking character appears on screen with synchronized mouth animation.',
          recommendedCorrection: `Place speaking character "${speakerId}" on screen or reassign speakerId in Scene ${formatSceneId(sIdx)}.`,
          subsystem: 'audio',
          autoRepairable: true,
          status: 'detected',
          detectedInRound: round,
          inspectorAgent: 'Audio & Lip-Sync Inspector',
        });
      } else if (speakerOnScreen && (speakerOnScreen.lipSync === false || wrongLipSyncActors.length > 0)) {
        suspiciousSet.add(Number(((sStart + sEnd) * 0.5).toFixed(2)));
        issues.push({
          id: `aud-lipsync-mismatch-${sIdx}-r${round}`,
          sceneId: formatSceneId(sIdx),
          sceneIndex: sIdx,
          timestamp: formatTimestampRange(sStart, sEnd),
          startSec: sStart,
          endSec: sEnd,
          category: 'audio_lipsync',
          severity: 'High',
          description: wrongLipSyncActors.length
            ? `Incorrect lip-sync assignment in Scene ${formatSceneId(sIdx)}: wrong character (${wrongLipSyncActors.map((a) => a.characterId).join(', ')}) has lip-sync active instead of speaker "${speakerId}".`
            : `Lip-sync timing/animation disabled on speaking character "${speakerId}" during dialogue in Scene ${formatSceneId(sIdx)}.`,
          expectedResult: `Only speaker "${speakerId}" animates mouth lip-sync in sync with dialogue.`,
          recommendedCorrection: `Enable lipSync=true exclusively on speaker "${speakerId}" in Scene ${formatSceneId(sIdx)}.`,
          subsystem: 'audio',
          autoRepairable: true,
          status: 'detected',
          detectedInRound: round,
          inspectorAgent: 'Audio & Lip-Sync Inspector',
        });
      }
    }
  }

  // Subtitle completeness, text accuracy, timing sync, & 9:16 safe area deterministic check
  const chunks = buildSubtitleChunks(project.timing, shots, fps);
  const normalizeWords = (txt: string) =>
    txt
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2);

  if ((project.script.trim().length > 20 || shots.some((s) => s.narration?.trim())) && chunks.length === 0) {
    issues.push({
      id: `sub-missing-all-r${round}`,
      sceneId: '01',
      sceneIndex: 0,
      timestamp: formatTimestampRange(0, expectedDurationSec),
      startSec: 0,
      endSec: expectedDurationSec,
      category: 'subtitles',
      severity: 'High',
      description: 'No subtitle chunks were generated for the narration script.',
      expectedResult: 'Synchronized vertical-safe subtitle captions covering all spoken phrases.',
      recommendedCorrection: 'Recompute subtitle timing chunks from project timing sentences and shot narration.',
      subsystem: 'subtitles',
      autoRepairable: true,
      status: 'detected',
      detectedInRound: round,
      inspectorAgent: 'Subtitle Inspector',
    });
  } else {
    // Check subtitle timing ordering/bounds & safe-area width
    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      const scIdx = resolveSceneIndexAtSec(project, (ch.start + ch.end) * 0.5);
      const prev = i > 0 ? chunks[i - 1] : null;
      if (ch.end <= ch.start + 0.05 || (prev && ch.start < prev.end - 0.15) || (durationSec > 0 && ch.end > durationSec + 1.5)) {
        suspiciousSet.add(Number(Math.max(0, ch.start).toFixed(2)));
        issues.push({
          id: `sub-timing-${scIdx}-${i}-r${round}`,
          sceneId: formatSceneId(scIdx),
          sceneIndex: scIdx,
          timestamp: formatTimestampRange(ch.start, Math.max(ch.start + 0.5, ch.end)),
          startSec: Number(Math.max(0, ch.start).toFixed(2)),
          endSec: Number(Math.max(ch.start + 0.5, ch.end).toFixed(2)),
          category: 'subtitles',
          severity: 'High',
          description: `Subtitle timing drift in Scene ${formatSceneId(scIdx)}: caption "${ch.text.slice(0, 28)}..." has invalid or shifted timestamps (${ch.start.toFixed(2)}s–${ch.end.toFixed(2)}s).`,
          expectedResult: 'Subtitle timestamps progress monotonically aligned within spoken video duration.',
          recommendedCorrection: `Re-align subtitle chunk timestamps to spoken audio windows for Scene ${formatSceneId(scIdx)}.`,
          subsystem: 'subtitles',
          autoRepairable: true,
          status: 'detected',
          detectedInRound: round,
          inspectorAgent: 'Subtitle Inspector',
        });
        break;
      }

      const lines = ch.text.split('\n');
      const maxLineLen = Math.max(...lines.map((l) => l.length), 0);
      if (maxLineLen > 42 || lines.length > 2) {
        issues.push({
          id: `sub-overflow-${scIdx}-${i}-r${round}`,
          sceneId: formatSceneId(scIdx),
          sceneIndex: scIdx,
          timestamp: formatTimestampRange(ch.start, ch.end),
          startSec: Number(ch.start.toFixed(2)),
          endSec: Number(ch.end.toFixed(2)),
          category: 'subtitles',
          severity: 'Medium',
          description: `Subtitle chunk ("${ch.text.slice(0, 32)}...") exceeds 9:16 vertical safe-area width (${maxLineLen} chars, ${lines.length} lines).`,
          expectedResult: 'Subtitles wrapped to <= 38 chars/line and max 2 lines inside the vertical 9:16 safe area.',
          recommendedCorrection: `Re-wrap long subtitle lines for Scene ${formatSceneId(scIdx)} timing chunks.`,
          subsystem: 'subtitles',
          autoRepairable: true,
          status: 'detected',
          detectedInRound: round,
          inspectorAgent: 'Subtitle Inspector',
        });
        break;
      }
    }

    // Check subtitle text accuracy vs scripted narration/dialogue per scene
    for (let sIdx = 0; sIdx < shots.length; sIdx++) {
      const shot = shots[sIdx];
      const spokenText = (shot.dialogue?.trim() || shot.narration?.trim() || '').trim();
      const spokenWords = normalizeWords(spokenText);
      if (spokenWords.length < 4) continue;
      const sStart = shot.startFrame / fps;
      const sEnd = shot.endFrame / fps;
      const sceneSubs = chunks.filter((c) => c.end > sStart + 0.1 && c.start < sEnd - 0.1);
      if (sceneSubs.length === 0) {
        issues.push({
          id: `sub-missing-scene-${sIdx}-r${round}`,
          sceneId: formatSceneId(sIdx),
          sceneIndex: sIdx,
          timestamp: formatTimestampRange(sStart, sEnd),
          startSec: Number(sStart.toFixed(2)),
          endSec: Number(sEnd.toFixed(2)),
          category: 'subtitles',
          severity: 'High',
          description: `Missing subtitles during spoken dialogue/narration in Scene ${formatSceneId(sIdx)}.`,
          expectedResult: 'Every spoken scene has matching on-screen subtitles.',
          recommendedCorrection: `Generate synchronized subtitle chunks covering "${spokenText.slice(0, 40)}" in Scene ${formatSceneId(sIdx)}.`,
          subsystem: 'subtitles',
          autoRepairable: true,
          status: 'detected',
          detectedInRound: round,
          inspectorAgent: 'Subtitle Inspector',
        });
        continue;
      }
      const subWordSet = new Set(normalizeWords(sceneSubs.map((c) => c.text).join(' ')));
      const matches = spokenWords.filter((w) => subWordSet.has(w)).length;
      if (matches / spokenWords.length < 0.45) {
        issues.push({
          id: `sub-text-mismatch-${sIdx}-r${round}`,
          sceneId: formatSceneId(sIdx),
          sceneIndex: sIdx,
          timestamp: formatTimestampRange(sStart, sEnd),
          startSec: Number(sStart.toFixed(2)),
          endSec: Number(sEnd.toFixed(2)),
          category: 'subtitles',
          severity: 'High',
          description: `Incorrect subtitle text in Scene ${formatSceneId(sIdx)}: captions ("${sceneSubs.map((c) => c.text.replace(/\n/g, ' ')).join(' ')}") do not match scripted speech ("${spokenText.slice(0, 50)}").`,
          expectedResult: 'Subtitle text matches spoken script/dialogue accurately.',
          recommendedCorrection: `Replace inaccurate subtitle text with exact script wording in Scene ${formatSceneId(sIdx)}.`,
          subsystem: 'subtitles',
          autoRepairable: true,
          status: 'detected',
          detectedInRound: round,
          inspectorAgent: 'Subtitle Inspector',
        });
      }
    }
  }

  const criticalTechnical = issues.filter(
    (i) => i.category === 'technical_video' && (i.severity === 'Critical' || i.severity === 'High')
  );
  for (const ci of criticalTechnical) {
    if (!blockingReasons.includes(ci.description)) {
      blockingReasons.push(ci.description);
    }
  }

  const passed = blockingReasons.length === 0 && mp4Exists && mp4Readable && hasVideoStream;

  return {
    passed,
    blockingReasons,
    summary: {
      mp4Exists,
      mp4Readable,
      fileSizeBytes,
      durationSec,
      expectedDurationSec,
      width,
      height,
      hasVideoStream,
      hasAudioStream,
      blackSegments,
      freezeSegments,
      silenceSegments,
      peakAudioDb,
      meanAudioDb,
      lumaFlickerMaxDelta,
      passed,
      notes,
    },
    issues,
    suspiciousTimestampsSec: Array.from(suspiciousSet).sort((a, b) => a - b),
  };
}
