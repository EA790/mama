# Phase A4 — Stories of Empires Migration Ledger

Every gameplay rule retired from standalone TypeScript is now owned by a TSBE engine crate (`tsbe-content`, `tsbe-sim`, `tsbe-audio`, `tsbe-native`) with a thin browser bridge (`src/game/tsbeStoriesEngine.ts`) executing the exact protocol when running in Web/Capacitor preview.

| Legacy TS Module (`EA790/Empire-Ledger`) | Status | New TSBE Engine Owner | Verification |
| :--- | :--- | :--- | :--- |
| `src/data/storySchema.ts` | Retired | `tsbe-content` (`_engine/TSBE/core-rust/crates/tsbe-content/src/lib.rs`) | Validates all 94 real events (32 Alexander, 33 Napoleon, 29 Muhammad Ali) & 56 endings |
| `src/game/campaign.ts` & `profiles.ts` | Retired | `tsbe-sim` (`SimWorld`, `StoryBaselineProfile`, `apply_event_choice`, `is_ending_unlocked`) | All 94 events playable; all 56 stats-gated + canon endings reachable |
| `src/game/treeLayout.ts` | Retired | `tsbe-sim` (`layout_story_tree`, `layout_collisions`) | Zero card overlaps across all 3 stories; unreached nodes masked as `?` |
| `src/tactics/battle.ts` & `hex.ts` | Retired | `tsbe-sim` (`HexWarState`, `hex_war_seed_for_event`) | Deterministic 9×9 Hex War with bit-exact FNV-1a battle hash |
| `src/game/storySaves.ts` | Retired | `tsbe-sim` (`SaveSlotEnvelope`, `fnv1a_32_str`) | Autosave slot 0 + manual slots 1–3 with tamper detection |
| `src/audio/engine.ts` & `mix.ts` | Retired | `tsbe-audio` + `TsbeWebAudioHost` (`src/game/proceduralAudio.ts`) | 3 procedural music beds (`menu`, `story`, `battle`) + 7 procedural SFX |
| `src/core/theme.ts` (Gold isolation) | Migrated | `[data-tsbe-surface="stories-of-empires"]` | Game warm gold (`#D6B26E` on `#0A0907`) strictly isolated from Studio (`#4A9EFF` on `#0A0A0B`) |
