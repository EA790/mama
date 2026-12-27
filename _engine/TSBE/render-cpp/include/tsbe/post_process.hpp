#pragma once
// Phase B1 — HDR Post-Processing Chain & Mobile (Mali-G57) Frame Budget.
//
// Implements:
//   - HDR linear buffer with depth & per-object motion velocity vectors
//   - Bloom (HDR), SSAO, FXAA, TAA, MSAA resolve (w/ fallback), SSAA 2x downsample
//   - Depth of Field (bokeh + autofocus), Motion Blur (per-object + camera)
//   - Chromatic Aberration, Vignette, Film Grain
//   - Color Grading (3D LUT + Lift/Gamma/Gain)
//   - Lens Flare + Sun Shafts (God Rays)
//   - ACES Filmic Tone Mapping (+ Reinhard fallback)
//   - Mali-G57 mobile budget profile (100k tris/model, graceful degradation)
//   - Explicit logged renderer fallback chain:
//       Vulkan 1.3 ext -> Vulkan 1.1 -> OpenGL 3.2 -> GLES 3.0 -> Software PBR

#include <cstdint>
#include <string>
#include <vector>

#include "tsbe/framebuffer.hpp"
#include "tsbe/math.hpp"

namespace tsbe {

enum class AntiAliasingMode { None, Fxaa, Taa, Msaa2x, Msaa4x, Ssaa2x };
enum class ToneMapMode { AcesFilmic, ReinhardFallback };
enum class GpuBudgetTier { LowEndMobile, MaliG57, DesktopUltra };

struct RendererFallbackReport {
  std::string activeBackend;  // e.g. "Vulkan 1.3 ext", "Vulkan 1.1", "OpenGL 3.2", "GLES 3.0", "Software PBR"
  std::vector<std::string> fallbackLog;
  bool msaaSupported = false;
  bool rayTracingSupported = false;
  int maxTrianglesPerModel = 100000;
};

struct DeviceCapabilities {
  bool vulkan13Ext = false;
  bool vulkan11 = false;
  bool openGl32 = false;
  bool gles30 = false;
  bool msaaSupported = false;
  bool rayTracingSupported = false;
  GpuBudgetTier tier = GpuBudgetTier::MaliG57;
};

// Evaluates the explicit fallback chain and logs every skipped/failed tier.
RendererFallbackReport resolveBackendFallbackChain(const DeviceCapabilities& caps);

class HdrBuffer {
 public:
  HdrBuffer(int width, int height);

  int width() const { return width_; }
  int height() const { return height_; }
  void clear(const Vec3& color = Vec3{0.0f, 0.0f, 0.0f}, float depthVal = 1.0f);

  Vec3& color(int x, int y);
  const Vec3& color(int x, int y) const;
  float& depth(int x, int y);
  float depth(int x, int y) const;
  Vec2& velocity(int x, int y);
  const Vec2& velocity(int x, int y) const;

  const std::vector<Vec3>& colors() const { return color_; }
  const std::vector<float>& depths() const { return depth_; }

 private:
  int width_ = 1;
  int height_ = 1;
  std::vector<Vec3> color_;
  std::vector<float> depth_;
  std::vector<Vec2> velocity_;
};

// 3D Color Grading LUT (default 8x8x8 for compact deterministic evaluation).
class ColorLut3D {
 public:
  explicit ColorLut3D(int size = 8);
  int size() const { return size_; }
  void buildIdentity();
  void buildFilmicWarmContrast(float contrast = 1.08f, float warmth = 0.04f);
  Vec3 sample(const Vec3& rgb) const;

 private:
  int size_ = 8;
  std::vector<Vec3> table_;
};

struct PostProcessConfig {
  GpuBudgetTier budgetTier = GpuBudgetTier::DesktopUltra;
  bool enableSsao = true;
  float ssaoRadius = 2.5f;
  float ssaoStrength = 0.65f;

  bool enableBloom = true;
  float bloomThreshold = 1.0f;
  float bloomIntensity = 0.35f;

  bool enableSunShafts = true;
  Vec2 sunScreenUv{0.75f, 0.2f};
  Vec3 sunShaftColor{1.0f, 0.92f, 0.78f};
  float sunShaftIntensity = 0.35f;

  bool enableLensFlare = true;
  float lensFlareThreshold = 1.4f;
  float lensFlareIntensity = 0.25f;

  bool enableDof = false;
  bool dofAutofocus = true;
  float dofFocusDepth = 0.45f;
  float dofAperture = 0.15f;

  bool enableMotionBlur = false;
  Vec2 cameraVelocity{0.0f, 0.0f};
  float motionBlurStrength = 0.6f;

  AntiAliasingMode aaMode = AntiAliasingMode::Fxaa;
  bool msaaHardwareSupported = false;

  bool enableChromaticAberration = true;
  float chromaticAberrationStrength = 0.008f;

  bool enableVignette = true;
  float vignetteStrength = 0.32f;

  bool enableFilmGrain = true;
  float filmGrainStrength = 0.025f;
  std::uint32_t frameIndex = 0;

  bool enableColorGrading = true;
  Vec3 lift{0.0f, 0.0f, 0.0f};
  Vec3 gamma{1.0f, 1.0f, 1.0f};
  Vec3 gain{1.0f, 1.0f, 1.0f};

  ToneMapMode toneMap = ToneMapMode::AcesFilmic;
  float exposure = 1.0f;
};

struct PostProcessDiagnostics {
  std::string effectiveAa;
  bool degradedForMobileBudget = false;
  float autofocusDepth = 0.5f;
  std::uint64_t outputHashFnv1a = 0;
};

// Individual composable passes (also directly testable).
Vec3 acesFilmicToneMap(const Vec3& hdr);
Vec3 reinhardToneMap(const Vec3& hdr);
void applySsaoPass(HdrBuffer& hdr, float radiusPx, float strength);
void applyHdrBloomPass(HdrBuffer& hdr, float threshold, float intensity);
void applySunShaftsPass(HdrBuffer& hdr, const Vec2& sunUv, const Vec3& sunColor, float intensity);
void applyLensFlarePass(HdrBuffer& hdr, float threshold, float intensity);
float computeAutofocusDepth(const HdrBuffer& hdr);
void applyDepthOfFieldPass(HdrBuffer& hdr, float focusDepth, float aperture);
void applyMotionBlurPass(HdrBuffer& hdr, const Vec2& cameraVelocity, float strength);
void applyTaaPass(HdrBuffer& current, const HdrBuffer& history, float blendAlpha = 0.15f);
void applyFxaaPass(HdrBuffer& hdr);
HdrBuffer resolveMsaaBuffer(const std::vector<HdrBuffer>& subsamples);
HdrBuffer downsampleSsaa2x(const HdrBuffer& highRes);
void applyChromaticAberrationPass(HdrBuffer& hdr, float strength);
void applyVignettePass(HdrBuffer& hdr, float strength);
void applyFilmGrainPass(HdrBuffer& hdr, float strength, std::uint32_t frameIndex);
void applyColorGradingPass(HdrBuffer& hdr, const ColorLut3D* lut,
                           const Vec3& lift, const Vec3& gamma, const Vec3& gain);

// Adjusts config gracefully for Mali-G57 / Low-End mobile frame budgets.
PostProcessConfig adaptConfigForBudget(const PostProcessConfig& in, bool* degradedOut = nullptr);

// Runs the complete post chain and outputs a deterministic 8-bit sRGB Framebuffer.
Framebuffer runPostProcessChain(const HdrBuffer& input, const PostProcessConfig& config,
                                const HdrBuffer* taaHistory = nullptr,
                                const ColorLut3D* lut = nullptr,
                                PostProcessDiagnostics* diagOut = nullptr);

// Deterministic FNV-1a checksum of a framebuffer for headless golden-image tests.
std::uint64_t fnv1aFramebufferHash(const Framebuffer& fb);

}  // namespace tsbe
