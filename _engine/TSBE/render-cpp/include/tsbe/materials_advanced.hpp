#pragma once
// Phase B1 — Advanced PBR Materials & Texture/Map Pipeline.
//
// Materials:
//   - Clear Coat Flake (car paint)
//   - Anisotropic (brushed metal)
//   - Cloth / Fabric (weave + Charlie sheen)
//   - Hair / Fur (Marschner R/TT/TRT strand shading)
//   - Skin (SSS + dual specular + micro-pores)
//   - Wet / Dry dynamic surfaces
//   - Translucency + Leaf Translucency
//   - Subsurface Scattering (SSS)
//   - Planar Reflection + Glass Reflection
//   - Puddle System (mask + wet rim + mirror reflection + ripples)
//
// Textures & Procedural Maps:
//   - KTX2 container parser/encoder/decoder (BC7 Desktop, ASTC 4x4 Android, RGBA8 fallback)
//   - Normal Mapping (TBN perturbation), Roughness Map, AO Map, Displacement Map
//   - Procedural Noise: Perlin 2D/3D, Simplex 2D, Worley 2D

#include <cstdint>
#include <string>
#include <vector>

#include "tsbe/framebuffer.hpp"
#include "tsbe/math.hpp"
#include "tsbe/pbr.hpp"

namespace tsbe {

// ---------------------------------------------------------------------------
// Procedural Noise
// ---------------------------------------------------------------------------

float noisePerlin2D(float x, float y, std::uint32_t seed = 1337u);
float noisePerlin3D(float x, float y, float z, std::uint32_t seed = 1337u);
float noiseSimplex2D(float x, float y, std::uint32_t seed = 1337u);
float noiseWorley2D(float x, float y, std::uint32_t seed = 1337u);
float noiseFbm2D(float x, float y, int octaves = 4, std::uint32_t seed = 1337u);

// ---------------------------------------------------------------------------
// Texture2D Maps (Normal, Roughness, AO, Displacement)
// ---------------------------------------------------------------------------

struct Texture2D {
  int width = 1;
  int height = 1;
  std::vector<Rgba> pixels;

  Texture2D() : pixels(1, Rgba{255, 255, 255, 255}) {}
  Texture2D(int w, int h, Rgba fill = Rgba{255, 255, 255, 255});

  Vec4 sampleBilinear(const Vec2& uv) const;
  float sampleScalar(const Vec2& uv) const;
  Vec3 sampleNormalTangentSpace(const Vec2& uv, float strength = 1.0f) const;
};

// Transforms a tangent-space normal into world space using an orthonormal TBN frame.
Vec3 applyNormalMap(const Vec3& geomNormal, const Vec3& tangent, const Vec3& tsNormal);

// ---------------------------------------------------------------------------
// KTX2 Compressed Texture Support (BC7 Desktop / ASTC Android / RGBA8 fallback)
// ---------------------------------------------------------------------------

enum class Ktx2Compression { Rgba8Uncompressed, Bc7Desktop, Astc4x4Android };

struct Ktx2Image {
  std::uint32_t width = 0;
  std::uint32_t height = 0;
  std::uint32_t mipLevels = 1;
  Ktx2Compression compression = Ktx2Compression::Rgba8Uncompressed;
  std::vector<std::uint8_t> rawBytes;
};

struct Ktx2DecodeResult {
  bool ok = false;
  Texture2D texture;
  std::string activePath;  // "BC7", "ASTC_4x4", or "RGBA8_FALLBACK"
  std::string message;
};

// Encodes a Texture2D into a valid KTX2 container payload.
std::vector<std::uint8_t> encodeKtx2(const Texture2D& tex, Ktx2Compression compression);

// Parses and transcodes a KTX2 container to RGBA8, honouring hardware capability flags
// with explicit fallback when BC7/ASTC is unavailable or input is malformed.
Ktx2DecodeResult decodeKtx2(const std::vector<std::uint8_t>& bytes,
                            bool gpuSupportsBc7, bool gpuSupportsAstc);

// ---------------------------------------------------------------------------
// Advanced PBR Material Shaders
// ---------------------------------------------------------------------------

struct SurfaceFrame {
  Vec3 worldPos{0.0f, 0.0f, 0.0f};
  Vec3 normal{0.0f, 1.0f, 0.0f};
  Vec3 tangent{1.0f, 0.0f, 0.0f};
  Vec3 bitangent{0.0f, 0.0f, 1.0f};
  Vec2 uv{0.0f, 0.0f};
};

struct ClearCoatFlakeParams {
  Vec3 baseAlbedo{0.08f, 0.24f, 0.56f};
  float metallic = 0.85f;
  float baseRoughness = 0.35f;
  float clearCoatWeight = 1.0f;
  float clearCoatRoughness = 0.06f;
  float flakeDensity = 42.0f;
  float flakeStrength = 0.32f;
  Vec3 flakeTint{0.75f, 0.88f, 1.0f};
};

struct AnisotropicParams {
  Vec3 albedo{0.78f, 0.80f, 0.84f};
  float metallic = 0.95f;
  float roughness = 0.28f;
  float anisotropy = 0.72f;  // [-1, 1]
};

struct ClothParams {
  Vec3 albedo{0.35f, 0.14f, 0.16f};
  Vec3 sheenColor{0.92f, 0.82f, 0.78f};
  float roughness = 0.65f;
  float weaveScale = 36.0f;
  float weaveDepth = 0.18f;
};

struct HairParams {
  Vec3 baseColor{0.18f, 0.11f, 0.06f};
  float longitudinalRoughness = 0.28f;
  float azimuthalRoughness = 0.36f;
  float cuticleShiftRad = 0.06f;
  float specularStrength = 0.85f;
};

struct SkinParams {
  Vec3 albedo{0.82f, 0.62f, 0.52f};
  Vec3 sssScatterRgb{0.85f, 0.28f, 0.18f};
  float sssStrength = 0.55f;
  float roughnessPrimary = 0.38f;
  float roughnessOilLobe = 0.16f;
  float poreScale = 64.0f;
  float poreStrength = 0.15f;
};

struct WetnessState {
  float wetness = 0.0f;     // [0, 1]
  float porosity = 0.7f;    // how strongly wetness darkens albedo
  float evaporationRate = 0.05f;
  void update(float dtSeconds, float rainIntensity);
};

struct TranslucencyParams {
  Vec3 albedo{0.22f, 0.56f, 0.18f};
  Vec3 transmissionTint{0.48f, 0.82f, 0.22f};
  float thickness = 0.35f;  // [0, 1], thinner transmits more back-light
  float roughness = 0.45f;
  float distortion = 0.25f;
  float power = 3.0f;
};

struct GlassParams {
  Vec3 tint{0.88f, 0.95f, 0.98f};
  float ior = 1.52f;
  float roughness = 0.04f;
  float thickness = 0.12f;
};

struct PuddleResult {
  float puddleMask = 0.0f;  // [0, 1]
  Vec3 shadedColor{0.0f, 0.0f, 0.0f};
  float effectiveRoughness = 0.6f;
};

Vec3 shadeClearCoatFlake(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                         const Vec3& lightColor, const ClearCoatFlakeParams& params);

Vec3 shadeAnisotropicMetal(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                           const Vec3& lightColor, const AnisotropicParams& params);

Vec3 shadeClothFabric(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                      const Vec3& lightColor, const ClothParams& params);

Vec3 shadeHairMarschner(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                        const Vec3& lightColor, const HairParams& params);

Vec3 shadeSkinSss(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                  const Vec3& lightColor, const SkinParams& params);

Vec3 shadeWetDrySurface(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                        const Vec3& lightColor, const Material& dryMat, const WetnessState& wet);

Vec3 shadeTranslucency(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                       const Vec3& lightColor, const TranslucencyParams& params, bool isLeaf = false);

Vec3 shadeSubsurfaceScattering(const Vec3& n, const Vec3& v, const Vec3& l, const Vec3& lightColor,
                               const Vec3& albedo, const Vec3& scatterRadiusRgb, float thickness);

Vec3 shadePlanarGlassReflection(const SurfaceFrame& surf, const Vec3& viewDir,
                                const Vec3& planarReflectionColor, const Vec3& backgroundRefraction,
                                const GlassParams& glass);

PuddleResult evaluatePuddleSystem(const SurfaceFrame& surf, const Vec3& viewDir,
                                  const Vec3& lightDir, const Vec3& lightColor,
                                  const Vec3& skyReflection, const Material& groundMat,
                                  float rainAccumulation, float timeSeconds);

}  // namespace tsbe
