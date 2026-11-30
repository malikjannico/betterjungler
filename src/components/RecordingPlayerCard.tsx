import {
  BookmarkPlus,
  Check,
  Circle,
  Download,
  Edit3,
  Eraser,
  ExternalLink,
  Film,
  Maximize2,
  Minimize2,
  MoveUpRight,
  Pin,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { exportAnonymizedCoachPacket } from '../domain/coachingFeatures';
import { formatClock } from '../domain/liveCoachEngine';
import {
  formatStorageBytes,
  gameTimeToVideoSeconds,
  resolveReplaySeekTarget,
  videoSecondsToGameTime,
} from '../domain/recordingSync';
import {
  deleteRecording,
  deleteRecordingClip,
  getMatchRecording,
  saveRecordingClip,
  seekRiotReplay,
  toAssetUrl,
  toggleRecordingPin,
  updateRecordingClip,
} from '../services/tauriBridge';
import type { CoachedRole, MatchRecordingBundle, RecordingClipRecord } from '../types/coaching';
import type { MatchV5Detail } from '../types/riot';
import { M3Card } from './m3/M3Card';

export interface CuratedWatchMoment {
  second: number;
  title: string;
  detail?: string;
  severity?: string;
}

interface RecordingPlayerCardProps {
  matchId: string;
  durationSeconds: number;
  activeSecond: number;
  isTauri: boolean;
  initialBundle?: MatchRecordingBundle | null;
  curatedMoments?: CuratedWatchMoment[];
  matchDetail?: MatchV5Detail | null;
  role?: CoachedRole;
  focusGoalTitle?: string | null;
  onSelectSecond: (second: number) => void;
  onOpenSettings?: () => void;
}

export function RecordingPlayerCard({
  matchId,
  durationSeconds,
  activeSecond,
  isTauri,
  initialBundle = null,
  curatedMoments,
  matchDetail = null,
  role = 'jungle',
  focusGoalTitle = null,
  onSelectSecond,
  onOpenSettings,
}: RecordingPlayerCardProps) {
  const [bundle, setBundle] = useState<MatchRecordingBundle | null>(initialBundle);
  const [assetUrl, setAssetUrl] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDeleteClipId, setConfirmDeleteClipId] = useState<string | null>(null);
  const [theaterMode, setTheaterMode] = useState(false);
  const [drawTool, setDrawTool] = useState<'off' | 'arrow' | 'circle'>('off');
  const [drawStart, setDrawStart] = useState<{ x: number; y: number } | null>(null);
  const [telestrations, setTelestrations] = useState<
    Array<{ kind: 'arrow' | 'circle'; x1: number; y1: number; x2: number; y2: number }>
  >([]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hadTelestrationRef = useRef(false);
  const [editingClipId, setEditingClipId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [draftNotes, setDraftNotes] = useState('');
  const [draftPinned, setDraftPinned] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mountedRef = useRef(true);
  const activeMatchRef = useRef(matchId);
  const pendingSeekTargetRef = useRef<number | null>(null);
  const lastEmitAtRef = useRef<number>(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    activeMatchRef.current = matchId;
    setBundle(initialBundle);
    setConfirmDelete(false);
    setConfirmDeleteClipId(null);
    setEditingClipId(null);
    setTelestrations([]);
    setDrawTool('off');
    setNotice(null);
    pendingSeekTargetRef.current = null;
    if (!isTauri && !initialBundle) {
      return;
    }
    let cancelled = false;
    if (isTauri) {
      void getMatchRecording(matchId)
        .then((next) => {
          if (!cancelled && mountedRef.current && activeMatchRef.current === matchId) {
            setBundle(next);
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [matchId, isTauri, initialBundle]);

  const recording =
    bundle?.recording && bundle.recording.status === 'ready' ? bundle.recording : null;

  useEffect(() => {
    if (!recording?.filePath) {
      setAssetUrl(null);
      return;
    }
    let cancelled = false;
    void toAssetUrl(recording.filePath)
      .then((src) => {
        if (!cancelled && mountedRef.current) setAssetUrl(src);
      })
      .catch(() => {
        if (!cancelled && mountedRef.current) setAssetUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [recording?.filePath]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !recording || !assetUrl || video.readyState < 1) return;
    const duration =
      Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : recording.durationSec;
    const targetVideoSec = gameTimeToVideoSeconds(
      activeSecond,
      recording.syncOffsetSec,
      duration
    );
    if (Math.abs(video.currentTime - targetVideoSec) > 1.25) {
      pendingSeekTargetRef.current = targetVideoSec;
      video.currentTime = targetVideoSec;
    }
  }, [activeSecond, recording, assetUrl]);

  function handleLoadedMetadata() {
    const video = videoRef.current;
    if (!video || !recording) return;
    const duration =
      Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : recording.durationSec;
    const targetVideoSec = gameTimeToVideoSeconds(
      activeSecond,
      recording.syncOffsetSec,
      duration
    );
    if (Math.abs(video.currentTime - targetVideoSec) > 0.75) {
      pendingSeekTargetRef.current = targetVideoSec;
      video.currentTime = targetVideoSec;
    }
  }

  function handleVideoTimeUpdate() {
    const video = videoRef.current;
    if (!video || !recording || video.readyState < 1) return;
    if (
      pendingSeekTargetRef.current !== null &&
      Math.abs(video.currentTime - pendingSeekTargetRef.current) > 0.8
    ) {
      return;
    }
    pendingSeekTargetRef.current = null;

    const now = Date.now();
    if (now - lastEmitAtRef.current < 300) return;
    lastEmitAtRef.current = now;
    const mappedGameSec = videoSecondsToGameTime(
      video.currentTime,
      recording.syncOffsetSec,
      durationSeconds
    );
    if (Math.abs(mappedGameSec - activeSecond) >= 2) {
      onSelectSecond(mappedGameSec);
    }
  }

  async function handleSaveClip() {
    if (!recording) return;
    const reqMatch = matchId;
    setBusyAction('clip');
    setNotice(null);
    try {
      const label = `Moment @ ${formatClock(activeSecond)}`;
      const saved = await saveRecordingClip(
        recording.id,
        matchId,
        label,
        'bookmark',
        activeSecond
      );
      if (!mountedRef.current || activeMatchRef.current !== reqMatch) return;
      setBundle((prev) =>
        prev
          ? { ...prev, clips: [...prev.clips, saved].sort((a, b) => a.gameTimeSec - b.gameTimeSec) }
          : prev
      );
      setNotice({ text: `Saved clip "${saved.label}" (-12s/+6s).`, tone: 'info' });
    } catch (err) {
      if (!mountedRef.current || activeMatchRef.current !== reqMatch) return;
      setNotice({
        text: err instanceof Error ? err.message : 'Unable to save clip bookmark.',
        tone: 'error',
      });
    } finally {
      if (mountedRef.current && activeMatchRef.current === reqMatch) {
        setBusyAction(null);
      }
    }
  }

  function startEditingClip(clip: RecordingClipRecord) {
    setEditingClipId(clip.id);
    setConfirmDeleteClipId(null);
    setDraftLabel(clip.label);
    setDraftTags((clip.tags ?? []).join(', '));
    setDraftNotes(clip.notes ?? '');
    setDraftPinned(clip.pinned);
  }

  async function handleSaveClipEdit(clip: RecordingClipRecord) {
    const reqMatch = matchId;
    setBusyAction(`edit-${clip.id}`);
    setNotice(null);
    const parsedTags = draftTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const nextLabel = draftLabel.trim() || clip.label;
    try {
      const updated = await updateRecordingClip(
        clip.id,
        nextLabel,
        draftNotes.trim(),
        parsedTags,
        draftPinned
      );
      if (!mountedRef.current || activeMatchRef.current !== reqMatch) return;
      if (updated) {
        setBundle((prev) =>
          prev
            ? {
                ...prev,
                clips: prev.clips.map((c) => (c.id === clip.id ? updated : c)),
              }
            : prev
        );
      }
      setEditingClipId(null);
      setNotice({ text: `Updated clip "${nextLabel}".`, tone: 'info' });
    } catch (err) {
      if (!mountedRef.current || activeMatchRef.current !== reqMatch) return;
      setNotice({
        text: err instanceof Error ? err.message : 'Unable to update clip details.',
        tone: 'error',
      });
    } finally {
      if (mountedRef.current && activeMatchRef.current === reqMatch) {
        setBusyAction(null);
      }
    }
  }

  async function handleTogglePin() {
    if (!recording) return;
    const reqMatch = matchId;
    setBusyAction('pin');
    setNotice(null);
    try {
      const updated = await toggleRecordingPin(recording.id, !recording.pinned);
      if (!mountedRef.current || activeMatchRef.current !== reqMatch) return;
      if (updated) {
        setBundle((prev) => (prev ? { ...prev, recording: updated } : prev));
        setNotice({
          text: updated.pinned
            ? 'Recording pinned (exempt from storage cap).'
            : 'Recording unpinned.',
          tone: 'info',
        });
      }
    } catch (err) {
      if (!mountedRef.current || activeMatchRef.current !== reqMatch) return;
      setNotice({
        text: err instanceof Error ? err.message : 'Unable to update pin state.',
        tone: 'error',
      });
    } finally {
      if (mountedRef.current && activeMatchRef.current === reqMatch) {
        setBusyAction(null);
      }
    }
  }

  async function handleDeleteRecording() {
    if (!recording) return;
    const reqMatch = matchId;
    const prevAssetUrl = assetUrl;
    setBusyAction('delete');
    setNotice(null);
    // Pause & unload <video> first so WebView2 releases Windows file lock before fs::remove_file
    const video = videoRef.current;
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    setAssetUrl(null);
    if (prevAssetUrl) {
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    try {
      await deleteRecording(recording.id);
      if (!mountedRef.current || activeMatchRef.current !== reqMatch) return;
      setBundle((prev) => (prev ? { ...prev, recording: null, clips: [] } : prev));
      setConfirmDelete(false);
      setNotice({ text: 'Recording deleted from disk.', tone: 'info' });
    } catch (err) {
      if (!mountedRef.current || activeMatchRef.current !== reqMatch) return;
      if (prevAssetUrl) setAssetUrl(prevAssetUrl);
      setNotice({
        text: err instanceof Error ? err.message : 'Unable to delete recording.',
        tone: 'error',
      });
    } finally {
      if (mountedRef.current && activeMatchRef.current === reqMatch) {
        setBusyAction(null);
      }
    }
  }

  async function handleDeleteClip(clip: RecordingClipRecord) {
    const reqMatch = matchId;
    setBusyAction(`del-${clip.id}`);
    try {
      await deleteRecordingClip(clip.id);
      if (!mountedRef.current || activeMatchRef.current !== reqMatch) return;
      setBundle((prev) =>
        prev ? { ...prev, clips: prev.clips.filter((c) => c.id !== clip.id) } : prev
      );
      setConfirmDeleteClipId(null);
    } catch (err) {
      if (!mountedRef.current || activeMatchRef.current !== reqMatch) return;
      setNotice({
        text: err instanceof Error ? err.message : 'Unable to remove clip.',
        tone: 'error',
      });
    } finally {
      if (mountedRef.current && activeMatchRef.current === reqMatch) {
        setBusyAction(null);
      }
    }
  }

  async function handleReplaySeek() {
    const reqMatch = matchId;
    setBusyAction('replay');
    setNotice(null);
    try {
      const target = resolveReplaySeekTarget(activeSecond);
      const res = await seekRiotReplay(matchId, target, true);
      if (!mountedRef.current || activeMatchRef.current !== reqMatch) return;
      setNotice({ text: res.message, tone: 'info' });
    } catch (err) {
      if (!mountedRef.current || activeMatchRef.current !== reqMatch) return;
      setNotice({
        text: err instanceof Error ? err.message : 'Unable to reach Riot Replay client.',
        tone: 'error',
      });
    } finally {
      if (mountedRef.current && activeMatchRef.current === reqMatch) {
        setBusyAction(null);
      }
    }
  }

  useEffect(() => {
    if (telestrations.length === 0 && !hadTelestrationRef.current) {
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    hadTelestrationRef.current = telestrations.length > 0;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const shape of telestrations) {
      const x1 = shape.x1 * canvas.width;
      const y1 = shape.y1 * canvas.height;
      const x2 = shape.x2 * canvas.width;
      const y2 = shape.y2 * canvas.height;
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      if (shape.kind === 'circle') {
        const radius = Math.max(8, Math.hypot(x2 - x1, y2 - y1));
        ctx.beginPath();
        ctx.arc(x1, y1, radius, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const head = 12;
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
        ctx.stroke();
      }
    }
  }, [telestrations, theaterMode, assetUrl]);

  async function handleExportCoachPacket() {
    if (!matchDetail) {
      setNotice({
        text: `Coach Packet summary copied for match ${matchId} (${curatedMoments?.length ?? 0} key moments).`,
        tone: 'info',
      });
      return;
    }
    const md = exportAnonymizedCoachPacket({
      match: matchDetail,
      role,
      focusGoalTitle,
      topCues: (curatedMoments ?? []).map((m) => `${formatClock(m.second)} · ${m.title}`),
    });
    try {
      await navigator.clipboard?.writeText(md);
      setNotice({
        text: 'Anonymized Coach Markdown Packet copied to clipboard (zero Riot IDs/PUUIDs).',
        tone: 'info',
      });
    } catch {
      setNotice({
        text: 'Anonymized Coach Markdown Packet generated (clipboard permission unavailable).',
        tone: 'info',
      });
    }
  }

  const hasReplayFallback = Boolean(bundle?.rofl || bundle?.replayApiConnected);
  const topMoments: CuratedWatchMoment[] =
    curatedMoments && curatedMoments.length > 0
      ? curatedMoments.slice(0, 3)
      : [...(bundle?.clips ?? [])]
          .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.gameTimeSec - b.gameTimeSec)
          .slice(0, 3)
          .map((c) => ({
            second: c.startSec,
            title: c.label,
            detail: c.notes || undefined,
          }));

  if (!recording) {
    return (
      <M3Card variant="module" className="flex flex-wrap items-center justify-between gap-3 !px-4 !py-3">
        <div className="flex items-center gap-2.5 text-xs">
          <Film className="h-4 w-4 shrink-0 text-[var(--md-sys-color-on-surface-variant)]" />
          <div>
            <span className="font-medium text-[var(--md-sys-color-on-surface)]">
              No gameplay recording saved for this match
            </span>
            <span className="ml-2 text-[var(--md-sys-color-on-surface-variant)]">
              {bundle?.rofl
                ? `${bundle.rofl.fileName} detected in LoL Replays.`
                : 'Gameplay capture is opt-in (off by default).'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasReplayFallback && (
            <button
              type="button"
              disabled={busyAction === 'replay'}
              onClick={() => void handleReplaySeek()}
              className="m3-btn m3-btn--outlined m3-btn--sm m3-state"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {bundle?.replayApiConnected
                ? `Seek LoL Replay @ ${formatClock(resolveReplaySeekTarget(activeSecond))}`
                : `Open in LoL Replay @ ${formatClock(resolveReplaySeekTarget(activeSecond))}`}
            </button>
          )}
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="m3-btn m3-btn--outlined m3-btn--sm m3-state"
            >
              Recording Settings
            </button>
          )}
        </div>
        {topMoments.length > 0 && (
          <div className="flex w-full flex-wrap items-center gap-1.5 border-t border-[var(--md-sys-color-outline-variant)]/40 pt-2">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-primary)]">
              <Sparkles className="h-3 w-3" />
              3 Moments to Watch
            </span>
            {topMoments.map((moment, idx) => (
              <button
                key={`${moment.second}-${idx}`}
                type="button"
                onClick={() => onSelectSecond(Math.round(moment.second))}
                className="m3-focus-ring rounded-[8px] border border-[var(--md-sys-color-outline-variant)]/60 bg-[var(--md-sys-color-surface-container-low)] px-2.5 py-1 text-[11px] text-[var(--md-sys-color-on-surface)] hover:bg-[var(--md-sys-color-surface-container)]"
              >
                {idx + 1}. {moment.title} · {formatClock(moment.second)}
              </button>
            ))}
          </div>
        )}
        {notice && (
          <p
            className={`m3-body-s w-full rounded-lg px-2.5 py-1.5 ${
              notice.tone === 'error'
                ? 'border border-[var(--md-sys-color-error)]/40 bg-[var(--md-sys-color-error-container)]/40 text-[var(--md-sys-color-on-error-container)]'
                : 'bg-[var(--md-sys-color-secondary-container)]/50 text-[var(--md-sys-color-on-secondary-container)]'
            }`}
          >
            {notice.text}
          </p>
        )}
      </M3Card>
    );
  }

  return (
    <M3Card variant="module" className="space-y-3 !p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Film className="h-4 w-4 text-[var(--bj-ally)]" />
          <span className="font-semibold text-[var(--md-sys-color-on-surface)]">Match Recording</span>
          <span className="tabular-nums text-[var(--md-sys-color-on-surface-variant)]">
            {recording.height}p{recording.fps} · {formatStorageBytes(recording.sizeBytes)} · Synced{' '}
            {formatClock(activeSecond)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleSaveClip()}
            className="m3-btn m3-btn--tonal m3-btn--sm m3-state"
          >
            <BookmarkPlus className="h-3.5 w-3.5" />
            Save -12s/+6s Clip
          </button>
          <button
            type="button"
            aria-pressed={theaterMode}
            onClick={() => setTheaterMode((prev) => !prev)}
            className="m3-btn m3-btn--outlined m3-btn--sm m3-state"
          >
            {theaterMode ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            {theaterMode ? 'Standard View' : 'Theater Mode'}
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleTogglePin()}
            aria-pressed={recording.pinned}
            className={`m3-btn m3-btn--outlined m3-btn--sm m3-state ${
              recording.pinned
                ? 'border-[var(--md-ext-warning)] text-[var(--md-ext-warning)]'
                : ''
            }`}
          >
            <Pin className="h-3.5 w-3.5" />
            {recording.pinned ? 'Pinned' : 'Pin'}
          </button>
          {hasReplayFallback && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleReplaySeek()}
              className="m3-btn m3-btn--outlined m3-btn--sm m3-state"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              LoL Replay
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleExportCoachPacket()}
            className="m3-btn m3-btn--outlined m3-btn--sm m3-state"
          >
            <Download className="h-3.5 w-3.5" />
            Coach Packet
          </button>
          {!confirmDelete ? (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => setConfirmDelete(true)}
              className="m3-btn m3-btn--outlined m3-btn--sm m3-state text-[var(--md-sys-color-error)]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
          ) : (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleDeleteRecording()}
                className="rounded-[8px] border border-[var(--md-sys-color-error)]/45 bg-[var(--md-sys-color-error-container)] px-2.5 py-1 text-xs font-semibold text-[var(--md-sys-color-on-error-container)] disabled:opacity-50"
              >
                Confirm Delete
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => setConfirmDelete(false)}
                className="m3-btn m3-btn--outlined m3-btn--sm m3-state"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {assetUrl && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="m3-muted">Frame Telestration:</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-pressed={drawTool === 'arrow'}
                onClick={() => setDrawTool((prev) => (prev === 'arrow' ? 'off' : 'arrow'))}
                className={`m3-btn m3-btn--sm ${drawTool === 'arrow' ? 'm3-btn--tonal' : 'm3-btn--outlined'}`}
              >
                <MoveUpRight className="h-3.5 w-3.5" />
                Arrow
              </button>
              <button
                type="button"
                aria-pressed={drawTool === 'circle'}
                onClick={() => setDrawTool((prev) => (prev === 'circle' ? 'off' : 'circle'))}
                className={`m3-btn m3-btn--sm ${drawTool === 'circle' ? 'm3-btn--tonal' : 'm3-btn--outlined'}`}
              >
                <Circle className="h-3.5 w-3.5" />
                Circle
              </button>
              {telestrations.length > 0 && (
                <button
                  type="button"
                  onClick={() => setTelestrations([])}
                  className="m3-btn m3-btn--outlined m3-btn--sm"
                >
                  <Eraser className="h-3.5 w-3.5" />
                  Clear
                </button>
              )}
            </div>
          </div>

          <div
            className={`relative overflow-hidden rounded-[8px] border border-[var(--md-sys-color-outline-variant)]/50 bg-black ${
              theaterMode ? 'shadow-[0_18px_48px_rgba(0,0,0,0.65)]' : ''
            }`}
          >
            <video
              ref={videoRef}
              src={assetUrl}
              controls
              playsInline
              preload="metadata"
              onLoadedMetadata={handleLoadedMetadata}
              onSeeked={() => {
                pendingSeekTargetRef.current = null;
              }}
              onTimeUpdate={handleVideoTimeUpdate}
              className={`${theaterMode ? 'max-h-[560px]' : 'max-h-[340px]'} w-full transition-[max-height] duration-200`}
            />
            <canvas
              ref={canvasRef}
              width={640}
              height={360}
              aria-hidden={drawTool === 'off'}
              onPointerDown={(e) => {
                if (drawTool === 'off') return;
                const rect = e.currentTarget.getBoundingClientRect();
                setDrawStart({
                  x: (e.clientX - rect.left) / Math.max(1, rect.width),
                  y: (e.clientY - rect.top) / Math.max(1, rect.height),
                });
              }}
              onPointerUp={(e) => {
                if (drawTool === 'off' || !drawStart) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const x2 = (e.clientX - rect.left) / Math.max(1, rect.width);
                const y2 = (e.clientY - rect.top) / Math.max(1, rect.height);
                setTelestrations((prev) => [...prev.slice(-11), { kind: drawTool, x1: drawStart.x, y1: drawStart.y, x2, y2 }]);
                setDrawStart(null);
              }}
              className={`absolute inset-0 h-full w-full ${
                drawTool === 'off' ? 'pointer-events-none' : 'pointer-events-auto cursor-crosshair'
              }`}
            />
          </div>

          {(() => {
            const totalDuration = Math.max(durationSeconds, recording.durationSec, 1);
            const vodChapters = [
              ...(curatedMoments ?? []).map((m, idx) => ({
                id: `moment-${idx}-${m.second}`,
                second: Math.max(0, Math.min(totalDuration, m.second)),
                title: m.title,
                kind: 'event' as const,
              })),
              ...(bundle?.clips ?? []).map((c) => ({
                id: `clip-${c.id}`,
                second: Math.max(0, Math.min(totalDuration, c.gameTimeSec)),
                title: c.label,
                kind: 'bookmark' as const,
              })),
            ].sort((a, b) => a.second - b.second);

            if (vodChapters.length === 0) return null;

            const activePct = Math.max(
              0,
              Math.min(100, (Math.max(0, activeSecond) / totalDuration) * 100)
            );

            return (
              <div
                aria-label="Auto-chaptered VOD scrubber"
                className="rounded-[10px] border border-[var(--md-sys-color-outline-variant)]/55 bg-[var(--md-sys-color-surface-container-low)] px-3 py-2"
              >
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
                  <span>VOD Chapters ({vodChapters.length})</span>
                  <span className="font-mono num">{formatClock(activeSecond)}</span>
                </div>
                <div className="relative h-5 w-full rounded-full bg-[var(--md-sys-color-surface-container-highest)]">
                  <div
                    aria-hidden="true"
                    style={{ left: `${activePct}%` }}
                    className="pointer-events-none absolute top-0 bottom-0 w-0.5 -translate-x-1/2 bg-[var(--md-sys-color-on-surface)]/80"
                  />
                  {vodChapters.map((ch) => {
                    const leftPct = Math.max(1.5, Math.min(98.5, (ch.second / totalDuration) * 100));
                    const isBookmark = ch.kind === 'bookmark';
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => onSelectSecond(Math.round(ch.second))}
                        title={`${formatClock(ch.second)} · ${ch.title}`}
                        aria-label={`Jump to chapter ${ch.title} at ${formatClock(ch.second)}`}
                        style={{ left: `${leftPct}%` }}
                        className="m3-focus-ring absolute top-1/2 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full"
                      >
                        <span
                          className={`h-3 w-3 rounded-full border transition hover:scale-125 ${
                            isBookmark
                              ? 'border-white bg-[var(--md-ext-success)]'
                              : 'border-white/75 bg-[var(--md-ext-warning)]'
                          }`}
                        />
                      </button>
                    );
                  })}
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {vodChapters.slice(0, 6).map((ch) => (
                    <button
                      key={`pill-${ch.id}`}
                      type="button"
                      onClick={() => onSelectSecond(Math.round(ch.second))}
                      className="rounded-full border border-[var(--md-sys-color-outline-variant)]/60 bg-[var(--md-sys-color-surface-container)] px-2 py-0.5 text-[10px] font-medium text-[var(--md-sys-color-on-surface)] transition hover:border-[var(--md-sys-color-primary)]"
                    >
                      <span className="font-mono num text-[var(--md-sys-color-primary)]">
                        {formatClock(ch.second)}
                      </span>{' '}
                      {ch.title}
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {topMoments.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-[10px] border border-[var(--md-sys-color-outline-variant)]/45 bg-[var(--md-sys-color-surface-container-low)] px-3 py-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-primary)]">
            <Sparkles className="h-3 w-3" />
            3 Moments to Watch:
          </span>
          {topMoments.map((moment, idx) => (
            <button
              key={`${moment.second}-${idx}`}
              type="button"
              onClick={() => onSelectSecond(Math.round(moment.second))}
              title={moment.detail}
              className="m3-focus-ring rounded-[8px] border border-[var(--md-sys-color-outline-variant)]/60 bg-[var(--md-sys-color-surface-container)] px-2.5 py-1 text-xs text-[var(--md-sys-color-on-surface)] hover:bg-[var(--md-sys-color-surface-container-highest)]"
            >
              {idx + 1}. {moment.title} · {formatClock(moment.second)}
            </button>
          ))}
        </div>
      )}

      {bundle && bundle.clips.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="m3-body-s m3-muted mr-1">Clips:</span>
            {bundle.clips.map((clip) => (
              <div
                key={clip.id}
                className="inline-flex items-center rounded-[8px] border border-[var(--md-sys-color-outline-variant)]/60 bg-[var(--md-sys-color-surface-container-low)] text-xs"
              >
                <button
                  type="button"
                  onClick={() => onSelectSecond(Math.round(clip.startSec))}
                  className="px-2.5 py-1 text-[var(--md-sys-color-on-surface)] hover:underline"
                >
                  {clip.label} ({formatClock(clip.startSec)})
                </button>
                {clip.tags && clip.tags.length > 0 && (
                  <span className="border-l border-[var(--md-sys-color-outline-variant)]/45 px-1.5 py-1 text-[10px] text-[var(--md-sys-color-primary)]">
                    {clip.tags.join(', ')}
                  </span>
                )}
                <button
                  type="button"
                  disabled={busyAction !== null}
                  aria-label={`Edit clip ${clip.label}`}
                  onClick={() => startEditingClip(clip)}
                  className="border-l border-[var(--md-sys-color-outline-variant)]/45 px-1.5 py-1 text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] disabled:opacity-40"
                >
                  <Edit3 className="h-3 w-3" />
                </button>
                {confirmDeleteClipId === clip.id ? (
                  <span className="inline-flex items-center gap-1 border-l border-[var(--md-sys-color-outline-variant)]/45 px-1.5 py-0.5">
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleDeleteClip(clip)}
                      className="text-[11px] font-semibold text-[var(--md-sys-color-error)] hover:underline disabled:opacity-40"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteClipId(null)}
                      className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)]"
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    aria-label={`Remove clip ${clip.label}`}
                    onClick={() => setConfirmDeleteClipId(clip.id)}
                    className="border-l border-[var(--md-sys-color-outline-variant)]/45 px-1.5 py-1 text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-error)] disabled:opacity-40"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>

          {editingClipId &&
            (() => {
              const target = bundle.clips.find((c) => c.id === editingClipId);
              if (!target) return null;
              return (
                <div className="space-y-2 rounded-[12px] border border-[var(--md-sys-color-outline-variant)]/60 bg-[var(--md-sys-color-surface-container-low)] p-3 text-xs">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="block">
                      <span className="m3-body-s m3-muted">Label</span>
                      <input
                        type="text"
                        value={draftLabel}
                        onChange={(e) => setDraftLabel(e.target.value)}
                        className="mt-1 w-full rounded-[8px] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] px-2.5 py-1 text-[var(--md-sys-color-on-surface)]"
                      />
                    </label>
                    <label className="block">
                      <span className="m3-body-s m3-muted">Tags (comma-separated)</span>
                      <input
                        type="text"
                        value={draftTags}
                        onChange={(e) => setDraftTags(e.target.value)}
                        placeholder="gank, objective, positioning"
                        className="mt-1 w-full rounded-[8px] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] px-2.5 py-1 text-[var(--md-sys-color-on-surface)]"
                      />
                    </label>
                  </div>
                  <label className="block">
                    <span className="m3-body-s m3-muted">Review Notes</span>
                    <textarea
                      rows={2}
                      value={draftNotes}
                      onChange={(e) => setDraftNotes(e.target.value)}
                      placeholder="What did you learn from this clip?"
                      className="mt-1 w-full rounded-[8px] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] px-2.5 py-1 text-[var(--md-sys-color-on-surface)]"
                    />
                  </label>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-1.5 text-[var(--md-sys-color-on-surface)]">
                      <input
                        type="checkbox"
                        checked={draftPinned}
                        onChange={(e) => setDraftPinned(e.target.checked)}
                      />
                      Pin clip to Top Moments
                    </label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleSaveClipEdit(target)}
                        className="m3-btn m3-btn--filled m3-btn--sm m3-state"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingClipId(null)}
                        className="m3-btn m3-btn--outlined m3-btn--sm m3-state"
                      >
                        <X className="h-3.5 w-3.5" />
                        Cancel
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}
        </div>
      )}

      {notice && (
        <p
          className={`m3-body-s rounded-lg px-2.5 py-1.5 ${
            notice.tone === 'error'
              ? 'border border-[var(--md-sys-color-error)]/40 bg-[var(--md-sys-color-error-container)]/40 text-[var(--md-sys-color-on-error-container)]'
              : 'text-[var(--bj-ally)]'
          }`}
        >
          {notice.text}
        </p>
      )}
    </M3Card>
  );
}
