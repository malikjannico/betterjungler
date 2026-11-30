import {
  BadgeCheck,
  Check,
  ChevronDown,
  ChevronUp,
  Crosshair,
  HeartHandshake,
  Info,
  Lock,
  Search,
  Sparkles,
  Swords,
  TreePine,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode, type SyntheticEvent } from 'react';
import {
  ADC_CHAMPIONS,
  ADC_ITEM_CATALOG,
  ADC_PERK_NAMES,
  ADC_SUMMONER_SPELL_INFO,
  SUPPORT_ARCHETYPES,
  findAdcChampionById,
} from '../data/adcKnowledgePack';
import {
  ITEM_CATALOG,
  JUNGLE_CHAMPIONS,
  SUMMONER_SPELL_INFO,
  findJungleChampionById,
  getChampionMeta,
  getLiveRuneIds,
  getLiveRuneName,
  validateRunePage,
} from '../data/jungleKnowledgePack';
import {
  resolveChampionBuildForProfile,
  resolveChampionRunesForProfile,
  resolveChampionSpellsForProfile,
} from '../domain/patchKnowledgeEngine';
import {
  inferAllySupportId,
  inferEnemyBotLane,
  recommendAdcPicks,
} from '../domain/adc/adcDraftEngine';
import type { AdcDraftRecommendation, InferredEnemyBotLane } from '../domain/adc/types';
import {
  type PersonalChampRecord,
  analyzeTeamComposition,
  computePersonalBanSuggestions,
  computePersonalBaselineWinRate,
  inferEnemyJunglerId,
  recommendJunglePicks,
  sanitizeChampSelectSession,
  scoreChampion,
} from '../domain/champSelectEngine';
import { suggestIfThenPlanFromMistake } from '../domain/coachingFeatures';
import type { CoachedRole } from '../domain/roles/types';
import type { RoleResolutionSource } from '../domain/sessionContext';
import { resolveChampionSkillSpec } from '../domain/skillOrderEngine';
import { getChampionIconUrl, getItemIconUrl } from '../services/ddragonService';
import {
  applyRunesAndSpells,
  deleteIfThenPlan,
  listIfThenPlans,
  listMatchupNotes,
  upsertIfThenPlan,
} from '../services/tauriBridge';
import type {
  AdcKpiKey,
  ChampSelectRecommendation,
  ChampionTierOverride,
  ClimbGoal,
  HighEloMetaSnapshot,
  IfThenPlanRecord,
  MatchupNoteRecord,
  RunePageSpec,
} from '../types/coaching';
import type {
  ChampSelectPlayerSlot,
  LcuChampSelectSession,
  MatchV5Detail,
  SummonerProfileSummary,
} from '../types/riot';
import { M3Button, M3Card, M3Chip, M3ListItem, M3SegmentedButton, cx } from './m3';

interface ChampSelectViewProps {
  session: LcuChampSelectSession | null;
  patchVersion: string;
  summonerProfile: SummonerProfileSummary | null;
  highEloMeta: HighEloMetaSnapshot | null;
  personalStats?: Record<number, PersonalChampRecord>;
  recentMatches?: MatchV5Detail[];
  metaTierOverrides?: ChampionTierOverride[];
  focusGoal?: ClimbGoal | null;
  /** Coached role currently driving the draft tools. `'bottom'` = ADC mode. */
  activeRole?: CoachedRole;
  /** How `activeRole` was resolved — drives the auto-detected chip. */
  roleSource?: RoleResolutionSource;
  onSelectRole?: (role: CoachedRole) => void;
}

const ROLE_OPTIONS = [
  { value: 'jungle', label: 'Jungle', icon: <TreePine size={16} aria-hidden /> },
  { value: 'bottom', label: 'ADC', icon: <Crosshair size={16} aria-hidden /> },
] as const;

const ROLE_SOURCE_LABEL: Record<RoleResolutionSource, string> = {
  lcu: 'Auto-detected · LCU',
  spell_heuristic: 'Auto-detected · Spells',
  manual: 'Manual override',
  settings: 'From Settings',
  default: 'Default role',
};

const OFF_ROLES: ReadonlySet<string> = new Set(['top', 'middle', 'utility']);

const ON_SURFACE = 'text-[var(--md-sys-color-on-surface)]';
const MUTED = 'text-[var(--md-sys-color-on-surface-variant)]';

function spellIconUrl(spellKey: string, patch: string): string {
  return `https://ddragon.leagueoflegends.com/cdn/${patch}/img/spell/${spellKey}.png`;
}

function hideOnError(e: SyntheticEvent<HTMLImageElement>) {
  e.currentTarget.style.visibility = 'hidden';
}

function ChampIcon({
  championKey,
  name,
  patchVersion,
  size = 40,
  decorative = false,
  className,
}: {
  championKey: string | null;
  name: string;
  patchVersion: string;
  size?: number;
  decorative?: boolean;
  className?: string;
}) {
  const style = { width: size, height: size };
  if (!championKey) {
    return (
      <span
        aria-hidden
        style={style}
        className={cx(
          'inline-block shrink-0 rounded-[12px] shadow-[inset_0_0_0_1px_var(--md-sys-color-outline-variant)]',
          className
        )}
      />
    );
  }
  return (
    <img
      src={getChampionIconUrl(championKey, patchVersion)}
      alt={decorative ? '' : name}
      loading="lazy"
      style={style}
      className={cx(
        'shrink-0 rounded-[12px] bg-[var(--md-sys-color-surface-container-highest)] object-cover',
        className
      )}
      onError={hideOnError}
    />
  );
}

function ScorePill({
  label,
  value,
  max,
  signed = false,
}: {
  label: string;
  value: number;
  max?: number;
  signed?: boolean;
}) {
  const sign = signed && value > 0 ? '+' : '';
  return (
    <M3Chip tone="plain" size="sm" className={cx('num', ON_SURFACE)}>
      <span className={MUTED}>{label}</span>
      <b className="font-bold">
        {sign}
        {Math.round(value)}
        {max !== undefined ? `/${max}` : ''}
      </b>
    </M3Chip>
  );
}

function SectionLabel({ children }: { children: ReactNode }) {
  return <div className={cx('m3-label-m mb-2 uppercase tracking-[0.6px]', MUTED)}>{children}</div>;
}

function pickPrimaryDraftReason(reasons: string[]): string {
  return (
    reasons.find(
      (r) => !r.startsWith('Signed Patch Pack') && !r.startsWith('High-Elo Sample:')
    ) ??
    reasons[0] ??
    ''
  );
}

/** Ranked Solo/Duo hides enemy positions — the enemy bot duo is ALWAYS presented as `Likely`. */
function likelyBotLabel(enemy: InferredEnemyBotLane | null | undefined): string {
  if (!enemy) return 'Likely enemy bot lane: not visible yet';
  return `Likely enemy bot lane: ${enemy.adcName ?? 'Unknown ADC'} + ${enemy.supportName ?? 'Unknown support'}`;
}

function DraftSlotRow({
  slot,
  patchVersion,
  isLikelyBot,
}: {
  slot: ChampSelectPlayerSlot;
  patchVersion: string;
  isLikelyBot: boolean;
}) {
  const meta = slot.championId > 0 ? getChampionMeta(slot.championId) : null;
  return (
    <div
      className={cx(
        'grid min-h-11 grid-cols-[54px_34px_minmax(0,1fr)_auto] items-center gap-2 rounded-[14px] px-2.5 py-1',
        slot.isLocalPlayer &&
          'bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]'
      )}
    >
      <span
        className={cx(
          'm3-label-m font-bold uppercase',
          slot.isLocalPlayer
            ? 'text-[var(--md-sys-color-on-secondary-container)]'
            : 'text-[var(--md-sys-color-outline)]'
        )}
      >
        {slot.assignedPosition === 'unknown' ? '—' : slot.assignedPosition}
      </span>
      <ChampIcon
        championKey={meta?.key ?? null}
        name={meta?.name ?? 'Pending'}
        patchVersion={patchVersion}
        size={34}
        className={slot.isLocalPlayer ? 'shadow-[0_0_0_2px_var(--md-sys-color-primary)]' : undefined}
      />
      <span className="min-w-0">
        <span className="m3-title-s block truncate">
          {meta ? meta.name : slot.isLocalPlayer ? 'Picking now' : 'Pending'}
        </span>
        <span
          className={cx(
            'm3-body-s block truncate',
            slot.isLocalPlayer ? 'text-[var(--md-sys-color-on-secondary-container)]' : MUTED
          )}
        >
          {slot.isLocalPlayer ? 'You' : slot.displayName}
        </span>
      </span>
      {isLikelyBot ? (
        <M3Chip tone="warning" size="sm" title="Inferred from visible picks — Riot hides enemy positions">
          Likely bot
        </M3Chip>
      ) : slot.championId > 0 && !slot.completed ? (
        <M3Chip tone="plain" size="sm" className={MUTED} title="Hovered / not locked yet">
          Hover
        </M3Chip>
      ) : (
        <span />
      )}
    </div>
  );
}

function UnifiedDraftCard({
  mapSide,
  allySlots,
  enemySlots,
  patchVersion,
  likelyBotIds,
  allyFooter,
  enemyFooter,
  bannedCount,
}: {
  mapSide: 'blue' | 'red';
  allySlots: ChampSelectPlayerSlot[];
  enemySlots: ChampSelectPlayerSlot[];
  patchVersion: string;
  likelyBotIds?: ReadonlySet<number>;
  allyFooter: ReactNode;
  enemyFooter: ReactNode;
  bannedCount: number;
}) {
  return (
    <M3Card variant="hero" as="section" className="!p-5" aria-label="Live draft teams">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="m3-title-m">Draft Teams</h3>
        <M3Chip size="sm" tone="plain" className="num">
          Bans tracked: {bannedCount}
        </M3Chip>
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="min-w-0">
          <div className="m3-label-m mb-2 font-bold uppercase tracking-[0.8px] text-[var(--md-sys-color-primary)]">
            {mapSide === 'blue' ? 'Blue' : 'Red'} · Your team
          </div>
          <div className="space-y-0.5">
            {allySlots.map((slot) => (
              <DraftSlotRow
                key={slot.cellId}
                slot={slot}
                patchVersion={patchVersion}
                isLikelyBot={false}
              />
            ))}
          </div>
          {allyFooter}
        </div>
        <div className="min-w-0 border-t border-[var(--md-sys-color-outline-variant)] pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
          <div className="m3-label-m mb-2 font-bold uppercase tracking-[0.8px] text-[var(--md-sys-color-error)]">
            {mapSide === 'blue' ? 'Red' : 'Blue'} · Enemy team
          </div>
          <div className="space-y-0.5">
            {enemySlots.map((slot) => (
              <DraftSlotRow
                key={slot.cellId}
                slot={slot}
                patchVersion={patchVersion}
                isLikelyBot={Boolean(likelyBotIds?.has(slot.championId) && slot.championId > 0)}
              />
            ))}
          </div>
          {enemyFooter}
        </div>
      </div>
    </M3Card>
  );
}

function ChampionPickerStrip({
  role,
  champions,
  selectedId,
  patchVersion,
  hasClientOverride,
  onSelect,
  onResetToClient,
}: {
  role: CoachedRole;
  champions: ReadonlyArray<{ championId: number; key: string; name: string; metaTier: string }>;
  selectedId: number | null;
  patchVersion: string;
  hasClientOverride: boolean;
  onSelect: (id: number) => void;
  onResetToClient?: () => void;
}) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? champions.filter((c) => c.name.toLowerCase().includes(q)) : champions;
  }, [champions, query]);

  return (
    <M3Card variant="hero" as="section" className="!p-4 space-y-3" aria-label="In-app champion picker">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="m3-title-s">
            Pick {role === 'bottom' ? 'ADC' : 'Jungle'} Champion in App
          </h3>
          <p className={cx('m3-body-s', MUTED)}>
            Preview matchups, synergies &amp; apply runes/spells directly to LoL Client (never auto-picks in draft).
          </p>
        </div>
        {hasClientOverride && onResetToClient && (
          <M3Button size="sm" variant="tonal" onClick={onResetToClient}>
            Reset to Client Pick
          </M3Button>
        )}
      </div>

      <div className="relative">
        <Search
          size={15}
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[var(--md-sys-color-outline)]"
        />
        <input
          type="search"
          aria-label={`Search ${role === 'bottom' ? 'ADC' : 'Jungle'} champions`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search ${role === 'bottom' ? 'ADC' : 'Jungle'} pool (e.g. Jinx, Kai'Sa, Viego)...`}
          className="m3-body-s w-full rounded-[12px] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] py-2 pr-3 pl-9 text-[var(--md-sys-color-on-surface)] outline-none placeholder:text-[var(--md-sys-color-outline)] focus:border-[var(--md-sys-color-primary)]"
        />
      </div>

      <div
        className="hud-scroll flex max-h-[156px] flex-wrap gap-1.5 overflow-y-auto pr-1"
        role="listbox"
        aria-label="Champion pool"
      >
        {filtered.map((c) => {
          const isSelected = selectedId === c.championId;
          return (
            <button
              key={c.championId}
              type="button"
              role="option"
              aria-selected={isSelected}
              onClick={() => onSelect(c.championId)}
              className={cx(
                'm3-focus-ring flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium transition',
                isSelected
                  ? 'border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]'
                  : 'border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface)] hover:border-[var(--md-sys-color-outline)]'
              )}
            >
              <ChampIcon
                championKey={c.key}
                name={c.name}
                patchVersion={patchVersion}
                size={20}
                decorative
                className="rounded-full"
              />
              <span>{c.name}</span>
              <span className="m3-label-m opacity-65">{c.metaTier}</span>
            </button>
          );
        })}
      </div>
    </M3Card>
  );
}

function RunePreview({
  runes,
  perkName,
  patchVersion,
  spells,
}: {
  runes: RunePageSpec;
  perkName: (id: number, idx: number) => string;
  patchVersion: string;
  spells: Array<{ id: number; name: string; key?: string }>;
}) {
  const shardIds = runes.selectedPerkIds.slice(6);
  return (
    <div className="space-y-3">
      <div>
        <SectionLabel>Summoner spells</SectionLabel>
        <div className="flex flex-wrap gap-2">
          {spells.map((spell) => (
            <M3Chip key={spell.id} tone="plain" className={ON_SURFACE}>
              {spell.key && (
                <img
                  src={spellIconUrl(spell.key, patchVersion)}
                  alt=""
                  className="h-5 w-5 rounded-[6px]"
                  onError={hideOnError}
                />
              )}
              {spell.name}
            </M3Chip>
          ))}
        </div>
      </div>
      <div>
        <SectionLabel>Rune page · {runes.name}</SectionLabel>
        <div className="flex flex-wrap gap-1.5">
          {runes.selectedPerkIds.slice(0, 6).map((id, idx) => (
            <M3Chip
              key={`${id}-${idx}`}
              size="sm"
              tone={idx === 0 ? 'primary' : 'plain'}
              className={idx === 0 ? 'font-bold' : ON_SURFACE}
            >
              {perkName(id, idx)}
            </M3Chip>
          ))}
          {shardIds.length > 0 && (
            <M3Chip size="sm" className={ON_SURFACE}>
              Shards · {shardIds.map((id, i) => perkName(id, i + 6)).join(' · ')}
            </M3Chip>
          )}
        </div>
      </div>
    </div>
  );
}

function ApplyFooter({
  label,
  disabled,
  disabledNote,
  status,
  error,
  onApply,
}: {
  label: string;
  disabled: boolean;
  disabledNote?: string | null;
  status: string | null;
  error: string | null;
  onApply: () => void;
}) {
  return (
    <div className="mt-4 space-y-2 border-t border-[var(--md-sys-color-outline-variant)] pt-4">
      {disabledNote && (
        <p className="m3-body-s text-center text-[var(--md-ext-warning)]">{disabledNote}</p>
      )}
      <M3Button
        variant="filled"
        className="w-full"
        disabled={disabled}
        onClick={onApply}
        icon={<BadgeCheck size={18} aria-hidden />}
      >
        {label}
      </M3Button>
      {status && (
        <div
          role="status"
          className="mt-1 flex items-center justify-center gap-1.5 rounded-full bg-[var(--md-ext-success-container)] px-3 py-1.5 text-xs font-semibold text-[var(--md-ext-on-success-container)] ring-1 ring-[var(--md-ext-success)]/45 transition-all duration-200"
        >
          <Check size={14} aria-hidden className="animate-bounce" />
          <span>{status}</span>
        </div>
      )}
      {error && (
        <p role="alert" className="m3-body-s text-center font-medium text-[var(--md-sys-color-error)]">
          {error}
        </p>
      )}
    </div>
  );
}

export function ChampSelectView({
  session,
  patchVersion,
  summonerProfile,
  highEloMeta,
  personalStats,
  recentMatches,
  metaTierOverrides,
  focusGoal,
  activeRole,
  roleSource,
  onSelectRole,
}: ChampSelectViewProps) {
  const [localRole, setLocalRole] = useState<CoachedRole>('jungle');
  const role: CoachedRole = activeRole ?? localRole;
  const isAdcMode = role === 'bottom';

  const [manualOverride, setManualOverride] = useState<{
    championId: number;
    sessionKey: string;
    role: CoachedRole;
  } | null>(null);
  const [showScoreBreakdown, setShowScoreBreakdown] = useState(false);
  const [draftFocusMode, setDraftFocusMode] = useState(false);
  const [matchupNotes, setMatchupNotes] = useState<MatchupNoteRecord[]>([]);
  const [ifThenPlans, setIfThenPlans] = useState<IfThenPlanRecord[]>([]);
  const [newIfTrigger, setNewIfTrigger] = useState('');
  const [newIfAction, setNewIfAction] = useState('');
  const [applyState, setApplyState] = useState<{
    key: string;
    status: string | null;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    let active = true;
    void listMatchupNotes(role)
      .then((rows) => {
        if (active) setMatchupNotes(rows);
      })
      .catch(() => {});
    void listIfThenPlans(role)
      .then((rows) => {
        if (active) setIfThenPlans(rows);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [role]);

  const banSuggestions = useMemo(
    () => computePersonalBanSuggestions(recentMatches ?? [], role),
    [recentMatches, role]
  );

  function matchedNotesFor(myChampName: string, opponentNames: string[] = []): MatchupNoteRecord[] {
    const myKey = myChampName.trim().toLowerCase();
    const oppSet = new Set(opponentNames.map((n) => n.trim().toLowerCase()).filter(Boolean));
    return matchupNotes.filter((n) => {
      if (n.role !== role || n.myChampion.toLowerCase() !== myKey) return false;
      return oppSet.size === 0 || oppSet.has(n.enemyChampion.toLowerCase());
    });
  }

  const sanitized = useMemo(
    () => (session ? sanitizeChampSelectSession(session) : null),
    [session]
  );

  const localSlot = useMemo(
    () => sanitized?.myTeam.find((s) => s.isLocalPlayer) ?? null,
    [sanitized]
  );
  const sessionKey = sanitized
    ? `${sanitized.mapSide}:${localSlot?.cellId ?? -1}:${localSlot?.championId ?? 0}`
    : 'planner';
  const rawSelectedChampionId =
    manualOverride && manualOverride.sessionKey === sessionKey && manualOverride.role === role
      ? manualOverride.championId
      : null;

  const allyIds = useMemo(
    () =>
      sanitized?.myTeam
        .filter((s) => !s.isLocalPlayer)
        .map((s) => s.championId)
        .filter((id) => id > 0) ?? [],
    [sanitized]
  );
  const enemyIds = useMemo(
    () => sanitized?.theirTeam.map((s) => s.championId).filter((id) => id > 0) ?? [],
    [sanitized]
  );
  const bannedIds = useMemo(
    () => [...(sanitized?.allyBans ?? []), ...(sanitized?.enemyBans ?? [])],
    [sanitized]
  );
  const unavailableDraftIds = useMemo(
    () => new Set([...allyIds, ...enemyIds, ...bannedIds].filter((id) => id > 0)),
    [allyIds, enemyIds, bannedIds]
  );
  const selectedChampionId =
    rawSelectedChampionId !== null && unavailableDraftIds.has(rawSelectedChampionId)
      ? null
      : rawSelectedChampionId;
  const enemyJunglerId = useMemo(
    () => (sanitized ? inferEnemyJunglerId(sanitized.theirTeam) : undefined),
    [sanitized]
  );

  const allyComp = useMemo(() => analyzeTeamComposition(allyIds), [allyIds]);

  const recommendations = useMemo(() => {
    if (!sanitized) return [];
    return recommendJunglePicks({
      allyChampionIds: allyIds,
      enemyChampionIds: enemyIds,
      bannedChampionIds: bannedIds,
      enemyJunglerId,
      masteryChampionIds: summonerProfile?.topMasteryChampionIds,
      highEloMeta,
      patchVersion,
      personalStats,
      metaTierOverrides,
    });
  }, [
    sanitized,
    allyIds,
    enemyIds,
    bannedIds,
    enemyJunglerId,
    summonerProfile,
    highEloMeta,
    patchVersion,
    personalStats,
    metaTierOverrides,
  ]);

  const hoveredRec: ChampSelectRecommendation | undefined = useMemo(() => {
    if (!sanitized || !localSlot || localSlot.championId <= 0) return undefined;
    const inTop = recommendations.find((r) => r.champion.championId === localSlot.championId);
    if (inTop) return inTop;
    const poolMatch = findJungleChampionById(localSlot.championId);
    if (!poolMatch) return undefined;
    return scoreChampion(poolMatch, {
      allyIds,
      enemyIds,
      enemyJunglerId,
      masterySet: new Set(summonerProfile?.topMasteryChampionIds ?? []),
      highEloMeta,
      patchVersion,
      personalStats,
      baselinePersonalWr: computePersonalBaselineWinRate(personalStats),
      metaTierOverrides,
    });
  }, [
    sanitized,
    localSlot,
    recommendations,
    allyIds,
    enemyIds,
    enemyJunglerId,
    summonerProfile,
    highEloMeta,
    patchVersion,
    personalStats,
    metaTierOverrides,
  ]);

  // Manual selected Jungle champion even if outside Top 5
  const manualJungleRec: ChampSelectRecommendation | undefined = useMemo(() => {
    if (isAdcMode || selectedChampionId === null) return undefined;
    const inTop = recommendations.find((r) => r.champion.championId === selectedChampionId);
    if (inTop) return inTop;
    const champ = findJungleChampionById(selectedChampionId);
    if (!champ) return undefined;
    return scoreChampion(champ, {
      allyIds,
      enemyIds,
      enemyJunglerId,
      masterySet: new Set(summonerProfile?.topMasteryChampionIds ?? []),
      highEloMeta,
      patchVersion,
      personalStats,
      baselinePersonalWr: computePersonalBaselineWinRate(personalStats),
      metaTierOverrides,
    });
  }, [
    isAdcMode,
    selectedChampionId,
    recommendations,
    allyIds,
    enemyIds,
    enemyJunglerId,
    summonerProfile,
    highEloMeta,
    patchVersion,
    personalStats,
    metaTierOverrides,
  ]);

  // ---------------- ADC ----------------
  const allySupportId = useMemo(() => {
    if (!sanitized) return undefined;
    const utilitySlot = sanitized.myTeam.find(
      (s) => !s.isLocalPlayer && s.assignedPosition === 'utility' && s.championId > 0
    );
    if (utilitySlot) return utilitySlot.championId;
    return inferAllySupportId(allyIds);
  }, [sanitized, allyIds]);

  const enemyBotLane = useMemo(
    () => (sanitized ? inferEnemyBotLane(enemyIds, { isRankedSoloDuo: true }) : null),
    [sanitized, enemyIds]
  );

  const adcFocusMetric =
    focusGoal && focusGoal.role === 'bottom' ? (focusGoal.metric as AdcKpiKey) : null;

  const allAdcRecs = useMemo<AdcDraftRecommendation[]>(() => {
    if (!sanitized || !isAdcMode) return [];
    return recommendAdcPicks({
      allyChampionIds: allyIds,
      enemyChampionIds: enemyIds,
      bannedChampionIds: bannedIds,
      allySupportId,
      isRankedSoloDuo: true,
      masteryChampionIds: summonerProfile?.topMasteryChampionIds,
      personalStats,
      metaTierOverrides,
      highEloMeta,
      patchVersion,
      focusMetric: adcFocusMetric,
      limit: ADC_CHAMPIONS.length,
    });
  }, [
    sanitized,
    isAdcMode,
    allyIds,
    enemyIds,
    bannedIds,
    allySupportId,
    summonerProfile,
    personalStats,
    metaTierOverrides,
    highEloMeta,
    patchVersion,
    adcFocusMetric,
  ]);
  const adcRecs = useMemo(() => allAdcRecs.slice(0, 5), [allAdcRecs]);
  const hoveredAdcRec = useMemo(() => {
    if (!localSlot || localSlot.championId <= 0) return undefined;
    return allAdcRecs.find((r) => r.champion.championId === localSlot.championId);
  }, [allAdcRecs, localSlot]);

  const applyKey = `${role}:${sessionKey}:${selectedChampionId ?? 'auto'}`;
  const applyStatus = applyState?.key === applyKey ? applyState.status : null;
  const applyError = applyState?.key === applyKey ? applyState.error : null;

  function selectRole(next: CoachedRole) {
    setLocalRole(next);
    onSelectRole?.(next);
  }

  function selectPick(championId: number) {
    setManualOverride({ championId, sessionKey, role });
  }

  function resetPick() {
    setManualOverride(null);
  }

  async function applyPage(runes: RunePageSpec, spell1: number, spell2: number) {
    setApplyState({ key: applyKey, status: null, error: null });
    const issues = validateRunePage(runes, getLiveRuneIds());
    if (issues.length > 0) {
      setApplyState({
        key: applyKey,
        status: null,
        error: `Rune page check failed: ${issues.join(' ')}`,
      });
      return;
    }
    try {
      const res = await applyRunesAndSpells(runes, spell1, spell2);
      setApplyState({ key: applyKey, status: res.message, error: null });
    } catch (err) {
      setApplyState({
        key: applyKey,
        status: null,
        error: err instanceof Error ? err.message : 'Could not apply runes & spells to League Client.',
      });
    }
  }

  // ---------------- Out-of-lobby In-App Champion Planner ----------------
  if (!sanitized) {
    const plannerPool = isAdcMode ? ADC_CHAMPIONS : JUNGLE_CHAMPIONS;
    const selectedId = selectedChampionId ?? plannerPool[0]?.championId ?? 0;
    const selectedJungle = !isAdcMode ? findJungleChampionById(selectedId) ?? JUNGLE_CHAMPIONS[0] : undefined;
    const selectedAdc = isAdcMode ? findAdcChampionById(selectedId) ?? ADC_CHAMPIONS[0] : undefined;
    const activePlannerChamp = isAdcMode ? selectedAdc : selectedJungle;
    const itemCatalog = isAdcMode ? ADC_ITEM_CATALOG : ITEM_CATALOG;
    const plannerRole = isAdcMode ? 'BOTTOM' : 'JUNGLE';
    const skillSpec = activePlannerChamp
      ? resolveChampionSkillSpec(activePlannerChamp.name, activePlannerChamp.championId, plannerRole)
      : null;
    const resolvedBuild = activePlannerChamp
      ? resolveChampionBuildForProfile(activePlannerChamp.championId, activePlannerChamp, plannerRole)
      : null;
    const plannerRunes = activePlannerChamp
      ? resolveChampionRunesForProfile(
          activePlannerChamp.championId,
          activePlannerChamp.recommendedRunes,
          plannerRole
        )
      : null;
    const plannerSpells = activePlannerChamp
      ? resolveChampionSpellsForProfile(
          activePlannerChamp.championId,
          activePlannerChamp.recommendedSpells,
          plannerRole
        )
      : null;
    const coreBuildIds = resolvedBuild
      ? Array.from(new Set([resolvedBuild.bootItemId, ...resolvedBuild.coreItemIds]))
      : [];
    const situationalIds = resolvedBuild?.situationalItemIds ?? [];

    return (
      <div className="space-y-4 pt-2">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h2 className="m3-headline-s">Champion Pool &amp; Rune Planner</h2>
            <p className={cx('m3-body-s mt-0.5', MUTED)}>
              Not in Champ Select — pick any champion below to preview builds, matchups, synergies &amp; apply runes/spells into your League Client.
            </p>
          </div>
          <M3SegmentedButton<CoachedRole>
            ariaLabel="Coached role"
            options={ROLE_OPTIONS}
            value={role}
            onChange={selectRole}
          />
        </div>

        <ChampionPickerStrip
          role={role}
          champions={plannerPool}
          selectedId={activePlannerChamp?.championId ?? null}
          patchVersion={patchVersion}
          hasClientOverride={false}
          onSelect={selectPick}
        />

        {activePlannerChamp && (
          <M3Card variant="module" as="section" aria-label="Optimal setup planner" className="!rounded-[28px] !p-5 space-y-4">
            {matchedNotesFor(activePlannerChamp.name).length > 0 && (
              <div className="rounded-[12px] border border-[var(--md-sys-color-primary)]/40 bg-[var(--md-sys-color-surface)]/65 px-3 py-2">
                <div className="m3-label-m font-bold text-[var(--md-sys-color-primary)]">
                  Saved Matchup Notes ({activePlannerChamp.name})
                </div>
                <ul className="m3-body-s mt-1 space-y-0.5">
                  {matchedNotesFor(activePlannerChamp.name)
                    .slice(0, 3)
                    .map((n) => (
                      <li key={n.id}>
                        <strong className="capitalize">vs {n.enemyChampion}:</strong> {n.note}
                      </li>
                    ))}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <ChampIcon
                  championKey={activePlannerChamp.key}
                  name={activePlannerChamp.name}
                  patchVersion={patchVersion}
                  size={48}
                  decorative
                />
                <div>
                  <h3 className="m3-title-m">{activePlannerChamp.name} — Optimal Setup</h3>
                  <p className={cx('m3-body-s capitalize', MUTED)}>
                    {activePlannerChamp.metaTier} tier · Patch {patchVersion} ·{' '}
                    {selectedAdc
                      ? `${selectedAdc.archetype.replaceAll('_', ' ')} · ${selectedAdc.rangeTier} range · ${selectedAdc.scalingProfile} scaling`
                      : selectedJungle
                        ? `${selectedJungle.championClass} · ${selectedJungle.damageProfile.toUpperCase()} · ${selectedJungle.powerSpike} spike`
                        : ''}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {skillSpec && (
                  <M3Chip size="sm" tone="plain" className={ON_SURFACE}>
                    Skill Max: {skillSpec.maxOrder.join(' › ')} (Start{' '}
                    {skillSpec.firstThree.join('→')})
                  </M3Chip>
                )}
                <M3Chip size="sm" tone="success" icon={<BadgeCheck aria-hidden />}>
                  Riot Policy Safe · Runes &amp; Spells Only
                </M3Chip>
              </div>
            </div>

            {/* Core Build, Boots & Situational Items */}
            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-[16px] bg-[var(--md-sys-color-surface-container-lowest)] p-3.5">
                <SectionLabel>Core Build &amp; Boots</SectionLabel>
                <div className="flex flex-wrap gap-2">
                  {coreBuildIds.map((id) => {
                    const item = itemCatalog[id] ?? ITEM_CATALOG[id];
                    const name = item?.name ?? `Item ${id}`;
                    return (
                      <div
                        key={`core-${id}`}
                        title={item ? `${name} (${item.cost}g): ${item.shortReason}` : name}
                        className="flex items-center gap-2 rounded-[12px] border border-[var(--md-sys-color-outline-variant)]/60 bg-[var(--md-sys-color-surface-container-low)] px-2.5 py-1.5"
                      >
                        <img
                          src={getItemIconUrl(id, patchVersion)}
                          alt=""
                          loading="lazy"
                          className="h-6 w-6 shrink-0 rounded-[6px]"
                          onError={hideOnError}
                        />
                        <div className="min-w-0">
                          <div className="m3-label-m font-semibold text-[var(--md-sys-color-on-surface)]">
                            {name}
                          </div>
                          {item && (
                            <div className={cx('text-[10px] leading-tight', MUTED)}>
                              {item.cost}g · {item.shortReason}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-[16px] bg-[var(--md-sys-color-surface-container-lowest)] p-3.5">
                <SectionLabel>Situational Item Pivots</SectionLabel>
                <div className="flex flex-wrap gap-2">
                  {situationalIds.map((id) => {
                    const item = itemCatalog[id] ?? ITEM_CATALOG[id];
                    const name = item?.name ?? `Item ${id}`;
                    return (
                      <div
                        key={`sit-${id}`}
                        title={item ? `${name} (${item.cost}g): ${item.shortReason}` : name}
                        className="flex items-center gap-2 rounded-[12px] border border-[var(--md-sys-color-outline-variant)]/45 bg-[var(--md-sys-color-surface-container-low)] px-2.5 py-1.5"
                      >
                        <img
                          src={getItemIconUrl(id, patchVersion)}
                          alt=""
                          loading="lazy"
                          className="h-5 w-5 shrink-0 rounded-[5px]"
                          onError={hideOnError}
                        />
                        <div className="min-w-0">
                          <div className="m3-label-m font-medium text-[var(--md-sys-color-on-surface)]">
                            {name}
                          </div>
                          {item && (
                            <div className={cx('text-[10px] leading-tight', MUTED)}>
                              {item.shortReason}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Matchups & Synergies */}
            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-[16px] bg-[var(--md-sys-color-surface-container-lowest)] p-3.5 space-y-2.5">
                <SectionLabel>Matchups</SectionLabel>
                <div>
                  <div className="m3-label-m mb-1 font-semibold text-[var(--md-ext-success)]">
                    Strong Into
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {activePlannerChamp.strongIntoIds.slice(0, 5).map((cid) => {
                      const meta = getChampionMeta(cid);
                      return (
                        <M3Chip key={`strong-${cid}`} size="sm" tone="success">
                          <ChampIcon
                            championKey={meta.key}
                            name={meta.name}
                            patchVersion={patchVersion}
                            size={16}
                            decorative
                            className="rounded-full"
                          />
                          {meta.name}
                        </M3Chip>
                      );
                    })}
                  </div>
                </div>
                <div>
                  <div className="m3-label-m mb-1 font-semibold text-[var(--md-sys-color-error)]">
                    Tough Into
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {activePlannerChamp.weakIntoIds.slice(0, 5).map((cid) => {
                      const meta = getChampionMeta(cid);
                      return (
                        <M3Chip key={`weak-${cid}`} size="sm" tone="error">
                          <ChampIcon
                            championKey={meta.key}
                            name={meta.name}
                            patchVersion={patchVersion}
                            size={16}
                            decorative
                            className="rounded-full"
                          />
                          {meta.name}
                        </M3Chip>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="rounded-[16px] bg-[var(--md-sys-color-surface-container-lowest)] p-3.5 space-y-2.5">
                <SectionLabel>
                  {isAdcMode ? 'Support Synergies & Lane Identity' : 'Team Synergies & Clear Plan'}
                </SectionLabel>
                <div className="flex flex-wrap gap-1.5">
                  {activePlannerChamp.synergizesWithIds.slice(0, 6).map((cid) => {
                    const meta = getChampionMeta(cid);
                    const supInfo = isAdcMode ? SUPPORT_ARCHETYPES[cid] : undefined;
                    return (
                      <M3Chip
                        key={`syn-${cid}`}
                        size="sm"
                        tone="plain"
                        className={ON_SURFACE}
                        title={supInfo ? `${supInfo.name} (${supInfo.archetype}): ${supInfo.shortNote}` : meta.name}
                      >
                        <ChampIcon
                          championKey={meta.key}
                          name={meta.name}
                          patchVersion={patchVersion}
                          size={16}
                          decorative
                          className="rounded-full"
                        />
                        {supInfo?.name ?? meta.name}
                      </M3Chip>
                    );
                  })}
                </div>
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {selectedAdc && (
                    <>
                      <M3Chip size="sm" tone="primary">
                        Prefers: {selectedAdc.preferredSupports.join(' / ')}
                      </M3Chip>
                      <M3Chip size="sm" tone="plain" className={cx('num', ON_SURFACE)}>
                        Lv 2 All-In {selectedAdc.level2Strength}/10
                      </M3Chip>
                    </>
                  )}
                  {selectedJungle && (
                    <>
                      <M3Chip size="sm" tone="primary">
                        {selectedJungle.preferredFirstClear === 'full_clear'
                          ? 'Preferred: Full Clear'
                          : 'Preferred: 3-Camp Gank'}
                      </M3Chip>
                      <M3Chip size="sm" tone="plain" className={cx('capitalize', ON_SURFACE)}>
                        Clear: {selectedJungle.clearSpeed} · Spike: {selectedJungle.powerSpike}
                      </M3Chip>
                    </>
                  )}
                </div>
              </div>
            </div>

            {plannerRunes && plannerSpells && (
              <>
                <RunePreview
                  runes={plannerRunes}
                  perkName={(id, idx) =>
                    isAdcMode
                      ? (getLiveRuneName(id) ?? ADC_PERK_NAMES[id] ?? plannerRunes.summaryLabels[idx] ?? `Perk ${id}`)
                      : (getLiveRuneName(id) ?? plannerRunes.summaryLabels[idx] ?? `Shard ${idx - 5}`)
                  }
                  patchVersion={patchVersion}
                  spells={plannerSpells.map((id) => ({
                    id,
                    name: (isAdcMode ? ADC_SUMMONER_SPELL_INFO[id] : SUMMONER_SPELL_INFO[id])?.name ?? `Spell ${id}`,
                    key: (isAdcMode ? ADC_SUMMONER_SPELL_INFO[id] : SUMMONER_SPELL_INFO[id])?.key,
                  }))}
                />
                <ApplyFooter
                  label={`Apply ${activePlannerChamp.name} Runes & Spells to LoL Client`}
                  disabled={false}
                  status={applyStatus}
                  error={applyError}
                  onApply={() =>
                    void applyPage(plannerRunes, plannerSpells[0], plannerSpells[1])
                  }
                />
              </>
            )}
          </M3Card>
        )}
      </div>
    );
  }

  const hasLocalHover = selectedChampionId === null && localSlot !== null && localSlot.championId > 0;
  const isOffRole = localSlot !== null && OFF_ROLES.has(localSlot.assignedPosition);

  const totalDamageWeight = Math.max(1, allyComp.adScore + allyComp.apScore);
  const adPct = Math.round((allyComp.adScore / totalDamageWeight) * 100);
  const apPct = 100 - adPct;

  const likelyBotIds = new Set<number>(
    isAdcMode
      ? [enemyBotLane?.adcId ?? 0, enemyBotLane?.supportId ?? 0].filter((id) => id > 0)
      : []
  );

  const allyFooter = (
    <div className="mt-3">
      <div className="flex h-2 gap-[3px]" aria-hidden>
        <span
          className="rounded-full bg-[var(--md-sys-color-primary)] transition-all duration-500 motion-reduce:transition-none"
          style={{ width: `${adPct}%` }}
        />
        <span className="flex-1 rounded-full bg-[var(--md-sys-color-tertiary)]" />
      </div>
      <div className={cx('m3-body-s num mt-1 flex justify-between', MUTED)}>
        <span>AD {adPct}%</span>
        <span>AP {apPct}%</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <M3Chip size="sm" tone="plain" className={ON_SURFACE}>
          {allyComp.archetype}
        </M3Chip>
        {allyComp.gaps.length > 0 ? (
          <M3Chip size="sm" tone="warning" icon={<TriangleAlert aria-hidden />}>
            Gaps: {allyComp.gaps.join(' · ')}
          </M3Chip>
        ) : (
          <M3Chip size="sm" tone="success" icon={<BadgeCheck aria-hidden />}>
            No draft gaps
          </M3Chip>
        )}
      </div>
    </div>
  );

  const enemyFooter = (
    <div className="mt-3 space-y-2">
      {!isAdcMode && enemyJunglerId && (
        <M3Chip size="sm" tone="error" icon={<Swords aria-hidden />}>
          Likely enemy jungler: {getChampionMeta(enemyJunglerId).name}
        </M3Chip>
      )}
      {isAdcMode && (
        <M3Chip size="sm" tone="warning" icon={<Crosshair aria-hidden />} className="max-w-full">
          <span className="truncate">{likelyBotLabel(enemyBotLane)}</span>
        </M3Chip>
      )}
    </div>
  );

  const timerSecondsLeft =
    sanitized.timer && sanitized.timer.adjustedTimeLeftInPhase > 0
      ? Math.max(0, Math.ceil(sanitized.timer.adjustedTimeLeftInPhase / 1000))
      : null;
  const activeChampionId = selectedChampionId ?? (localSlot?.championId ?? 0);
  const hasDedicatedPlaybook =
    activeChampionId > 0
      ? isAdcMode
        ? Boolean(findAdcChampionById(activeChampionId))
        : Boolean(findJungleChampionById(activeChampionId))
      : null;

  const header = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="m3-headline-s">Champion Select Draft Coach</h2>
          <p className={cx('m3-body-s mt-0.5', MUTED)}>
            {sanitized.mapSide === 'blue' ? 'Blue' : 'Red'} Side · Patch {patchVersion} · Weighted by
            meta
            {highEloMeta ? ` (+${highEloMeta.sampleMatches} high-elo games)` : ''},{' '}
            {isAdcMode ? 'support synergy & likely bot matchup' : 'comp gaps & matchup'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {timerSecondsLeft !== null && (
            <M3Chip tone="primary" size="sm" className="num">
              {sanitized.timer?.phase ?? 'Phase'} · {timerSecondsLeft}s
            </M3Chip>
          )}
          {hasDedicatedPlaybook !== null && (
            <M3Chip
              tone={hasDedicatedPlaybook ? 'success' : 'warning'}
              size="sm"
              title={
                hasDedicatedPlaybook
                  ? 'Full BetterJungler champion playbook & matchup data loaded'
                  : 'Outside dedicated roster — using generic team-comp & fallback heuristics'
              }
            >
              {hasDedicatedPlaybook ? 'Dedicated Playbook' : 'Generic Fallback'}
            </M3Chip>
          )}
          <M3Chip
            tone="plain"
            size="sm"
            className={ON_SURFACE}
            icon={<Lock aria-hidden />}
            title="Enemy player identities are masked across all queues; enemy lane assignments are inferred, never guaranteed."
          >
            {sanitized.isRankedSoloDuo ? 'Solo/Duo anonymity enforced' : 'Enemy slots masked'}
          </M3Chip>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <M3SegmentedButton<CoachedRole>
          ariaLabel="Coached role"
          options={ROLE_OPTIONS}
          value={role}
          onChange={selectRole}
        />
        {roleSource && (
          <M3Chip
            tone={roleSource === 'manual' ? 'tertiary' : 'success'}
            icon={<Sparkles aria-hidden />}
            title="Switch manually to preview the other coached role's draft tools"
          >
            {ROLE_SOURCE_LABEL[roleSource]}
          </M3Chip>
        )}
        <M3Button
          size="sm"
          variant={draftFocusMode ? 'filled' : 'outlined'}
          aria-pressed={draftFocusMode}
          onClick={() => setDraftFocusMode((prev) => !prev)}
        >
          {draftFocusMode ? 'Focus Mode On' : 'Draft Focus Mode'}
        </M3Button>
      </div>

      {isOffRole && localSlot && (
        <M3Card variant="outlined" role="status" className="flex items-start gap-3 !py-3">
          <Info size={18} aria-hidden className="mt-0.5 shrink-0 text-[var(--md-sys-color-primary)]" />
          <p className="m3-body-m">
            Off-role detected · Assigned position:{' '}
            <span className="font-semibold capitalize">{localSlot.assignedPosition}</span> — live
            coaching focuses on global objectives; switch to Jungle or ADC above to preview draft
            tools.
          </p>
        </M3Card>
      )}
    </div>
  );

  // ---------------- Jungle mode ----------------
  if (!isAdcMode) {
    const activePick = manualJungleRec ?? hoveredRec ?? recommendations[0] ?? null;
    const isUnmappedHover = hasLocalHover && !hoveredRec;
    const hoveredMeta = isUnmappedHover && localSlot ? getChampionMeta(localSlot.championId) : null;
    const topJungle = recommendations[0] ?? null;
    const showHigherFitJungle =
      selectedChampionId === null &&
      hoveredRec !== undefined &&
      topJungle !== null &&
      topJungle.champion.championId !== hoveredRec.champion.championId &&
      topJungle.totalScore - hoveredRec.totalScore >= 8;
    const draftTrackedCount = allyIds.length + enemyIds.length;

    return (
      <div className="space-y-4 pt-2">
        {header}

        <UnifiedDraftCard
          mapSide={sanitized.mapSide}
          allySlots={sanitized.myTeam}
          enemySlots={sanitized.theirTeam}
          patchVersion={patchVersion}
          allyFooter={allyFooter}
          enemyFooter={enemyFooter}
          bannedCount={bannedIds.filter((id) => id > 0).length}
        />

        {(banSuggestions.length > 0 || ifThenPlans.length > 0 || !draftFocusMode) && (
          <div className="grid gap-3 md:grid-cols-2">
            <M3Card variant="module" className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="m3-title-s">Personal Ban Suggestions</span>
                <M3Chip size="sm" tone="plain">Local history only</M3Chip>
              </div>
              {banSuggestions.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {banSuggestions.map((b) => (
                    <M3Chip key={b.championId} size="sm" tone="warning" title={b.reason}>
                      {b.championName} · {b.winRatePct}% ({b.games}G)
                    </M3Chip>
                  ))}
                </div>
              ) : (
                <p className={cx('m3-body-s', MUTED)}>
                  Sync 3+ matches vs an opponent below 50% WR to surface data-driven bans.
                </p>
              )}
            </M3Card>

            <M3Card variant="module" className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="m3-title-s">Active If-Then Intention</span>
                <M3Button
                  size="sm"
                  variant="text"
                  onClick={() => {
                    const preset = suggestIfThenPlanFromMistake(undefined, role);
                    setNewIfTrigger(preset.triggerText);
                    setNewIfAction(preset.actionText);
                  }}
                >
                  Suggest
                </M3Button>
              </div>
              {ifThenPlans.length > 0 && (
                <div className="space-y-1">
                  {ifThenPlans.slice(0, 2).map((p) => (
                    <div key={p.id} className="flex items-center justify-between gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          void upsertIfThenPlan({ ...p, active: !p.active })
                            .then((saved) =>
                              setIfThenPlans((prev) => prev.map((x) => (x.id === saved.id ? saved : x)))
                            )
                            .catch(() => {});
                        }}
                        className={`text-left ${p.active ? 'font-semibold text-[var(--md-sys-color-primary)]' : MUTED}`}
                      >
                        IF {p.triggerText} -&gt; THEN {p.actionText}
                      </button>
                      <button
                        type="button"
                        aria-label="Delete plan"
                        onClick={() => {
                          void deleteIfThenPlan(p.id)
                            .then(() => setIfThenPlans((prev) => prev.filter((x) => x.id !== p.id)))
                            .catch(() => {});
                        }}
                        className="text-xs opacity-60 hover:opacity-100"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="grid gap-1.5 sm:grid-cols-[1fr_1fr_auto]">
                <input
                  type="text"
                  value={newIfTrigger}
                  onChange={(e) => setNewIfTrigger(e.target.value)}
                  placeholder="IF trigger..."
                  aria-label="If condition"
                  className="min-w-0 rounded-[8px] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] px-2 py-1 text-xs"
                />
                <input
                  type="text"
                  value={newIfAction}
                  onChange={(e) => setNewIfAction(e.target.value)}
                  placeholder="THEN action..."
                  aria-label="Then action"
                  className="min-w-0 rounded-[8px] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] px-2 py-1 text-xs"
                />
                <M3Button
                  size="sm"
                  variant="tonal"
                  disabled={!newIfTrigger.trim() || !newIfAction.trim()}
                  onClick={() => {
                    void upsertIfThenPlan({
                      role,
                      triggerText: newIfTrigger,
                      actionText: newIfAction,
                      active: true,
                    })
                      .then((saved) => {
                        setIfThenPlans((prev) => [saved, ...prev.filter((x) => x.id !== saved.id)]);
                        setNewIfTrigger('');
                        setNewIfAction('');
                      })
                      .catch(() => {});
                  }}
                >
                  Save
                </M3Button>
              </div>
            </M3Card>
          </div>
        )}

        {!draftFocusMode && (
          <ChampionPickerStrip
            role="jungle"
            champions={JUNGLE_CHAMPIONS}
            selectedId={selectedChampionId ?? activePick?.champion.championId ?? null}
            patchVersion={patchVersion}
            hasClientOverride={selectedChampionId !== null}
            onSelect={selectPick}
            onResetToClient={resetPick}
          />
        )}

        <div className={cx('grid gap-4', !draftFocusMode && 'lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]')}>
          {activePick && (
            <M3Card variant="tonal" as="article" aria-live="polite" aria-label="Selected pick" className="!p-5">
              <div className="flex items-center gap-4">
                <ChampIcon
                  championKey={activePick.champion.key}
                  name={activePick.champion.name}
                  patchVersion={patchVersion}
                  size={68}
                  className="rounded-[20px] shadow-[0_0_0_3px_var(--md-sys-color-primary)]"
                />
                <div className="min-w-0">
                  <div className="m3-label-m font-bold uppercase tracking-[0.8px] text-[var(--md-sys-color-primary)]">
                    {selectedChampionId !== null
                      ? 'Selected in app'
                      : hoveredRec
                        ? 'Your hover'
                        : 'Recommended jungle pick'}
                  </div>
                  <div className="m3-headline-s truncate">{activePick.champion.name}</div>
                  <div className="m3-body-s capitalize">
                    {metaTierOverrides?.find((o) => o.championId === activePick.champion.championId)
                      ?.metaTier ?? activePick.champion.metaTier}{' '}
                    tier · {activePick.champion.damageProfile.toUpperCase()} ·{' '}
                    {activePick.champion.powerSpike} spike
                  </div>
                </div>
                <div className="ml-auto text-right">
                  <b className="num block text-[48px] font-black leading-none tracking-[-2px]">
                    {activePick.totalScore}
                  </b>
                  <span className="m3-label-m">Draft fit</span>
                </div>
              </div>

              <div className="mt-3">
                <button
                  type="button"
                  onClick={() => setShowScoreBreakdown((v) => !v)}
                  className="m3-label-m flex items-center gap-1 font-semibold text-[var(--md-sys-color-primary)] hover:underline"
                >
                  {showScoreBreakdown ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  {showScoreBreakdown ? 'Hide score breakdown' : 'Show score breakdown'}
                </button>
                {showScoreBreakdown && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <ScorePill label="Meta" value={activePick.breakdown.meta} />
                    <ScorePill label="Synergy" value={activePick.breakdown.synergy} />
                    <ScorePill label="Matchup" value={activePick.breakdown.matchup} />
                    <ScorePill label="Team need" value={activePick.breakdown.teamNeed} />
                    <ScorePill label="Mastery" value={activePick.breakdown.mastery} signed />
                  </div>
                )}
              </div>

              <ul className="m3-body-m mt-3 space-y-1">
                {activePick.reasons.slice(0, 3).map((reason) => (
                  <li key={reason} className="flex gap-2">
                    <BadgeCheck size={16} aria-hidden className="mt-0.5 shrink-0" />
                    {reason}
                  </li>
                ))}
                {activePick.warnings.map((w) => (
                  <li key={w} className="flex gap-2 text-[var(--md-ext-on-warning-container)]">
                    <TriangleAlert size={16} aria-hidden className="mt-0.5 shrink-0" />
                    Caution: {w}
                  </li>
                ))}
              </ul>
              {(() => {
                const enemyNames = enemyIds.map((id) => getChampionMeta(id).name);
                const notes = matchedNotesFor(activePick.champion.name, enemyNames);
                if (notes.length === 0) return null;
                return (
                  <div className="mt-3 rounded-[12px] border border-[var(--md-sys-color-primary)]/40 bg-[var(--md-sys-color-surface)]/65 px-3 py-2">
                    <div className="m3-label-m font-bold text-[var(--md-sys-color-primary)]">
                      Saved Matchup Note ({notes[0]!.myChampion} vs {notes[0]!.enemyChampion})
                    </div>
                    <p className="m3-body-s mt-0.5">{notes[0]!.note}</p>
                  </div>
                );
              })()}
            </M3Card>
          )}

          {!draftFocusMode && (
          <M3Card variant="hero" as="section" aria-label="Top 5 jungle picks" className="!p-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="m3-title-m">Top 5 jungle picks</h3>
                <M3Chip
                  size="sm"
                  tone={draftTrackedCount > 0 ? 'primary' : 'plain'}
                  className={draftTrackedCount > 0 ? undefined : ON_SURFACE}
                >
                  {draftTrackedCount > 0
                    ? `Draft-adjusted · ${allyIds.length} allies · ${enemyIds.length} enemies`
                    : 'Live draft ready'}
                </M3Chip>
              </div>
              <span className={cx('m3-body-s', MUTED)}>Click to select</span>
            </div>
            {showHigherFitJungle && topJungle && hoveredRec && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-[14px] bg-[var(--md-sys-color-primary-container)] px-3 py-2 text-[var(--md-sys-color-on-primary-container)]">
                <span className="m3-body-s min-w-0 truncate font-medium">
                  Higher draft fit: #1 {topJungle.champion.name} ({topJungle.totalScore} vs{' '}
                  {hoveredRec.totalScore})
                </span>
                <M3Button
                  size="sm"
                  variant="tonal"
                  onClick={() => selectPick(topJungle.champion.championId)}
                >
                  Inspect
                </M3Button>
              </div>
            )}
            <div className="space-y-1">
              {recommendations.map((rec, idx) => {
                const overrideTier = metaTierOverrides?.find(
                  (ov) => ov.championId === rec.champion.championId
                )?.metaTier;
                return (
                  <M3ListItem
                    key={rec.champion.championId}
                    selected={activePick?.champion.championId === rec.champion.championId}
                    onClick={() => selectPick(rec.champion.championId)}
                    ariaLabel={`#${idx + 1} ${rec.champion.name}, fit ${rec.totalScore}`}
                    leading={
                      <span className="flex items-center gap-2">
                        <span className="num m3-label-m w-6 font-bold">#{idx + 1}</span>
                        <ChampIcon
                          championKey={rec.champion.key}
                          name={rec.champion.name}
                          patchVersion={patchVersion}
                          size={34}
                        />
                      </span>
                    }
                    title={
                      <>
                        {rec.champion.name}{' '}
                        <span className="m3-body-s opacity-80">
                          {overrideTier ?? rec.champion.metaTier} ·{' '}
                          {rec.champion.damageProfile.toUpperCase()}
                        </span>
                      </>
                    }
                    description={pickPrimaryDraftReason(rec.reasons)}
                    meta={<span className="text-[18px] font-extrabold">{rec.totalScore}</span>}
                  />
                );
              })}
            </div>
          </M3Card>
          )}
        </div>

        {activePick && (() => {
          const activePickRunes = resolveChampionRunesForProfile(
            activePick.champion.championId,
            activePick.champion.recommendedRunes,
            'JUNGLE'
          );
          const activePickSpells = resolveChampionSpellsForProfile(
            activePick.champion.championId,
            activePick.champion.recommendedSpells,
            'JUNGLE'
          );
          return (
            <M3Card variant="module" as="section" aria-label="One-click LCU apply: runes and summoner spells" className="!rounded-[28px] !p-5">
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="m3-title-m">{activePick.champion.name} — Optimal Setup</h3>
                <M3Chip size="sm" tone="success" icon={<BadgeCheck aria-hidden />}>
                  Patch {patchVersion} rune allowlist check
                </M3Chip>
              </div>
              <RunePreview
                runes={activePickRunes}
                perkName={(id, idx) =>
                  getLiveRuneName(id) ?? activePickRunes.summaryLabels[idx] ?? `Shard ${idx - 5}`
                }
                patchVersion={patchVersion}
                spells={activePickSpells.map((id) => ({
                  id,
                  name: SUMMONER_SPELL_INFO[id]?.name ?? `Spell ${id}`,
                  key: SUMMONER_SPELL_INFO[id]?.key,
                }))}
              />
              <ApplyFooter
                label={`Apply ${activePick.champion.name} Runes & Spells to LoL Client`}
                disabled={isUnmappedHover}
                disabledNote={
                  isUnmappedHover
                    ? `${hoveredMeta ? `${hoveredMeta.name} (Unscored): ` : ''}Your hovered champion is outside the 32-jungler playbook; click a pick to apply specific runes.`
                    : null
                }
                status={applyStatus}
                error={applyError}
                onApply={() =>
                  void applyPage(activePickRunes, activePickSpells[0], activePickSpells[1])
                }
              />
            </M3Card>
          );
        })()}
      </div>
    );
  }

  // ---------------- ADC mode ----------------
  const activeAdc =
    adcRecs.find((r) => r.champion.championId === selectedChampionId) ??
    allAdcRecs.find((r) => r.champion.championId === selectedChampionId) ??
    hoveredAdcRec ??
    adcRecs[0] ??
    null;
  const topAdc = adcRecs[0] ?? null;
  const showHigherFitAdc =
    selectedChampionId === null &&
    hoveredAdcRec !== undefined &&
    topAdc !== null &&
    topAdc.champion.championId !== hoveredAdcRec.champion.championId &&
    topAdc.totalScore - hoveredAdcRec.totalScore >= 8;
  const adcDraftTrackedCount = allyIds.length + enemyIds.length;
  const isUnmappedAdcHover =
    hasLocalHover && localSlot !== null && !findAdcChampionById(localSlot.championId);
  const hoveredAdcMeta =
    isUnmappedAdcHover && localSlot ? getChampionMeta(localSlot.championId) : null;
  const supportEntry = allySupportId ? SUPPORT_ARCHETYPES[allySupportId] : undefined;
  const supportMeta = allySupportId ? getChampionMeta(allySupportId) : null;

  function synergyCallout(rec: AdcDraftRecommendation): string {
    const syn = rec.supportSynergy;
    if (syn?.comboNote) return syn.comboNote;
    if (syn) {
      return syn.affinityRank >= 0
        ? `${syn.supportName} (${syn.supportArchetype}) is a preferred support archetype (#${syn.affinityRank + 1}).`
        : `${syn.supportName} (${syn.supportArchetype}) is outside ${rec.champion.name}'s preferred supports.`;
    }
    return `Prefers ${rec.champion.preferredSupports.join(' / ')} supports — ally support not locked yet.`;
  }

  return (
    <div className="space-y-4 pt-2">
      {header}

      <UnifiedDraftCard
        mapSide={sanitized.mapSide}
        allySlots={sanitized.myTeam}
        enemySlots={sanitized.theirTeam}
        patchVersion={patchVersion}
        likelyBotIds={likelyBotIds}
        allyFooter={allyFooter}
        enemyFooter={enemyFooter}
        bannedCount={bannedIds.filter((id) => id > 0).length}
      />

      {!draftFocusMode && (
        <ChampionPickerStrip
          role="bottom"
          champions={ADC_CHAMPIONS}
          selectedId={selectedChampionId ?? activeAdc?.champion.championId ?? null}
          patchVersion={patchVersion}
          hasClientOverride={selectedChampionId !== null}
          onSelect={selectPick}
          onResetToClient={resetPick}
        />
      )}

      <div className={cx('grid gap-4', !draftFocusMode && 'lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]')}>
        {activeAdc && (
          <M3Card variant="tonal" as="article" aria-live="polite" aria-label="Selected ADC pick" className="!p-5">
            <div className="flex items-center gap-4">
              <ChampIcon
                championKey={activeAdc.champion.key}
                name={activeAdc.champion.name}
                patchVersion={patchVersion}
                size={68}
                className="rounded-[20px] shadow-[0_0_0_3px_var(--md-sys-color-primary)]"
              />
              <div className="min-w-0">
                <div className="m3-label-m font-bold uppercase tracking-[0.8px] text-[var(--md-sys-color-primary)]">
                  {selectedChampionId !== null
                    ? 'Selected in app'
                    : hoveredAdcRec
                      ? 'Your hover'
                      : 'Recommended ADC pick'}
                </div>
                <div className="m3-headline-s truncate">{activeAdc.champion.name}</div>
                <div className="m3-body-s capitalize">
                  {metaTierOverrides?.find((o) => o.championId === activeAdc.champion.championId)
                    ?.metaTier ?? activeAdc.champion.metaTier}{' '}
                  tier · {activeAdc.champion.archetype.replaceAll('_', ' ')} ·{' '}
                  {activeAdc.champion.rangeTier} range
                </div>
              </div>
              <div className="ml-auto text-right">
                <b className="num block text-[48px] font-black leading-none tracking-[-2px]">
                  {activeAdc.totalScore}
                </b>
                <span className="m3-label-m">Draft fit</span>
              </div>
            </div>

            <div className="mt-3">
              <button
                type="button"
                onClick={() => setShowScoreBreakdown((v) => !v)}
                className="m3-label-m flex items-center gap-1 font-semibold text-[var(--md-sys-color-primary)] hover:underline"
              >
                {showScoreBreakdown ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                {showScoreBreakdown ? 'Hide score breakdown' : 'Show score breakdown'}
              </button>
              {showScoreBreakdown && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <ScorePill label="Meta" value={activeAdc.breakdown.meta} max={35} />
                  <ScorePill label="Synergy" value={activeAdc.breakdown.supportSynergy} max={20} />
                  <ScorePill label="Matchup" value={activeAdc.breakdown.botMatchup} max={20} />
                  <ScorePill label="Team need" value={activeAdc.breakdown.teamNeed} max={15} />
                  <ScorePill label="Mastery" value={activeAdc.breakdown.mastery} signed />
                </div>
              )}
            </div>

            <div className="mt-4 grid gap-2 md:grid-cols-2">
              <div className="rounded-[16px] bg-[rgba(12,14,19,0.4)] p-3">
                <div className="m3-label-m mb-1 flex items-center gap-1.5 font-bold">
                  <HeartHandshake size={14} aria-hidden /> Support Synergy
                  {supportMeta && <span className="ml-auto opacity-80">{supportMeta.name}</span>}
                </div>
                <p className="m3-body-s">
                  {supportEntry ? `${supportEntry.archetype} — ` : ''}
                  {synergyCallout(activeAdc)}
                </p>
              </div>
              <div className="rounded-[16px] bg-[rgba(12,14,19,0.4)] p-3">
                <div className="m3-label-m mb-1 flex items-center gap-1.5 font-bold">
                  <Crosshair size={14} aria-hidden /> Likely Enemy Bot Duo
                  <M3Chip size="sm" tone="warning" className="ml-auto">
                    Likely
                  </M3Chip>
                </div>
                <p className="m3-body-s">
                  {likelyBotLabel(activeAdc.botMatchup?.enemy ?? enemyBotLane)}
                  {activeAdc.botMatchup && activeAdc.botMatchup.versusAdc !== 'unknown'
                    ? ` · ${activeAdc.botMatchup.versusAdc}`
                    : ''}
                </p>
              </div>
            </div>

            <ul className="m3-body-m mt-3 space-y-1">
              {activeAdc.reasons.slice(0, 3).map((reason) => (
                <li key={reason} className="flex gap-2">
                  <BadgeCheck size={16} aria-hidden className="mt-0.5 shrink-0" />
                  {reason}
                </li>
              ))}
              {activeAdc.warnings.map((w) => (
                <li key={w} className="flex gap-2 text-[var(--md-ext-on-warning-container)]">
                  <TriangleAlert size={16} aria-hidden className="mt-0.5 shrink-0" />
                  Caution: {w}
                </li>
              ))}
            </ul>
            {(() => {
              const enemyNames = enemyIds.map((id) => getChampionMeta(id).name);
              const notes = matchedNotesFor(activeAdc.champion.name, enemyNames);
              if (notes.length === 0) return null;
              return (
                <div className="mt-3 rounded-[12px] border border-[var(--md-sys-color-primary)]/40 bg-[var(--md-sys-color-surface)]/65 px-3 py-2">
                  <div className="m3-label-m font-bold text-[var(--md-sys-color-primary)]">
                    Saved Matchup Note ({notes[0]!.myChampion} vs {notes[0]!.enemyChampion})
                  </div>
                  <p className="m3-body-s mt-0.5">{notes[0]!.note}</p>
                </div>
              );
            })()}
          </M3Card>
        )}

        {!draftFocusMode && (
        <M3Card variant="hero" as="section" aria-label="Top 5 ADC picks" className="!p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="m3-title-m">Top 5 ADC picks</h3>
              <M3Chip
                size="sm"
                tone={adcDraftTrackedCount > 0 ? 'primary' : 'plain'}
                className={adcDraftTrackedCount > 0 ? undefined : ON_SURFACE}
              >
                {adcDraftTrackedCount > 0
                  ? `Draft-adjusted · ${allyIds.length} allies · ${enemyIds.length} enemies`
                  : 'Live draft ready'}
              </M3Chip>
            </div>
            <span className={cx('m3-body-s', MUTED)}>Click to select</span>
          </div>
          {showHigherFitAdc && topAdc && hoveredAdcRec && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-[14px] bg-[var(--md-sys-color-primary-container)] px-3 py-2 text-[var(--md-sys-color-on-primary-container)]">
              <span className="m3-body-s min-w-0 truncate font-medium">
                Higher draft fit: #1 {topAdc.champion.name} ({topAdc.totalScore} vs{' '}
                {hoveredAdcRec.totalScore})
              </span>
              <M3Button
                size="sm"
                variant="tonal"
                onClick={() => selectPick(topAdc.champion.championId)}
              >
                Inspect
              </M3Button>
            </div>
          )}
          <div className="space-y-1">
            {adcRecs.map((rec, idx) => (
              <M3ListItem
                key={rec.champion.championId}
                selected={activeAdc?.champion.championId === rec.champion.championId}
                onClick={() => selectPick(rec.champion.championId)}
                ariaLabel={`#${idx + 1} ${rec.champion.name}, fit ${rec.totalScore}`}
                leading={
                  <span className="flex items-center gap-2">
                    <span className="num m3-label-m w-6 font-bold">#{idx + 1}</span>
                    <ChampIcon
                      championKey={rec.champion.key}
                      name={rec.champion.name}
                      patchVersion={patchVersion}
                      size={34}
                    />
                  </span>
                }
                title={
                  <>
                    {rec.champion.name}{' '}
                    <span className="m3-body-s capitalize opacity-80">
                      {rec.champion.metaTier} · {rec.champion.archetype.replaceAll('_', ' ')}
                    </span>
                  </>
                }
                description={pickPrimaryDraftReason(rec.reasons)}
                meta={<span className="text-[18px] font-extrabold">{rec.totalScore}</span>}
              />
            ))}
            {adcRecs.length === 0 && (
              <p className={cx('m3-body-s', MUTED)}>No eligible ADC picks remain in this draft.</p>
            )}
          </div>
        </M3Card>
        )}
      </div>

      {activeAdc && (() => {
        const activeAdcRunes = resolveChampionRunesForProfile(
          activeAdc.champion.championId,
          activeAdc.champion.recommendedRunes,
          'BOTTOM'
        );
        const activeAdcSpells = resolveChampionSpellsForProfile(
          activeAdc.champion.championId,
          activeAdc.champion.recommendedSpells,
          'BOTTOM'
        );
        return (
          <M3Card variant="module" as="section" aria-label="One-click LCU apply: runes and summoner spells" className="!rounded-[28px] !p-5">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="m3-title-m">{activeAdc.champion.name} — Optimal Bot Lane Setup</h3>
              <M3Chip size="sm" tone="success" icon={<BadgeCheck aria-hidden />}>
                Patch {patchVersion} rune allowlist check
              </M3Chip>
            </div>
            <RunePreview
              runes={activeAdcRunes}
              perkName={(id) => getLiveRuneName(id) ?? ADC_PERK_NAMES[id] ?? `Perk ${id}`}
              patchVersion={patchVersion}
              spells={activeAdcSpells.map((id) => ({
                id,
                name: ADC_SUMMONER_SPELL_INFO[id]?.name ?? `Spell ${id}`,
                key: ADC_SUMMONER_SPELL_INFO[id]?.key,
              }))}
            />
            <ApplyFooter
              label={`Apply ${activeAdc.champion.name} Runes & Spells to LoL Client`}
              disabled={isUnmappedAdcHover}
              disabledNote={
                isUnmappedAdcHover
                  ? `${hoveredAdcMeta ? `${hoveredAdcMeta.name} (Unscored): ` : ''}Your hovered champion is outside the ADC playbook; click a pick to apply specific runes.`
                  : null
              }
              status={applyStatus}
              error={applyError}
              onApply={() =>
                void applyPage(activeAdcRunes, activeAdcSpells[0], activeAdcSpells[1])
              }
            />
          </M3Card>
        );
      })()}
    </div>
  );
}
