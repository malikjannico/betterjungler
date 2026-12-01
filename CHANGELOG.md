# Changelog

All notable changes to **BetterJungler** are documented in this file.

## [3.2.0] - 2026-12-01

### Added
- **Single Season 16 Source of Truth & Expanded Knowledge Packs (`src/domain/gameRules.ts`, `jungleKnowledgePack.ts`, `adcKnowledgePack.ts`, `aiModelCatalog.ts`, `patchTruth.test.ts`)**: Centralized Season 16 objective/camp/Smite constants (`getSeasonRules`) across all Jungle & ADC engines, added jungle clear profiles (`Nidalee`, `Rengar`, `Taliyah`, `Poppy`, `Rammus`, `Fiddlesticks`) and ADC profiles (`Nilah`, `Kalista`), added Raptor/Wolf opening path selection (`RAPTOR_START_CHAMPION_IDS`, `WOLF_START_CHAMPION_IDS`) with `clearSpeed`-scaled clocks and live Herald route sync, added Pre-Stat Self-Check cards & Jungle Tempo diagnostic pills in `PostGameReviewView`, added greedy unspent-gold reset recall puzzles, added Season 16 anti-hallucination filters (`REMOVED_SEASON_16_PHRASES`), and updated AI Coach catalogs (`claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-opus-5-5`, `gpt-5.4-mini`, `qwen3:8b`).
- **Riot Strict HUD Mode & Adaptive League Safe Zones (`HudWidgetFrame.tsx`, `HudOverlayCanvas.tsx`, `replay_api.rs`, `OverlaySettingsSection.tsx`)**: Added **Riot Strict HUD Mode** (`riotStrictHudMode`) to display strictly public objective timers, adaptive next-item builds, and CS pace while hiding proactive macro cues and gank banners, plus dynamic LoL `game.cfg` `LeagueHudConfig` (`globalScale`, `minimapScale`, `flipMinimap`) collision zones in edit mode.
- **Dedicated Appearance & Accessibility Category (`AppearanceSettingsSection.tsx`, `SettingsView.tsx`, `App.tsx`)**: Split Theme, High Contrast, Okabe-Ito colorblind palettes, UI text scale, and HUD focus fade controls into `Appearance & Accessibility` with Command Palette deep links (`Ctrl+K`), synchronous startup theme hydration in `main.tsx`, and distinct SVG map shapes (`TimelineMarkerGlyph`) across `RiftMap`.

### Changed
- **Two-Window Runtime Performance & IPC Ordering (`lib.rs`, `poller_state.rs`, `storage/schema.rs`, `storage/matches.rs`, `HudApp.tsx`, `LiveCoachView.tsx`)**: Added monotonic `AppRuntimeState.seq` ordering across both windows, debounced asynchronous window-bounds persistence, backgrounded `RecorderTaskCommand` worker thread with H.264 resize rollover recovery, added SQLite v11 composite indexes & batch-end baseline recomputation with `SyncInFlightGuard`, dynamic `X-App-Rate-Limit` parsing, paused timer interpolation while hidden, eliminated redundant DDragon downloads (`10s` timeout), memoized `HudCard` / snapshot-derived plans, and removed the unused `global-shortcut` frontend package.
- **HUD Interaction, Contrast & Shell Accessibility (`HudOverlayCanvas.tsx`, `HudCard.tsx`, `tokens.css`, `m3-expressive.css`, `M3NavRail.tsx`, `M3SegmentedButton.tsx`, `WinConditionView.tsx`, `ClimbLadderView.tsx`, `AudioCalloutService`)**: Separated backdrop alpha dimming (`.hud-plate-dimmed`) from foreground text opacity, added non-destructive resize clamping, debounced Arrow-key nudges, `Esc`-to-lock HUD shortcuts, `radiogroup` keyboard semantics on `M3SegmentedButton`, bottom-anchored non-blocking toast queue, keyed per-view `<AppErrorBoundary>`, accurate custom Stop-Loss streak enforcement, responsive `@container` grids in `WinConditionView`, reused `AudioContext` instances, brightened `--bj-danger` & light deuteranopia/protanopia blue (`#005f96`) to >= 4.5:1 WCAG AA contrast, and expanded `check-contrast.mjs` across all colorblind palettes.

### Security
- **Privacy, SSRF, Keyring & Worker Proxy Hardening (`commands/ai.rs`, `riot_api.rs`, `replay_api.rs`, `storage/keyring.rs`, `commands/settings.rs`, `patch_pack.rs`, `proxy/src/index.ts`, `deny.toml`, `.github/workflows/*.yml`)**: Enforced remote AI telemetry consent in Rust commands, DNS resolution SSRF checks, symlink & UNC/fixed-drive validation, keyring + `VACUUM` local data cleanup, patch-pack expiration and future-timestamp bounds, fixed dotted-audience JWT parsing, atomic Durable Object `blockConcurrencyWhile` + per-install daily quota + unsafe-path rejection + generic upstream 401/403 responses in the Cloudflare Worker proxy, and separated unsigned builds from isolated signing with verified pack checks in CI.

## [3.1.0] - 2026-11-30

### Added
- **Anthropic Claude BYOK & Live Model Discovery (`ai_coach.rs`, `commands/ai.rs`, `aiModelCatalog.ts`, `AiCoachSettingsSection.tsx`)**: Added Anthropic Claude Messages API support (`claude-sonnet-4-5`, `claude-haiku-4-5`) with Windows Credential Manager storage (`ai_api_key_anthropic`), plus live `list_ai_models` catalog fetching across Gemini, OpenAI, Anthropic, and local Ollama.
- **Glance HUD Preset, Role Hero Tinting & Duo Plan Sync (`hudModel.ts`, `HudOverlayCanvas.tsx`, `tokens.css`, `duoPlanSync.ts`, `GradeBadge.tsx`, `DeathReplayCards.tsx`)**: Added the 3-number `'glance'` HUD preset, compliant `"Expected Enemy Gank Window"` early pill, role-tinted `[data-role]` hero surfaces, interactive `DeathReplayCards` & `GradeBadge` post-game summaries, and `BJDUO1:` Duo Plan Sync sharing in `WinConditionView`.
- **Season 2026 APC Bot Carries & Calibrated Routing/Detectors (`adcKnowledgePack.ts`, `jungleKnowledgePack.ts`, `skillOrderEngine.ts`, `winConditionEngine.ts`, `jungleRoutingEngine.ts`, `patchTruth.test.ts`)**: Verified all 16.23.1 item IDs/costs/recipes (`2510` Dusk & Dawn, `2512` Fiendhunter Bolts, `2520` Bastionbreaker, `2523` Hexoptics C44, `1101/1102/1103` pets), added 5 APC bot carries, fixed Corki (`ad`), fixed Udyr 6-rank stances & innate-R champion level math, fixed 8:00 Voidgrubs / Bot pixel brush `(568, 568)` / Voidgrub cluster dedupe, and added `patchTruth.test.ts`.

### Changed
- **Backend Modularization & Zero-Poison Locking (`storage/`, `lib.rs`, `commands/*.rs`, `recorder.rs`, `rate_limiter.rs`)**: Split `storage.rs` into focused submodules (`schema.rs`, `keyring.rs`, `settings.rs`, `matches.rs`, `recordings.rs`, `coaching.rs`) with `MAX_KNOWN_SCHEMA_VERSION` downgrade protection, migrated `SharedState` & `updater.rs` to `parking_lot::{Mutex, RwLock}`, switched `live_game` to `Option<Arc<Value>>`, throttled poller `insert_recording_sync_point` writes to >= 15s intervals, and extracted `useUpdater` & `useRuntimeState` hooks from `src/App.tsx`.
- **UX Polish & Performance (`CommandPalette.tsx`, `GoldXpDiffChart.tsx`, `SettingsView.tsx`, `livePipeline.ts`)**: Eliminated 1 Hz slow-plan recomputation and duplicate HUD card derivation, fixed `CommandPalette` ARIA listbox semantics & keyboard navigation, unified `GoldXpDiffChart` minute axes, added per-section Settings dirty tracking + `beforeunload` warning, and fixed `M3TopAppBar` / `M3NavRail` accessibility states.

### Security
- **Tauri ACL, Loopback/Drive Guards, Pack Replay & Worker Proxy (`capabilities/hud.json`, `lcu.rs`, `replay_api.rs`, `patch_pack.rs`, `commands/hud.rs`, `proxy/src/index.ts`, `.github/workflows/ci.yml`)**: Granted `allow-list-focus-checkins` on HUD ACL, redacted `matchId` in `exportAnonymizedCoachPacket`, added patch-pack monotonic `sequence` + equal-timestamp replay rejection under a single DB lock, added Windows `GetDriveTypeW` fixed-drive validation, cached validated lockfile paths, capped LCU/Live Client HTTP JSON bodies at 4 MB, enforced 120s sliding-window Riot rate limiting, validated HUD layout enums, resolved `%SystemRoot%\explorer.exe` explicitly, handled WGC capture resize & dead-session cleanup, removed `ALLOW_LEGACY_CLIENT_HEADER`, enforced bearer token TTL <= 90d & optional audience claims, persisted DO `seenNonces` in `quota_state`, tightened Cloudflare Worker route regexes, and enabled `cargo-deny` advisory checks in CI.

## [3.0.0] - 2026-11-30

### Added
- **SQLite v10 Coaching Retention & Mastery Tables (`storage.rs`, `coachingFeatures.ts`, `coachingFeatures.test.ts`)**: Added four new persistent local coaching tables (`lesson_cards`, `readiness_checkins`, `puzzle_attempts`, `if_then_plans`) and 13 new typed Tauri commands covering Leitner spaced-repetition Lesson Cards, Pre-Queue Readiness Checks (tilt/energy/focus guardrails), interactive Post-Game Decision Puzzles, and personalized If-Then Implementation Intentions.
- **Coaching Analytics & Post-Game Workflows (`ClimbLadderView`, `ChampSelectView`, `LiveCoachView`, `PostGameReviewView`, `RecordingPlayerCard`)**: Added Personal Ban Suggestions weighted by lane/matchup loss impact (`computePersonalBanSuggestions`), Baseline Drift early-warning alerts, rolling Win Rate trend series & 340px `cividis` hexbin Death Heatmap (`ClimbTrendCharts`, `RiftMap`), Fading Focus Scaffold decay (`focusFadeStreak`), Weekly Review Digest, interactive canvas telestration (arrow/circle annotations), and 1-click Anonymized Coach Markdown Packet export.
- **Accessibility, Theme System & HUD Presets (`tokens.css`, `m3-expressive.css`, `globals.css`, `HudOverlayCanvas.tsx`, `CommandPalette.tsx`, `SettingsView`)**: Added `system` OS theme resolution, Okabe-Ito colorblind palettes (`deuteranopia`, `protanopia`, `tritanopia`), customizable text scaling (`--bj-text-scale`), Windows `forced-colors` / `prefers-contrast` / `prefers-reduced-motion` media support, `focus` 2-slot HUD preset, 8-second calm cue hold, live HUD audio captions, respawn-aware audio callout deduplication, accessible SVG `<title>`/`<desc>` descriptions, WCAG combobox/listbox keyboard semantics & focus restoration in `CommandPalette`, and `mainContentRef` view focus management.
- **Explicit Privacy Controls & Telemetry Safety (`AiCoachSettingsSection`, `AccountSettingsSection`, `App.tsx`)**: Added mandatory External Telemetry Disclosure gating prior to remote Gemini/OpenAI requests, inline **Delete All Local Data** reset (`delete_all_local_data`) covering SQLite tables and cached secrets, Undo Toasts for destructive lesson/plan actions, and bounded frontend error telemetry (`logFrontendError`).

### Changed
- **Performance, Code Splitting & Backend Concurrency (`App.tsx`, `vite.config.ts`, `riot_api.rs`, `overlay.rs`, `lib.rs`)**: Lazy-loaded heavy secondary feature routes (`ClimbLadderView`, `ChampSelectView`, `WinConditionView`, `LiveCoachView`, `PostGameReviewView`, `SettingsView`) via `React.lazy` + `<Suspense>`, offloaded synchronous poller DB writes via `tokio::task::spawn_blocking`, added concurrent `tokio::try_join!` Match-V5 detail + timeline fetching, slimmed state-change fingerprinting, cached keyring availability (`CachedKeyringFlags`), debounced transient LCU loading glitches via `PollerStateMachine`, cached LCU champ-select metadata, skipped hidden-window HUD emissions, added bounded 4-second quit recording finalization + `PRAGMA optimize`, and introduced rotating log files (`RotatingLogWriter`) with panic hooks.
- **M3 Contrast & Translucent HUD Verification (`scripts/check-contrast.mjs`)**: Raised `--md-sys-color-outline` / `--md-sys-color-outline-variant` contrast >= 3:1 across themes, added `.m3-body-l` readability scale, wrapped the persistent Riot legal disclaimer footer across responsive breakpoints, removed fabricated Kai'Sa/Kraken preview fallbacks in `HudOverlayCanvas`, and extended `scripts/check-contrast.mjs` to validate translucent HUD pairs over dark/river/brush terrain plus enforce token-only HUD styling.

### Security
- **Zero-Trust Cloudflare Proxy Hardening (`proxy/src/index.ts`, `riotProxyWorker.test.ts`)**: Switched proxy auth to fail-closed when secrets are unset (explicit `ALLOW_UNAUTHENTICATED_DEV === 'true'` opt-in only), standardized generic `403` errors, added clock-skew guards (`iatSec > nowSec + 60`), enforced 30-day default token TTL, earliest-expiry nonce eviction, `X-Content-Type-Options: nosniff`, per-region Durable Object quota sharding (`riot-quota:${routingHost}`), pre-cache global nonce validation, header stripping prior to `edgeCache.put`, and `ctx.waitUntil` non-blocking persistence.
- **Backend, AI, Patch Pack & CI/CD Hardening (`ai_coach.rs`, `patch_pack.rs`, `replay_api.rs`, `riot_api.rs`, `tauri.conf.json`, `.github/workflows/*.yml`, `src-tauri/deny.toml`)**: Added PII stripping in `sanitize_ai_context_json`, capped streaming AI error buffers at 8 KB, enforced rotated-key bounds & `minAppVersion` checks on patch packs, rejected UNC/network paths in `replay_api.rs`, blocked CGNAT (`100.64.0.0/10`) and IPv4-mapped IPv6 SSRF ranges, enabled `freezePrototype: true` in `tauri.conf.json`, banned wildcard crate dependencies (`wildcards = "deny"`), and hardened GitHub Actions workflows (`persist-credentials: false`, `npm ci --ignore-scripts`, HTTPS Authenticode timestamping).

## [2.5.0] - 2026-11-30

### Added
- **Post-Game Analytics, Self-Checks & Matchup Notes (`matchAnalyticsEngine.ts`, `PostGameReviewView`, `storage.rs`)**: Added deterministic Jungle Tempo Index & Objective Setup Score cards, ADC Recall & Spend Audit cards, 1-tap Focus Goal self-checkins (`focus_checkins` SQLite v9 table), per-matchup notes (`matchup_notes` SQLite v9 table surfaced in Champ Select & Win Plan), anonymized Coach Digest copy, and an Auto-Chaptered VOD Scrubber timeline in `RecordingPlayerCard`.
- **Climb Pool Planner, Session Guardrails & Practice Tool Trials (`champPoolPlanner.ts`, `practiceTrials.ts`, `ClimbLadderView`, `LiveCoachView`)**: Added a role-isolated 3-slot Champion Pool Planner (`Primary Carry`, `Blind Pick`, `Counter / Flex`), Focus Goal adherence rollups, configurable Stop-Loss Streak (`1–5`) & Max Session duration guardrails, Second-Monitor Live Board layout, Draft Focus Mode + Matchup Notes in `ChampSelectView`, and automatic `PRACTICETOOL` clear/CS@10 benchmark trials.
- **Global Command Palette, Hotkey Recorder & Opt-In Audio Callouts (`CommandPalette.tsx`, `OverlaySettingsSection`, `audioCalloutService.ts`)**: Added `Ctrl+K` / `?` Command Palette, interactive `HotkeyRecorder` for `overlayHotkey` & `bookmarkHotkey` (`save_live_bookmark` + HUD bookmark toast), `90–200%` HUD scale slider alongside presets, and opt-in Web Audio chime / Speech Synthesis objective callouts.
- **Pre-Queue Ritual & 5-Game Habit Trend (`ClimbLadderView`)**: Added a daily persistent 3-step Pre-Queue Ritual checklist (`focusReviewed`, Stop-Loss commitment, Borderless/hotkey readiness) and a 5-game rolling habit trend summary (`Win Rate`, `Avg CS/min` vs prior 5, `Avg Deaths`), plus real `inspectReplayConfig()` Borderless/Windowed & Replay API status detection in onboarding.
- **Structured AI Post-Game Debriefs & Feedback (`PostGameReviewView`, `ai_coach.rs`, `storage.rs`)**: Added structured JSON post-game AI debrief parsing into clickable Moment Jump cards (`timestampSec`, `title`, `kpi`, `fix`) with plain-text fallback, plus Helpful/Inaccurate debrief feedback persisted in SQLite (`ai_feedback` table).
- **VOD Player Upgrades (`RecordingPlayerCard`, `storage.rs`)**: Added a **3 Moments to Watch** quick-jump strip, **Theater Mode** toggle, inline clip metadata editing (`label`, `tags`, `notes`, `pinned` via `update_recording_clip`), Cancel buttons on recording/clip delete confirmation, and M3 error containers.
- **Modular HUD Expressiveness & Usability (`HudOverlayCanvas`, `HudWidgetFrame`, `hudModel.ts`)**: Wrapped all 6 HUD widgets in corner-anchored `ResizeObserver`-measured `HudWidgetFrame` shells with 8px drag-grid snapping, live LoL Safe-Zone collision detection, radial SVG `urgencyPct` ring, condensed numerals, Okabe-Ito colorblind-safe CS/tempo badges, layout presets (`Minimap Cluster`, `Left Stack`, `Minimal`), Arrow/Shift+Arrow nudging, and calm telemetry cues.
- **Themes, Per-Provider Keyring & Persistent Caches**: Added `dark` / `high-contrast` / `light` theme switching (`dataset.theme`), WCAG 2.2 AA build-time contrast gate (`scripts/check-contrast.mjs`), per-provider AI API keyring storage, Riot proxy bearer token credential storage (`save_riot_proxy_token`), and SQLite-backed Data Dragon & patch-pack caches.

### Changed
- **Rust Backend Architecture, Dual SQLite Pools & Poller State Machine (`src-tauri/src/poller_state.rs`, `storage.rs`, `lib.rs`)**: Added pure `PollerStateMachine`, dedicated concurrent SQLite writer + read-only connection pool (`db_read`), SQLite v9 schema, bounded `ai_coach.rs` / DDragon stream caps, proportional Riot rate-limit backoff, `$APPLOCALDATA/recordings` quota pruning, and shared `livePipeline.ts` unifying Main Window & HUD Overlay coaching derivations.
- **M3 Expressive Rift Teal Refresh & Token Architecture (`tokens.css`, `m3-expressive.css`, `globals.css`)**: Consolidated design tokens into shared `tokens.css` (dark, high-contrast, light, Okabe-Ito HUD states), added responsive nav auto-collapse & non-blocking Settings phase-transition deferral, unified typography on `roboto-flex` / `inter`, and upgraded charts (`GoldXpDiffChart`, `ClimbTrendCharts`, `RiftMap`) with Accessible Data Tables and `All / Early <14m / Late 14m+` heatmap filtering.
- **Riot Policy & Live Clarity Framing**: Extended Champ Select anonymization to both Ranked Solo/Duo and Ranked Flex (`queue_id 420 | 440` in `lcu.rs`), kept enemy slots universally masked (`Enemy 1..5`), and reframed HUD/live cues into calm observational telemetry.

### Security
- **Supply Chain, Release, Backend & Cloudflare Proxy Hardening**: Pinned `rust-toolchain.toml`, enforced `--ignore-scripts` and strict CI `tsc` checks, isolated Windows release secret injection in `release.yml`, hardened Cloudflare Worker proxy (`proxy/src/index.ts`, `proxy/wrangler.toml`) with `GlobalRiotQuotaLimiter` Durable Object, revocable `bj1.*` install tokens (`PROXY_TOKEN_SECRET` / `REVOKED_TOKENS`), HMAC v2 nonce replay protection, and fail-closed `CF-Connecting-IP`; removed `global-shortcut:default` wildcard, redacted `LockfileCredentials`/`RiotAuth::Proxy` `Debug` output, restricted Ollama loopback ports (`11434..=11440`), and validated HTTPS non-private proxy origins in `riot_api.rs`.

## [2.4.1] - 2026-11-29

### Fixed
- **AI Coach Debrief & Win-Con Fact Validator False Positives (`ai_coach.rs`, `aiFactValidator.ts`)**: Fixed the `"invented or ungrounded figures: 4"` rejection by stripping markdown headings (`### 4.`), blockquotes (`> 4.`), unordered-bullet prefixes (`- **4.**`, `+ 4)`), and 1–10 numbered list markers cleanly without disturbing metrics (`9.2 CS/min`, `-320g`, `14:`, `42.`), while exempting non-metric League vocabulary (`level 1–18`, `tier 1–3`, `Season 2000–2099`, `1v1`–`5v5`, ordinals `1st`–`10th`, and unambiguous prose list counts such as `"3–4 bullet points"`).
- **Rust / TypeScript Validator Parity & Empty Provider Guards**: Synced `pre\d{1,2}` minute extraction (`deathsPre14`), exact `Math.round` / Euclidean division parity, wrong-role phrase matching (`jungle clear`, `level 2 wave crash`, curly-apostrophe `Doran’s Blade reset`), deduplicated error tokens against a shared cross-language test corpus (`aiFactValidatorCases.json`), and rejected empty/whitespace AI provider responses instead of passing placeholder text.
- **Role/Mode-Aware Prompts & Automatic Self-Correction Retry**: Replaced the hardcoded jungle post-game prompt with 4 role- and mode-specific system prompts (Jungle vs ADC, Post-Game Debrief vs Win-Con Brief, with explicit `role: 'jungle'` added to Jungle contexts) and added a single grounded self-correction retry validated strictly against the original telemetry JSON.

## [2.4.0] - 2026-11-29

### Added
- **Live Coach Adaptive Build & Live-Activity Macro Engine (`liveMatchState.ts`)**: Real-time item-based enemy armor/MR/crit/fed-carry threat analysis, ally Grievous Wounds & Black Cleaver awareness, owned-component gold subtraction (`computeGoldToComplete`), dead-jungler / low-HP / outnumbered live macro cue prioritization, and HUD + Live Coach threat/game-state indicators (100% Riot Developer Policy compliant).
- **Patch 16.23.1 Shop-Enforced Item Exclusivity (`itemExclusivity.ts` & `exclusiveItemGroups.json`)**: Enforces all League of Legends mutually exclusive item groups (`Fatality`, `Blight`, `Lifeline`, `Immolate`, `Hydra`, `Manaflow`, `Quicksilver`, `Annul`, `Boots`, `Jungle Pets`, `Support Quest`) with component-upgrade exemptions across Jungle, ADC, full-build swaps, patch-pack override merges, and the override generator.
- **Role-Scoped Signed Patch Pack Overrides & Offline Generator (`scripts/generate-patch-overrides.mjs`)**: Extended signed patch packs to support role-scoped runes, summoner spells, and skill max orders, plus offline Riot API override aggregation for maintainer releases.

### Changed
- **Single App-Managed LCU Rune Page & Faster 500ms Champ Select Draft Sync**: Overwrites a single managed `"BetterJungler Auto"` rune page in the League Client instead of creating duplicates on every apply, polls Champ Select every 500ms, and dynamically updates Jungle & ADC draft recommendations as ally/enemy picks evolve.
- **High-Elo Meta Snapshot Clarity & Left Nav Toggle Placement**: Clarified High-Elo Meta Snapshot scope vs signed patch packs in UI copy, and placed the left navigation rail collapse/expand toggle directly to the right of the app name.

### Fixed
- **In-Game HUD "Lock & Save" Persistence**: Added required Tauri v2 window ACL permissions (`core:window:allow-set-position`, `allow-outer-position`, `allow-inner-size`, `allow-set-ignore-cursor-events`) to `src-tauri/capabilities/default.json` and `hud.json` plus permanent regression test `tauriCapabilities.test.ts` so repositioned HUD widgets persist cleanly across lock/reload.
- **ADC Season 2026 Bot Quest Slot-8 Boots Detection**: Added stateful `LiveBootTracker` (`src-tauri/src/live_client.rs`) plus move-speed fallback and Tier-1 boot upgrade handling so bought ADC boots moved into Riot's hidden Slot 8 are reliably recognized without re-recommending boots.
- **Mutually Exclusive Build Fixes**: Resolved incompatible static core builds (Kayn Black Cleaver + Serylda's, Graves LDR + Black Cleaver) and prevented Terminus + LDR/Mortal Reminder, Sterak's + Maw, Sunfire + Hollow Radiance, and Muramana + Manamune conflicts.

## [2.3.0] - 2026-11-29

### Added
- **3-Layer Patch Knowledge Auto-Update Pipeline**: Live Data Dragon rune (`runesReforged.json`), item gold-cost, and Summoner's Rift availability (`availableOnRift`) hydration; remote Ed25519-signed patch pack fetching (`check_and_update_patch_pack` / `knowledge/latest.json`) with key rotation, strict HTTPS + `/malikjannico/betterjungler/` allowlist, bounded streaming downloads, `minAppVersion` checks, anti-rollback protection, and `championOverrides` merging across Champ Select, Live Coach, and ADC Live engines; plus 6-hour GitHub Actions patch watcher (`patch-watch.yml`), `check-ddragon-patch.mjs`, and manual pack-signing workflow (`publish-pack.yml`).
- **Full Out-of-Lobby Champ Select Planner**: Browse the full Jungle/ADC roster outside of draft with complete Core Build & Boots, Situational Pivots, Matchups, Synergies, Skill Max, Runes, and Summoner Spells previews.
- **ADC High-Elo Meta Sampling (`high_elo_sampler.rs`)**: Generalized high-elo sampling to aggregate both `JUNGLE` and `BOTTOM` roles.

### Changed
- **Climb & Goals Clarity**: Redesigned `Division Pace` card (mirroring `Match Focus`), normalized rank labels (`Emerald Benchmark`), replaced ASCII `<=` goal titles with clean wrapping templates, explained `Recent Trend` / `Typical p25–p75` (EWM & IQR glossary), improved compact LP Climb Progression layout, and placed Multi-Game Death Heatmap zone death counts cleanly below the map.
- **Role-Aware Post-Game Replay & Alignment**: Removed non-jungler movement lines and ghost toggles from Bot Lane / Match Timeline Replays, tightened Jungle recall/teleport jump breaks with subtle dotted recall links and minute waypoints, and aligned `Last Game Takeaway` and `Focus Verdict` cards to equal height.

### Fixed
- **Subpage Sticky Header & Left Nav Rail Alignment**: Eliminated the sticky gap above Post-Game Review and Settings subpage bars (opacity-only view transition without parent `transform`), pinned the left nav collapse/expand toggle to a constant horizontal position, and aligned the League Client / Live Match status divider continuously with the bottom Riot legal disclaimer border.

## [2.2.0] - 2026-11-28

### Added
- **Modular 6-Widget Draggable In-Game HUD (`HudOverlayCanvas`)**: Split the single Compact HUD plate into 6 independent, toggleable, and freely movable transparent widgets — **Objective Timers**, **Next Item & Gold**, **CS/min vs Target**, **Skill Order (What to Skill Next)**, **Level-2 Plan / Macro Phase / Power Spikes**, and **Tactical Macro Cues** — each toggleable in **Settings → Overlay & HUD** and repositionable by unlocking and left-click-dragging directly on your monitor while maintaining 100% click-through behavior when locked (`hud_widgets` persisted in SQLite).
- **Riot-Safe In-App Champion Picker & Pre-Queue Planner**: Pick or search any Jungle or ADC champion directly inside **Champ Select** (both in live draft and out of lobby) to preview matchups, synergies, and one-click apply runes/spells to the League Client — without any automated LCU picks, hovers, or queue actions.
- **LP Climb Progression Division Lines & Target Distance**: Plot horizontal rank division boundaries (`Iron IV`–`Master`) and highlight your target division directly inside the LP Climb Progression chart alongside remaining LP distance and estimated net wins.
- **Crash-Resistant `AppErrorBoundary`**: Added top-level React Error Boundaries and dark `#111318` fallback roots for both main and HUD windows so transient errors recover cleanly instead of flashing white screens.

### Changed
- **Unified Draft Card & De-Cluttered Coaching Views**: Combined Ally and Enemy draft rosters into a single 2-column card with clean damage-split percentages, moved **Climb & Goals** first in navigation above **Champ Select**, collapsed secondary breakdowns/forms across views, and removed the Simulator mode and `"Match Focus"` header chip.
- **Post-Game Timeline Paths & ADC Benchmark Summary**: Smoothed Post-Game Replay paths with Bezier curves that break on fountain recalls/teleports (fixing cross-map straight lines), added role-aware replay titles (`Bot Lane Path & Timeline Replay` / `Enemy ADC Ghost`), extended the Win/Loss stripe full height on match cards, and redesigned the ADC Performance Benchmarks summary.
- **Calibrated Bot Lane & Season 2026 Vision Map**: Fixed Macro Phase selector layout on narrow widths, removed the duplicate squeezed Bot Vision panel, calibrated `map11.png` Bot Lane & Jungle brush ward coordinates/timings, and synced numbered Stealth/Control markers with the clickable ward list.

### Fixed
- **Season 2026 Boots Recognition (`Bot Quest` 7th Slot & Tier-3 Upgrades)**: Stopped inspecting only `slot < 6` (`itemDetection.ts`), recognizing bought boots across all non-trinket slots (`slot !== 6`), defensive boots (`Plated Steelcaps`, `Mercury's Treads`), and Season 2026 Feats of Strength Tier-3 upgrades (`3170`–`3176`).
- **UI & Shell Polish**: Removed navigation rail spring overshoot (`240ms cubic-bezier(0.2, 0, 0, 1)`), aligned collapsed Client/Match indicator dots horizontally, made sticky subpage top bars flush with isolated map pins (`isolate z-0`), fixed Settings divider spacing around callout cards, removed stale `"No Atakhan"` badges, and displayed the full Riot Games legal disclaimer at all times.

## [2.1.0] - 2026-11-27

### Added
- **ADC (`BOTTOM`) Secondary Role Parity**:
  - **Champ Select**: 22-ADC Patch `16.23.1` knowledge pack (`adcKnowledgePack.ts`), `Jungle | ADC` switcher (`Auto-detected` via LCU/spells or manual), Support Synergy evaluation, `Likely` 2v2 bot-lane matchup insights, and 1-click LCU rune/spell apply (`Heal`/`Barrier`/`Cleanse` + `Flash`).
  - **Win Plan & Map**: 2v2 matchup verdict, Support Synergy playbook, Season 2026 `0:30` Level-2 wave plan (`Push for Lv2 All-In` vs `Concede & Trim`), `2:15–2:55` enemy jungler gank threat window, `14:00` plate deadline, `5:00` first Dragon priority, Bot-to-Mid swap trigger, and Bot lane ward targets on Summoner's Rift.
  - **Live Coach & Role-Aware Compact HUD**: Adaptive ADC builds (reactive Grievous Wounds/armor pen/QSS/Lifeline pivots without Jungle/bruiser items like Chempunk), B.F. Sword `1300g` recall spikes, CS/min pacing, plate/Mid-swap cues, and Farsight Alteration reminders.
  - **Climb & Goals + SQLite v6 Isolation (`PRAGMA user_version = 6`)**: Provisional ADC benchmarks (`IRON`–`MASTER`) embedded in signed patch packs (`roleBenchmarks.bottom`), 5 ADC mistake detectors (`adc_cs_deficit_10`, `adc_lane_death_pre_14`, `adc_low_damage_share`, `adc_pre_obj_death`, `adc_isolated_death`), EWM baselines strictly isolated per role (`JUNGLE` vs `BOTTOM`), and `Roles & Preferences` Settings section.
  - **Post-Game Review (ADC & Debrief)**: Evaluates `CS@10`, `CS/min`, Lane Gold Diff @15 (vs `laneOpponentGold` with enemy jungler fallback badge), Damage Share %, Pre-14 Deaths, Turret Plates, KP%, and grounded ADC AI Coach debriefs.

### Changed
- **Material Design 3 Expressive Desktop UI Redesign**: Unified left navigation rail (`M3NavRail`), `48px` top app bar (`M3TopAppBar`) with aligned `32px` Summoner Profile Pill (`SummonerProfilePill` + profile icon), Expressive cards/chips/segmented controls, and preserved isolated dark glass Compact HUD (`hud.html`).
- **Stacked Master-Detail Post-Game & Settings Navigation**: Replaced match tabs in Post-Game Review with stacked clickable Match Summary Cards (`All | Jungle | ADC` filters) opening dedicated detail subpages (`← All Matches` + `Esc` + Newer/Older), and replaced Settings tabs with stacked grouped Category Cards opening dedicated subpages (`← Back to Settings` + `Esc` + deep-linking).

### Fixed
- **Season 2026 Patch `16.23.1` Timers & Atakhan Removal**: Removed Atakhan (`#[serde(default)]` kept for legacy packs), aligned buff spawn (`0:55`), Scuttle (`2:55`), Voidgrubs (`8:00–14:45`), Rift Herald (`15:00–19:45`), Baron (`20:00`), Smite (`600`/`1000`/`1400` at `20`/`35` stacks), and post-game/learning spawn windows (`[175, 300, 480, 900, 1200]`).
- **Off-Role Live Suppression (`TOP` / `MIDDLE` / `UTILITY`)**: Suppresses role-specific items, Smite, and lane/jungle cues during Top/Mid/Support games (`OFF-ROLE · GLOBALS`), keeping global objective timers and ungraded post-game scoreboard/VOD views.
- **Draggable Compact HUD & League HUD Guidance**: Added HUD Unlock/Lock drag positioning (`set_hud_locked`, persisted coordinates, `Reset HUD Position`, tray toggle) and a Recommended In-Game League HUD Settings guide.
- **Windows Taskbar Application Icon**: Regenerated multi-size `icon.ico` and applied it via `build.rs` and `main_win.set_icon(...)`.

## [2.0.0] - 2026-11-27

### Added
- **Signed Ed25519 Patch Packs & Zero-Rebuild Hot-Swap (`knowledge/<patch>.json`, `meta-<patch>.json`)**: Verifies embedded and hot-swapped objective timings, Smite thresholds, and champion meta overrides via strict `Ed25519` (`verify_strict` in `patch_pack.rs`) with automatic fallback to verified embedded defaults when an external pack is tampered or malformed.
- **Capped Personalized Live Objective Guardrails**: Appends at most 2 real-time macro guardrails strictly from public Live Client scoreboard telemetry + Confirmed personal EWM weaknesses, protected by compile-time `never` type guards banning enemy cooldowns or fog-of-war fields.
- **Numeric-Fact-Validated AI Narrator (`ai_coach.rs` & `aiFactValidator.ts`)**: Cross-checks generated post-game debriefs and Win-Con briefs against unit-scoped telemetry JSON metrics and timestamps (`gold`, `%`, `m`/`min`, `s`, `MM:SS`/`HH:MM:SS`), rejecting invented figures on the backend and marking checked summaries in the UI.
- **AI Coach `HTTP 429`/`402` Diagnostics, Curated Model Presets & Response Cache**: Parses Google Gemini, OpenAI, and Ollama error bodies (`limit: 0` free-tier exclusion vs `402` prepayment balance gate vs transient RPM limits) with bounded transient retries, curated model presets with Free/Paid tier badges (`gemini-3.8-flash`, `gemini-3.5-flash-lite`, `gemini-4-hydrogen`, `gemini-4-neon`, `gpt-6-luna`), an in-app `"Test Connection"` probe, and persistent `(matchId/planKey, provider, model)` response caching to avoid burning duplicate API quota.

## [1.4.0] - 2026-11-27

### Added
- **Deterministic Jungle Mistake Detectors & SQLite v5 Persistence (`PRAGMA user_version = 5`)**: Evaluates 5 deterministic jungle-only mistake detectors (`pre_obj_death`, `early_death_before_10`, `midgame_farm_drop`, `blind_river_vision`, `early_gold_deficit_15`) in both Rust SQLite fact tables (`mistake_hits`, `baselines`, `get_personal_learning_snapshot`) and TypeScript (`personalLearningEngine.ts`).
- **Exponentially Weighted Personal Baselines & KPI Quartile Bands**: Computes half-life-8 EWMA KPI baselines shrunk smoothly toward target division priors (`CS/min`, `GD @15`, `Obj Share`, `Pre-Obj Deaths`, `Vision/min`, `KP%`) along with P25–P75 range bands inside Climb & Goals and Post-Game comparisons.
- **Statistical Surfacing Gate & Auto-Proposed Match Focus**: Enforces Binomial Wilson 95% lower-bound + minimum-hit gating (`Confirmed Leak` vs `Emerging Pattern` vs `Monitoring`, verified at `<5%` false positives and `>=80%` planted-leak recall across 1,000 Monte Carlo seeds) and proposes one-click Match Focus goals.
- **Multi-Session Stamina & Requeue Tilt Analytics**: Clusters matches into discrete sessions separated by 2h inactivity gaps to measure Games 1–2 vs Game 3+ stamina and immediate post-loss requeue win rates.

## [1.3.0] - 2026-11-27

### Added
- **Settings Subpages & Clean Architecture**: Split Settings into focused subpages (`Account & API`, `Overlay & HUD`, `Recording & Replays`, `AI Coach`, `Updates & About`) while preserving unsaved draft edits across tab switches and direct deep-linking from Update & Recording CTAs.
- **Post-Game Review Per-Game Subpages**: Organized each selected match into dedicated `Overview`, `Map & Timeline`, `Video & Replay`, and `AI Debrief` sub-tabs, keeping synchronized seconds cursors across tabs and jumping directly to `Map & Timeline` from any `Jump @ mm:ss` marker.
- **Collapsible Navigation Rail & Solid-Background Jungle Crest Icon**: Added a collapsible left navigation rail (`204px` expanded / `68px` collapsed, toggled via button or `Ctrl+B` and persisted locally) alongside a bold solid-background Jungle Crest app icon, Windows ICO, web favicon, and `<BrandMark />`.

### Changed
- **Champion Display Name Normalization**: Added `formatChampionName()` backed by hydrated Data Dragon catalogs and internal Riot ID overrides so internal keys like `MonkeyKing`, `Khazix`, `FiddleSticks`, and `Belveth` render consistently as `Wukong`, `Kha'Zix`, `Fiddlesticks`, and `Bel'Veth` across Champ Select, Win Plan, Climb, and Post-Game Review.
- **Jungle-Only Role Evaluation (`PRAGMA user_version = 4`)**: Persists normalized participant roles (`JUNGLE`, `TOP`, `MIDDLE`, `BOTTOM`, `UTILITY`) in Match-V5 normalization and SQLite `matches_fact.role`. Off-role matches show clear off-role badges and basic scoreboard stats without lane-CS/jungle grading and are excluded from Climb benchmarks, rolling goals, and SQLite jungle baselines/mistake hits.
- **Broadcast-Inspired Compact HUD Refactor**: Redesigned the transparent floating HUD into sharp rectangular broadcast plates (`#0A0C12`, `3px` corners) with dual objective countdown tiles (`SCT`/`DRG`/`GRB`/`BRN`/`HLD`), geometric objective crest badges, bottom urgency bars, and left-accented tactical callout strips.

## [1.2.0] - 2026-11-27

### Added
- **Opt-In GPU Gameplay Recording (Windows Graphics Capture + Media Foundation H.264)**: Disabled by default (`enabled: false`), checks hardware H.264 MFT availability (`NVENC` / `AMD AMF` / `Intel QuickSync`) before encoding via OS Media Foundation H.264, captures strictly the `League of Legends (TM) Client` HWND (ignoring replays and spectator sessions), excludes Alt-Tab windows and overlays, locks lazily to native even frame dimensions, persists monotonic clock sync offsets (`PRAGMA user_version = 3`), and enforces disk quota pruning with pinned exemptions plus startup crash recovery.
- **Synchronized Post-Game Video Player & `-12s/+6s` Clip Bookmarks**: Plays match MP4 recordings over a scoped Tauri asset protocol (`$APPDATA/recordings/**`), bi-directionally synchronized with the seconds-granular timeline cursor, RiftMap, Gold/XP diff chart, clickable Mistake/Highlight `"Jump @ mm:ss"` buttons, and persistent `-12s/+6s` clip bookmarks.
- **Riot Replay `.rofl` Discovery & Local Replay API Deep-Links**: Discovers `<REGION>-<GAMEID>.rofl` files automatically, adds an explicit opt-in Settings toggle to enable `EnableReplayApi=1` in `Config\game.cfg` with a preserved `.cfg.bak` backup, and adds one-click `"Open / Seek LoL Replay @ mm:ss"` fallback controls against `127.0.0.1:2999/replay/playback`.

## [1.1.1] - 2026-11-27

### Fixed
- **Personal Riot API Key Sanitization & Honest `401`/`403` Diagnostics**: Strips invisible whitespace/BOM/zero-width characters on key save and load, distinguishes `401` vs `403` without misleadingly labeling non-expiring Personal API keys as 24-hour keys, surfaces Riot's sanitized status message, falls back to `Account-V1` verification when a `Riot ID` is configured, and shows verification results cleanly in Settings.
- **Match-V5 PUUID Resolution (`HTTP 400 Bad Request` Fix)**: Automatically resolves the API-key-encrypted PUUID from `Account-V1` whenever `Sync Recent Games` receives an unencrypted 36-character LCU UUID or an `HTTP 400` encrypted-PUUID mismatch, and prints Riot's detailed HTTP error status message on non-2xx responses.

## [1.1.0] - 2026-11-27

### Added
- **Truthful Session Gating & Climb Home Page**: Centralized view readiness in `deriveSessionContext()`, promoted **Climb & Goals** to the default Home tab, and replaced idle/unconfigured synthetic fallbacks across Champ Select, Win Plan & Map, Live Coach, Post-Game Review, and Climb & Goals with calm `<EmptyState>` views and an explicit Simulator preview opt-in.
- **Modular Transparent Compact HUD (`424×184`)**: Redesigned Compact HUD into independent frosted micro-cards (Status Pill, Pre-1:30 Route Card, 2-Column Objective Countdown + Next Buy cards, and conditional Tactical Cue card) over a transparent click-through canvas with a `70%` opacity legibility floor (`80%` default).
- **Single-Row Clear Sequence & Dynamic Pathing**: Refined `jungleRoutingEngine` (`pickFirstClear`) to select strictly one optimal Clear 1 (`full_clear` or `three_camp_gank`), adapt Clear 2 accordingly, and render a single-line 4-column segmented bar (`Clear 1`–`Clear 4`) with an animated active thumb.
- **SQLite `PRAGMA user_version` Fact Tables & Transactional Focus Goal**: Added schema version migrations (`v2`), idempotent backfill into `matches_fact`, `match_metrics`, `match_events`, `mistake_hits`, and `baselines`, atomic `set_focus_goal` command, `wins + losses` LP settlement deduplication, League install auto-detection, and seconds-granular Post-Game timeline scrubbing.
- **WGC Recording & Riot Replay API Spike**: Documented Windows Graphics Capture + Media Foundation hardware H.264 architecture and `.rofl` / Replay API (`127.0.0.1:2999/replay/*`) deep-linking in `docs/RECORDER_AND_REPLAY_SPIKE.md`.

### Changed
- **UI Sophistication & Craft Overhaul**: Adopted a 4-step typography scale, concentric window/card/control radii (`12px`/`10px`/`7px`), flat hairline card plates, a `40px` header strip with persistent simulation banner, and a single priority notification slot.
- **Statistical & Timeline Honesty**: Applied Beta-Binomial shrinkage to Champ Select win-rate weighting (`scoreChampion()`), enforced `n >= 10` rolling sample depth before locking Climb Goal completions, eliminated extrapolated `CS @4` guesses, and hardened `.github/workflows/release.yml` signing secret scoping.

## [1.0.0] - 2026-11-27

### Added
- **Install-on-Quit Auto-Updater & Safe Quit Persistence**: Added `Manual` vs `Download & Install on Quit` update mode with `stage_update`, verified background staging, safe tray-quit installation (only when not in Champ Select, Loading, or In-Game), and shared main window geometry persistence on both window close and tray quit.
- **Optional Windows Authenticode Signing & Winget Distribution**: Extended `.github/workflows/release.yml` with optional CI PFX code signing (`WINDOWS_CERTIFICATE` / `WINDOWS_CERTIFICATE_PASSWORD`) and guaranteed temporary-file cleanup, plus Winget 1.6 manifests (`packaging/winget/`) and `scripts/update-winget-manifest.mjs`.
- **Zero-Trust Cloudflare Worker Riot API Proxy & HTTPS Proxy Mode**: Added a deployable `proxy/` Worker relay enforcing `X-App-Client: betterjungler`, `GET`-only routing, strict Riot host & path-prefix allowlists, traversal blocking, bounded per-IP rate limiting, and optional `Riot API Proxy URL (HTTPS)` client support in Settings.

## [0.4.0] - 2026-11-27

### Added
- **Automated Post-Game Sync & LP Tracking**: Automatically fetches your latest Match-V5 game and updates LP direction using actual win/loss data when transitioning into End of Game, with a **"Last Game Takeaway"** summary banner.
- **1-Per-Game Match Focus Goal**: Pin one active KPI as your **Match Focus**, surfacing it during Champ Select and Win Plan and grading `PASS` / `MISS` automatically in Post-Game Review.
- **1-Second Match Clock Interpolation**: Smoothly advances the Live Coach and HUD clock every second between 1.8s Live Client polls and pauses automatically on game stalls.
- **Personal Win-Rate Draft Weighting & Early Tempo KPIs**: Factors your rolling personal jungle win rate (`>= 3` games) into Champ Select scores, auto-follows your hovered/locked pick with off-role notices, adds `CS @5` and `CS @10` benchmarks, and shows a calm 3-loss Session Stop-Loss indicator.

## [0.3.0] - 2026-11-27

### Added
- **Dedicated Two-Window HUD & Windows 11 Mica**: Split the click-through tactical HUD into an independent lightweight `hud.html` window while upgrading the main desktop companion to Windows 11 Mica (`alwaysOnTop: false`), with separate Vite chunks under `500 kB`.
- **HUD Scale, Minimap Side & Monitor Selection**: Added `100% / 125% / 150%` HUD scale presets, Left/Right LoL minimap side docking, Primary/Active monitor placement, persisted window geometry, and immediate opacity/ergonomics saving.
- **First-Run Setup Checklist**: Added a dismissible idle onboarding checklist verifying Riot API key health, Borderless/Windowed video mode guidance, and HUD hotkey testing.

### Changed
- **HUD Legibility Overhaul**: Raised compact HUD minimum typography to `12px`, promoted the Next Objective countdown to the primary visual anchor, and expanded macro cues to clean 2-line wrapping.
- **Main Chrome & Atomic Hotkey Rebind**: Made the full main top strip draggable and made global shortcut rebinding atomic so the previous hotkey stays active if a new binding fails.

## [0.2.0] - 2026-11-27

### Added
- **Tauri v2 Auto-Updater with In-Game Safety Gate**: Silent background update checks on idle, per-version sidebar update pill, Settings About & Updates panel, cryptographic Ed25519 verification, and strict protection preventing installation during Champ Select or active matches.
- **Single-Source Changelog & What's New**: Bundled `CHANGELOG.md` viewer in Settings and post-upgrade dismissible "What's New" banner when idle.
- **Riot API Key Health Probe**: Automatic `/lol/status/v4/platform-data` verification distinguishing valid, expired (401/403), rate-limited (429), and offline states.
- **LCU Gameflow Phase & Live Debounce**: 3-miss Live Client tolerance plus direct `/lol-gameflow/v1/gameflow-phase` tracking so transient hiccups never interrupt in-game coaching.
- **Desktop Hygiene**: Single-instance lock (`tauri-plugin-single-instance`), file-backed logs in AppData (`Open Logs Folder`), minimize-to-tray on close, and CI version/changelog synchronization guards.

### Fixed
- Eliminated the silent `participants.first()` fallback when a target PUUID is missing in Match-V5 normalization, plus `0`-ID enemy jungler fallback inflating gold/XP diffs.
- Auto-reset Scenario Simulator back to `idle` whenever live League client phases become active.
- Fixed export error feedback styling, `NaN` event marker filtering, minute-0 chart/map synchronization, keyboard `Auto-met` goal accessibility, and contradictory demo LP fixture data.

## [0.1.0] - 2026-11-26

### Added
- Initial **BetterJungler** foundation: Champ Select Draft Coach, Win Condition & Enemy Jungle Playbook on official Summoner's Rift map (`map11.png`), Adaptive Live Coach & Beside-Minimap Compact HUD, Post-Game Timeline Replay with Enemy Jungler Ghost & JSON Export, and 15-game Climb & Goals tracker.
