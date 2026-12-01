import type { LaneRole, MapSide } from './riot';

export type DamageProfile = 'ad' | 'ap' | 'hybrid' | 'tank';

export type ChampionClass =
  | 'bruiser'
  | 'assassin'
  | 'tank'
  | 'skirmisher'
  | 'marksman'
  | 'mage'
  | 'support';

export type PowerSpike = 'early' | 'mid' | 'late';

export type MetaTier = 'S+' | 'S' | 'A' | 'B';

export interface RunePageSpec {
  name: string;
  primaryStyleId: number;
  subStyleId: number;
  selectedPerkIds: [number, number, number, number, number, number, number, number, number];
  summaryLabels: string[];
}

export interface JungleRouteStep {
  order: number;
  campId: string;
  campName: string;
  /** Normalized Summoner's Rift coordinate [0..1000] (0,0 = top-left, 1000,1000 = bottom-right) */
  x: number;
  y: number;
  targetTime: string;
  note: string;
}

export type JungleRouteStage =
  | 'clear_1'
  | 'clear_2'
  | 'objective_sync'
  | 'late_baron';

export interface JungleRoute {
  id: string;
  clearNumber: 1 | 2 | 3 | 4;
  shortLabel: string;
  descriptor: string;
  label: string;
  side: MapSide;
  stage: JungleRouteStage;
  stageLabel: string;
  objectiveFocus?: 'dragon' | 'grubs' | 'herald' | 'baron';
  timeWindow: string;
  whyThisClear: string;
  style: 'full_clear' | 'three_camp_gank' | 'invade';
  summary: string;
  steps: JungleRouteStep[];
}

export interface JungleFormVariant {
  id: 'rhaast' | 'shadow_assassin';
  label: string;
  damageProfile: DamageProfile;
  championClass: ChampionClass;
  recommendedRunes: RunePageSpec;
  coreItemIds: number[];
  situationalItemIds: number[];
  bootItemId: number;
}

export interface JungleChampionProfile {
  championId: number;
  key: string;
  name: string;
  metaTier: MetaTier;
  metaScore: number;
  damageProfile: DamageProfile;
  championClass: ChampionClass;
  engageScore: number; // 1..10
  hardCcScore: number; // 1..10
  frontlineScore: number; // 1..10
  powerSpike: PowerSpike;
  clearSpeed: 'fast' | 'medium' | 'slow';
  hasHeavyHealing?: boolean;
  strongIntoIds: number[];
  weakIntoIds: number[];
  synergizesWithIds: number[];
  recommendedSpells: [number, number]; // [spell1Id, spell2Id]
  recommendedJunglePet?: 1101 | 1102 | 1103;
  recommendedRunes: RunePageSpec;
  coreItemIds: number[];
  situationalItemIds: number[];
  bootItemId: number;
  fullBuildBootReplacementId: number;
  preferredFirstClear: 'full_clear' | 'three_camp_gank';
  formVariants?: JungleFormVariant[];
}

export interface ChampionMetaEntry {
  championId: number;
  key: string;
  name: string;
  damageProfile: DamageProfile;
  championClass: ChampionClass;
  engageScore: number;
  hardCcScore: number;
  frontlineScore: number;
  powerSpike: PowerSpike;
  hasHeavyHealing?: boolean;
  volatileLane?: boolean;
}

export type ItemTag =
  | 'anti-heal'
  | 'mr'
  | 'armor'
  | 'anti-crit'
  | 'armor-pen'
  | 'magic-pen'
  | 'tenacity'
  | 'anti-burst'
  | 'boots'
  | 'trinket'
  | 'consumable'
  | 'elixir'
  | 'full-build-swap';

export interface ItemMetadata {
  id: number;
  name: string;
  cost: number;
  tags: ItemTag[];
  shortReason: string;
  buildsFromIds?: number[];
}

export interface TeamCompAnalysis {
  adScore: number;
  apScore: number;
  engageScore: number;
  ccScore: number;
  frontlineScore: number;
  earlyPower: number;
  latePower: number;
  archetype:
    | 'Front-to-Back Teamfight'
    | 'Dive & Pick'
    | 'Early Snowball'
    | 'Scaling Siege / Control'
    | 'Skirmish & Split-Push';
  gaps: string[];
  strengths: string[];
}

export interface ChampSelectRecommendation {
  champion: JungleChampionProfile;
  totalScore: number;
  breakdown: {
    meta: number;
    teamNeed: number;
    matchup: number;
    synergy: number;
    mastery: number;
  };
  reasons: string[];
  warnings: string[];
}

export interface WardSpot {
  id: string;
  label: string;
  kind: 'stealth' | 'control' | 'deep';
  phase: 'early' | 'objective' | 'mid_late';
  x: number;
  y: number;
  timing: string;
  reason: string;
}

export interface EnemyJunglePlaybook {
  enemyChampionName: string;
  expectedStart: string;
  wardTarget115: string;
  invadeRisk: 'low' | 'medium' | 'high';
  counterPlan: string;
}

export interface LaneGankabilityRow {
  lane: 'top' | 'middle' | 'bottom';
  allyLabel: string;
  enemyLabel: string;
  priorityScore: number;
  verdict: 'Strong Side' | 'Playable' | 'Weak Side';
  tip: string;
}

export interface SmiteTierStatus {
  tierName: 'Base' | 'Unleashed' | 'Primal';
  damage: number;
  estimatedStacksRemaining: number;
  note: string;
}

export interface WinConditionPlan {
  allyAnalysis: TeamCompAnalysis;
  enemyAnalysis: TeamCompAnalysis;
  primaryWinCondition: string;
  enemyWinConditionToDeny: string;
  strongSide: 'top' | 'bot' | 'mid';
  weakSide: 'top' | 'bot';
  strongSideReason: string;
  phasePlaybook: {
    early: string;
    mid: string;
    late: string;
  };
  enemyJunglePlaybook: EnemyJunglePlaybook;
  laneGankability: LaneGankabilityRow[];
  routes: JungleRoute[];
  recommendedRouteId: string;
  wardSpots: WardSpot[];
}

export interface ObjectiveWindow {
  id: string;
  name: string;
  status: 'upcoming' | 'prep_vision' | 'live' | 'slain';
  secondsRemaining: number;
  nextSpawnFormatted: string;
  priority: 'critical' | 'high' | 'medium';
  actionText: string;
}

export interface ThreatAssessment {
  healingThreat: boolean;
  apThreat: boolean;
  adThreat: boolean;
  critThreat: boolean;
  tankThreat: boolean;
  ccThreat: boolean;
  armorStackingThreat?: boolean;
  mrStackingThreat?: boolean;
  suppressionThreat?: boolean;
  allyAntiHealCount?: number;
  allyShredCount?: number;
  topThreats?: Array<{
    championName: string;
    threatScore: number;
    damageType: 'ad' | 'ap' | 'hybrid' | 'tank';
    completedItems: number;
    level: number;
    kda: string;
  }>;
  reasons: string[];
}

export interface ItemRecommendation {
  item: ItemMetadata;
  reason: string;
  affordableNow: boolean;
  goldNeeded: number;
  ownedComponentGold?: number;
  affordableComponents: ItemMetadata[];
}

export interface AdaptiveBuildPlan {
  threats: ThreatAssessment;
  nextItem: ItemRecommendation | null;
  upcomingQueue: ItemRecommendation[];
  junglePetAdvice?: {
    item: ItemMetadata;
    reason: string;
  } | null;
  trinketAdvice: {
    item: ItemMetadata;
    reason: string;
  };
  consumableAdvice: {
    item: ItemMetadata;
    reason: string;
  }[];
  isFullBuild: boolean;
  fullBuildAlternatives: {
    replaceTarget: string;
    recommendedItem: ItemMetadata;
    reason: string;
  }[];
  gameStateTone?: 'ahead' | 'even' | 'behind';
  teamItemGoldDelta?: number;
}

export type MacroCategory = 'clear' | 'gank' | 'invade' | 'push' | 'objective' | 'vision';

export interface MacroCue {
  id: string;
  category: MacroCategory;
  priority: 'urgent' | 'high' | 'normal';
  title: string;
  detail: string;
  source?: 'standard' | 'personal_guardrail';
  score?: number;
  expiresAtSec?: number;
  tag?: string;
}

export interface ObjectiveTimingsConfig {
  scuttleInitialSec: number;
  dragonFirstSpawnSec: number;
  dragonRespawnSec: number;
  elderRespawnSec: number;
  voidgrubsSpawnSec: number;
  voidgrubsDespawnSec?: number;
  heraldSpawnSec: number;
  heraldDespawnSec: number;
  atakhanSpawnSec?: number;
  baronSpawnSec: number;
  baronRespawnSec: number;
}

export interface SmiteThresholdsConfig {
  baseDamage: number;
  unleashedDamage: number;
  primalDamage: number;
  unleashedStacks: number;
  primalStacks: number;
}

export interface ChampionTierOverride {
  championId: number;
  championName: string;
  metaTier: string;
  metaScore: number;
}

export type CoachedRole = 'jungle' | 'bottom';

export type AdcKpiKey =
  | 'csAt10'
  | 'csPerMin'
  | 'goldDiffAt15'
  | 'damageSharePct'
  | 'deathsPre14'
  | 'turretPlates'
  | 'killParticipationPct';

export interface AdcDivisionBenchmark {
  csAt10: number;
  csPerMin: number;
  goldDiffAt15: number;
  damageSharePct: number;
  deathsPre14: number;
  turretPlates: number;
  killParticipationPct: number;
}

export interface ChampionPackOverride {
  role?: 'JUNGLE' | 'BOTTOM';
  coreItemIds?: number[];
  situationalItemIds?: number[];
  bootItemId?: number;
  skillMaxOrder?: [string, string, string];
  runes?: RunePageSpec;
  summonerSpells?: [number, number];
  sampleSize?: number;
  notes?: string;
}

export interface MetaPackChampionSummary {
  championId: number;
  championName: string;
  winRate: number;
  pickRate: number;
  tier: string;
}

export interface MetaPackPayload {
  patch: string;
  region: string;
  sampleMatches: number;
  updatedAt: string;
  topJunglers: MetaPackChampionSummary[];
}

export interface KnowledgePackPayload {
  objectiveTimings: ObjectiveTimingsConfig;
  smiteThresholds: SmiteThresholdsConfig;
  metaTierOverrides: ChampionTierOverride[];
  roleBenchmarks?: {
    bottom?: Record<string, AdcDivisionBenchmark>;
  };
  minAppVersion?: string;
  removedItemIds?: number[];
  itemRemap?: Record<string, number>;
  championOverrides?: Record<string, ChampionPackOverride>;
}

export interface ActivePatchPackStatus {
  patch: string;
  issuedAt: string;
  verified: boolean;
  metaVerified?: boolean;
  source: 'embedded' | 'hot_swapped' | 'embedded_fallback' | string;
  fallbackReason: string | null;
  payload: KnowledgePackPayload;
  metaPayload?: MetaPackPayload | null;
}

export interface RemotePatchPackSyncResult {
  status: ActivePatchPackStatus;
  updated: boolean;
  message: string;
}

/**
 * Compile-time Riot compliance boundary: live guardrails may ONLY consume public
 * Live Client Data + confirmed personal EWM baselines — hidden game-state fields
 * are statically forbidden via `never`.
 */
export interface PersonalLiveGuardrailContext {
  gameTime: number;
  wardScore: number;
  creepScore: number;
  objectives: ObjectiveWindow[];
  personalLearning?: PersonalLearningSnapshot | null;
  enemyCooldowns?: never;
  enemySpellTimers?: never;
  enemyPositions?: never;
  fogOfWarUnits?: never;
  enemyWardPositions?: never;
  summonerNames?: never;
}

export type OverlayMode = 'compact' | 'expanded';

export type DemoScenarioId =
  | 'idle'
  | 'champ_select'
  | 'loading'
  | 'in_game_early'
  | 'in_game_mid'
  | 'in_game_full_build';

export type AiProvider = 'off' | 'gemini' | 'openai' | 'anthropic' | 'ollama';

export type HudCorner =
  | 'beside-minimap'
  | 'top-right'
  | 'top-left'
  | 'bottom-right'
  | 'bottom-left';

export type OverlayHotkeyPreset = 'Alt+J' | 'Alt+B' | 'Ctrl+Shift+J' | 'F8';
export type HudScalePercent = number;
export type AudioCalloutsMode = 'chime' | 'speech';
export type HudMonitorTarget = 'primary' | 'active';
export type MinimapSide = 'right' | 'left';

export type HudWidgetId =
  | 'objectives'
  | 'build'
  | 'cs'
  | 'skillOrder'
  | 'gamePlan'
  | 'cue';

export interface HudWidgetLayout {
  enabled: boolean;
  xPct: number;
  yPct: number;
}

export type HudWidgetMap = Record<HudWidgetId, HudWidgetLayout>;
export type UpdateMode = 'manual' | 'install_on_quit';
export type RecordingPreset = '720p30' | '1080p60' | 'clips_only';

export interface RecordingSettings {
  enabled: boolean;
  preset: RecordingPreset;
  maxStorageGb: number;
  keepLastNGames: number;
  autoRecordRanked: boolean;
  replayApiEnabled: boolean;
}

export interface HardwareEncoderStatus {
  hardwareAvailable: boolean;
  encoderNames: string[];
  recommendedPreset: RecordingPreset | string;
  message: string;
  leagueWindowMode: 'borderless' | 'windowed' | 'fullscreen' | 'unknown' | string;
}

export interface RecordingRuntimeStatus {
  state: 'idle' | 'recording' | 'stopping' | 'unavailable' | 'error' | string;
  recordingId?: string | null;
  preset: RecordingPreset | string;
  elapsedSec: number;
  encoderName?: string | null;
  message?: string | null;
}

export interface RecordingRecord {
  id: string;
  matchId?: string | null;
  filePath: string;
  startedAt: string;
  endedAt?: string | null;
  durationSec: number;
  sizeBytes: number;
  width: number;
  height: number;
  fps: number;
  preset: RecordingPreset | string;
  encoderName: string;
  syncOffsetSec: number;
  pinned: boolean;
  status: 'recording' | 'ready' | 'failed' | 'interrupted' | string;
}

export interface RecordingClipRecord {
  id: string;
  recordingId: string;
  matchId?: string | null;
  label: string;
  kind: string;
  gameTimeSec: number;
  startSec: number;
  endSec: number;
  pinned: boolean;
  createdAt: string;
  notes?: string;
  tags?: string[];
}

export interface LeagueHudConfig {
  globalScale?: number | null;
  minimapScale?: number | null;
  flipMinimap?: boolean | null;
}

export interface GameCfgReplayStatus {
  cfgExists: boolean;
  cfgPath: string;
  replayApiEnabled: boolean;
  windowMode: 'borderless' | 'windowed' | 'fullscreen' | 'unknown' | string;
  previewDiff: string;
  hudConfig?: LeagueHudConfig;
}

export interface RoflReplayInfo {
  matchId: string;
  fileName: string;
  filePath: string;
  sizeBytes: number;
}

export interface ReplayPlaybackState {
  connected: boolean;
  time: number;
  length: number;
  paused: boolean;
  speed: number;
}

export interface ReplaySeekResult {
  status: 'seeked' | 'launched' | 'unavailable' | string;
  message: string;
  targetSec: number;
  playback?: ReplayPlaybackState | null;
  rofl?: RoflReplayInfo | null;
}

export interface MatchRecordingBundle {
  recording: RecordingRecord | null;
  clips: RecordingClipRecord[];
  rofl: RoflReplayInfo | null;
  replayApiConnected: boolean;
  replayApiEnabled: boolean;
}

export type HudLayoutPreset = 'minimap_cluster' | 'left_stack' | 'minimal' | 'focus' | 'glance';
export type AppThemeMode = 'dark' | 'high-contrast' | 'light' | 'system';
export type ColorblindMode = 'none' | 'deuteranopia' | 'protanopia' | 'tritanopia';

export interface HudSafeZone {
  id: string;
  label?: string;
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
}

export interface AiDebriefMoment {
  timestampSec: number;
  title: string;
  kpi: string;
  fix: string;
}

export interface StructuredAiDebrief {
  summary: string;
  moments: AiDebriefMoment[];
}

export interface AiCoachConfig {
  provider: AiProvider;
  model: string;
  endpoint: string;
  hasApiKey: boolean;
  hasGeminiKey?: boolean;
  hasOpenaiKey?: boolean;
  hasAnthropicKey?: boolean;
}

export interface UserSettings {
  riotId: string;
  region: string;
  lolInstallPath: string;
  overlayHotkey: OverlayHotkeyPreset | string;
  hudCorner: HudCorner;
  hudOpacity: number;
  hudScale?: HudScalePercent;
  hudMonitor?: HudMonitorTarget;
  minimapSide?: MinimapSide;
  hudX?: number | null;
  hudY?: number | null;
  hudLocked?: boolean;
  hudWidgets?: HudWidgetMap;
  hudLayoutPreset?: HudLayoutPreset;
  autoShowHudInGame?: boolean;
  showAdaptiveBuilds?: boolean;
  riotStrictHudMode?: boolean;
  autoSwitchTabs?: boolean;
  theme?: AppThemeMode;
  colorblindMode?: ColorblindMode;
  textScalePct?: number;
  hudCaptionsEnabled?: boolean;
  hudFocusFadeStreak?: number;
  aiDisclosureAccepted?: boolean;
  customSafeZones?: HudSafeZone[];
  primaryRole?: CoachedRole;
  secondaryRole?: CoachedRole;
  autoDetectRole?: boolean;
  windowWidth?: number | null;
  windowHeight?: number | null;
  windowX?: number | null;
  windowY?: number | null;
  targetDivision: string;
  hasApiKey: boolean;
  updateMode?: UpdateMode;
  riotApiProxyUrl?: string;
  hasProxyToken?: boolean;
  bookmarkHotkey?: string;
  audioCalloutsEnabled?: boolean;
  audioCalloutsMode?: AudioCalloutsMode;
  stopLossStreak?: number;
  maxSessionMinutes?: number;
  aiCoach: AiCoachConfig;
  recording?: RecordingSettings;
}

export interface FocusCheckinRecord {
  matchId: string;
  role: CoachedRole | string;
  focusKey: string;
  followed: boolean;
  note?: string;
  createdAt?: string;
}

export interface MatchupNoteRecord {
  id: string;
  role: CoachedRole | string;
  myChampion: string;
  enemyChampion: string;
  note: string;
  updatedAt: string;
}

export interface LiveBookmarkEvent {
  label: string;
  gameTimeSec: number;
  savedToClip: boolean;
  clipId: string | null;
  createdAt: string;
}

export interface JungleTempoIndexResult {
  score: number;
  grade: 'S' | 'A' | 'B' | 'C';
  csPerMin: number;
  jungleCsAt10: number;
  goldDiff15: number;
  greedyDeaths?: number;
  crossMapTrades?: number;
  earlyClearLabel?: string;
  headline: string;
  detail: string;
}

export interface ObjectiveSetupScoreResult {
  score: number;
  grade: 'S' | 'A' | 'B' | 'C';
  preObjDeaths: number;
  setupWards: number;
  objectiveSharePct: number;
  detail: string;
}

export interface AdcRecallAuditResult {
  score: number;
  grade: 'S' | 'A' | 'B' | 'C';
  greedyRecallCount: number;
  highUnspentFrames: number;
  avgGoldBeforeBuy: number;
  detail: string;
}

export interface ChampPoolSlot {
  slot: 'Blind Pick' | 'Primary Carry' | 'Counter / Flex';
  championId: number;
  championName: string;
  tier: string;
  damageProfile: string;
  games: number;
  winRatePct: number | null;
  rationale: string;
}

export interface ChampionPoolPlan {
  role: CoachedRole;
  totalRoleMatches: number;
  slots: ChampPoolSlot[];
  summary: string;
}

export interface PracticeTrialStatus {
  isPracticeTool: boolean;
  drillTitle: string;
  elapsedSec: number;
  currentCs: number;
  csPerMin: number;
  targetCsPerMin: number;
  tier: 'S' | 'A' | 'B' | 'In Progress';
  summary: string;
  checkpoints: Array<{
    label: string;
    targetSec: number;
    passed: boolean;
  }>;
}

export interface LpHistoryPoint {
  timestamp: string;
  tier: string;
  rank: string;
  leaguePoints: number;
  absoluteLp: number;
  win?: boolean | null;
  matchId?: string;
}

export interface DdragonChampionLite {
  id: number;
  key: string;
  name: string;
  tags: string[];
}

export interface DdragonItemLite {
  id: number;
  name: string;
  cost: number;
  from?: number[];
  tags?: string[];
  stats?: Record<string, number>;
  /** False when retired/disabled on Summoner's Rift (map 11) or removed from shop. */
  availableOnRift?: boolean;
}

export interface DdragonHydratedCatalog {
  patch: string;
  championsById: Record<number, DdragonChampionLite>;
  itemsById: Record<number, DdragonItemLite>;
  runeIds?: number[];
  runeNamesById?: Record<number, string>;
}

export type ActiveTab =
  | 'champ_select'
  | 'win_plan'
  | 'live_coach'
  | 'post_game'
  | 'climb_goals'
  | 'settings';

export type LaneAssignmentMap = Partial<Record<LaneRole, number>>;

export interface NormalizedMapPoint {
  minute: number;
  x: number;
  y: number;
}

export type TimelineMarkerKind =
  | 'kill'
  | 'death'
  | 'pre_obj_death'
  | 'assist'
  | 'ward'
  | 'control_ward'
  | 'objective';

export interface TimelineMapMarker {
  id: string;
  minute: number;
  timestampSec: number;
  kind: TimelineMarkerKind;
  x: number;
  y: number;
  label: string;
  detail: string;
}

export interface ReviewFinding {
  id: string;
  category: 'farming' | 'pathing' | 'objectives' | 'vision' | 'fighting';
  title: string;
  detail: string;
  timestampSec?: number;
  severity: 'positive' | 'mistake' | 'action';
}

export interface PostGameKpis {
  csPerMin: number;
  csAt4?: number;
  csAt5?: number;
  csAt10?: number;
  csAt10Minute?: number;
  goldDiffAt10: number;
  goldDiffAt15: number;
  xpDiffAt15: number;
  visionPerMin: number;
  controlWardsBought: number;
  objectiveSharePct: number;
  killParticipationPct: number;
  earlyDeaths: number;
  preObjectiveDeaths: number;
}

export interface PostGameReviewReport {
  matchId: string;
  championName: string;
  enemyJunglerName: string;
  role: string;
  isJungle: boolean;
  win: boolean;
  durationSeconds: number;
  grade: 'S' | 'A' | 'B' | 'C' | 'D' | 'N/A';
  kpis: PostGameKpis;
  highlights: ReviewFinding[];
  mistakes: ReviewFinding[];
  improvements: ReviewFinding[];
  pathPoints: NormalizedMapPoint[];
  enemyPathPoints: NormalizedMapPoint[];
  markers: TimelineMapMarker[];
}

export type DivisionTier =
  | 'IRON'
  | 'BRONZE'
  | 'SILVER'
  | 'GOLD'
  | 'PLATINUM'
  | 'EMERALD'
  | 'DIAMOND'
  | 'MASTER';

export type JungleKpiKey =
  | 'csPerMin'
  | 'goldDiffAt15'
  | 'objectiveSharePct'
  | 'preObjectiveDeaths'
  | 'earlyDeaths'
  | 'visionPerMin'
  | 'killParticipationPct';

export interface DivisionBenchmarkComparison {
  metric: JungleKpiKey;
  label: string;
  unit: string;
  currentValue: number;
  targetValue: number;
  lowerIsBetter: boolean;
  status: 'on_track' | 'close' | 'bottleneck';
  gapText: string;
  progressPct: number;
}

export interface ClimbGoal {
  id: string;
  role?: CoachedRole;
  targetDivision: string;
  metric: JungleKpiKey | AdcKpiKey;
  title: string;
  targetValue: number;
  currentValue: number;
  unit: string;
  lowerIsBetter: boolean;
  status: 'active' | 'completed';
  source: 'auto' | 'custom';
  createdAt: string;
  isFocusGoal?: boolean;
}

export interface HighEloChampStat {
  championId: number;
  games: number;
  wins: number;
  winRate: number;
  topItemIds: number[];
  topBootId?: number;
  topKeystoneId?: number;
  topSecondaryStyleId?: number;
  topSpellIds?: number[];
}

export interface HighEloMetaSnapshot {
  patch: string;
  region: string;
  sampleMatches: number;
  updatedAt: string;
  champions: HighEloChampStat[];
  bottomChampions?: HighEloChampStat[];
}

export interface ApiKeyHealthStatus {
  status: 'valid' | 'missing' | 'expired' | 'rate_limited' | 'offline';
  message: string;
  checkedAt: string;
}

export interface AppMetaInfo {
  version: string;
  commitSha: string;
  logDir: string;
}

export interface UpdateCheckResult {
  available: boolean;
  currentVersion: string;
  latestVersion?: string | null;
  body?: string | null;
  date?: string | null;
}

export interface ChangelogEntry {
  version: string;
  date: string;
  sections: Array<{ title: string; items: string[] }>;
}

export type MistakeDetectorId =
  | 'pre_obj_death'
  | 'early_death_before_10'
  | 'midgame_farm_drop'
  | 'blind_river_vision'
  | 'early_gold_deficit_15';

export type InsightConfidenceStatus = 'confirmed' | 'emerging' | 'monitoring';

export interface PersonalBaselineMetric {
  metric: JungleKpiKey;
  ewmValue: number;
  shrunkBaseline: number;
  priorTarget: number;
  effectiveN: number;
  p25: number;
  p50: number;
  p75: number;
  trendDelta: number;
}

export interface MistakeSignatureInsight {
  detectorId: MistakeDetectorId;
  label: string;
  category: 'farming' | 'pathing' | 'objectives' | 'vision' | 'fighting';
  metric: JungleKpiKey;
  status: InsightConfidenceStatus;
  hitMatches: number;
  totalMatches: number;
  hitRatePct: number;
  wilsonLowerBoundPct: number;
  baseRatePct: number;
  confidencePct?: number;
  drill: string;
  recentTimestamps: number[];
}

export interface MultiSessionTiltSummary {
  sessionCount: number;
  avgGamesPerSession: number;
  freshWrPct: number;
  freshGames: number;
  extendedWrPct: number | null;
  extendedGames: number;
  postLossWrPct: number | null;
  postLossGames: number;
  postWinWrPct: number | null;
  postWinGames: number;
  advisory: string;
}

export interface ProposedFocusGoal {
  goal: ClimbGoal;
  reason: string;
  sourceDetectorId: MistakeDetectorId;
}

export interface PersonalLearningSnapshot {
  jungleMatchCount: number;
  baselines: Record<JungleKpiKey, PersonalBaselineMetric>;
  signatures: MistakeSignatureInsight[];
  proposedFocus: ProposedFocusGoal | null;
  tiltAnalytics: MultiSessionTiltSummary;
}

export interface SqlPersonalLearningSummary {
  jungleMatchCount: number;
  baselines: Array<{
    key: string;
    value: number;
    sampleN: number;
    updatedAt: string;
  }>;
  mistakeSignatures: Array<{
    detectorId: string;
    hitMatches: number;
    totalHits: number;
    lastTimestampSec: number;
  }>;
}

export interface LessonCardRecord {
  id: string;
  role: string;
  champion: string;
  title: string;
  content: string;
  source: string;
  boxNum: number;
  nextReviewAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReadinessCheckinRecord {
  id: string;
  mood: string;
  note: string;
  createdAt: string;
}

export interface PuzzleAttemptRecord {
  id: string;
  matchId: string;
  momentKey: string;
  chosenIndex: number;
  correct: boolean;
  createdAt: string;
}

export interface IfThenPlanRecord {
  id: string;
  role: string;
  triggerText: string;
  actionText: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}
