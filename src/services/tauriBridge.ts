import pkg from '../../package.json';
import type {
  ActivePatchPackStatus,
  AiProvider,
  ApiKeyHealthStatus,
  AppMetaInfo,
  AppThemeMode,
  ClimbGoal,
  ColorblindMode,
  DdragonHydratedCatalog,
  FocusCheckinRecord,
  GameCfgReplayStatus,
  HardwareEncoderStatus,
  HighEloMetaSnapshot,
  HudCorner,
  HudLayoutPreset,
  HudMonitorTarget,
  HudSafeZone,
  HudScalePercent,
  HudWidgetId,
  HudWidgetLayout,
  HudWidgetMap,
  IfThenPlanRecord,
  LessonCardRecord,
  LiveBookmarkEvent,
  LpHistoryPoint,
  MatchRecordingBundle,
  MatchupNoteRecord,
  MinimapSide,
  OverlayMode,
  PuzzleAttemptRecord,
  ReadinessCheckinRecord,
  RecordingClipRecord,
  RecordingRecord,
  RecordingRuntimeStatus,
  RecordingSettings,
  RemotePatchPackSyncResult,
  ReplaySeekResult,
  RunePageSpec,
  SqlPersonalLearningSummary,
  UpdateCheckResult,
  UserSettings,
} from '../types/coaching';
import type {
  AppRuntimeState,
  MatchV5Detail,
  SummonerProfileSummary,
} from '../types/riot';

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
}

async function listenCurrentWindow<T>(
  eventName: string,
  handler: (payload: T) => void
): Promise<() => void> {
  if (!isTauriEnvironment()) return () => {};
  try {
    const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const win = getCurrentWebviewWindow();
    return await win.listen<T>(eventName, (event) => {
      handler(event.payload);
    });
  } catch {
    const { listen } = await import('@tauri-apps/api/event');
    return listen<T>(eventName, (event) => {
      handler(event.payload);
    });
  }
}

export const DEFAULT_RECORDING_SETTINGS: RecordingSettings = {
  enabled: false,
  preset: '720p30',
  maxStorageGb: 5,
  keepLastNGames: 10,
  autoRecordRanked: true,
  replayApiEnabled: false,
};

export const DEFAULT_HUD_WIDGETS: HudWidgetMap = {
  objectives: { enabled: true, xPct: 69, yPct: 79 },
  build: { enabled: true, xPct: 69, yPct: 89 },
  cs: { enabled: true, xPct: 69, yPct: 71.5 },
  skillOrder: { enabled: true, xPct: 42.5, yPct: 75.5 },
  gamePlan: { enabled: true, xPct: 1.5, yPct: 14 },
  cue: { enabled: true, xPct: 35, yPct: 4.5 },
};

export function sanitizeHudWidgetsClient(raw?: Partial<Record<HudWidgetId, Partial<HudWidgetLayout>>> | null): HudWidgetMap {
  const next: HudWidgetMap = {
    objectives: { ...DEFAULT_HUD_WIDGETS.objectives },
    build: { ...DEFAULT_HUD_WIDGETS.build },
    cs: { ...DEFAULT_HUD_WIDGETS.cs },
    skillOrder: { ...DEFAULT_HUD_WIDGETS.skillOrder },
    gamePlan: { ...DEFAULT_HUD_WIDGETS.gamePlan },
    cue: { ...DEFAULT_HUD_WIDGETS.cue },
  };
  if (!raw) return next;
  for (const id of Object.keys(DEFAULT_HUD_WIDGETS) as HudWidgetId[]) {
    const entry = raw[id];
    if (!entry) continue;
    next[id] = {
      enabled: typeof entry.enabled === 'boolean' ? entry.enabled : DEFAULT_HUD_WIDGETS[id].enabled,
      xPct:
        typeof entry.xPct === 'number' && Number.isFinite(entry.xPct)
          ? Math.max(0, Math.min(92, Math.round(entry.xPct * 100) / 100))
          : DEFAULT_HUD_WIDGETS[id].xPct,
      yPct:
        typeof entry.yPct === 'number' && Number.isFinite(entry.yPct)
          ? Math.max(0, Math.min(92, Math.round(entry.yPct * 100) / 100))
          : DEFAULT_HUD_WIDGETS[id].yPct,
    };
  }
  return next;
}

const DEFAULT_SETTINGS: UserSettings = {
  riotId: '',
  region: 'EUW1',
  lolInstallPath: 'C:\\Riot Games\\League of Legends',
  overlayHotkey: 'Alt+J',
  hudCorner: 'beside-minimap',
  hudOpacity: 80,
  hudScale: 100,
  hudMonitor: 'primary',
  minimapSide: 'right',
  hudX: null,
  hudY: null,
  hudLocked: true,
  hudWidgets: DEFAULT_HUD_WIDGETS,
  hudLayoutPreset: 'minimap_cluster' satisfies HudLayoutPreset,
  autoShowHudInGame: true,
  showAdaptiveBuilds: true,
  riotStrictHudMode: false,
  autoSwitchTabs: true,
  theme: 'dark' satisfies AppThemeMode,
  colorblindMode: 'none',
  textScalePct: 100,
  hudCaptionsEnabled: true,
  hudFocusFadeStreak: 3,
  aiDisclosureAccepted: false,
  customSafeZones: [],
  primaryRole: 'jungle',
  secondaryRole: 'bottom',
  autoDetectRole: true,
  targetDivision: 'PLATINUM IV',
  hasApiKey: false,
  updateMode: 'manual',
  riotApiProxyUrl: '',
  hasProxyToken: false,
  bookmarkHotkey: 'Alt+K',
  audioCalloutsEnabled: false,
  audioCalloutsMode: 'chime',
  stopLossStreak: 2,
  maxSessionMinutes: 120,
  aiCoach: {
    provider: 'off',
    model: 'gemini-3.8-flash',
    endpoint: 'http://127.0.0.1:11434',
    hasApiKey: false,
    hasGeminiKey: false,
    hasOpenaiKey: false,
  },
  recording: DEFAULT_RECORDING_SETTINGS,
};

const GOALS_STORAGE_KEY = 'betterjungler_climb_goals_v2';
const SETTINGS_STORAGE_KEY = 'betterjungler_settings';
const FOCUS_CHECKINS_STORAGE_KEY = 'betterjungler_focus_checkins_v1';
const MATCHUP_NOTES_STORAGE_KEY = 'betterjungler_matchup_notes_v1';

export class TauriCommandError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(message: string, code = 'UNKNOWN', retryable = false) {
    super(message);
    this.name = 'TauriCommandError';
    this.code = code;
    this.retryable = retryable;
  }
}

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    if (err instanceof Error) throw err;
    if (err && typeof err === 'object') {
      const rec = err as Record<string, unknown>;
      const msg =
        typeof rec.message === 'string' && rec.message.trim().length > 0
          ? rec.message
          : JSON.stringify(err);
      const code = typeof rec.code === 'string' && rec.code.trim().length > 0 ? rec.code : 'COMMAND_ERROR';
      const retryable = Boolean(rec.retryable);
      throw new TauriCommandError(msg || `Tauri command failed: ${cmd}`, code, retryable);
    }
    const message = typeof err === 'string' ? err : '';
    throw new TauriCommandError(message || `Tauri command failed: ${cmd}`);
  }
}

export async function getAppState(): Promise<AppRuntimeState | null> {
  if (!isTauriEnvironment()) return null;
  return invokeTauri<AppRuntimeState>('get_app_state');
}

export async function setOverlayMode(mode: OverlayMode): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invokeTauri<void>('set_overlay_mode', { mode });
}

export async function updateOverlayPreferences(
  hudCorner: HudCorner,
  overlayHotkey: string,
  extra?: {
    hudOpacity?: number;
    hudScale?: HudScalePercent;
    hudMonitor?: HudMonitorTarget;
    minimapSide?: MinimapSide;
    bookmarkHotkey?: string;
  }
): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invokeTauri<void>('update_overlay_preferences', {
    hudCorner,
    overlayHotkey,
    hudOpacity: extra?.hudOpacity ?? null,
    hudScale: extra?.hudScale ?? null,
    hudMonitor: extra?.hudMonitor ?? null,
    minimapSide: extra?.minimapSide ?? null,
    bookmarkHotkey: extra?.bookmarkHotkey ?? null,
  });
}

export interface HudPreferencesEvent {
  hudCorner: HudCorner;
  overlayHotkey: string;
  bookmarkHotkey?: string;
  hudOpacity: number;
  hudScale: HudScalePercent;
  hudMonitor: HudMonitorTarget;
  minimapSide: MinimapSide;
  hudX?: number | null;
  hudY?: number | null;
  hudLocked?: boolean;
  hudWidgets?: HudWidgetMap;
  hudLayoutPreset?: HudLayoutPreset;
  theme?: AppThemeMode;
  colorblindMode?: ColorblindMode;
  textScalePct?: number;
  showAdaptiveBuilds?: boolean;
  riotStrictHudMode?: boolean;
  targetDivision?: string;
  hudCaptionsEnabled?: boolean;
  hudFocusFadeStreak?: number;
  customSafeZones?: HudSafeZone[];
}

export async function setHudLocked(locked: boolean): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invokeTauri<void>('set_hud_locked', { locked });
}

export async function saveHudPosition(): Promise<[number, number] | null> {
  if (!isTauriEnvironment()) return null;
  return invokeTauri<[number, number]>('save_hud_position');
}

export async function resetHudPosition(): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invokeTauri<void>('reset_hud_position');
}

export async function saveHudWidgets(widgets: HudWidgetMap): Promise<HudWidgetMap> {
  const clean = sanitizeHudWidgetsClient(widgets);
  if (!isTauriEnvironment()) {
    const existing = await loadSettings();
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ ...existing, hudWidgets: clean }));
    return clean;
  }
  return invokeTauri<HudWidgetMap>('save_hud_widgets', { widgets: clean });
}

export async function resetHudWidgets(): Promise<HudWidgetMap> {
  if (!isTauriEnvironment()) {
    const existing = await loadSettings();
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ ...existing, hudWidgets: DEFAULT_HUD_WIDGETS })
    );
    return DEFAULT_HUD_WIDGETS;
  }
  return invokeTauri<HudWidgetMap>('reset_hud_widgets');
}

export async function subscribeHudPreferences(
  onPrefs: (prefs: HudPreferencesEvent) => void
): Promise<() => void> {
  return listenCurrentWindow<HudPreferencesEvent>('hud-preferences-changed', onPrefs);
}

export async function subscribePatchPackUpdated(
  onUpdate: (pack: ActivePatchPackStatus) => void
): Promise<() => void> {
  return listenCurrentWindow<ActivePatchPackStatus>('patch-pack-updated', onUpdate);
}

export async function loadLpHistory(): Promise<LpHistoryPoint[]> {
  if (!isTauriEnvironment()) {
    return [];
  }
  return invokeTauri<LpHistoryPoint[]>('get_lp_history');
}

export async function getLcuProfile(region: string): Promise<SummonerProfileSummary> {
  if (!isTauriEnvironment()) {
    throw new Error('LCU profile lookup requires running the Tauri desktop app.');
  }
  return invokeTauri<SummonerProfileSummary>('get_lcu_profile', { region });
}

export async function applyRunesAndSpells(
  runes: RunePageSpec,
  spell1Id: number,
  spell2Id: number
): Promise<{ success: boolean; message: string }> {
  if (!isTauriEnvironment()) {
    return {
      success: true,
      message: `Demo Mode: Would apply "${runes.name}" + Smite & secondary spell via LCU.`,
    };
  }
  return invokeTauri<{ success: boolean; message: string }>('apply_runes_and_spells', {
    runes,
    spell1Id,
    spell2Id,
  });
}

export async function loadSettings(): Promise<UserSettings> {
  if (!isTauriEnvironment()) {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<UserSettings>;
        return {
          ...DEFAULT_SETTINGS,
          ...parsed,
          hudWidgets: sanitizeHudWidgetsClient(parsed.hudWidgets),
          aiCoach: {
            ...DEFAULT_SETTINGS.aiCoach,
            ...(parsed.aiCoach ?? {}),
          },
          recording: {
            ...DEFAULT_RECORDING_SETTINGS,
            ...(parsed.recording ?? {}),
          },
        };
      } catch {
        return DEFAULT_SETTINGS;
      }
    }
    return DEFAULT_SETTINGS;
  }
  return invokeTauri<UserSettings>('get_settings');
}

export async function saveSettings(settings: UserSettings): Promise<void> {
  if (!isTauriEnvironment()) {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    return;
  }
  await invokeTauri<void>('save_settings', { settings });
}

export async function saveRiotApiKey(apiKey: string): Promise<boolean> {
  if (!isTauriEnvironment()) {
    return apiKey.trim().length > 0;
  }
  return invokeTauri<boolean>('save_riot_api_key', { apiKey });
}

export async function saveAiApiKey(apiKey: string, provider?: AiProvider): Promise<boolean> {
  if (!isTauriEnvironment()) {
    return apiKey.trim().length > 0;
  }
  return invokeTauri<boolean>('save_ai_api_key', {
    apiKey,
    provider: provider ?? null,
  });
}

export async function fetchSummonerProfile(
  riotId: string,
  region: string,
  recentWin?: boolean,
  matchId?: string
): Promise<SummonerProfileSummary> {
  if (!isTauriEnvironment()) {
    throw new Error(
      'Live Riot Web API lookup requires running the Tauri desktop app with your saved API key.'
    );
  }
  return invokeTauri<SummonerProfileSummary>('fetch_summoner_profile', {
    riotId,
    region,
    recentWin: recentWin ?? null,
    matchId: matchId ?? null,
  });
}

export async function syncDdragonPatch(): Promise<string> {
  if (!isTauriEnvironment()) {
    return '16.1.1';
  }
  return invokeTauri<string>('sync_ddragon');
}

export async function syncRecentMatches(
  puuid: string,
  region: string,
  count = 8
): Promise<MatchV5Detail[]> {
  if (!isTauriEnvironment()) {
    const { DEMO_POST_GAME_MATCHES } = await import('../domain/postGameFixtures');
    return DEMO_POST_GAME_MATCHES;
  }
  return invokeTauri<MatchV5Detail[]>('sync_recent_matches', {
    puuid,
    region,
    count,
  });
}

export async function getCachedMatches(puuid?: string): Promise<MatchV5Detail[]> {
  if (!isTauriEnvironment()) {
    return [];
  }
  return invokeTauri<MatchV5Detail[]>('get_cached_matches', {
    puuid: puuid ?? null,
  });
}

export async function loadClimbGoals(): Promise<ClimbGoal[]> {
  if (!isTauriEnvironment()) {
    const raw = localStorage.getItem(GOALS_STORAGE_KEY);
    if (!raw) return [];
    try {
      return JSON.parse(raw) as ClimbGoal[];
    } catch {
      return [];
    }
  }
  return invokeTauri<ClimbGoal[]>('get_climb_goals');
}

export async function upsertClimbGoal(goal: ClimbGoal): Promise<void> {
  if (!isTauriEnvironment()) {
    const existing = await loadClimbGoals();
    const filtered = existing.filter((g) => g.id !== goal.id);
    localStorage.setItem(GOALS_STORAGE_KEY, JSON.stringify([goal, ...filtered]));
    return;
  }
  await invokeTauri<void>('upsert_climb_goal', { goal });
}

export async function deleteClimbGoal(goalId: string): Promise<void> {
  if (!isTauriEnvironment()) {
    const existing = await loadClimbGoals();
    localStorage.setItem(
      GOALS_STORAGE_KEY,
      JSON.stringify(existing.filter((g) => g.id !== goalId))
    );
    return;
  }
  await invokeTauri<void>('delete_climb_goal', { goalId });
}

export async function setFocusGoal(goalId: string): Promise<ClimbGoal[]> {
  if (!isTauriEnvironment()) {
    const { setSingleFocusGoal } = await import('../domain/climbLadderEngine');
    const existing = await loadClimbGoals();
    const updated = setSingleFocusGoal(existing, goalId);
    localStorage.setItem(GOALS_STORAGE_KEY, JSON.stringify(updated));
    return updated;
  }
  return invokeTauri<ClimbGoal[]>('set_focus_goal', { goalId });
}

export async function getCachedMetaSnapshot(
  region?: string,
  patch?: string
): Promise<HighEloMetaSnapshot | null> {
  if (!isTauriEnvironment()) {
    return null;
  }
  return invokeTauri<HighEloMetaSnapshot | null>('get_cached_meta_snapshot', {
    region: region ?? null,
    patch: patch ?? null,
  });
}

export async function refreshHighEloMeta(
  region: string,
  maxMatches = 20,
  patch?: string
): Promise<HighEloMetaSnapshot> {
  if (!isTauriEnvironment()) {
    const { DEMO_HIGH_ELO_SNAPSHOT } = await import('../domain/postGameFixtures');
    return {
      ...DEMO_HIGH_ELO_SNAPSHOT,
      region: region.toUpperCase(),
      updatedAt: new Date().toISOString(),
    };
  }
  return invokeTauri<HighEloMetaSnapshot>('refresh_high_elo_meta', {
    region,
    maxMatches,
    patch: patch ?? null,
  });
}

export async function generateAiDebrief(context: string): Promise<string> {
  if (!isTauriEnvironment()) {
    throw new Error('DEMO_FALLBACK');
  }
  return invokeTauri<string>('generate_ai_debrief', { context });
}

export async function testAiConnection(
  provider: AiProvider,
  model: string,
  endpoint: string
): Promise<string> {
  if (!isTauriEnvironment()) {
    return 'Demo Mode: AI Coach connection test runs inside the Windows desktop app.';
  }
  return invokeTauri<string>('test_ai_connection', { provider, model, endpoint });
}

export async function listAiModels(
  provider: AiProvider,
  endpoint: string
): Promise<string[]> {
  if (!isTauriEnvironment() || provider === 'off') {
    return [];
  }
  return invokeTauri<string[]>('list_ai_models', { provider, endpoint });
}

export async function subscribeGameState(
  onUpdate: (state: AppRuntimeState) => void,
  onToggleMode: (mode: OverlayMode) => void
): Promise<() => void> {
  if (!isTauriEnvironment()) {
    return () => {};
  }
  const [unlistenState, unlistenMode] = await Promise.all([
    listenCurrentWindow<AppRuntimeState>('game-state-updated', onUpdate),
    listenCurrentWindow<OverlayMode>('overlay-mode-changed', onToggleMode),
  ]);
  return () => {
    unlistenState();
    unlistenMode();
  };
}

export async function checkRiotApiKeyHealth(
  region: string
): Promise<ApiKeyHealthStatus> {
  if (!isTauriEnvironment()) {
    return {
      status: 'missing',
      message: 'Browser demo mode — personal Riot API keys run inside the Windows app.',
      checkedAt: new Date().toISOString(),
    };
  }
  return invokeTauri<ApiKeyHealthStatus>('check_riot_api_key_health', { region });
}

export async function getAppMeta(): Promise<AppMetaInfo> {
  if (!isTauriEnvironment()) {
    return {
      version: pkg.version,
      commitSha: 'local',
      logDir: '%LOCALAPPDATA%\\dev.betterjungler.app\\logs',
    };
  }
  return invokeTauri<AppMetaInfo>('get_app_meta');
}

export async function openLogsFolder(): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invokeTauri<void>('open_logs_folder');
}

export async function checkForAppUpdate(): Promise<UpdateCheckResult> {
  if (!isTauriEnvironment()) {
    return {
      available: false,
      currentVersion: pkg.version,
    };
  }
  return invokeTauri<UpdateCheckResult>('check_update');
}

export async function installAppUpdate(): Promise<string> {
  if (!isTauriEnvironment()) {
    return 'Demo mode: updates install inside the Windows desktop app.';
  }
  return invokeTauri<string>('install_update');
}

export async function stageAppUpdate(): Promise<string> {
  if (!isTauriEnvironment()) {
    return pkg.version;
  }
  return invokeTauri<string>('stage_update');
}

export async function toAssetUrl(filePath: string): Promise<string> {
  if (!isTauriEnvironment()) {
    return filePath;
  }
  const { convertFileSrc } = await import('@tauri-apps/api/core');
  return convertFileSrc(filePath);
}

export async function probeHardwareEncoder(): Promise<HardwareEncoderStatus> {
  if (!isTauriEnvironment()) {
    return {
      hardwareAvailable: false,
      encoderNames: [],
      recommendedPreset: '720p30',
      message: 'Hardware GPU encoder probe runs inside the Windows desktop app.',
      leagueWindowMode: 'unknown',
    };
  }
  return invokeTauri<HardwareEncoderStatus>('probe_hardware_encoder');
}

export async function getRecordingStatus(): Promise<RecordingRuntimeStatus> {
  if (!isTauriEnvironment()) {
    return {
      state: 'idle',
      preset: '720p30',
      elapsedSec: 0,
      recordingId: null,
      encoderName: null,
      message: null,
    };
  }
  return invokeTauri<RecordingRuntimeStatus>('get_recording_status');
}

export async function listRecordings(): Promise<RecordingRecord[]> {
  if (!isTauriEnvironment()) {
    return [];
  }
  return invokeTauri<RecordingRecord[]>('list_recordings');
}

export async function getMatchRecording(matchId: string): Promise<MatchRecordingBundle> {
  if (!isTauriEnvironment()) {
    return {
      recording: null,
      clips: [],
      rofl: null,
      replayApiConnected: false,
      replayApiEnabled: false,
    };
  }
  return invokeTauri<MatchRecordingBundle>('get_match_recording', { matchId });
}

export async function toggleRecordingPin(
  recordingId: string,
  pinned: boolean
): Promise<RecordingRecord | null> {
  if (!isTauriEnvironment()) {
    return null;
  }
  return invokeTauri<RecordingRecord | null>('toggle_recording_pin', {
    recordingId,
    pinned,
  });
}

export async function deleteRecording(recordingId: string): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invokeTauri<void>('delete_recording', { recordingId });
}

export async function saveRecordingClip(
  recordingId: string,
  matchId: string | null,
  label: string,
  kind: string,
  gameTimeSec: number
): Promise<RecordingClipRecord> {
  if (!isTauriEnvironment()) {
    const startSec = Math.max(0, Math.round(gameTimeSec) - 12);
    return {
      id: `clip-${Date.now()}`,
      recordingId,
      matchId,
      label,
      kind,
      gameTimeSec,
      startSec,
      endSec: Math.round(gameTimeSec) + 6,
      pinned: true,
      createdAt: new Date().toISOString(),
      notes: '',
      tags: [],
    };
  }
  return invokeTauri<RecordingClipRecord>('save_recording_clip', {
    recordingId,
    matchId,
    label,
    kind,
    gameTimeSec,
  });
}

export async function updateRecordingClip(
  clipId: string,
  label: string,
  notes: string,
  tags: string[],
  pinned?: boolean
): Promise<RecordingClipRecord> {
  if (!isTauriEnvironment()) {
    return {
      id: clipId,
      recordingId: 'demo-rec',
      matchId: null,
      label,
      kind: 'bookmark',
      gameTimeSec: 0,
      startSec: 0,
      endSec: 18,
      pinned: pinned ?? true,
      createdAt: new Date().toISOString(),
      notes,
      tags,
    };
  }
  return invokeTauri<RecordingClipRecord>('update_recording_clip', {
    clipId,
    label,
    notes,
    tags,
    pinned: pinned ?? null,
  });
}

export async function getDdragonCatalogFromDb(): Promise<DdragonHydratedCatalog | null> {
  if (!isTauriEnvironment()) {
    return null;
  }
  return invokeTauri<DdragonHydratedCatalog | null>('get_ddragon_catalog');
}

export async function saveDdragonCatalogToDb(
  patchVersion: string,
  payload: DdragonHydratedCatalog
): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invokeTauri<void>('save_ddragon_catalog', { patchVersion, payload });
}

export async function validateAiResponse(
  context: string,
  response: string
): Promise<string[]> {
  if (!isTauriEnvironment()) {
    return [];
  }
  return invokeTauri<string[]>('validate_ai_response', { context, response });
}

export async function submitAiFeedback(
  matchId: string,
  provider: AiProvider,
  rating: 'helpful' | 'inaccurate',
  note = ''
): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invokeTauri<void>('submit_ai_feedback', { matchId, provider, rating, note });
}

export async function subscribeClimbGoalsUpdated(
  onUpdate: () => void
): Promise<() => void> {
  return listenCurrentWindow<unknown>('climb-goals-updated', () => {
    onUpdate();
  });
}

export async function deleteRecordingClip(clipId: string): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invokeTauri<void>('delete_recording_clip', { clipId });
}

export async function openRecordingsFolder(): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invokeTauri<void>('open_recordings_folder');
}

export async function inspectReplayConfig(): Promise<GameCfgReplayStatus> {
  if (!isTauriEnvironment()) {
    return {
      cfgExists: false,
      cfgPath: 'C:\\Riot Games\\League of Legends\\Config\\game.cfg',
      replayApiEnabled: false,
      windowMode: 'unknown',
      previewDiff: '[General]\nEnableReplayApi=1',
      hudConfig: { globalScale: null, minimapScale: null, flipMinimap: false },
    };
  }
  return invokeTauri<GameCfgReplayStatus>('inspect_replay_config');
}

export async function setReplayApiEnabled(enable: boolean): Promise<GameCfgReplayStatus> {
  if (!isTauriEnvironment()) {
    return {
      cfgExists: true,
      cfgPath: 'C:\\Riot Games\\League of Legends\\Config\\game.cfg',
      replayApiEnabled: enable,
      windowMode: 'borderless',
      previewDiff: `[General]\nEnableReplayApi=${enable ? 1 : 0}`,
      hudConfig: { globalScale: null, minimapScale: null, flipMinimap: false },
    };
  }
  return invokeTauri<GameCfgReplayStatus>('set_replay_api_enabled', { enable });
}

export async function seekRiotReplay(
  matchId: string,
  timeSec: number,
  launchIfClosed = true
): Promise<ReplaySeekResult> {
  if (!isTauriEnvironment()) {
    return {
      status: 'unavailable',
      message: 'Riot Replay API deep-links run inside the Windows desktop app.',
      targetSec: Math.max(0, Math.round(timeSec)),
    };
  }
  return invokeTauri<ReplaySeekResult>('seek_riot_replay', {
    matchId,
    timeSec,
    launchIfClosed,
  });
}

export type { SqlPersonalLearningSummary };

export async function getPersonalLearningSnapshot(
  puuid?: string | null,
  role: 'JUNGLE' | 'BOTTOM' = 'JUNGLE'
): Promise<SqlPersonalLearningSummary> {
  if (!isTauriEnvironment()) {
    return { jungleMatchCount: 0, baselines: [], mistakeSignatures: [] };
  }
  return invokeTauri<SqlPersonalLearningSummary>('get_personal_learning_snapshot', {
    puuid: puuid ?? null,
    role,
  });
}

export async function getActivePatchPack(): Promise<ActivePatchPackStatus | null> {
  if (!isTauriEnvironment()) {
    return null;
  }
  return invokeTauri<ActivePatchPackStatus>('get_active_patch_pack');
}

export async function installSignedPatchPack(
  envelopeJson: string
): Promise<ActivePatchPackStatus> {
  if (!isTauriEnvironment()) {
    throw new Error('Signed patch pack installation requires the desktop app.');
  }
  return invokeTauri<ActivePatchPackStatus>('install_signed_patch_pack', {
    envelopeJson,
  });
}

export async function checkAndUpdatePatchPack(): Promise<RemotePatchPackSyncResult | null> {
  if (!isTauriEnvironment()) {
    return null;
  }
  return invokeTauri<RemotePatchPackSyncResult>('check_and_update_patch_pack');
}

export async function saveRiotProxyToken(token: string): Promise<boolean> {
  if (!isTauriEnvironment()) {
    return token.trim().length > 0;
  }
  return invokeTauri<boolean>('save_riot_proxy_token', { token });
}

export async function saveLiveBookmark(
  label?: string,
  gameTimeSec?: number
): Promise<LiveBookmarkEvent> {
  if (!isTauriEnvironment()) {
    const cleanTime = Math.max(0, Math.round(gameTimeSec ?? 0));
    const mins = Math.floor(cleanTime / 60);
    const secs = String(cleanTime % 60).padStart(2, '0');
    return {
      label: label?.trim() || `Bookmark @ ${mins}:${secs}`,
      gameTimeSec: cleanTime,
      savedToClip: false,
      clipId: null,
      createdAt: new Date().toISOString(),
    };
  }
  return invokeTauri<LiveBookmarkEvent>('save_live_bookmark', {
    label: label ?? null,
    gameTimeSec: gameTimeSec ?? null,
  });
}

export async function subscribeHudBookmarkSaved(
  onSaved: (event: LiveBookmarkEvent) => void
): Promise<() => void> {
  return listenCurrentWindow<LiveBookmarkEvent>('hud-bookmark-saved', onSaved);
}

export async function saveFocusCheckin(checkin: FocusCheckinRecord): Promise<void> {
  if (!isTauriEnvironment()) {
    try {
      const existing = JSON.parse(
        localStorage.getItem(FOCUS_CHECKINS_STORAGE_KEY) || '[]'
      ) as FocusCheckinRecord[];
      const next = [
        { ...checkin, createdAt: checkin.createdAt || new Date().toISOString() },
        ...existing.filter((item) => item.matchId !== checkin.matchId),
      ].slice(0, 50);
      localStorage.setItem(FOCUS_CHECKINS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
    return;
  }
  await invokeTauri<void>('save_focus_checkin', {
    checkin: {
      ...checkin,
      note: checkin.note ?? '',
      createdAt: checkin.createdAt ?? '',
    },
  });
}

export async function listFocusCheckins(
  role?: string,
  limit = 20
): Promise<FocusCheckinRecord[]> {
  if (!isTauriEnvironment()) {
    try {
      const items = JSON.parse(
        localStorage.getItem(FOCUS_CHECKINS_STORAGE_KEY) || '[]'
      ) as FocusCheckinRecord[];
      return role
        ? items.filter((i) => i.role === role).slice(0, limit)
        : items.slice(0, limit);
    } catch {
      return [];
    }
  }
  return invokeTauri<FocusCheckinRecord[]>('list_focus_checkins', {
    role: role ?? null,
    limit,
  });
}

export async function listMatchupNotes(
  role?: string,
  myChampion?: string
): Promise<MatchupNoteRecord[]> {
  if (!isTauriEnvironment()) {
    try {
      const items = JSON.parse(
        localStorage.getItem(MATCHUP_NOTES_STORAGE_KEY) || '[]'
      ) as MatchupNoteRecord[];
      return items.filter(
        (n) =>
          (!role || n.role === role) &&
          (!myChampion || n.myChampion.toLowerCase() === myChampion.toLowerCase())
      );
    } catch {
      return [];
    }
  }
  return invokeTauri<MatchupNoteRecord[]>('list_matchup_notes', {
    role: role ?? null,
    myChampion: myChampion ?? null,
  });
}

export async function upsertMatchupNote(
  role: string,
  myChampion: string,
  enemyChampion: string,
  note: string
): Promise<MatchupNoteRecord> {
  if (!isTauriEnvironment()) {
    const record: MatchupNoteRecord = {
      id: `${role}:${myChampion.toLowerCase()}:${enemyChampion.toLowerCase()}`,
      role,
      myChampion: myChampion.toLowerCase(),
      enemyChampion: enemyChampion.toLowerCase(),
      note: note.trim(),
      updatedAt: new Date().toISOString(),
    };
    try {
      const items = JSON.parse(
        localStorage.getItem(MATCHUP_NOTES_STORAGE_KEY) || '[]'
      ) as MatchupNoteRecord[];
      const next = [record, ...items.filter((i) => i.id !== record.id)].slice(0, 100);
      localStorage.setItem(MATCHUP_NOTES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
    return record;
  }
  return invokeTauri<MatchupNoteRecord>('upsert_matchup_note', {
    role,
    myChampion,
    enemyChampion,
    note,
  });
}

export async function deleteMatchupNote(id: string): Promise<void> {
  if (!isTauriEnvironment()) {
    try {
      const items = JSON.parse(
        localStorage.getItem(MATCHUP_NOTES_STORAGE_KEY) || '[]'
      ) as MatchupNoteRecord[];
      localStorage.setItem(
        MATCHUP_NOTES_STORAGE_KEY,
        JSON.stringify(items.filter((i) => i.id !== id))
      );
    } catch {
      // ignore
    }
    return;
  }
  await invokeTauri<void>('delete_matchup_note', { id });
}

const LESSON_CARDS_STORAGE_KEY = 'betterjungler_lesson_cards_v1';
const READINESS_STORAGE_KEY = 'betterjungler_readiness_v1';
const PUZZLE_ATTEMPTS_STORAGE_KEY = 'betterjungler_puzzle_attempts_v1';
const IF_THEN_PLANS_STORAGE_KEY = 'betterjungler_if_then_plans_v1';

const LEITNER_BOX_DAYS = [1, 3, 7, 14, 30] as const;

export async function deleteAllLocalData(): Promise<void> {
  if (!isTauriEnvironment()) {
    try {
      localStorage.removeItem(GOALS_STORAGE_KEY);
      localStorage.removeItem(SETTINGS_STORAGE_KEY);
      localStorage.removeItem(FOCUS_CHECKINS_STORAGE_KEY);
      localStorage.removeItem(MATCHUP_NOTES_STORAGE_KEY);
      localStorage.removeItem(LESSON_CARDS_STORAGE_KEY);
      localStorage.removeItem(READINESS_STORAGE_KEY);
      localStorage.removeItem(PUZZLE_ATTEMPTS_STORAGE_KEY);
      localStorage.removeItem(IF_THEN_PLANS_STORAGE_KEY);
    } catch {
      // ignore
    }
    return;
  }
  await invokeTauri<void>('delete_all_local_data');
}

export async function logFrontendError(
  source: string,
  message: string,
  stack?: string
): Promise<void> {
  if (!isTauriEnvironment()) return;
  try {
    await invokeTauri<void>('log_frontend_error', {
      source,
      message,
      stack: stack ?? null,
    });
  } catch {
    // avoid infinite recursion inside global error handlers
  }
}

export async function listLessonCards(
  role?: string,
  limit = 100
): Promise<LessonCardRecord[]> {
  if (!isTauriEnvironment()) {
    try {
      const items = JSON.parse(
        localStorage.getItem(LESSON_CARDS_STORAGE_KEY) || '[]'
      ) as LessonCardRecord[];
      return items
        .filter((c) => !role || c.role === role)
        .slice(0, limit);
    } catch {
      return [];
    }
  }
  return invokeTauri<LessonCardRecord[]>('list_lesson_cards', {
    role: role ?? null,
    limit,
  });
}

export async function upsertLessonCard(input: {
  id?: string;
  role: string;
  champion?: string;
  title: string;
  content: string;
  source?: string;
}): Promise<LessonCardRecord> {
  if (!isTauriEnvironment()) {
    const now = new Date().toISOString();
    const record: LessonCardRecord = {
      id: input.id ?? `lesson-${Date.now()}`,
      role: input.role,
      champion: input.champion ?? '',
      title: input.title.trim(),
      content: input.content.trim(),
      source: input.source ?? 'manual',
      boxNum: 1,
      nextReviewAt: now,
      createdAt: now,
      updatedAt: now,
    };
    try {
      const items = JSON.parse(
        localStorage.getItem(LESSON_CARDS_STORAGE_KEY) || '[]'
      ) as LessonCardRecord[];
      const next = [record, ...items.filter((i) => i.id !== record.id)].slice(0, 120);
      localStorage.setItem(LESSON_CARDS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
    return record;
  }
  return invokeTauri<LessonCardRecord>('upsert_lesson_card', {
    id: input.id ?? null,
    role: input.role,
    champion: input.champion ?? '',
    title: input.title,
    content: input.content,
    source: input.source ?? 'manual',
  });
}

export async function reviewLessonCard(
  id: string,
  remembered: boolean
): Promise<LessonCardRecord> {
  if (!isTauriEnvironment()) {
    const items = await listLessonCards();
    const existing = items.find((i) => i.id === id);
    const nowMs = Date.now();
    const nextBox = remembered ? Math.min(5, (existing?.boxNum ?? 1) + 1) : 1;
    const days = LEITNER_BOX_DAYS[nextBox - 1] ?? 1;
    const updated: LessonCardRecord = {
      ...(existing ?? {
        id,
        role: 'jungle',
        champion: '',
        title: 'Lesson',
        content: '',
        source: 'manual',
        createdAt: new Date(nowMs).toISOString(),
      }),
      boxNum: nextBox,
      nextReviewAt: new Date(nowMs + days * 86_400_000).toISOString(),
      updatedAt: new Date(nowMs).toISOString(),
    };
    try {
      const next = [updated, ...items.filter((i) => i.id !== id)];
      localStorage.setItem(LESSON_CARDS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
    return updated;
  }
  return invokeTauri<LessonCardRecord>('review_lesson_card', { id, remembered });
}

export async function deleteLessonCard(id: string): Promise<void> {
  if (!isTauriEnvironment()) {
    try {
      const items = await listLessonCards();
      localStorage.setItem(
        LESSON_CARDS_STORAGE_KEY,
        JSON.stringify(items.filter((i) => i.id !== id))
      );
    } catch {
      // ignore
    }
    return;
  }
  await invokeTauri<void>('delete_lesson_card', { id });
}

export async function saveReadinessCheckin(
  mood: string,
  note: string
): Promise<ReadinessCheckinRecord> {
  if (!isTauriEnvironment()) {
    const record: ReadinessCheckinRecord = {
      id: `ready-${Date.now()}`,
      mood,
      note: note.trim(),
      createdAt: new Date().toISOString(),
    };
    try {
      const items = JSON.parse(
        localStorage.getItem(READINESS_STORAGE_KEY) || '[]'
      ) as ReadinessCheckinRecord[];
      localStorage.setItem(READINESS_STORAGE_KEY, JSON.stringify([record, ...items].slice(0, 60)));
    } catch {
      // ignore
    }
    return record;
  }
  return invokeTauri<ReadinessCheckinRecord>('save_readiness_checkin', { mood, note });
}

export async function listReadinessCheckins(limit = 20): Promise<ReadinessCheckinRecord[]> {
  if (!isTauriEnvironment()) {
    try {
      const items = JSON.parse(
        localStorage.getItem(READINESS_STORAGE_KEY) || '[]'
      ) as ReadinessCheckinRecord[];
      return items.slice(0, limit);
    } catch {
      return [];
    }
  }
  return invokeTauri<ReadinessCheckinRecord[]>('list_readiness_checkins', { limit });
}

export async function savePuzzleAttempt(input: {
  matchId: string;
  momentKey: string;
  chosenIndex: number;
  correct: boolean;
}): Promise<PuzzleAttemptRecord> {
  if (!isTauriEnvironment()) {
    const record: PuzzleAttemptRecord = {
      id: `puzzle-${Date.now()}`,
      matchId: input.matchId,
      momentKey: input.momentKey,
      chosenIndex: input.chosenIndex,
      correct: input.correct,
      createdAt: new Date().toISOString(),
    };
    try {
      const items = JSON.parse(
        localStorage.getItem(PUZZLE_ATTEMPTS_STORAGE_KEY) || '[]'
      ) as PuzzleAttemptRecord[];
      localStorage.setItem(
        PUZZLE_ATTEMPTS_STORAGE_KEY,
        JSON.stringify([record, ...items].slice(0, 120))
      );
    } catch {
      // ignore
    }
    return record;
  }
  return invokeTauri<PuzzleAttemptRecord>('save_puzzle_attempt', input);
}

export async function listPuzzleAttempts(
  matchId?: string,
  limit = 100
): Promise<PuzzleAttemptRecord[]> {
  if (!isTauriEnvironment()) {
    try {
      const items = JSON.parse(
        localStorage.getItem(PUZZLE_ATTEMPTS_STORAGE_KEY) || '[]'
      ) as PuzzleAttemptRecord[];
      return (matchId ? items.filter((i) => i.matchId === matchId) : items).slice(0, limit);
    } catch {
      return [];
    }
  }
  return invokeTauri<PuzzleAttemptRecord[]>('list_puzzle_attempts', {
    matchId: matchId ?? null,
    limit,
  });
}

export async function listIfThenPlans(role?: string): Promise<IfThenPlanRecord[]> {
  if (!isTauriEnvironment()) {
    try {
      const items = JSON.parse(
        localStorage.getItem(IF_THEN_PLANS_STORAGE_KEY) || '[]'
      ) as IfThenPlanRecord[];
      return role ? items.filter((i) => i.role === role) : items;
    } catch {
      return [];
    }
  }
  return invokeTauri<IfThenPlanRecord[]>('list_if_then_plans', { role: role ?? null });
}

export async function upsertIfThenPlan(input: {
  id?: string;
  role: string;
  triggerText: string;
  actionText: string;
  active: boolean;
}): Promise<IfThenPlanRecord> {
  if (!isTauriEnvironment()) {
    const now = new Date().toISOString();
    const record: IfThenPlanRecord = {
      id: input.id ?? `ifthen-${Date.now()}`,
      role: input.role,
      triggerText: input.triggerText.trim(),
      actionText: input.actionText.trim(),
      active: input.active,
      createdAt: now,
      updatedAt: now,
    };
    try {
      const items = await listIfThenPlans();
      const next = [record, ...items.filter((i) => i.id !== record.id)].slice(0, 60);
      localStorage.setItem(IF_THEN_PLANS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
    return record;
  }
  return invokeTauri<IfThenPlanRecord>('upsert_if_then_plan', {
    id: input.id ?? null,
    role: input.role,
    triggerText: input.triggerText,
    actionText: input.actionText,
    active: input.active,
  });
}

export async function deleteIfThenPlan(id: string): Promise<void> {
  if (!isTauriEnvironment()) {
    try {
      const items = await listIfThenPlans();
      localStorage.setItem(
        IF_THEN_PLANS_STORAGE_KEY,
        JSON.stringify(items.filter((i) => i.id !== id))
      );
    } catch {
      // ignore
    }
    return;
  }
  await invokeTauri<void>('delete_if_then_plan', { id });
}
