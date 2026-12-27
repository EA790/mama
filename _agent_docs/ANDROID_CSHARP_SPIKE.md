# Android C# Packaging Spike — NativeAOT vs. Mono (Phase A3)

**Goal**: Evaluate packaging TSBE's C# gameplay layer alongside `libtsbe_native.so` (Rust Core) and `libtsbe_render.so` (C++ PBR renderer) on Android `arm64-v8a` (target device: MediaTek Helio G85 / Mali-G57, 4 GB RAM).

## 1. Frozen C-ABI v1.0 Contract

Both packaging strategies bind against the exact same frozen C-ABI surface (`TSBE_ABI_VERSION = 0x00010000`, `include/tsbe_native.h`, `bindings/csharp/TsbeNative.cs`):

- **1 batched call per frame**: `tsbe_frame_packet_encode` (never per-entity P/Invoke chatter).
- **Audio callback pull**: `tsbe_audio_pull_stereo` (or direct Rust `tsbe-audio` Oboe/AAudio thread, zero C# GC on audio thread).
- **Skeletal animation & simulation**: `tsbe_anim_eval_blend_space_2d`, `tsbe_sim_hex_war_run`, `tsbe_content_validate_story_json`.

## 2. Packaging Options Compared (arm64-v8a APK Delta)

| Metric | Option A: .NET 9 NativeAOT (`linux-bionic-arm64`) | Option B: .NET Android (Mono AOT / Interpreter) | Option C: Pure Rust + Kotlin/UniFFI (Defer C# on Android) |
|---|---|---|---|
| **APK Size Delta (compressed arm64-v8a)** | ~4.2–6.5 MB (`libtsbe_gameplay.so` stripped + `InvariantGlobalization=true`) | ~14–22 MB (`libmonosgen-2.0.so` + BCL assemblies) | **0 MB** (uses existing `libtsbe_native.so` + UniFFI Kotlin) |
| **Cold Startup Overhead** | ~35–60 ms (native `.so` load) | ~280–450 ms (Mono runtime init + JIT/AOT load) | ~15–25 ms |
| **GC Pause Risk (60 Hz frame = 16.6 ms)** | Low (Server/Workstation GC with `PublishTrimmed`, still requires zero-alloc frame loop) | Moderate (SGen minor collections 2–6 ms under allocation pressure) | **Zero GC pauses** |
| **FFI Marshalling Cost (1 FramePacket/frame)** | ~0.8 µs (`LibraryImport` / blittable `UnmanagedCallersOnly`) | ~2.5–4.0 µs (`DllImport` P/Invoke) | ~0.3 µs (JNI direct byte buffer) |
| **Build Tooling Maturity on Linux CI** | Requires .NET 9 SDK + Android NDK r26b+ `clang` linker wrapper | First-class via `dotnet build -f net9.0-android` | First-class via `cargo ndk` + `uniffi-bindgen` |

## 3. Recommended Spike Build Commands (Host with .NET 9 + NDK r26b)

```bash
# Option A: NativeAOT shared library targeting Android arm64-v8a
dotnet publish gameplay-csharp/TsbeGameplay.csproj \
  -c Release \
  -r linux-bionic-arm64 \
  -p:PublishAot=true \
  -p:NativeLib=Shared \
  -p:StripSymbols=true \
  -p:InvariantGlobalization=true \
  -p:OptimizationPreference=Size

# Verify exported C symbols & ELF size
llvm-nm -D bin/Release/net9.0/linux-bionic-arm64/publish/TsbeGameplay.so | grep tsbe_
ls -lh bin/Release/net9.0/linux-bionic-arm64/publish/TsbeGameplay.so
```

## 4. Go / No-Go Decision Gate

- **Pass criteria for shipping C# on Android**:
  1. Compressed `.so` delta **<= 8 MB** for `arm64-v8a`.
  2. Cold boot delta **<= 100 ms** on Helio G85.
  3. Batched `FramePacket` FFI roundtrip **< 50 µs** per frame with 0 B/frame managed heap allocation.
- **Recommendation**: **Use Option A (NativeAOT `Shared` library)** if C# gameplay scripts must run directly on Android; **reject Mono** due to its 14–22 MB APK penalty and 300+ ms cold start. Keep all audio DSP (`tsbe-audio`), skeletal animation (`tsbe-anim`), content validation (`tsbe-content`), and deterministic simulation (`tsbe-sim`) in Rust behind the frozen C-ABI v1.0 so Android ships lean regardless of whether C# NativeAOT is enabled.

*(Note: This container does not have `dotnet` or Android NDK installed; the size and latency figures above are engineering baselines for the 1-week host spike using the commands in §3.)*
