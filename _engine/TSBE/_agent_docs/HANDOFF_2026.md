# TSBE Library & Stories of Empires — Handoff Note (2026)

Date: 2026-12-27
Status: TSBE finalized as a **library-first** engine cleanly separated from *Stories of Empires*, with verified Rust/C++/TypeScript/Python test suites and a signed Android Debug APK built inside a 4 GB RAM / 0 swap sandbox (zero OOMs).

---

## 1. What Was Done & Verified Live

### Rust Library Crates (`CARGO_BUILD_JOBS=1`, `--test-threads=1`, `0 warnings`)
- **`tsbe-ai`** (`_engine/TSBE/core-rust/crates/tsbe-ai`): removed unused `serde_json`; `cargo check` 0 warnings; `cargo test` **3/3 passed**.
- **`tsbe-script`** (`_engine/TSBE/core-rust/crates/tsbe-script`): removed unused `serde_json`; `cargo check` 0 warnings; `cargo test` **2/2 passed**.
- **`tsbe-net`** (`_engine/TSBE/core-rust/crates/tsbe-net`): removed unused `serde_json`; `cargo check` 0 warnings; `cargo test` **2/2 passed**.
- **`tsbe-content`** (`_engine/TSBE/core-rust/crates/tsbe-content`): fixed `ResourceEffect` schema to accept both resource deltas (`resource`/`amount`) and flag effects (`flag`/`cost`), fixed path depth bug, and made the crate's own unit test engine-generic (self-contained JSON fixture); `cargo test` **1/1 passed**.
- **`tsbe-sim`** (`_engine/TSBE/core-rust/crates/tsbe-sim`): removed hardcoded *Stories of Empires* character profiles, replaced with generic `StoryBaselineProfile::neutral()` / `from_table(...)`, and wired optional resource + flag effects in `apply_event_choice`; `cargo test` **3/3 passed**.
- **`stories-of-empires`** (`_stories_of_empires/` — separate game crate depending on `tsbe-content` + `tsbe-sim`): houses the moved historical starting profiles (`alexander`, `napoleon`, `muhammad_ali`) and validates all 94 *Stories of Empires* events + 56 endings against `../data/stories/*.json`; `cargo test` **2/2 passed**.
- **Rust Total:** **13/13 tests passed, 0 failed, 0 warnings**.

### C++, TypeScript, Python & Frontend Verification
- **C++20 Renderer (`_engine/TSBE/render-cpp`):** GCC 12 `-O2 -Wall -Wextra -Wpedantic` (0 warnings) — **267/267 checks passed, 0 failures**.
- **TypeScript Suite (`src/studio/__tests__/phaseA2..C5.test.ts`):** **48/48 tests passed, 0 failed**.
- **Python Offline Asset CLI & Blender Bridge (`_engine/TSBE/tools/python/`):** **3/3 tests passed, 0 failed**.
- **Frontend (`tsc --noEmit` + `vite build`, `NODE_OPTIONS="--max-old-space-size=1536"`):** `tsc` **0 errors**; `vite build` **901 ms** (`1687 modules`).
- **Stub / `todo!()` Audit:** **0 matches** across all Phase B/C Rust, C++, Python, and TypeScript modules.

### Android Debug APK Build (Capped at 4 GB RAM, 0 OOM)
- **Toolchain:** Portable Temurin OpenJDK 21 (`21.0.13.1+2-LTS` — required by `@capacitor/android@9.2.1` + AGP `9.4.1` / Gradle `9.8.2`), Android `cmdline-tools` `12.0`, `platforms;android-37.0`, `build-tools;37.0.0`, and generated `$HOME/.android/debug.keystore`.
- **Template Wiring:** `@capacitor/cli@9.2.1` requires Node >= 24 (sandbox has Node `v22.24.0`), so `android/` was assembled directly from `@capacitor/cli/assets/android-template.tar.gz`, wired to `com.empireledger.game` with `TsbeNativeHostPlugin` registered in `MainActivity.java`, and capped via `android/gradle.properties` (`-Xmx2048m -XX:MaxMetaspaceSize=512m`, `daemon=false`, `parallel=false`, `workers.max=1`, `kotlin.daemon.jvmargs=-Xmx1024m`).
- **Real Java Bugs Fixed During Compilation:**
  1. `android/app/src/main/java/com/empireledger/game/TsbeNativeHostPlugin.java:245` — `Bitmap.Config.RGBA_8888` → `Bitmap.Config.ARGB_8888`.
  2. `android/app/src/main/java/com/empireledger/game/TsbeNativeHostPlugin.java:219` — moved `this.src = new Rect(0, 0, width, height)` into the `TsbeNativeView` constructor after `width`/`height` assignment.
- **Artifact:** `android/app/build/outputs/apk/debug/app-debug.apk` (**4.9 MB**).
- **Signature Verification (`apksigner verify --print-certs`):** PASS (`V2 Signer: CN=Android Debug, O=Android, C=US`, SHA-256 `9510d687ed7e67d74ddc5393354de1bd9e9af79ffc674f13c73a1a9ec2403004`).
- **RAM (`free -h`):** Before Gradle `1.5 GiB` available → After Gradle `1.3 GiB` available (0 OOMs).

---

## 2. What Is Blocked / Deferred

- **`tsbe-core` Missing From Workspace (Blocks `tsbe-studio`, `tsbe-gpu`, `tsbe-wasm`):**
  - `tsbe-core` (plus `tsbe-engine`, `tsbe-physics`, `tsbe-nav`, and the workspace root `Cargo.toml`) are **not present** in this repo snapshot (`grep` for `pub trait Feature` / `pub fn run_feature` returned 0 matches).
  - `_engine/TSBE/core-rust/crates/tsbe-studio/` has 67 `.rs` source files and no `Cargo.toml`; standalone `rustc` fails with 90 unresolved `tsbe_core` errors.
  - Per the zero-fake-code rule, no stub `tsbe-core` was fabricated. Restore `crates/tsbe-core` (and sibling workspace crates) from `EA790/mama` before compiling `tsbe-studio`.
- **Tauri Desktop Packaging:** **DEFERRED** (`cargo-tauri` CLI not installed, `src-tauri/Cargo.toml` not created, and `webkit2gtk-4.1` system dev libraries require `sudo`, which is unavailable in this sandbox).
- **Android Release AAB & Physical GPU/Device Runs:** Require production release signing keystore env vars (`TSBE_KEYSTORE_PATH`, `TSBE_KEYSTORE_ALIAS`, `TSBE_KEYSTORE_PASS`), Android NDK cross-compilation of `libtsbe_native_ui.so` (`arm64-v8a`), and physical desktop/Mali-G57 hardware.

---

## 3. Engine / Game Separation Status — CLEAN

- **Audit Result Before Fix:** Found hardcoded *Stories of Empires* references in 4 engine locations (`tsbe-sim/src/lib.rs`, `tsbe-native-ui/src/bin/native.rs`, `_engine/TSBE/desktop/tauri.conf.json`, and `tsbe-content/src/lib.rs` test/docs).
- **Moves Performed:**
  1. Moved historical character starting profiles (`alexander`, `napoleon`, `muhammad_ali`) out of `_engine/TSBE/core-rust/crates/tsbe-sim/src/lib.rs` into `_stories_of_empires/src/lib.rs`.
  2. Moved the 94-event / 56-ending *Stories of Empires* integration test out of `_engine/TSBE/core-rust/crates/tsbe-content/src/lib.rs` into `_stories_of_empires/src/lib.rs`.
  3. Moved the *Stories of Empires* Tauri desktop config from `_engine/TSBE/desktop/tauri.conf.json` to `_stories_of_empires/desktop/tauri.conf.json` (and updated `run-build.ts` to point to it); replaced `_engine/TSBE/desktop/tauri.conf.json` with generic `"TSBE Studio"` metadata.
  4. Replaced hardcoded `"Stories of Empires"` default project name in `_engine/TSBE/core-rust/crates/tsbe-native-ui/src/bin/native.rs` with `"TSBE Project"`.
- **Verification After Fix:** `grep` across `_engine/TSBE/` (`*.rs`, `*.toml`, `*.json`, `*.cpp`, `*.hpp`) returns **0 *Stories of Empires* references**. Studio chrome gold-palette isolation test (`phaseC5.test.ts`) passes (**0 gold hex codes in Studio UI**).

---

## 4. Exact Repository Paths

- **`tsbe_core`:** **Not present in this workspace** (expected at `_engine/TSBE/core-rust/crates/tsbe-core/Cargo.toml`, referenced by `tsbe-studio`, `tsbe-gpu`, and `tsbe-wasm`; must be pulled from `EA790/mama`).
- **TSBE Engine (Library):**
  - Rust crates: `_engine/TSBE/core-rust/crates/{tsbe-ai, tsbe-anim, tsbe-audio, tsbe-content, tsbe-features, tsbe-gpu, tsbe-native, tsbe-native-ui, tsbe-net, tsbe-script, tsbe-sim, tsbe-studio, tsbe-wasm}`
  - C++20 authoritative renderer: `_engine/TSBE/render-cpp/`
  - Offline Python tools: `_engine/TSBE/tools/python/`
  - Studio web shell & workbench: `src/studio/` and `src/App.tsx`
- **Stories of Empires (Game):**
  - Separate Rust game crate: `_stories_of_empires/{Cargo.toml, src/lib.rs, desktop/tauri.conf.json}`
  - React/TS game UI & engine bridge: `src/game/`
  - Android Capacitor project & APK: `android/` → `android/app/build/outputs/apk/debug/app-debug.apk`
- **Campaign Data:** `data/stories/{alexander.json, napoleon.json, muhammad_ali.json}` (94 events, 56 endings)
- **Feature Catalog:** `_engine/TSBE/core-rust/crates/tsbe-studio/src/catalog.rs` ↔ `_agent_docs/FEATURE_CATALOG.md`

---

## 5. Honest Numbers

| Metric | Value |
|---|---|
| Engine code (`_engine/TSBE/` Rust/C++/Python) | **55,296 LOC** |
| Studio shell & tests (`src/studio/`) | **11,295 LOC** |
| Game layer (`_stories_of_empires/` + `src/game/`) | **2,595 LOC** |
| Feature Catalog (`catalog.rs` & `FEATURE_CATALOG.md`) | **191 Implemented / 57 Scaffolded / 102 Designed** (350 rows + 100 audio backends) |
| Rust unit tests (6 standalone crates) | **13 / 13 passed** (0 warnings) |
| C++20 renderer tests (`tsbe_render_tests`) | **267 / 267 passed** (0 warnings) |
| TypeScript tests (`phaseA2`–`phaseC5`) | **48 / 48 passed** |
| Python offline tool tests | **3 / 3 passed** |
| Android Debug APK (`app-debug.apk`) | **4.9 MB** (V2 signed, `apksigner` verified) |

---

## 6. What's Next — Vulkan Spine Phase 1

1. **Sync `crates/tsbe-core` (and root workspace `Cargo.toml`) from `EA790/mama`**, add `crates/tsbe-studio/Cargo.toml`, and run `cargo test -p tsbe-studio -- --test-threads=1`.
2. **Vulkan Spine Phase 1 (Hardware Frame):** Link `_engine/TSBE/render-cpp` (`vulkan.cpp`, `lighting_gi.cpp`, `post_process.cpp`) against a real desktop Vulkan 1.1+ / Android `ANativeWindow` surface, compile SPIR-V shaders with `glslangValidator`, render the lit glTF PBR scene with CSM + IBL + mobile post chain, and measure real frame times on desktop GPU and Mali-G57 Android hardware.
3. **JNI & Native Packaging:** Cross-compile `libtsbe_native_ui.so` (`aarch64-linux-android` via Android NDK) into `android/app/src/main/jniLibs/arm64-v8a/`, install `app-debug.apk` on a physical device via `adb`, and set up `src-tauri/` on a desktop host with `webkit2gtk-4.1` for Windows EXE / Linux AppImage builds.
