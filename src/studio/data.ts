import type { SceneNode, StudioProject, WorkspaceFileEntry } from './types';

export const INITIAL_PROJECTS: StudioProject[] = [
  {
    id: 'tsbe-pbr-sandbox',
    name: 'TSBE PBR Sandbox',
    path: '_engine/TSBE/render-cpp/tools/hardware_run.cpp',
    rendererTarget: 'Vulkan 1.1+ / GL 3.2 / GLES 3.0 / SW PBR',
    triangleBudget: 100000,
    lastModified: 'Phase A1 · Active',
    description:
      'Reference Phase A1 scene: articulated PBR sentinel, matte dielectric & metallic spheres, directional + point lights, 256x256 PCF shadow map.',
  },
  {
    id: 'stories-of-empires',
    name: 'Stories of Empires',
    path: 'src/',
    rendererTarget: 'Android Mali-G57 GLES 3.0 / Vulkan 1.1',
    triangleBudget: 100000,
    lastModified: 'Core First (Gate 2)',
    description:
      'Flagship TSBE historical strategy title (94 sourced events, 9x9 Hex War). Migration deferred until TSBE Core is complete.',
  },
  {
    id: 'blank-core-scene',
    name: 'Core Verification Rig',
    path: '_engine/TSBE/core-rust/crates/tsbe-native/',
    rendererTarget: 'C-ABI Batched FramePacket v1',
    triangleBudget: 50000,
    lastModified: 'Phase A1',
    description:
      'Minimal verification project for tsbe-native FramePacket encoding, cbindgen header validation, and UniFFI Kotlin bindings.',
  },
];

export const INITIAL_SCENE_NODES: SceneNode[] = [
  {
    id: 'sentinel',
    name: 'PBR Sentinel (Articulated)',
    kind: 'sentinel',
    position: [0, 0, 0],
    rotationY: 0.25,
    scale: 1.0,
    metallic: 0.72,
    roughness: 0.3,
    albedo: [0.64, 0.68, 0.76],
    sculptAmp: 0.0,
    visible: true,
    locked: true,
  },
  {
    id: 'sphere-matte',
    name: 'Dielectric Calibration Sphere',
    kind: 'sphere',
    position: [-1.75, 0.48, 0.35],
    rotationY: 0,
    scale: 0.48,
    metallic: 0.0,
    roughness: 0.85,
    albedo: [0.62, 0.65, 0.72],
    sculptAmp: 0.0,
    visible: true,
  },
  {
    id: 'sphere-metal',
    name: 'Metallic Calibration Sphere',
    kind: 'sphere',
    position: [1.75, 0.48, 0.2],
    rotationY: 0,
    scale: 0.48,
    metallic: 0.96,
    roughness: 0.14,
    albedo: [0.76, 0.82, 0.94],
    sculptAmp: 0.0,
    visible: true,
  },
];

export const FALLBACK_CHAIN = [
  {
    tier: 'Tier 0',
    name: 'Vulkan 1.1 (+ optional 1.3 ext)',
    target: 'Desktop Linux/Win + Android 10+',
    sandboxResult: 'dlopen(libvulkan.so.1) absent -> fallback logged',
  },
  {
    tier: 'Tier 1',
    name: 'OpenGL 3.2 Core (EGL)',
    target: 'Desktop fallback GPU path',
    sandboxResult: 'libEGL / libGL absent -> fallback logged',
  },
  {
    tier: 'Tier 2',
    name: 'OpenGL ES 3.0 (EGL)',
    target: 'Android Mali-G57 / mobile fallback',
    sandboxResult: 'libGLESv2 absent -> fallback logged',
  },
  {
    tier: 'Tier 3',
    name: 'Software PBR (GGX/Smith/Schlick)',
    target: 'Headless CI golden-image reference',
    sandboxResult: 'Active · 640x360 · 5,362 tris · 76.47 ms · FNV-1a 0x64daa462',
  },
];

export const CODE_TABS: Record<
  string,
  { id: string; title: string; path: string; language: string; initialContent: string }
> = {
  'scene-frag': {
    id: 'scene-frag',
    title: 'scene.frag',
    path: '_engine/TSBE/render-cpp/shaders/scene.frag',
    language: 'GLSL 450 / 300 es',
    initialContent: `#version 450
// TSBE Authoritative PBR Fragment Shader (GGX / Smith / Schlick)
// Parity baseline for Vulkan 1.1, OpenGL 3.2, GLES 3.0, and WebGL2 Debug View

layout(location = 0) in vec3 vWorldPos;
layout(location = 1) in vec3 vNormal;
layout(location = 0) out vec4 oColor;

const float PI = 3.14159265359;

float distributionGGX(vec3 N, vec3 H, float roughness) {
    float a  = roughness * roughness;
    float a2 = a * a;
    float ndh = max(dot(N, H), 0.0);
    float denom = (ndh * ndh * (a2 - 1.0) + 1.0);
    return a2 / max(PI * denom * denom, 1e-6);
}

float geometrySmith(vec3 N, vec3 V, vec3 L, float roughness) {
    float r = roughness + 1.0;
    float k = (r * r) / 8.0;
    float ndv = max(dot(N, V), 0.0);
    float ndl = max(dot(N, L), 0.0);
    float gv = ndv / max(ndv * (1.0 - k) + k, 1e-6);
    float gl = ndl / max(ndl * (1.0 - k) + k, 1e-6);
    return gv * gl;
}

vec3 fresnelSchlick(float cosTheta, vec3 F0) {
    return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}`,
  },
  'tsbe-native-h': {
    id: 'tsbe-native-h',
    title: 'tsbe_native.h',
    path: '_engine/TSBE/core-rust/crates/tsbe-native/include/tsbe_native.h',
    language: 'C11 / C++20 ABI',
    initialContent: `#pragma once
/* Auto-generated ABI contract for tsbe-native (cbindgen target)
 * Verified with: gcc -std=c11 -fsyntax-only & g++ -std=c++20 -fsyntax-only
 */
#include <stdint.h>
#include <stddef.h>

#define TSBE_FRAME_PACKET_MAGIC   0x54534245u /* "TSBE" */
#define TSBE_FRAME_PACKET_VERSION 1u

typedef struct TsbeCameraPacket {
    float eye[4];
    float target[4];
    float up[4];
    float fov_y_degrees;
    float near_plane;
    float far_plane;
    float aspect;
    uint32_t viewport_width;
    uint32_t viewport_height;
    uint32_t flags;
    uint32_t reserved;
} TsbeCameraPacket; /* 80 bytes + 16-byte align = 96 bytes */

typedef struct TsbeFramePacketHeader {
    uint32_t magic;
    uint32_t version;
    uint64_t frame_index;
    uint32_t mesh_count;
    uint32_t bone_count;
    uint32_t light_count;
    uint32_t ui_quad_count;
    uint32_t total_bytes;
    uint32_t payload_fnv1a;
    uint64_t reserved;
    uint64_t reserved2;
    TsbeCameraPacket camera;
} TsbeFramePacketHeader; /* 160 bytes */

int32_t tsbe_frame_packet_validate(const uint8_t* bytes, size_t len);
void    tsbe_free_bytes(uint8_t* ptr, size_t len);`,
  },
  'tsbe-native-udl': {
    id: 'tsbe-native-udl',
    title: 'tsbe_native.udl',
    path: '_engine/TSBE/core-rust/crates/tsbe-native/src/tsbe_native.udl',
    language: 'UniFFI UDL (Kotlin/Android)',
    initialContent: `namespace tsbe_native {
  string renderer_fallback_chain_json();
  sequence<u8> encode_frame_packet(
    u64 frame_index,
    TsbeCamera camera,
    sequence<TsbeMeshInstance> meshes,
    sequence<TsbePbrLight> lights
  );
  boolean validate_frame_packet(sequence<u8> bytes);
};

dictionary TsbeCamera {
  sequence<f32> eye;
  sequence<f32> target;
  f32 fov_y_degrees;
  u32 viewport_width;
  u32 viewport_height;
};`,
  },
  'frame-packet-hpp': {
    id: 'frame-packet-hpp',
    title: 'frame_packet.hpp',
    path: '_engine/TSBE/render-cpp/include/tsbe/frame_packet.hpp',
    language: 'C++20',
    initialContent: `#pragma once
// Byte-identical C++20 counterpart to Rust tsbe-native FramePacket v1
// Static layout assertions verified by g++ -std=c++20 -Wall -Wextra -Wpedantic:
//   sizeof(TsbeCameraPacket)       == 96
//   sizeof(TsbeMeshInstancePacket) == 112
//   sizeof(TsbeBoneMatrixPacket)   == 64
//   sizeof(TsbePbrLightPacket)     == 48
//   sizeof(TsbeUiQuadPacket)       == 48
//   sizeof(TsbeFramePacketHeader)  == 160

namespace tsbe {
struct DecodedFramePacket {
    TsbeFramePacketHeader header{};
    std::vector<TsbeMeshInstancePacket> meshes;
    std::vector<TsbeBoneMatrixPacket> bones;
    std::vector<TsbePbrLightPacket> lights;
    std::vector<TsbeUiQuadPacket> uiQuads;
};
} // namespace tsbe`,
  },
  'vscript-scene': {
    id: 'vscript-scene',
    title: 'pbr_sentinel.vscript',
    path: 'scenes/pbr_sentinel.vscript',
    language: 'TSBE VScript',
    initialContent: `# TSBE Scene Verification Script (Phase A1)
scene.name = "TSBE PBR Sandbox"
renderer.authoritative = "cpp"
renderer.fallback = ["vulkan_1_1", "opengl_3_2", "gles_3_0", "software_pbr"]

camera.eye = [0.0, 1.55, 4.35]
camera.target = [0.0, 0.85, 0.0]
camera.fov = 42.0

light.directional(dir=[-0.55, -0.82, -0.45], color=[1.0, 0.98, 0.95], intensity=3.2, shadow=true)
light.point(pos=[1.9, 1.8, 1.8], color=[0.42, 0.68, 1.0], intensity=7.5)
light.point(pos=[-2.1, 1.2, 1.6], color=[0.95, 0.96, 1.0], intensity=4.0)`,
  },
};

export const WORKSPACE_FILES: WorkspaceFileEntry[] = [
  {
    id: 'f-vulkan-hpp',
    path: '_engine/TSBE/render-cpp/include/tsbe/vulkan.hpp',
    folder: '_engine/TSBE/render-cpp/include/tsbe',
    language: 'C++20 Header',
    status: 'verified',
    summary: 'Vulkan 1.1+ capabilities, std140 CameraBlock (288B) & PushDraw (96B), swapchain & offscreen VulkanBackend.',
    content: `// Verified with g++ -std=c++20 -Wall -Wextra -Wpedantic (189 checks, 0 failures)
// - std140 CameraBlock: 288 bytes (matches shaders/scene.vert + scene.frag)
// - PushDraw push constant: 96 bytes
// - Vulkan 1.1 mandatory core + optional 1.3 dynamic_rendering & synchronization2`,
  },
  {
    id: 'f-vulkan-cpp',
    path: '_engine/TSBE/render-cpp/src/vulkan.cpp',
    folder: '_engine/TSBE/render-cpp/src',
    language: 'C++20',
    status: 'verified',
    summary: 'Dynamic libvulkan.so.1 loader (VK_NO_PROTOTYPES), physical/logical device, queues, render pass, SPIR-V pipeline, batched command buffers, readback & VK_ERROR_DEVICE_LOST recovery.',
    content: `// Dynamic loader via dlopen("libvulkan.so.1") against vendored Khronos vulkan_core.h.
// Full lifecycle: createInstance -> selectPhysicalDevice (Vulkan 1.1+ baseline, detect 1.3)
// -> createLogicalDevice -> createRenderPass -> createPipeline(SPIR-V)
// -> recordBatchedCommandBuffer -> readbackStaging -> recoverDeviceLost().`,
  },
  {
    id: 'f-frame-packet-hpp',
    path: '_engine/TSBE/render-cpp/include/tsbe/frame_packet.hpp',
    folder: '_engine/TSBE/render-cpp/include/tsbe',
    language: 'C++20 Header',
    status: 'verified',
    codeTabId: 'frame-packet-hpp',
    summary: 'Unified C-ABI batched render packet (160B header + mesh instances + bones + PBR lights + UI quads + FNV-1a integrity check).',
    content: CODE_TABS['frame-packet-hpp'].initialContent,
  },
  {
    id: 'f-gpu-cpp',
    path: '_engine/TSBE/render-cpp/src/gpu.cpp',
    folder: '_engine/TSBE/render-cpp/src',
    language: 'C++20',
    status: 'verified',
    summary: 'Authoritative 4-stage explicit logged fallback chain: Vulkan 1.1 (+1.3 ext) -> OpenGL 3.2 -> GLES 3.0 -> Software PBR.',
    content: `// Explicit logged fallback chain in GpuBackend:
// 1. Vulkan 1.1 (+ optional 1.3 dynamic_rendering / synchronization2)
// 2. OpenGL 3.2 Core (#version 150) via EGL
// 3. OpenGL ES 3.0 (#version 300 es) via EGL + libGLESv2
// 4. Software PBR rasteriser (GGX/Smith/Schlick) — deterministic golden CI reference.`,
  },
  {
    id: 'f-render-tests',
    path: '_engine/TSBE/render-cpp/tests/render_tests.cpp',
    folder: '_engine/TSBE/render-cpp/tests',
    language: 'C++20 Tests',
    status: 'verified',
    summary: '189/189 checks passing (31 new Phase A1 checks for Vulkan std140/SPIR-V/device-lost, GLES 3.0 parity, C-ABI packet round-trip, fallback logging).',
    content: `Executed in sandbox:
  g++ -std=c++20 -O2 -Wall -Wextra -Wpedantic -Wshadow -Wconversion ...
Result:
  189 checks, 0 failures`,
  },
  {
    id: 'f-hardware-run',
    path: '_engine/TSBE/render-cpp/tools/hardware_run.cpp',
    folder: '_engine/TSBE/render-cpp/tools',
    language: 'C++20 Binary',
    status: 'verified',
    summary: 'Desktop PBR harness rendering articulated sentinel + 2 spheres + 3 lights + 256x256 PCF shadow map. Generated public/tsbe-golden-pbr.png.',
    content: `Measured output in sandbox (no GPU/DISPLAY -> explicit Software PBR fallback):
  Resolution:   640x360
  Frame time:   76.47 ms (13.08 FPS CPU Software PBR)
  Triangles:    5,362 drawn (5,362 submitted)
  Fragments:    171,708 shaded
  FramePacket:  1,536 bytes (11 meshes, 3 lights)
  FNV-1a hash:  0x64daa462`,
  },
  {
    id: 'f-tsbe-gpu-rs',
    path: '_engine/TSBE/core-rust/crates/tsbe-gpu/src/lib.rs',
    folder: '_engine/TSBE/core-rust/crates/tsbe-gpu/src',
    language: 'Rust (not compiled here)',
    status: 'written',
    summary: 'Thinned to adapter probe, RenderBackendTier, texture format constants, and Camera helper; duplicate WGSL scene renderer removed (Gate 1).',
    content: `// Gate 1 Renderer Unification:
// Duplicate wgpu cube/scene renderer removed.
// C++ render-cpp is the sole authoritative renderer.
// Status: written & reviewed; cargo test not run here (rustc/cargo absent in sandbox).`,
  },
  {
    id: 'f-tsbe-native-rs',
    path: '_engine/TSBE/core-rust/crates/tsbe-native/src/lib.rs',
    folder: '_engine/TSBE/core-rust/crates/tsbe-native/src',
    language: 'Rust C-ABI (not compiled here)',
    status: 'written',
    summary: 'Sole extern "C" ABI crate with #[repr(C, align(16))] FramePacket encoder/validator, fallback chain resolver, and 3 unit tests.',
    content: `// Sole extern "C" crate for TSBE:
// Exports tsbe_frame_packet_encode, tsbe_frame_packet_validate,
// tsbe_free_bytes, tsbe_renderer_fallback_chain_json.
// Status: written; cargo test not run here (cargo absent in sandbox).`,
  },
  {
    id: 'f-tsbe-native-h',
    path: '_engine/TSBE/core-rust/crates/tsbe-native/include/tsbe_native.h',
    folder: '_engine/TSBE/core-rust/crates/tsbe-native/include',
    language: 'C11 / C++20 Header',
    status: 'verified',
    codeTabId: 'tsbe-native-h',
    summary: 'Generated C-ABI header matching cbindgen.toml; syntax-verified with gcc -std=c11 and g++ -std=c++20.',
    content: CODE_TABS['tsbe-native-h'].initialContent,
  },
  {
    id: 'f-tsbe-native-udl',
    path: '_engine/TSBE/core-rust/crates/tsbe-native/src/tsbe_native.udl',
    folder: '_engine/TSBE/core-rust/crates/tsbe-native/src',
    language: 'UniFFI UDL',
    status: 'written',
    codeTabId: 'tsbe-native-udl',
    summary: 'UniFFI interface definition for Android Kotlin/Java bindings.',
    content: CODE_TABS['tsbe-native-udl'].initialContent,
  },
  {
    id: 'f-android-plugin',
    path: 'android/app/src/main/java/com/empireledger/game/TsbeNativeHostPlugin.java',
    folder: 'android/app/src/main/java/com/empireledger/game',
    language: 'Java (Capacitor Plugin)',
    status: 'written',
    summary: 'Detects libtsbe_native_ui.so in jniLibs/arm64-v8a/ and exposes { available, abi, expectedLib, ramMb, reason }.',
    content: `// TsbeNativeHostPlugin.available() resolves:
//   { available: true, abi: "arm64-v8a", expectedLib: "jniLibs/arm64-v8a/libtsbe_native_ui.so", ramMb }
// when libtsbe_native_ui.so is built via cargo-ndk and packaged in jniLibs/arm64-v8a/.
// Status: javac / cargo-ndk not run here (JDK & Android NDK absent in sandbox).`,
  },
  {
    id: 'f-android-docs',
    path: '_agent_docs/ANDROID_BUILD.md',
    folder: '_agent_docs',
    language: 'Markdown',
    status: 'verified',
    summary: 'Exact cargo ndk -t arm64-v8a build -p tsbe-native-ui --no-default-features --features jni --release instructions & honest sandbox report.',
    content: `Command on host workstation with Rust + Android NDK r26+:
  cargo ndk -t arm64-v8a build -p tsbe-native-ui --no-default-features --features jni --release
  cp target/aarch64-linux-android/release/libtsbe_native_ui.so android/app/src/main/jniLibs/arm64-v8a/`,
  },
  {
    id: 'f-golden-png',
    path: 'public/tsbe-golden-pbr.png',
    folder: 'public',
    language: 'PNG (640x360)',
    status: 'asset',
    summary: 'Real rendered output of C++ tsbe_hardware_run (Software PBR + 256x256 PCF shadow map, FNV-1a 0x64daa462).',
    content: 'Rendered live in sandbox by _engine/TSBE/render-cpp/tools/hardware_run.cpp (37,457 bytes PNG). Switch Viewport mode to "C++ PBR Golden" to inspect.',
  },
];

export const INITIAL_TERMINAL_LINES = [
  'TSBE Engine Console · Phase A1 (Authoritative Renderer: C++ render-cpp)',
  'Type "help" for commands: probe | fallback | packet | tests | hardware | android | clear',
  '',
  '[render-cpp] probe: Vulkan 1.1 dlopen(libvulkan.so.1) -> unavailable in sandbox',
  '[render-cpp] fallback: OpenGL 3.2 (EGL) -> unavailable in sandbox',
  '[render-cpp] fallback: GLES 3.0 (libGLESv2) -> unavailable in sandbox',
  '[render-cpp] active: Software PBR (GGX/Smith/Schlick) — deterministic golden CI path',
  '[render-tests] 189 checks, 0 failures (g++ 12, -std=c++20 -O2 -Wall -Wextra -Wpedantic)',
];
