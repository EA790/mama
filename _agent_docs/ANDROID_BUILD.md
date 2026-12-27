# Building the Android app

Two separate builds live behind "Android":

1. **The Studio APK** — the React Studio wrapped in Capacitor, signed and
   installable. This is what `artifacts/tsbe-studio.apk` is, and
   `tools/build_studio_apk.sh` is the real pipeline.
2. **The native gameplay library** — the Rust core plus the Java fallback from
   `_engine/TSBE/gameplay-java`, packaged as `libtsbe_native.so` and
   `libtsbe_jni.so` inside an app.

This workspace does not have the Android SDK installed, so nothing below was run
here. The Java package itself is built and tested (`./build.sh`, 89 checks) and
the JNI shim compiles, but the SDK and Gradle steps are the documented path, not
a claim that the APK was rebuilt this round.

## Piece list

| Piece | Version used by the script | Why |
| --- | --- | --- |
| JDK | 21 | Gradle's Android plugin requires 17+ |
| Android SDK platform | 35 | `compileSdk` / `targetSdk` 35 |
| Build tools | 35.0.0 | `zipalign`, `apksigner`, `aapt2` |
| Platform tools | latest | `adb` |
| Node + Capacitor | from the repo's `node_modules` | wraps the Studio bundle |

`tools/build_studio_apk.sh` expects them at:

```
~/.cache/freecode-deps/android/jdk21        # JAVA_HOME
~/.cache/freecode-deps/android/sdk          # ANDROID_SDK_ROOT
```

Keep them outside the project: they are several gigabytes and must not end up in
the saved tree.

## Install the JDK

Any JDK 21 distribution works. With a tarball:

```sh
export CACHE="$HOME/.cache/freecode-deps/android"
mkdir -p "$CACHE"
curl -L -o /tmp/jdk21.tar.gz \
  https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jdk/hotspot/normal/eclipse
mkdir -p "$CACHE/jdk21"
tar -xzf /tmp/jdk21.tar.gz -C "$CACHE/jdk21" --strip-components=1
"$CACHE/jdk21/bin/java" -version
```

On Debian/Ubuntu with root, `apt install openjdk-21-jdk` is equivalent; then
point the script at that JDK by exporting `JAVA_HOME` before running it (the
script sets its own, so either mirror the layout above or edit the two paths at
the top of the script).

## Install the SDK without Android Studio

The command-line tools are enough.

```sh
export CACHE="$HOME/.cache/freecode-deps/android"
export SDK="$CACHE/sdk"
mkdir -p "$SDK/cmdline-tools"

curl -L -o /tmp/cmdline-tools.zip \
  https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
unzip -q /tmp/cmdline-tools.zip -d /tmp/cmdline-tools
mv /tmp/cmdline-tools/cmdline-tools "$SDK/cmdline-tools/latest"

export JAVA_HOME="$CACHE/jdk21"
yes | "$SDK/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$SDK" --licenses
"$SDK/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$SDK" \
  "platform-tools" "platforms;android-35" "build-tools;35.0.0"
```

Check the result:

```sh
ls "$SDK/platforms/android-35"
"$SDK/build-tools/35.0.0/aapt2" version
```

If `sdkmanager` exits with an `UnsupportedClassVersionError`, it is running under
an older Java: set `JAVA_HOME` to the JDK 21 above before calling it.

## Build the Studio APK

```sh
cd /path/to/project
sh tools/build_studio_apk.sh
```

What it does, in order:

1. Builds the Studio-only bundle with `vite.studio.config.ts` and renames
   `studio.html` to `index.html`.
2. Creates a Capacitor project in `/tmp/tsbe-studio-apk` (override with
   `TSBE_APK_WORK`), symlinking `node_modules` instead of reinstalling.
3. Generates the launcher icons and patches the theme so the system bars stay
   black.
4. Runs `./gradlew assembleRelease -x lint` with a bounded heap, in the
   background, so a short-lived shell does not kill it.
5. Aligns with `zipalign`, signs with
   `_engine/TSBE/keys/tsbe-release.jks` using passwords from
   `_engine/TSBE/keys/keystore.properties`, and verifies with `apksigner`.

Output: `artifacts/tsbe-studio.apk`.

Never paste the keystore passwords into a chat, a commit, or a shell command:
the script reads them from the properties file and passes them to `apksigner`
through the environment.

Verify a build without installing it:

```sh
SB="$HOME/.cache/freecode-deps/android/sdk/build-tools/35.0.0"
"$SB/apksigner" verify -v artifacts/tsbe-studio.apk
"$SB/aapt2" dump badging artifacts/tsbe-studio.apk | head -3
```

Installing, with USB debugging enabled:

```sh
adb install -r artifacts/tsbe-studio.apk
adb shell am start -n com.tsbe.studio/.MainActivity
adb logcat -s Capacitor:V Capacitor/Console:V
```

A signature mismatch on reinstall means the installed copy came from a different
key: `adb uninstall com.tsbe.studio` first, then install.

## Phase A1 — Build `libtsbe_native_ui.so` with `cargo-ndk`

> **Phase A1 status**: **not run here** — neither `cargo`/`cargo-ndk` nor the Android NDK (`ANDROID_NDK_HOME`) is installed in this sandbox. Run the exact steps below on a workstation with Rust and Android NDK r26+ installed.

### Prerequisites

```sh
rustup target add aarch64-linux-android
cargo install cargo-ndk
export ANDROID_NDK_HOME="$HOME/.cache/freecode-deps/android/sdk/ndk/26.3.11579264"
```

### Compile & Package `libtsbe_native_ui.so`

From `_engine/TSBE/core-rust/`:

```sh
cargo ndk -t arm64-v8a build -p tsbe-native-ui --no-default-features --features jni --release
mkdir -p ../../../android/app/src/main/jniLibs/arm64-v8a
cp target/aarch64-linux-android/release/libtsbe_native_ui.so \
   ../../../android/app/src/main/jniLibs/arm64-v8a/libtsbe_native_ui.so
```

Verify the ELF architecture and exported JNI symbols before bundling:

```sh
file android/app/src/main/jniLibs/arm64-v8a/libtsbe_native_ui.so
# Expected: ELF 64-bit LSB shared object, ARM aarch64
nm -D android/app/src/main/jniLibs/arm64-v8a/libtsbe_native_ui.so | grep TsbeNativeHost
```

### Verify `TsbeNativeHostPlugin` Detection

Once `android/app/src/main/jniLibs/arm64-v8a/libtsbe_native_ui.so` is present and the APK is assembled (`./gradlew assembleDebug`), `TsbeNativeHostPlugin.ensureLibrary()` calls `System.loadLibrary("tsbe_native_ui")` and `TsbeNativeHost.available()` resolves:

```json
{
  "available": true,
  "abi": "arm64-v8a",
  "expectedLib": "jniLibs/arm64-v8a/libtsbe_native_ui.so",
  "ramMb": 48.2
}
```

If the `.so` is missing, `TsbeNativeHost.available()` resolves `{ "available": false, "reason": "..." }` without crashing and Studio cleanly stays on the WebView shell.

## Package the native gameplay libraries

The Java fallback talks to Rust through `libtsbe_jni.so`, which forwards to
`libtsbe_native.so`. Build the Rust core for the device ABI and place both in
`jniLibs`:

```sh
rustup target add aarch64-linux-android
cargo ndk -t arm64-v8a build -p tsbe-native --release
mkdir -p android/app/src/main/jniLibs/arm64-v8a
cp _engine/TSBE/core-rust/target/aarch64-linux-android/release/libtsbe_native.so \
   android/app/src/main/jniLibs/arm64-v8a/
cp _engine/TSBE/gameplay-java/build/native/libtsbe_jni.so \
   android/app/src/main/jniLibs/arm64-v8a/
```

Then run the Gradle build as usual:

```sh
cd android
./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

`./gradlew assembleDebug` on a clean checkout is the plain-Android path; it does
not build the Studio bundle, so it expects `android/app/src/main/assets/public`
to be populated by `cap sync` (or by the Studio script above).

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `SDK location not found` | no `local.properties` and no `ANDROID_HOME` | export `ANDROID_HOME="$SDK"` or write `sdk.dir` into `android/local.properties` |
| `license not accepted` | SDK packages installed without `--licenses` | rerun `yes \| sdkmanager --licenses` |
| `Unsupported class file major version` | Gradle running on an old JDK | `JAVA_HOME` must be JDK 17+ (21 here) |
| Gradle killed during the build | default heap too large for a small machine | the script sets `-Xmx1200m`; lower it further in `gradle.properties` |
| `UnsatisfiedLinkError: libtsbe_native_ui` | `.so` missing from `jniLibs/arm64-v8a/` | run `cargo ndk -t arm64-v8a build -p tsbe-native-ui --no-default-features --features jni --release` and copy into `jniLibs/arm64-v8a/` |
| `UnsatisfiedLinkError: libtsbe_jni` | libraries missing or wrong ABI | check `jniLibs/<abi>` and `System.loadLibrary("tsbe_jni")` |
| App opens the fallback with a warning | `libtsbe_native.so` absent or failed | expected on a desktop JVM; on device check `adb logcat` for the recorded reason |

## What is verified, and what is not

- **Verified in this sandbox**: `TsbeNativeHostPlugin.java` exposes `available`, `abi`, `expectedLib`, `ramMb`, and `reason` diagnostics cleanly; `tsbe_native.h` syntax-checks cleanly under strict C11 and C++20; C++ `render_tests` (189 checks) and Software PBR golden render execute cleanly.
- **Not run here**: `cargo ndk -t arm64-v8a build -p tsbe-native-ui --no-default-features --features jni --release`, `./gradlew assembleDebug` / `assembleRelease`, APK signing, and device/emulator launch (Android SDK, NDK, JDK, and Rust toolchain are not installed in this container).
