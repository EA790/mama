#pragma once
// Phase B1 — Environment, Atmosphere, Geometry & AI Perception Component (APC).
//
// Environment / Atmosphere:
//   - Water simulation (Gerstner waves, 2D PDE ripple heightfield, splash emitters, buoyancy)
//   - Water Caustics (dual-layer animated Worley projection)
//   - Terrain Materials & Physics: Sand, Gravel, Dirt, Grass (friction, sink, footprints, wind sway)
//   - Weather Particles: Rain, Snow, Mud (gravity, wind, splash/impact)
//   - Volumetric Smoke / Fog (Henyey-Greenstein raymarch) + Heat Haze Distortion
//   - Fresnel Rimlight + Emissive Bloom evaluation
//
// Geometry / Assets:
//   - Scanned Assets (photogrammetry LOD0/LOD1/LOD2 decimation under Mali-G57 100k tri budget + instancing)
//   - Parallax Occlusion Mapping (POM)
//   - Tessellation + Displacement Mapping
//   - Clipping Planes (cross-section triangle slicer)
//
// AI Perception (APC):
//   - Sight, Sound, Touch, Smell, Memory with explicit simplified fallback mode.

#include <cstdint>
#include <string>
#include <vector>

#include "tsbe/materials_advanced.hpp"
#include "tsbe/math.hpp"
#include "tsbe/mesh.hpp"

namespace tsbe {

// ---------------------------------------------------------------------------
// Water, Ripples, Splashes & Caustics
// ---------------------------------------------------------------------------

struct GerstnerWave {
  Vec2 dir{1.0f, 0.0f};
  float amplitude = 0.18f;
  float wavelength = 4.0f;
  float steepness = 0.45f;
  float speed = 1.6f;
};

struct WaterSample {
  Vec3 displacedPos;
  Vec3 normal;
  float foamMask = 0.0f;
};

struct WaterSplash {
  Vec3 position;
  Vec3 velocity;
  float lifeSeconds = 0.0f;
  float maxLife = 0.8f;
};

class WaterSimulation {
 public:
  WaterSimulation(int gridSize = 32, float worldExtent = 16.0f);

  WaterSample evaluateGerstner(const Vec2& xz, float timeSeconds) const;
  float evaluateCaustics(const Vec2& xz, float depth, float timeSeconds) const;
  float computeBuoyancyForce(const Vec3& bodyPos, float bodyVolume, float waterDensity = 1000.0f,
                             float timeSeconds = 0.0f) const;

  void addRippleImpulse(int gx, int gy, float strength);
  void spawnSplash(const Vec3& worldPos, float intensity);
  void step(float dtSeconds);

  float rippleHeightAt(int gx, int gy) const;
  int gridSize() const { return gridSize_; }
  const std::vector<WaterSplash>& splashes() const { return splashes_; }

 private:
  int gridSize_ = 32;
  float worldExtent_ = 16.0f;
  std::vector<GerstnerWave> waves_;
  std::vector<float> prevHeight_;
  std::vector<float> currHeight_;
  std::vector<WaterSplash> splashes_;
};

// ---------------------------------------------------------------------------
// Sand / Gravel / Dirt / Grass Physics + Quality
// ---------------------------------------------------------------------------

enum class GroundMaterialType { Sand, Gravel, Dirt, Grass };

struct GroundPhysicsResponse {
  float frictionCoeff = 0.8f;
  float sinkDepthMeters = 0.0f;
  float dragMultiplier = 1.0f;
  Vec3 grassWindBend{0.0f, 0.0f, 0.0f};
  Vec3 surfaceAlbedo{0.5f, 0.5f, 0.5f};
};

GroundPhysicsResponse evaluateGroundPhysics(GroundMaterialType type, const Vec3& worldPos,
                                            float bodyMassKg, float wetness,
                                            const Vec3& windDir, float timeSeconds);

// ---------------------------------------------------------------------------
// Rain / Snow / Mud Particles & Physics
// ---------------------------------------------------------------------------

enum class WeatherParticleKind { Rain, Snow, Mud };

struct WeatherParticle {
  Vec3 position;
  Vec3 velocity;
  float size = 0.05f;
  float life = 1.0f;
  bool impacted = false;
};

class WeatherParticleSystem {
 public:
  explicit WeatherParticleSystem(WeatherParticleKind kind = WeatherParticleKind::Rain,
                                 int count = 64);

  void step(float dtSeconds, const Vec3& windVelocity, float groundY = 0.0f);
  int impactedCount() const;
  const std::vector<WeatherParticle>& particles() const { return particles_; }

 private:
  WeatherParticleKind kind_;
  std::vector<WeatherParticle> particles_;
};

// ---------------------------------------------------------------------------
// Volumetric Smoke/Fog, Heat Haze, Fresnel Rimlight, Emissive Bloom
// ---------------------------------------------------------------------------

struct VolumetricResult {
  Vec3 inScattered{0.0f, 0.0f, 0.0f};
  float transmittance = 1.0f;
};

VolumetricResult raymarchVolumetricFogSmoke(const Vec3& rayOrigin, const Vec3& rayDir,
                                            float maxDist, const Vec3& lightDir,
                                            const Vec3& lightColor, float density,
                                            float anisotropyG, float timeSeconds, int steps = 16);

Vec2 computeHeatHazeOffset(const Vec2& uv, float timeSeconds, float intensity = 0.012f);

Vec3 computeFresnelRimAndEmissive(const Vec3& normal, const Vec3& viewDir,
                                  const Vec3& rimColor, float rimPower, float rimStrength,
                                  const Vec3& emissiveColor, float emissiveIntensity);

// ---------------------------------------------------------------------------
// Geometry & Assets (Scanned LOD + Instancing, POM, Tessellation, Clipping)
// ---------------------------------------------------------------------------

struct ScannedAssetLod {
  Mesh lod0;  // full detail (clamped to Mali-G57 100k tri budget if requested)
  Mesh lod1;  // ~50% triangle decimation
  Mesh lod2;  // ~25% triangle decimation
  std::vector<Mat4> instanceTransforms;

  const Mesh& selectLod(float distanceMeters) const;
};

ScannedAssetLod buildScannedAssetLods(const Mesh& source, int maxTrianglesBudget = 100000);

// Parallax Occlusion Mapping (steep raymarch + binary refinement).
Vec2 computeParallaxOcclusionUv(const Vec2& uv, const Vec3& viewDirTangentSpace,
                                const Texture2D& heightMap, float heightScale = 0.05f,
                                int minLayers = 6, int maxLayers = 16);

// Triangle midpoint tessellation + heightmap displacement along vertex normals.
Mesh tessellateAndDisplace(const Mesh& input, const Texture2D& displacementMap,
                           float displacementScale, int subdivisions = 1);

// Clips a mesh against an arbitrary cross-section plane (keeps points where dot(n, p) + d >= 0).
Mesh clipMeshByPlane(const Mesh& input, const Vec3& planeNormal, float planeD);

// ---------------------------------------------------------------------------
// AI Perception Component (APC: Sight, Sound, Touch, Smell, Memory + Fallback)
// ---------------------------------------------------------------------------

enum class SenseKind { Sight, Sound, Touch, Smell };

struct PerceptionStimulus {
  std::uint32_t targetId = 0;
  SenseKind sense = SenseKind::Sight;
  Vec3 position{0.0f, 0.0f, 0.0f};
  float strength = 1.0f;  // loudness, scent intensity, visibility
  bool lineOfSightBlocked = false;
};

struct PerceptionMemoryEntry {
  std::uint32_t targetId = 0;
  Vec3 lastKnownPos{0.0f, 0.0f, 0.0f};
  SenseKind strongestSense = SenseKind::Sight;
  float confidence = 0.0f;  // [0, 1]
  float ageSeconds = 0.0f;
};

struct ApcConfig {
  float sightRange = 24.0f;
  float sightHalfFovCos = 0.5f;  // 60 deg half-angle
  float soundRange = 18.0f;
  float touchRange = 1.8f;
  float smellRange = 12.0f;
  float memoryDecayPerSec = 0.15f;
  bool useSimplifiedFallback = false;
};

class AiPerceptionComponent {
 public:
  explicit AiPerceptionComponent(const ApcConfig& cfg = ApcConfig{});

  void perceive(const Vec3& agentPos, const Vec3& agentForward,
                const std::vector<PerceptionStimulus>& stimuli, float dtSeconds);

  const std::vector<PerceptionMemoryEntry>& memory() const { return memory_; }
  const PerceptionMemoryEntry* findTarget(std::uint32_t targetId) const;
  std::string activeMode() const { return cfg_.useSimplifiedFallback ? "SIMPLIFIED_FALLBACK" : "FULL_APC"; }

 private:
  ApcConfig cfg_;
  std::vector<PerceptionMemoryEntry> memory_;
};

}  // namespace tsbe
