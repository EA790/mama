#pragma once
// Phase B1 — Advanced Lighting & Global Illumination for TSBE C++ Renderer.
//
// Features (all bounds-checked, deterministic, with explicit mobile fallbacks):
//   - Cascaded Shadow Maps (CSM) with 1..4 splits, texel-snapped stable shadow
//     matrices (no swimming), PCF 3x3 & PCFSoft 5x5 tent filtering.
//   - Image-Based Lighting (IBL): irradiance map, roughness-prefiltered specular
//     cubemap/equirectangular pyramid, and split-sum BRDF LUT (fallback: pbrAmbient).
//   - Light Probes (L2 9-band Spherical Harmonics grid) + Baked GI lightmap atlas.
//   - Contact Shadows (localized screen-space depth march) & SSR.
//   - Optional Desktop Ray Traced Reflections with automatic fallback to SSR on
//     mobile / unsupported GPUs (explicitly logged).

#include <array>
#include <cstdint>
#include <string>
#include <vector>

#include "tsbe/camera.hpp"
#include "tsbe/framebuffer.hpp"
#include "tsbe/math.hpp"
#include "tsbe/mesh.hpp"
#include "tsbe/pbr.hpp"

namespace tsbe {

enum class ShadowFilterMode { Hard, Pcf, PcfSoft };

struct CascadeSlice {
  float splitNear = 0.1f;
  float splitFar = 10.0f;
  Mat4 lightViewProj = Mat4::identity();
  int resolution = 128;
  std::vector<float> depth;  // [resolution * resolution] in [0, 1]
};

class CascadedShadowMap {
 public:
  CascadedShadowMap(int cascadeCount = 4, int resolution = 64);

  int cascadeCount() const { return static_cast<int>(cascades_.size()); }
  int resolution() const { return resolution_; }
  const CascadeSlice& cascade(int idx) const;

  // Computes practical PSSM splits and texel-snapped orthographic light matrices
  // to eliminate shadow swimming during camera translation.
  void updateSplits(const Camera& camera, const Vec3& lightDir, float lambda = 0.65f);

  void clearDepth();
  void rasterizeOccluder(const Mesh& mesh, const Mat4& model);

  // Samples shadow visibility in [0, 1] (1 = lit, 0 = fully shadowed).
  float sampleVisibility(const Vec3& worldPos, float viewDepth,
                         ShadowFilterMode filter = ShadowFilterMode::PcfSoft,
                         float bias = 0.004f) const;

 private:
  int resolution_ = 64;
  std::vector<CascadeSlice> cascades_;
};

// Split-sum IBL (irradiance + prefiltered specular mips + 2D BRDF integration LUT).
class IblEnvironment {
 public:
  static constexpr int kIrradianceW = 16;
  static constexpr int kIrradianceH = 8;
  static constexpr int kSpecMips = 4;
  static constexpr int kLutSize = 32;

  IblEnvironment();

  bool isBaked() const { return baked_; }
  void bakeProceduralSky(const Vec3& zenithColor, const Vec3& horizonColor,
                         const Vec3& groundColor, const Vec3& sunDir,
                         const Vec3& sunColor);

  Vec3 sampleIrradiance(const Vec3& dir) const;
  Vec3 samplePrefilteredSpecular(const Vec3& reflDir, float roughness) const;
  Vec2 sampleBrdfLut(float ndotv, float roughness) const;

  // Evaluates full IBL contribution; falls back to `pbrAmbient` if unbaked.
  Vec3 evaluate(const Vec3& n, const Vec3& v, const Vec3& albedo, float metallic,
                float roughness, float fallbackAmbient = 0.16f) const;

 private:
  bool baked_ = false;
  std::vector<Vec3> irradiance_;
  std::array<std::vector<Vec3>, kSpecMips> prefiltered_;
  std::vector<Vec2> brdfLut_;
};

// L2 Spherical Harmonics (9 RGB coefficients) light probe.
struct ShL2Probe {
  std::array<Vec3, 9> coeffs{};

  void clear();
  void accumulateDirectional(const Vec3& dir, const Vec3& radiance, float weight = 1.0f);
  Vec3 evaluateIrradiance(const Vec3& normal) const;
};

class LightProbeGrid {
 public:
  LightProbeGrid(int nx, int ny, int nz, const Vec3& minBounds, const Vec3& maxBounds);

  int count() const { return static_cast<int>(probes_.size()); }
  ShL2Probe& at(int x, int y, int z);
  const ShL2Probe& at(int x, int y, int z) const;
  Vec3 sampleTrilinear(const Vec3& worldPos, const Vec3& normal) const;

 private:
  int nx_ = 1, ny_ = 1, nz_ = 1;
  Vec3 minBounds_{};
  Vec3 maxBounds_{};
  std::vector<ShL2Probe> probes_;
};

// Offline Baked GI Lightmap Atlas.
class BakedLightmap {
 public:
  BakedLightmap(int width, int height);

  int width() const { return width_; }
  int height() const { return height_; }
  bool isBaked() const { return baked_; }

  void bakeSimpleHemisphere(const Vec3& skyColor, const Vec3& groundColor,
                            const Vec3& sunDir, const Vec3& sunColor);
  Vec3 sample(const Vec2& uv) const;

 private:
  int width_ = 16;
  int height_ = 16;
  bool baked_ = false;
  std::vector<Vec3> texels_;
};

// Localized Contact Shadows via screen-space depth buffer marching.
float computeContactShadow(const Framebuffer& fb, int px, int py,
                           const Vec2& screenLightDir, int maxSteps = 8,
                           float thickness = 0.012f);

struct ReflectionResult {
  bool hit = false;
  Vec3 color{0.0f, 0.0f, 0.0f};
  float confidence = 0.0f;
  std::string backendUsed;  // "RT" or "SSR" (logged fallback)
};

// Screen-Space Reflections (SSR) marching depth & colour buffers.
ReflectionResult traceScreenSpaceReflection(const Framebuffer& fb, int px, int py,
                                            const Vec2& screenReflDir, int maxSteps = 24);

struct RtSphere {
  Vec3 center;
  float radius = 1.0f;
  Vec3 color{0.8f, 0.8f, 0.8f};
};

// Desktop Ray Traced Reflections with explicit fallback to SSR when RT is unavailable.
ReflectionResult traceReflectionWithFallback(bool desktopRayTracingSupported,
                                             const Vec3& origin, const Vec3& reflDir,
                                             const std::vector<RtSphere>& rtScene,
                                             const Framebuffer& fb, int px, int py,
                                             const Vec2& screenReflDir);

}  // namespace tsbe
