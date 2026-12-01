# System Architecture — BetterJungler (`v3.2.0`)

## 1. High-Level Two-Window Architecture

```mermaid
flowchart LR
    subgraph LoL["Local League of Legends Processes"]
        LCU["League Client (LCU HTTPS 127.0.0.1:lockfile)"]
        LIVE["Live Client & Replay API (HTTPS 127.0.0.1:2999)"]
        WGC["League HWND (Windows.Graphics.Capture)"]
    end

    subgraph RiotCloud["Official Cloud Endpoints"]
        DDragon["Data Dragon CDN"]
        RiotWeb["Riot Web API (or Cloudflare Worker Proxy)"]
        Packs["Signed Ed25519 Patch Packs (knowledge/<patch>.json)"]
    end

    subgraph Tauri["Tauri v2 Rust Backend (src-tauri/src/)"]
        State["poller_state.rs (PollerStateMachine: Idle -> ChampSelect -> Loading -> InGame -> PostGame)"]
        LCUMod["lcu.rs + live_client.rs (Loopback TLS Pinned + Solo/Duo & Flex Anonymizer)"]
        RiotMod["riot_api.rs + rate_limiter.rs + high_elo_sampler.rs"]
        PackMod["patch_pack.rs (Strict Ed25519 Verify + Anti-Rollback + Version Gate)"]
        Store["storage.rs (SQLite v11 Indexed + Read Pool + Windows Credential Manager)"]
        Media["recorder.rs (GPU H.264 MFT) + replay_api.rs (.rofl Seek)"]
        AiMod["ai_coach.rs (BYOK LLM + PII Stripper + Bounded Stream + Fact Validator)"]
        Overlay["overlay.rs + updater.rs (Dynamic Hotkeys, Bookmark Clips, Tray, Signed NSIS)"]
    end

    subgraph Frontend["React 19 + TypeScript Two-Window Frontend"]
        MainWin["Main Window (index.html · M3 Expressive · Appearance & A11y · Roboto Flex)"]
        HudWin["HUD Window (hud.html · LeagueHudConfig Adaptive Safe Zones · Riot Strict HUD)"]
        RoleRouter["sessionContext.ts + livePipeline.ts + gameRules.ts + roles/types.ts"]
        Engines["Parallel Engines: Jungle/ADC + matchAnalyticsEngine, champPoolPlanner, practiceTrials"]
    end

    LCU --> LCUMod
    LIVE --> LCUMod
    LIVE --> Media
    WGC --> Media
    DDragon --> RiotMod
    RiotWeb --> RiotMod
    Packs --> PackMod

    LCUMod --> State
    RiotMod --> Store
    PackMod --> State
    Store --> MainWin
    AiMod --> MainWin

    State -->|Tauri Events| MainWin
    State -->|Tauri Events| HudWin
    RoleRouter --> Engines
    Engines --> MainWin
    Engines --> HudWin
    Overlay --> HudWin
```

## 2. Two-Window CSS & Bundle Separation

Vite (`vite.config.ts`) builds two independent HTML entrypoints:
- **`index.html` → `src/main.tsx` → `src/App.tsx`**: Loads `@fontsource-variable/roboto-flex` and `src/styles/m3-expressive.css`, rendering the M3 Expressive desktop companion (`M3NavRail`, `M3TopAppBar` with aligned `32px` `SummonerProfilePill`, stacked Post-Game match cards → detail subpages, and stacked Settings category cards → modular subpages under `src/components/settings/`).
- **`hud.html` → `src/hudMain.tsx` → `src/HudApp.tsx`**: Loads `@fontsource-variable/roboto-flex/standard.css` and `src/styles/globals.css` exclusively so M3 Expressive component stylesheets never leak into the transparent full-monitor Windows overlay (`HudOverlayCanvas.tsx`). Reads League `game.cfg` HUD scales/minimap flip (`LeagueHudConfig`) for adaptive safe zones, supports optional `riotStrictHudMode`, enforces monotonic `seq` IPC guards, and syncs via `overlay.rs` and `subscribeHudPreferences`.

## 3. Game State Machine & Multi-Role Routing

1. **Idle**: Displays Climb & Goals home metrics (ordered first above Champ Select), Pre-Queue Champion Pool & Rune Planner, Post-Game history, or Settings.
2. **ChampSelect**: LCU `lockfile` detected and `/lol-champ-select/v1/session` succeeds. Non-local/non-party names are masked (`Ally 1..5`, `Enemy 1..5`).
3. **Loading**: `127.0.0.1:2999` responds pre-`0:00` or Champ Select locks 10 picks. Unlocking Win Plan reveals clear pathing or Bot Lane wave/gank planning.
4. **InGame**: Polls `127.0.0.1:2999` and emits state snapshots to both windows with client-side clock interpolation (`useInterpolatedGameTime.ts`).
5. **PostGame**: Match completes, triggering debounced automated Match-V5 sync + timeline/LP refresh (`AutoPostGameSync`).

### Coached Role Precedence (`src/domain/sessionContext.ts` & `src/HudApp.tsx`)
Role detection cleanly isolates **Jungle (`jungle`)**, **ADC (`bottom`)**, and **Off-Role (`top` / `middle` / `utility`)**:
1. Explicit manual role switcher override (`manualRole`)
2. LCU `assignedPosition` when `autoDetectRole !== false` (`jungle` → `jungle`, `bottom` → `bottom`)
3. Post-lock summoner spell & champion heuristic (Smite `11` → Jungle; `Heal`/`Barrier`/`Cleanse` + catalogued ADC → ADC; non-coached lane → `off_role`)
4. Saved `settings.primaryRole` fallback (default `'jungle'`)

In-game Off-Role detection suppresses Smite, jungle items, skill order, builds, CS pace, and lane/jungle cues in both `LiveCoachView` and `HudOverlayCanvas`, surfacing global objective timers only (`OFF-ROLE · GLOBALS`).

## 4. Parallel Role-Isolated Coaching Engines

Jungle and ADC engines share pure primitives (`formatClock`, `formatChampionName`, Wilson confidence intervals, EWM shrinkage) **read-only**, keeping Jungle recommendations and benchmarks untouched:
- **Jungle Domain**: `src/data/jungleKnowledgePack.ts`, `src/domain/champSelectEngine.ts`, `src/domain/jungleRoutingEngine.ts`, `src/domain/winConditionEngine.ts`, `src/domain/liveCoachEngine.ts`, `src/domain/climbLadderEngine.ts`, `src/domain/postGameReviewEngine.ts`, `src/domain/personalLearningEngine.ts`.
- **ADC Domain (`src/domain/adc/`)**: `src/data/adcKnowledgePack.ts` (22 Patch `16.23.1` ADCs + verified item/perk allowlists), `adcDraftEngine.ts` (Support Synergy & `Likely` 2v2 matchup), `adcGamePlanEngine.ts` (`0:30` Level-2 plan, `2:15–2:55` gank window, `14:00` plates, `5:00` Dragon, Bot → Mid swap), `adcLiveEngine.ts`, `adcBenchmarks.ts`, `adcKpis.ts`, `adcDetectors.ts`, and `adcPostGameEngine.ts`.
- **AI Coach & Grounding (`ai_coach.rs`, `aiFactValidator.ts`, `aiResponseCache.ts`)**: Optional BYOK Gemini, OpenAI, or loopback Ollama integration with `429`/`402` diagnostics, curated presets, unit-scoped numeric & cross-role claim validation, and persistent cache keys.

## 5. Local SQLite Schema (`PRAGMA user_version = 11`)

`storage.rs` manages schema migrations cleanly through `v11` with WAL mode, composite query indexes for match-fact and mistake lookups, `PRAGMA optimize` on shutdown, and a separate read-only SQLite connection pool (`db_read`) alongside the serialized writer (`db`):
- `settings`: JSON configuration (account/proxy, `primaryRole`/`secondaryRole`/`autoDetectRole`, `themeMode`/`colorblindMode`/`textScale`, `focusFadeStreak`, `audioCalloutsLiveCaptions`, `aiDisclosureAccepted`, overlay bounds, `bookmark_hotkey`, WGC recording prefs, AI Coach config).
- `ddragon_cache` & `patch_pack_cache`: Hydrated champion/item catalogs and Ed25519-verified patch packs (`knowledge/<patch>.json` supporting `objective_timings`, `smite_thresholds`, `meta_tier_overrides`, and `role_benchmarks.bottom`).
- `match_details_cache`, `matches_fact`, `match_metrics`: Normalized Match-V5 details & timelines including normalized `role` (`JUNGLE` / `BOTTOM` / `TOP` / `MIDDLE` / `UTILITY`), `allyPositions`, `jungleMinionsKilled`, `currentGold`, `lane_opponent_gold_diff_15`, `damage_share_pct`, `deaths_pre_14`, `turret_plates_taken`, and `level_2_time_sec`.
- `mistake_hits` & `baselines`: Deterministic mistake hits (`JUNGLE` and `BOTTOM` queried independently via `load_personal_learning_summary_for_role`).
- `climb_goals_v2`, `focus_checkins`, `matchup_notes`: Role-scoped Climb goals, 1-tap post-game focus adherence check-ins, and personal per-matchup notes.
- `lesson_cards`, `readiness_checkins`, `puzzle_attempts`, `if_then_plans`: SQLite v10 coaching retention tables backing Leitner spaced-repetition lessons, pre-queue readiness guardrails, active-recall post-game puzzles, and If-Then implementation intentions (wiped alongside caches/secrets via `delete_all_local_data`).
- `recordings`, `recording_clips`, & `recording_sync_points`: Fragmented MP4 paths under `$APPLOCALDATA/recordings` (plus legacy `$APPDATA/recordings`), byte sizes, pinned status, bookmark clips, and monotonic clock offsets.
- `meta_snapshots`: Cached high-elo jungle Match-V5 meta samples.

## 6. Security Boundaries

- **Credentials (`keyring` Windows Credential Manager)**: `riot_api_key`, `riot_proxy_token`, and per-provider `ai_api_key_*` secrets are stored strictly under service `"betterjungler"`, redacted in `Debug` output, cached by flag metadata (`CachedKeyringFlags`), and never persisted in plaintext SQLite or exposed in IPC responses/logs.
- **Cloudflare Proxy Zero-Trust (`proxy/src/index.ts`, `proxy/wrangler.toml`)**: Fail-closed authentication when secrets are unset (`ALLOW_UNAUTHENTICATED_DEV === 'true'` opt-in only), fail-closed `CF-Connecting-IP` checks, `blockConcurrencyWhile` atomic Durable Object quota sharding (`riot-quota:${routingHost}`) + per-install daily quota, revocable `Bearer bj1.*` install tokens (supporting dotted audiences), HMAC v2 canonical query + clock-skew guard + pre-cache global `X-App-Nonce` replay rejection, and strict path/query allowlists (production deploys require provisioning a Riot Production API Key and a Cloudflare `[[ratelimits]]` `namespace_id`).
- **Loopback TLS Pinning, Path & Origin Guards**: Only `lcu.rs`, `live_client.rs`, and `replay_api.rs` accept Riot's bundled self-signed certificate (`src-tauri/certs/riotgames.pem`), asserting `host == 127.0.0.1` (`loopback_only`), validating DNS resolution against private/loopback SSRF in `riot_api.rs`, and rejecting UNC/symlink/network paths in `replay_api.rs`. External Riot proxy URLs enforce HTTPS non-private origins (`validate_proxy_url` rejects localhost/RFC1918/CGNAT `100.64.0.0/10`/IPv4-mapped IPv6/link-local), and `ai_coach.rs` gates remote BYOK calls on explicit disclosure consent, restricts Ollama endpoints to loopback ports `11434..=11440`, and enforces PII stripping + Season 16 fact validation (`REMOVED_SEASON_16_PHRASES`).
- **Ed25519 Signed Artifacts**: Hot-swapped patch packs (`patch_pack.rs`) verify strict length-prefixed canonical bytes, rotated-key size bounds, `minAppVersion` / `is_app_version_compatible`, and UTC anti-rollback checks; Tauri v2 updates (`updater.rs`) verify installer signatures against the pinned public key while gating installs outside active gameplay.
- **Scoped Asset Protocol & Least-Privilege Capabilities**: `tauri.conf.json` enables `freezePrototype: true` and restricts media streaming strictly to `$APPLOCALDATA/recordings/**` and `$APPDATA/recordings/**`; `capabilities/default.json` prohibits broad wildcard grants (`global-shortcut:default` removed).

See also: [ADR 0001](adr/0001-tauri-v2-desktop-overlay.md), [ADR 0002](adr/0002-deterministic-engine-and-hybrid-meta.md), [ADR 0003](adr/0003-signed-patch-packs-and-grounded-ai.md), [ADR 0004](adr/0004-two-window-m3-expressive-and-multi-role-core.md).
