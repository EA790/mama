#pragma once
// Authoritative C++ GPU backend selection, explicit fallback chain, and
// vertex-stream packing.
//
// Fallback chain (every step explicitly logged, never silent):
//   Vulkan 1.1 core (+ optional 1.3 extensions) -> OpenGL 3.2 -> GLES 3.0 -> Software PBR
//
// No link-time GL, GLES, or Vulkan libraries are required: drivers are loaded
// via dlopen so the renderer still builds and passes golden-image Software PBR
// checks on headless CI machines without a GPU.

#include <cstdint>
#include <string>
#include <vector>

#include "tsbe/scene.hpp"

namespace tsbe {

enum class GpuApi : std::uint8_t {
  None = 0,
  OpenGl32 = 1,
  Vulkan13 = 2,
  Vulkan11 = 3,
  Gles30 = 4,
};

struct GpuProbe {
  GpuApi api = GpuApi::None;
  std::string device;
  std::string version;
  std::string reason;
  bool supportsVulkan13Extensions = false;
  /// Ordered log of every backend attempted during probing.
  std::vector<std::string> fallbackLog;

  bool available() const { return api != GpuApi::None; }
  std::string summary() const;
};

/// Enumerates hardware backends in strict priority order:
///   Vulkan 1.1+ (preferring optional 1.3 extensions) -> OpenGL 3.2 -> GLES 3.0.
/// Never creates a window and never throws.
GpuProbe probeGpu();

enum class GpuPath : std::uint8_t {
  Software = 0,
  OpenGl32 = 1,
  Vulkan13 = 2,
  Vulkan11 = 3,
  Gles30 = 4,
};

/// Human-readable label for a render path.
const char* gpuPathName(GpuPath path);

/// 32 bytes: position, normal, uv. The layout is asserted by the tests and
/// matches the attribute offsets passed to Vulkan / GL / GLES vertex inputs.
struct GpuVertex {
  float position[3];
  float normal[3];
  float uv[2];
};

struct GpuDrawItem {
  std::uint32_t firstIndex = 0;
  std::uint32_t indexCount = 0;
  Mat4 model;
  Material material;
};

struct GpuFrame {
  std::vector<GpuVertex> vertices;
  std::vector<std::uint32_t> indices;
  std::vector<GpuDrawItem> draws;
  std::uint64_t triangleCount = 0;
};

/// Flattens every visible mesh into one vertex/index buffer. Local coordinates
/// stay local; the model matrix travels per draw, which is what a GPU wants.
GpuFrame buildGpuFrame(const Scene& scene);

/// Desktop OpenGL 3.2 (#version 150) PBR shaders.
const char* gpuVertexShader();
const char* gpuFragmentShader();

/// Mobile / Embedded OpenGL ES 3.0 (#version 300 es) PBR shaders.
const char* gpuGlesVertexShader();
const char* gpuGlesFragmentShader();

struct GpuRenderResult {
  GpuPath path = GpuPath::Software;
  RenderStats stats;
  /// Explicit reason for the chosen path or fallback.
  std::string note;
  /// Ordered audit log of every fallback stage tried for this frame.
  std::vector<std::string> fallbackLog;
};

/// Draws the scene through the authoritative C++ fallback chain:
///   1. Vulkan 1.1 core (+ optional 1.3 extensions) offscreen / swapchain draw
///   2. OpenGL 3.2 (when `contextCurrent` is true)
///   3. GLES 3.0 (when `contextCurrent` is true on EGL/GLES hosts)
///   4. Software PBR reference (always available, golden-image CI oracle)
/// Every fallback transition is explicitly logged in `result.fallbackLog`.
GpuRenderResult renderWithGpu(Framebuffer& target, const Scene& scene, const GpuProbe& probe,
                              bool contextCurrent = false);

}  // namespace tsbe
