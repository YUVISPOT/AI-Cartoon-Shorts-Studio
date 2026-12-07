import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  CheckCircle2,
  Flag,
  Loader2,
  Maximize2,
  Mic,
  Minimize2,
  Play,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Upload,
} from 'lucide-react';
import { api } from '../lib/api';
import { audioQaIssuesToPreviewIssues } from '../shared/audioQa';
import type { PreviewQaIssue, QaLesson } from '../shared/previewQaTypes';
import type { Project } from '../shared/types';

interface PreviewQaPanelProps {
  project: Project;
  onProjectUpdate: (updated: Project) => void;
  onJumpToFrame?: (shotIndex: number, frame: number) => void;
}

export function PreviewQaPanel({
  project,
  onProjectUpdate,
  onJumpToFrame,
}: PreviewQaPanelProps) {
  const [running, setRunning] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [note, setNote] = useState('');
  const [flaggedShotIndex, setFlaggedShotIndex] = useState<number | undefined>(undefined);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [statusIsWarning, setStatusIsWarning] = useState(false);
  const [zoomedSheet, setZoomedSheet] = useState<number | null>(null);
  const [lessons, setLessons] = useState<QaLesson[]>([]);
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [transcribingVoice, setTranscribingVoice] = useState(false);
  const [dictationStatus, setDictationStatus] = useState<string | null>(null);
  const feedbackInputRef = useRef<HTMLInputElement | null>(null);
  const voiceFileRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const speechRecRef = useRef<{ stop: () => void } | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const liveTranscriptRef = useRef<string>('');

  const qa = project.previewQa ?? null;
  const shots = project.shotPlan?.shots || [];
  const hasShots = shots.length > 0;
  const audioQaIssues = audioQaIssuesToPreviewIssues(project.audioQa);
  const mergedOpenIssues: PreviewQaIssue[] = (() => {
    const base = qa?.openIssues || [];
    const seen = new Set(base.map((x) => `${x.shotIndex}:${x.code}:${x.frame}`));
    const extra = audioQaIssues.filter((x) => !seen.has(`${x.shotIndex}:${x.code}:${x.frame}`));
    return [...base, ...extra];
  })();
  const openErrors = mergedOpenIssues.filter((x) => x.severity === 'error');
  const hasOpenErrors = (qa?.errorCount ?? 0) > 0 || openErrors.length > 0;

  useEffect(() => {
    let active = true;
    api
      .listQaLessons()
      .then((res) => {
        if (active) setLessons(res.lessons || []);
      })
      .catch(() => {
        if (active) setLessons([]);
      });
    return () => {
      active = false;
    };
  }, [qa?.runAt]);

  const focusFeedbackInput = () => {
    feedbackInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    feedbackInputRef.current?.focus();
  };

  const handleRunQa = async () => {
    setRunning(true);
    setErrorMsg(null);
    setStatusNote(null);
    setStatusIsWarning(false);
    try {
      const res = await api.runPreviewQa(project.id);
      if (res.project) onProjectUpdate(res.project);
      if (res.previewQa.errorCount > 0) {
        const errs = res.previewQa.openIssues.filter((x) => x.severity === 'error');
        const shotNums = Array.from(new Set(errs.map((x) => `Shot #${x.shotIndex + 1}`))).join(', ');
        setStatusIsWarning(true);
        setStatusNote(
          res.previewQa.nextStepPrompt ||
            `Preview QA finished at ${res.previewQa.finalScore}/100 with ${res.previewQa.errorCount} open error(s) in ${shotNums}. Next step: use "Tell me what is wrong" below.`
        );
      } else {
        setStatusIsWarning(false);
        setStatusNote(
          `Preview QA finished: ${res.previewQa.finalScore}/100 (${res.previewQa.fixedIssues.length} fixed, ${res.previewQa.openIssues.length} open)`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const handleSubmitFeedback = async (e: FormEvent) => {
    e.preventDefault();
    if (!note.trim()) return;
    setSubmitting(true);
    setErrorMsg(null);
    setStatusNote(null);
    setStatusIsWarning(false);
    try {
      const res = await api.submitPreviewQaFeedback(project.id, {
        note: note.trim(),
        shotIndex: flaggedShotIndex,
      });
      if (res.project) onProjectUpdate(res.project);
      setNote('');
      setFlaggedShotIndex(undefined);
      const remainErr = res.previewQa.errorCount;
      setStatusIsWarning(remainErr > 0);
      setStatusNote(
        remainErr > 0
          ? `Applied your feedback (${res.noteRecord.actions.map((a) => a.type).join(', ')}) and saved lesson: "${res.noteRecord.lessonRule}". ${remainErr} error(s) still open — refine via "Tell me what is wrong".`
          : `Applied your feedback (${res.noteRecord.actions.map((a) => a.type).join(', ')}) and saved lesson: "${res.noteRecord.lessonRule}"`
      );
      const latestLessons = await api.listQaLessons().catch(() => ({ lessons: [] }));
      setLessons(latestLessons.lessons || []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const triggerFlagShot = (shotIndex: number) => {
    setFlaggedShotIndex(shotIndex);
    const title = shots[shotIndex]?.title || `Shot ${shotIndex + 1}`;
    if (!note.trim()) {
      setNote(`Shot ${shotIndex + 1} (${title}): `);
    }
    focusFeedbackInput();
  };

  const appendDictatedText = (spoken: string) => {
    const clean = spoken.trim();
    if (!clean) return;
    setNote((prev) => {
      const p = prev.trim();
      if (!p) return clean;
      if (p.endsWith(':')) return `${p} ${clean}`;
      return `${p} ${clean}`;
    });
  };

  const stopLiveSpeechAndMedia = () => {
    try {
      speechRecRef.current?.stop();
    } catch {
      // ignore
    }
    speechRecRef.current = null;
    try {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
    } catch {
      // ignore
    }
    setRecordingVoice(false);
  };

  useEffect(() => {
    return () => {
      try {
        speechRecRef.current?.stop();
      } catch {}
      try {
        mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      } catch {}
    };
  }, []);

  const submitVoiceBlobForDictation = async (blob: Blob | File) => {
    setTranscribingVoice(true);
    setErrorMsg(null);
    setDictationStatus('Transcribing spoken feedback...');
    try {
      const res = await api.dictatePreviewQaFeedback(project.id, blob);
      if (res.project) onProjectUpdate(res.project);
      if (res.text) {
        appendDictatedText(res.text);
        setDictationStatus(`Dictated via ${res.modelUsed}${res.cached ? ' (cached)' : ''}.`);
        focusFeedbackInput();
      } else if (liveTranscriptRef.current.trim()) {
        appendDictatedText(liveTranscriptRef.current.trim());
        setDictationStatus('Inserted live speech transcript.');
        focusFeedbackInput();
      } else if (res.fallbackUsed) {
        setDictationStatus(res.fallbackReason || 'Transcription fallback active — type or check GEMINI_API_KEY.');
      } else {
        setDictationStatus('No speech detected in audio note.');
      }
    } catch (err) {
      if (liveTranscriptRef.current.trim()) {
        appendDictatedText(liveTranscriptRef.current.trim());
        setDictationStatus('Inserted live browser speech transcript.');
      } else {
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setDictationStatus(null);
      }
    } finally {
      setTranscribingVoice(false);
      liveTranscriptRef.current = '';
    }
  };

  const handleToggleMic = async () => {
    if (recordingVoice) {
      stopLiveSpeechAndMedia();
      return;
    }
    setErrorMsg(null);
    setDictationStatus(null);
    liveTranscriptRef.current = '';

    const w = window as unknown as {
      SpeechRecognition?: new () => any;
      webkitSpeechRecognition?: new () => any;
    };
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (SpeechRec) {
      try {
        const rec = new SpeechRec();
        rec.continuous = true;
        rec.interimResults = false;
        rec.lang = 'en-US';
        rec.onresult = (ev: any) => {
          const parts: string[] = [];
          for (let i = ev.resultIndex || 0; i < (ev.results?.length || 0); i++) {
            const t = ev.results[i]?.[0]?.transcript;
            if (t) parts.push(String(t));
          }
          if (parts.length) {
            liveTranscriptRef.current = `${liveTranscriptRef.current} ${parts.join(' ')}`.trim();
          }
        };
        rec.onerror = () => undefined;
        rec.start();
        speechRecRef.current = rec;
      } catch {
        // Optional live SpeechRecognition unavailable
      }
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      if (speechRecRef.current) {
        setRecordingVoice(true);
        setDictationStatus('Listening live via browser speech...');
      } else {
        setDictationStatus('Microphone unavailable in this browser — use Audio Note upload or type your feedback.');
      }
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        const mimeType = recorder.mimeType || 'audio/webm';
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        audioChunksRef.current = [];
        if (blob.size > 0) {
          void submitVoiceBlobForDictation(blob);
        } else if (liveTranscriptRef.current.trim()) {
          appendDictatedText(liveTranscriptRef.current.trim());
          setDictationStatus('Inserted live speech transcript.');
          liveTranscriptRef.current = '';
        }
      };

      recorder.start();
      setRecordingVoice(true);
      setDictationStatus('Recording spoken QA note — click Stop when finished.');
    } catch {
      if (speechRecRef.current) {
        setRecordingVoice(true);
        setDictationStatus('Listening live via browser speech...');
      } else {
        setDictationStatus('Microphone permission or device unavailable — upload an audio note or type your feedback.');
      }
    }
  };

  const handleVoiceFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await submitVoiceBlobForDictation(file);
  };

  return (
    <section
      aria-label="Preview QA"
      className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-5"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0" />
            <h3 className="font-display text-base font-semibold text-white">Preview QA</h3>
            {qa ? (
              <span
                data-testid="preview-qa-score"
                className={`text-xs font-mono font-semibold tabular-nums ${
                  qa.errorCount > 0
                    ? 'text-rose-300'
                    : qa.finalScore >= 90
                    ? 'text-emerald-300'
                    : 'text-amber-300'
                }`}
              >
                {qa.finalScore}/100
              </span>
            ) : null}
          </div>
          <p className="text-xs text-slate-400">
            Fast 270×480 sampled frames + deterministic geometry checks + vision review before slow full rendering.
            {lessons.length > 0 ? ` · ${lessons.length} saved QA lesson(s)` : ''}
          </p>
        </div>

        <button
          type="button"
          onClick={handleRunQa}
          disabled={!hasShots || running || submitting}
          data-testid="run-preview-qa-btn"
          className="px-3.5 py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:bg-white/[0.08] disabled:text-slate-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
        >
          {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
          {running ? 'Running Preview QA...' : qa ? 'Re-run Preview QA' : 'Run Preview QA'}
        </button>
      </div>

      {errorMsg ? (
        <div className="rounded border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      ) : null}

      {statusNote ? (
        <div
          className={`rounded border px-3.5 py-2.5 text-xs flex items-center gap-2 ${
            statusIsWarning
              ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
              : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
          }`}
        >
          {statusIsWarning ? (
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          )}
          <span>{statusNote}</span>
        </div>
      ) : null}

      {(qa || audioQaIssues.length > 0) && hasOpenErrors ? (
        <div
          data-testid="preview-qa-open-errors-banner"
          className="rounded-md border border-rose-500/45 bg-rose-500/[0.08] p-4 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-rose-200">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>
                {openErrors.length} error(s) remain — Next step: &ldquo;Tell me what is wrong&rdquo;
              </span>
            </div>
            <button
              type="button"
              onClick={focusFeedbackInput}
              className="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-[11px] flex items-center gap-1"
            >
              Tell me what is wrong
              <ArrowDown className="w-3 h-3" />
            </button>
          </div>
          <ul className="space-y-1 text-xs text-rose-100/90">
            {openErrors.map((errItem, idx) => (
              <li key={`${errItem.shotIndex}-${errItem.code}-${idx}`} className="flex items-start gap-2">
                <button
                  type="button"
                  onClick={() => triggerFlagShot(errItem.shotIndex)}
                  className="font-mono text-[11px] font-semibold text-amber-300 hover:underline shrink-0"
                >
                  Shot #{errItem.shotIndex + 1}
                </button>
                <span>
                  <span className="font-mono text-[11px] text-rose-300">{errItem.code}:</span> {errItem.evidence}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Human Feedback Form ("Tell me what is wrong") */}
      <form
        onSubmit={handleSubmitFeedback}
        className={`rounded bg-[#0B0D12] border p-4 space-y-3 ${
          hasOpenErrors ? 'border-amber-400/60' : 'border-white/[0.08]'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="preview-qa-feedback-input" className="text-xs font-semibold text-white flex items-center gap-2">
            <span>Tell me what is wrong</span>
            {hasOpenErrors ? (
              <span className="text-[11px] font-mono text-amber-300">Next Step</span>
            ) : null}
          </label>
          <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400">
            {typeof flaggedShotIndex === 'number' ? (
              <span className="text-amber-300">
                Flagged: Shot #{flaggedShotIndex + 1}
                <button
                  type="button"
                  onClick={() => setFlaggedShotIndex(undefined)}
                  className="ml-2 text-slate-400 hover:text-white underline"
                >
                  clear
                </button>
              </span>
            ) : (
              <span>Speak via mic or type feedback below</span>
            )}
          </div>
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            ref={feedbackInputRef}
            id="preview-qa-feedback-input"
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            disabled={!hasShots || submitting}
            placeholder="e.g. Newspaper covers Lustig's face in Shot 2, or crowd wearing uniforms..."
            className="flex-1 rounded bg-[#13161E] border border-white/[0.12] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
          />
          <button
            type="button"
            onClick={handleToggleMic}
            disabled={!hasShots || submitting || transcribingVoice}
            data-testid="preview-qa-mic-btn"
            aria-label={recordingVoice ? 'Stop voice dictation' : 'Dictate feedback note'}
            title={recordingVoice ? 'Stop recording and dictate note' : 'Dictate mistake with microphone'}
            className={`px-3 py-2 rounded border text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap ${
              recordingVoice
                ? 'border-rose-400 bg-rose-500/20 text-rose-200 animate-pulse'
                : 'border-white/[0.14] bg-[#13161E] hover:border-amber-400/60 text-slate-200'
            }`}
          >
            {transcribingVoice ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
            ) : recordingVoice ? (
              <Square className="w-3.5 h-3.5 text-rose-300" />
            ) : (
              <Mic className="w-3.5 h-3.5 text-amber-400" />
            )}
            {transcribingVoice ? 'Transcribing...' : recordingVoice ? 'Stop Mic' : 'Dictate'}
          </button>
          <input
            ref={voiceFileRef}
            type="file"
            accept="audio/*"
            onChange={handleVoiceFileUpload}
            className="hidden"
            aria-label="Dictate from audio file"
            data-testid="preview-qa-voice-file-input"
          />
          <button
            type="button"
            onClick={() => voiceFileRef.current?.click()}
            disabled={!hasShots || submitting || transcribingVoice || recordingVoice}
            title="Upload a short voice memo to dictate into the feedback box"
            aria-label="Upload audio note"
            className="px-2.5 py-2 rounded border border-white/[0.12] bg-[#13161E] hover:border-amber-400/60 text-xs text-slate-300 flex items-center justify-center gap-1 whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5 text-amber-400" />
            Audio Note
          </button>
          <button
            type="submit"
            disabled={!hasShots || submitting || !note.trim()}
            className="px-4 py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:bg-white/[0.08] disabled:text-slate-400 text-slate-950 font-semibold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            {submitting ? 'Applying Fix...' : 'Fix & Re-check'}
          </button>
        </div>
        {dictationStatus ? (
          <div className="text-[11px] font-mono text-amber-300">{dictationStatus}</div>
        ) : null}
      </form>

      {!qa && audioQaIssues.length > 0 ? (
        <div
          data-testid="preview-qa-audio-issues-card"
          className="rounded bg-[#0B0D12] border border-amber-500/35 p-4 space-y-2.5"
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-amber-300 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5" />
              Audio QA Issues Detected ({audioQaIssues.length})
            </span>
          </div>
          <ul className="space-y-2 max-h-56 overflow-y-auto pr-1">
            {audioQaIssues.map((issue, i) => (
              <li
                key={`aqa-${issue.shotIndex}-${issue.code}-${i}`}
                className="rounded bg-[#13161E] border border-white/[0.06] p-2.5 text-xs space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`font-mono text-[11px] font-semibold ${
                      issue.severity === 'error' ? 'text-rose-300' : 'text-amber-300'
                    }`}
                  >
                    Shot #{issue.shotIndex + 1} · {issue.severity.toUpperCase()} · {issue.code}
                  </span>
                  <button
                    type="button"
                    onClick={() => triggerFlagShot(issue.shotIndex)}
                    className="px-2 py-0.5 rounded border border-white/[0.12] hover:border-amber-400 text-[11px] text-slate-200 flex items-center gap-1"
                  >
                    <Flag className="w-3 h-3 text-amber-400" />
                    Flag
                  </button>
                </div>
                <p className="text-slate-300 leading-relaxed">{issue.evidence}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Per-shot quick flag strip so any shot can be flagged directly */}
      {hasShots ? (
        <div className="space-y-2">
          <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
            Per-Shot Review Flag
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
            {shots.map((s, idx) => {
              const isFlagged = flaggedShotIndex === idx;
              const openErrs = (qa?.openIssues || []).filter((x) => x.shotIndex === idx && x.severity === 'error').length;
              return (
                <div
                  key={s.id}
                  className={`flex items-center justify-between gap-2 rounded border px-2.5 py-2 text-xs ${
                    isFlagged
                      ? 'border-amber-400 bg-amber-500/10'
                      : openErrs > 0
                      ? 'border-rose-500/35 bg-[#0B0D12]'
                      : 'border-white/[0.08] bg-[#0B0D12]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onJumpToFrame?.(idx, Math.round((s.startFrame + s.endFrame) * 0.5))}
                    className="text-left min-w-0 flex-1"
                  >
                    <div className="font-mono text-[11px] text-amber-400">Shot #{idx + 1}</div>
                    <div className="text-slate-200 truncate">{s.title}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerFlagShot(idx)}
                    aria-label={`Flag Shot ${idx + 1}`}
                    title={`Flag Shot ${idx + 1}`}
                    className={`px-2 py-1 rounded border text-[11px] font-medium flex items-center gap-1 shrink-0 ${
                      isFlagged
                        ? 'border-amber-400 bg-amber-500 text-slate-950'
                        : 'border-white/[0.12] bg-[#13161E] hover:border-amber-400/60 text-slate-200'
                    }`}
                  >
                    <Flag className="w-3 h-3" />
                    Flag
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {qa ? (
        <div className="space-y-5">
          {/* Summary Stats & Iteration Table */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-5 rounded bg-[#0B0D12] border border-white/[0.08] p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-white">Loop Result</span>
                <span className="font-mono text-[11px] text-slate-400">
                  stop: {qa.stoppedReason} · {((qa.elapsedMs ?? 0) / 1000).toFixed(1)}s
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 pt-1 text-center">
                <div className="rounded bg-[#13161E] border border-white/[0.06] p-2">
                  <div className="font-mono text-lg font-bold text-white tabular-nums">{qa.finalScore}</div>
                  <div className="text-[11px] text-slate-400">Score</div>
                </div>
                <div className="rounded bg-[#13161E] border border-white/[0.06] p-2">
                  <div className="font-mono text-lg font-bold text-emerald-300 tabular-nums">{(qa.fixedIssues || []).length}</div>
                  <div className="text-[11px] text-slate-400">Fixed</div>
                </div>
                <div className="rounded bg-[#13161E] border border-white/[0.06] p-2">
                  <div
                    className={`font-mono text-lg font-bold tabular-nums ${
                      qa.errorCount > 0 ? 'text-rose-300' : 'text-slate-200'
                    }`}
                  >
                    {(qa.openIssues || []).length}
                  </div>
                  <div className="text-[11px] text-slate-400">Open</div>
                </div>
              </div>
            </div>

            <div className="xl:col-span-7 rounded bg-[#0B0D12] border border-white/[0.08] p-3.5 overflow-x-auto">
              <div className="text-xs font-semibold text-white mb-2">Iteration Progress</div>
              <table className="w-full text-left font-mono text-[11px] tabular-nums">
                <thead>
                  <tr className="text-slate-400 border-b border-white/[0.08]">
                    <th className="py-1 pr-3">Iter</th>
                    <th className="py-1 pr-3">Score</th>
                    <th className="py-1 pr-3">Found</th>
                    <th className="py-1 pr-3">Fixed</th>
                    <th className="py-1 pr-3">Time</th>
                    <th className="py-1">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(qa.iterationTable || []).map((row) => (
                    <tr key={row.iteration} className="border-b border-white/[0.04] text-slate-200">
                      <td className="py-1.5 pr-3">{row.iteration}</td>
                      <td className="py-1.5 pr-3 font-semibold text-amber-300">{row.score}</td>
                      <td className="py-1.5 pr-3">{row.issuesFound}</td>
                      <td className="py-1.5 pr-3 text-emerald-300">{row.issuesFixed}</td>
                      <td className="py-1.5 pr-3">{row.secondsSpent.toFixed(2)}s</td>
                      <td className="py-1.5 text-slate-400">{row.reverted ? 'Reverted' : 'Kept'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Issues Fixed Automatically & Issues Still Open */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded bg-[#0B0D12] border border-white/[0.08] p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-emerald-300 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  Issues Fixed Automatically ({(qa.fixedIssues || []).length})
                </span>
              </div>
              {(qa.fixedIssues || []).length === 0 ? (
                <p className="text-xs text-slate-500">No automatic fixes needed on this run.</p>
              ) : (
                <ul className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {(qa.fixedIssues || []).map((fix, i) => (
                    <li
                      key={`${fix.shotIndex}-${fix.code}-${i}`}
                      className="rounded bg-[#13161E] border border-white/[0.06] p-2.5 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                        <span className="text-emerald-300">
                          Shot #{fix.shotIndex + 1} · {fix.code}
                        </span>
                        <span className="text-slate-400">
                          {fix.appliedAction.type} (iter {fix.fixedAtIteration})
                        </span>
                      </div>
                      <div className="text-slate-300">{fix.description || fix.evidence}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded bg-[#0B0D12] border border-white/[0.08] p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span
                  className={`font-semibold flex items-center gap-1.5 ${
                    mergedOpenIssues.length > 0 ? 'text-amber-300' : 'text-slate-300'
                  }`}
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Issues Still Open ({mergedOpenIssues.length})
                </span>
              </div>
              {mergedOpenIssues.length === 0 ? (
                <p className="text-xs text-emerald-300/90">All checks clear — ready for full render.</p>
              ) : (
                <ul className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {mergedOpenIssues.map((issue, i) => (
                    <li
                      key={`${issue.shotIndex}-${issue.code}-${i}`}
                      className="rounded bg-[#13161E] border border-white/[0.06] p-2.5 text-xs space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`font-mono text-[11px] font-semibold ${
                            issue.severity === 'error' ? 'text-rose-300' : 'text-amber-300'
                          }`}
                        >
                          Shot #{issue.shotIndex + 1} · {issue.severity.toUpperCase()} · {issue.code}
                        </span>
                        <button
                          type="button"
                          onClick={() => triggerFlagShot(issue.shotIndex)}
                          className="px-2 py-0.5 rounded border border-white/[0.12] hover:border-amber-400 text-[11px] text-slate-200 flex items-center gap-1"
                        >
                          <Flag className="w-3 h-3 text-amber-400" />
                          Flag
                        </button>
                      </div>
                      <p className="text-slate-300 leading-relaxed">{issue.evidence}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Final Preview Contact Sheets */}
          {(qa.contactSheets || []).length > 0 ? (
            <div className="space-y-3">
              <div className="text-xs font-semibold text-white">
                Final Preview Contact Sheets ({(qa.contactSheets || []).length})
              </div>
              <div className="space-y-4">
                {(qa.contactSheets || []).map((cs) => {
                  const isZoom = zoomedSheet === cs.sheetIndex;
                  return (
                    <div
                      key={cs.sheetIndex}
                      className="rounded bg-[#0B0D12] border border-white/[0.08] p-3 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-mono text-slate-300">
                          Sheet {cs.sheetIndex + 1} · Shots #{cs.shotRange[0] + 1}–#{cs.shotRange[1] + 1} ({cs.width}×{cs.height})
                        </span>
                        <button
                          type="button"
                          onClick={() => setZoomedSheet(isZoom ? null : cs.sheetIndex)}
                          className="px-2.5 py-1 rounded border border-white/[0.12] bg-[#13161E] hover:bg-white/[0.06] text-[11px] text-slate-200 flex items-center gap-1"
                        >
                          {isZoom ? <Minimize2 className="w-3 h-3 text-amber-400" /> : <Maximize2 className="w-3 h-3 text-amber-400" />}
                          {isZoom ? 'Fit Width' : 'Zoom 1:1'}
                        </button>
                      </div>
                      <div className={isZoom ? 'max-h-[70vh] overflow-auto rounded border border-white/[0.06]' : ''}>
                        <img
                          src={cs.url}
                          alt={`Preview QA Contact Sheet ${cs.sheetIndex + 1}`}
                          className={isZoom ? 'max-w-none block' : 'w-full rounded border border-white/[0.06]'}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* Human Notes Applied */}
          {(qa.humanNotes || []).length > 0 ? (
            <div className="rounded bg-[#0B0D12] border border-white/[0.08] p-3.5 space-y-2">
              <div className="text-xs font-semibold text-white">Protected Human Notes ({(qa.humanNotes || []).length})</div>
              <ul className="space-y-1.5 text-xs text-slate-300">
                {(qa.humanNotes || []).map((n) => (
                  <li key={n.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.04] pb-1.5 last:border-b-0">
                    <span>
                      {typeof n.shotIndex === 'number' ? `Shot #${n.shotIndex + 1}: ` : ''}
                      {n.text}
                    </span>
                    <span className="font-mono text-[11px] text-amber-300">
                      {n.actions.map((a) => a.type).join(', ')}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
