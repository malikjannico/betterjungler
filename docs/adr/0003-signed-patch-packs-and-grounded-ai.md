# ADR 0003: Ed25519 Signed Patch Packs, Role-Isolated Learning & Grounded AI Coach

## Status
Accepted (Implemented in `v1.4.0`–`v2.1.0`)

## Context
League of Legends patch numbers, camp/objective spawn timers, and role benchmarks shift across seasons (e.g., Season 2026 removing Atakhan and moving Scuttle to `2:55`, Voidgrubs to `8:00`, Herald to `15:00`, Baron to `20:00`). Additionally, adding optional LLM narrative debriefs introduces hallucination, rate-limit (`HTTP 429`), and billing-tier risks if left unguarded.

## Decision
1. **Signed Hot-Swappable Patch Packs (`src-tauri/src/patch_pack.rs`, `knowledge/latest.json`)**: Distribute objective timings, Smite thresholds, Jungle/ADC tier overrides, forward-compatible `championOverrides`/`removedItemIds`/`itemRemap`, and `roleBenchmarks.bottom` in canonical length-prefixed JSON envelopes verified against trusted Ed25519 public keys (supporting key rotation, `minAppVersion`, and anti-rollback). Remote packs are fetched automatically over HTTPS from GitHub with verified embedded fallbacks, paired with startup Data Dragon `champion.json`/`item.json`/`runesReforged.json` hydration + live removed-item filtering (`patchKnowledgeEngine.ts`) and automated 6-hour Data Dragon drift checks (`.github/workflows/patch-watch.yml`).
2. **Deterministic Role-Isolated SQLite Learning (`src-tauri/src/storage.rs`)**: Persist normalized participant roles (`JUNGLE` vs `BOTTOM` vs off-roles) in SQLite v6, computing EWM baselines, Wilson 95% surfacing gates, and mistake hits strictly per role so Jungle and ADC metrics never pollute each other.
3. **Grounded BYOK AI Coach (`src-tauri/src/ai_coach.rs`, `src/domain/aiFactValidator.ts`)**: Cross-check all generated narratives against unit-scoped telemetry numbers and role tokens, pair curated presets with `429`/`402` diagnostics and response caching (`aiResponseCache.ts`), and retain full offline deterministic fallbacks (`aiCoachFallback.ts`).

## Consequences
- **Pros**: Zero-rebuild patch timer updates, trustworthy statistical leak detection per role, and verifiable AI debriefs that never fabricate stats or cross-role terms.
- **Cons / Mitigations**: Patch pack updates require signing with an external Ed25519 key outside the repo (`scripts/sign-patch-pack.mjs`), and AI coach providers reject ungrounded responses cleanly with deterministic fallback options.
