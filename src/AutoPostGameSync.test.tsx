import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEMO_POST_GAME_MATCHES } from './domain/postGameFixtures';
import { DEMO_IN_GAME_MID } from './domain/simulationFixtures';
import type { AppRuntimeState } from './types/riot';

const {
  mockSyncRecentMatches,
  mockFetchSummonerProfile,
  emitGameStateRef,
} = vi.hoisted(() => ({
  mockSyncRecentMatches: vi.fn(),
  mockFetchSummonerProfile: vi.fn(),
  emitGameStateRef: { current: null as ((state: AppRuntimeState) => void) | null },
}));

vi.mock('./services/ddragonService', () => ({
  fetchLatestPatchVersion: vi.fn().mockResolvedValue('16.23.1'),
  syncFullDdragonCatalog: vi.fn().mockResolvedValue({
    patch: '16.23.1',
    championsById: {},
    itemsById: {},
  }),
  getChampionIconUrl: (key: string) => `https://example.invalid/${key}.png`,
  getItemIconUrl: (id: number) => `https://example.invalid/item-${id}.png`,
  getProfileIconUrl: (id: number) => `https://example.invalid/profile-${id}.png`,
  getOfficialMapUrl: () => '/map11.png',
}));

vi.mock('./services/tauriBridge', () => ({
  isTauriEnvironment: () => true,
  loadSettings: vi.fn().mockResolvedValue({
    riotId: 'JungleMain#EUW',
    region: 'EUW1',
    lolInstallPath: 'C:\\Riot Games\\League of Legends',
    overlayHotkey: 'Alt+J',
    hudCorner: 'beside-minimap',
    hudOpacity: 92,
    targetDivision: 'PLATINUM IV',
    hasApiKey: true,
    aiCoach: {
      provider: 'off',
      model: 'gemini-2.5-flash',
      endpoint: 'http://127.0.0.1:11434',
      hasApiKey: false,
    },
  }),
  checkRiotApiKeyHealth: vi.fn().mockResolvedValue({
    status: 'valid',
    message: 'OK',
    checkedAt: '2026-11-27T00:00:00Z',
  }),
  getAppMeta: vi.fn().mockResolvedValue({
    version: '0.4.0',
    commitSha: 'test',
    logDir: '',
  }),
  syncDdragonPatch: vi.fn().mockResolvedValue('16.23.1'),
  getAppState: vi.fn().mockResolvedValue({
    phase: 'in_game',
    gameflowPhase: 'InProgress',
    canInstallUpdate: false,
    lcuConnected: true,
    liveClientConnected: true,
    champSelect: null,
    liveGame: DEMO_IN_GAME_MID,
    summonerProfile: {
      riotId: 'JungleMain#EUW',
      puuid: 'puuid-1',
      region: 'EUW1',
      summonerLevel: 100,
      tier: 'GOLD',
      rank: 'II',
      leaguePoints: 40,
      wins: 10,
      losses: 8,
      topMasteryChampionIds: [234],
    },
    patchVersion: '16.23.1',
  } satisfies AppRuntimeState),
  loadClimbGoals: vi.fn().mockResolvedValue([]),
  getCachedMetaSnapshot: vi.fn().mockResolvedValue(null),
  getCachedMatches: vi.fn().mockResolvedValue([DEMO_POST_GAME_MATCHES[1]!]),
  getActivePatchPack: vi.fn().mockResolvedValue(null),
  installSignedPatchPack: vi.fn(),
  checkAndUpdatePatchPack: vi.fn().mockResolvedValue(null),
  subscribePatchPackUpdated: vi.fn().mockResolvedValue(() => {}),
  subscribeHudPreferences: vi.fn().mockResolvedValue(() => {}),
  subscribeHudBookmarkSaved: vi.fn().mockResolvedValue(() => {}),
  saveLiveBookmark: vi.fn().mockResolvedValue({
    label: 'Bookmark @ 0:00',
    gameTimeSec: 0,
    savedToClip: false,
    clipId: null,
    createdAt: '2026-11-30T00:00:00Z',
  }),
  listFocusCheckins: vi.fn().mockResolvedValue([]),
  saveFocusCheckin: vi.fn().mockResolvedValue(undefined),
  listMatchupNotes: vi.fn().mockResolvedValue([]),
  upsertMatchupNote: vi.fn().mockResolvedValue({
    id: 'jungle:viego:leesin',
    role: 'jungle',
    myChampion: 'viego',
    enemyChampion: 'leesin',
    note: '',
    updatedAt: '2026-11-30T00:00:00Z',
  }),
  deleteMatchupNote: vi.fn().mockResolvedValue(undefined),
  saveRiotProxyToken: vi.fn().mockResolvedValue(false),
  loadLpHistory: vi.fn().mockResolvedValue([]),
  subscribeGameState: vi.fn().mockImplementation(async (onGame: (s: AppRuntimeState) => void) => {
    emitGameStateRef.current = onGame;
    return () => {};
  }),
  syncRecentMatches: mockSyncRecentMatches,
  fetchSummonerProfile: mockFetchSummonerProfile,
  getLcuProfile: vi.fn(),
  checkForAppUpdate: vi.fn().mockResolvedValue({
    available: false,
    currentVersion: '0.4.0',
    latestVersion: null,
    body: null,
    date: null,
  }),
  installAppUpdate: vi.fn(),
  setOverlayMode: vi.fn(),
  upsertClimbGoal: vi.fn(),
  deleteClimbGoal: vi.fn(),
  setFocusGoal: vi.fn().mockResolvedValue([]),
  refreshHighEloMeta: vi.fn(),
  saveSettings: vi.fn(),
  saveRiotApiKey: vi.fn(),
  saveAiApiKey: vi.fn(),
  openLogsFolder: vi.fn(),
  getMatchRecording: vi.fn().mockResolvedValue({
    recording: null,
    clips: [],
    rofl: null,
    replayApiConnected: false,
    replayApiEnabled: false,
  }),
  toAssetUrl: vi.fn(async (p: string) => p),
  probeHardwareEncoder: vi.fn().mockResolvedValue({
    hardwareAvailable: false,
    encoderNames: [],
    recommendedPreset: '720p30',
    message: 'test',
    leagueWindowMode: 'unknown',
  }),
  inspectReplayConfig: vi.fn().mockResolvedValue({
    cfgExists: false,
    cfgPath: '',
    replayApiEnabled: false,
    windowMode: 'unknown',
    previewDiff: '',
  }),
  listRecordings: vi.fn().mockResolvedValue([]),
  getPersonalLearningSnapshot: vi.fn().mockResolvedValue({
    jungleMatchCount: 0,
    baselines: [],
    mistakeSignatures: [],
  }),
  listLessonCards: vi.fn().mockResolvedValue([]),
  upsertLessonCard: vi.fn().mockResolvedValue({
    id: 'lesson-1',
    championKey: 'viego',
    role: 'jungle',
    title: 'Test',
    cue: 'Test cue',
    sourceMatchId: null,
    leitnerBox: 1,
    dueAt: '2026-11-30T00:00:00Z',
    lastReviewedAt: null,
    reviewCount: 0,
    createdAt: '2026-11-30T00:00:00Z',
    updatedAt: '2026-11-30T00:00:00Z',
  }),
  reviewLessonCard: vi.fn().mockResolvedValue(undefined),
  deleteLessonCard: vi.fn().mockResolvedValue(undefined),
  saveReadinessCheckin: vi.fn().mockResolvedValue({
    id: 'checkin-1',
    energy: 3,
    focus: 3,
    tiltRisk: 1,
    note: '',
    verdict: 'ok',
    createdAt: '2026-11-30T00:00:00Z',
  }),
  listReadinessCheckins: vi.fn().mockResolvedValue([]),
  savePuzzleAttempt: vi.fn().mockResolvedValue({
    id: 'puzzle-1',
    matchId: 'EUW1_1',
    minute: 8,
    prompt: 'Test puzzle',
    chosenOption: 'A',
    recommendedOption: 'A',
    correct: true,
    createdAt: '2026-11-30T00:00:00Z',
  }),
  listPuzzleAttempts: vi.fn().mockResolvedValue([]),
  listIfThenPlans: vi.fn().mockResolvedValue([]),
  upsertIfThenPlan: vi.fn().mockResolvedValue({
    id: 'plan-1',
    triggerCue: 'When behind',
    actionCue: 'Play for cross-map camp',
    role: 'jungle',
    active: true,
    createdAt: '2026-11-30T00:00:00Z',
    updatedAt: '2026-11-30T00:00:00Z',
  }),
  deleteIfThenPlan: vi.fn().mockResolvedValue(undefined),
  deleteAllLocalData: vi.fn().mockResolvedValue(undefined),
  logFrontendError: vi.fn().mockResolvedValue(undefined),
}));

import { App } from './App';

describe('Automated Post-Game Sync Loop', () => {
  afterEach(() => {
    vi.useRealTimers();
    mockSyncRecentMatches.mockReset();
    mockFetchSummonerProfile.mockReset();
    localStorage.clear();
  });

  it('ignores stale top matches at 8s, auto-switches PostGameReviewView at 20s on new matchId, and passes true win to fetchSummonerProfile', async () => {
    await import('./components/PostGameReviewView');
    vi.useFakeTimers();

    const oldMatch = DEMO_POST_GAME_MATCHES[1]!;
    const newMatch = {
      ...DEMO_POST_GAME_MATCHES[0]!,
      matchId: 'EUW1_NEW_POST_GAME_999',
      playedAt: new Date(Date.now() - 25 * 60 * 1000).toISOString(),
      championName: 'Viego',
      win: true,
    };

    mockSyncRecentMatches
      .mockResolvedValueOnce([oldMatch])
      .mockResolvedValueOnce([newMatch, oldMatch]);
    mockFetchSummonerProfile.mockResolvedValue({
      riotId: 'JungleMain#EUW',
      puuid: 'puuid-1',
      region: 'EUW1',
      summonerLevel: 100,
      tier: 'GOLD',
      rank: 'II',
      leaguePoints: 62,
      wins: 11,
      losses: 8,
      topMasteryChampionIds: [234],
    });

    render(<App />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Transition from in_game -> post_game
    await act(async () => {
      emitGameStateRef.current?.({
        phase: 'post_game',
        gameflowPhase: 'EndOfGame',
        canInstallUpdate: true,
        lcuConnected: true,
        liveClientConnected: false,
        champSelect: null,
        liveGame: null,
        summonerProfile: null,
        patchVersion: '16.23.1',
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Mounted on PostGameReviewView showing oldMatch initially; no sync yet before 8s
    expect(screen.getByText(/Last Game Takeaway/i)).toBeInTheDocument();
    expect(mockSyncRecentMatches).not.toHaveBeenCalled();

    // At 8s: Match-V5 returns stale oldMatch -> must NOT show Auto-Synced or call fetchSummonerProfile
    await act(async () => {
      vi.advanceTimersByTime(8000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockSyncRecentMatches).toHaveBeenCalledTimes(1);
    expect(mockFetchSummonerProfile).not.toHaveBeenCalled();
    expect(screen.queryByText('1 new')).not.toBeInTheDocument();

    // At 20s: Match-V5 returns newMatch -> highlights New card in list and updates LP with true win
    await act(async () => {
      vi.advanceTimersByTime(12000);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockSyncRecentMatches).toHaveBeenCalledTimes(2);
    expect(mockFetchSummonerProfile).toHaveBeenCalledWith(
      'JungleMain#EUW',
      'EUW1',
      true,
      'EUW1_NEW_POST_GAME_999'
    );
    expect(screen.getByText('1 new')).toBeInTheDocument();
    const newCard = screen.getByRole('button', { name: /Open Viego/i });
    expect(newCard).toBeInTheDocument();
    fireEvent.click(newCard);
    expect(
      screen.getByRole('heading', { name: new RegExp(`Viego vs ${newMatch.enemyJunglerName}`, 'i') })
    ).toBeInTheDocument();
  });
});
