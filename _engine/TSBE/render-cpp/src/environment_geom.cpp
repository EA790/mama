#include "tsbe/environment_geom.hpp"

#include <algorithm>
#include <cmath>

namespace tsbe {
namespace {

inline float henyeyGreenstein(float cosTheta, float g) {
  const float gg = g * g;
  const float denom = std::max(0.001f, 1.0f + gg - 2.0f * g * cosTheta);
  return (1.0f - gg) / (4.0f * kPi * denom * std::sqrt(denom));
}

inline Mesh decimateStride(const Mesh& src, int keepEveryN) {
  Mesh out;
  out.name = src.name;
  out.vertices = src.vertices;
  const int step = std::max(1, keepEveryN);
  const std::size_t triCount = src.indices.size() / 3;
  for (std::size_t t = 0; t < triCount; t += static_cast<std::size_t>(step)) {
    out.indices.push_back(src.indices[t * 3]);
    out.indices.push_back(src.indices[t * 3 + 1]);
    out.indices.push_back(src.indices[t * 3 + 2]);
  }
  return out;
}

inline Vertex lerpVertex(const Vertex& a, const Vertex& b, float t) {
  Vertex v;
  v.position = lerp(a.position, b.position, t);
  v.normal = normalize(lerp(a.normal, b.normal, t));
  v.uv = Vec2{lerpf(a.uv.x, b.uv.x, t), lerpf(a.uv.y, b.uv.y, t)};
  return v;
}

}  // namespace

// ---------------------------------------------------------------------------
// Water Simulation + Caustics + Buoyancy
// ---------------------------------------------------------------------------

WaterSimulation::WaterSimulation(int gridSize, float worldExtent)
    : gridSize_(std::clamp(gridSize, 8, 128)),
      worldExtent_(std::max(1.0f, worldExtent)) {
  const std::size_t n = static_cast<std::size_t>(gridSize_) * gridSize_;
  prevHeight_.assign(n, 0.0f);
  currHeight_.assign(n, 0.0f);
  waves_ = {
      {normalize(Vec2{1.0f, 0.35f}), 0.18f, 6.0f, 0.45f, 1.8f},
      {normalize(Vec2{-0.4f, 0.9f}), 0.11f, 3.6f, 0.38f, 1.4f},
      {normalize(Vec2{0.65f, -0.75f}), 0.06f, 2.1f, 0.30f, 2.2f},
  };
}

WaterSample WaterSimulation::evaluateGerstner(const Vec2& xz, float timeSeconds) const {
  Vec3 disp{xz.x, 0.0f, xz.y};
  Vec3 tangent{1.0f, 0.0f, 0.0f};
  Vec3 binormal{0.0f, 0.0f, 1.0f};
  float crestSum = 0.0f;

  for (const auto& w : waves_) {
    const float k = 2.0f * kPi / std::max(0.2f, w.wavelength);
    const float phase = k * (w.dir.x * xz.x + w.dir.y * xz.y) - w.speed * timeSeconds;
    const float c = std::cos(phase);
    const float s = std::sin(phase);
    const float q = clampf(w.steepness, 0.0f, 0.85f) / (k * std::max(0.01f, w.amplitude) * 3.0f);

    disp.x += q * w.amplitude * w.dir.x * c;
    disp.y += w.amplitude * s;
    disp.z += q * w.amplitude * w.dir.y * c;

    tangent.x -= q * w.dir.x * w.dir.x * k * w.amplitude * s;
    tangent.y += w.dir.x * k * w.amplitude * c;
    tangent.z -= q * w.dir.x * w.dir.y * k * w.amplitude * s;

    binormal.x -= q * w.dir.x * w.dir.y * k * w.amplitude * s;
    binormal.y += w.dir.y * k * w.amplitude * c;
    binormal.z -= q * w.dir.y * w.dir.y * k * w.amplitude * s;

    crestSum += std::max(0.0f, s) * w.steepness;
  }

  // Blend local ripple grid height at xz.
  const float u = clampf(xz.x / worldExtent_ + 0.5f, 0.0f, 0.999f);
  const float v = clampf(xz.y / worldExtent_ + 0.5f, 0.0f, 0.999f);
  const int gx = static_cast<int>(u * static_cast<float>(gridSize_ - 1));
  const int gy = static_cast<int>(v * static_cast<float>(gridSize_ - 1));
  disp.y += rippleHeightAt(gx, gy);

  WaterSample out;
  out.displacedPos = disp;
  out.normal = normalize(cross(binormal, tangent));
  if (out.normal.y < 0.0f) out.normal = -out.normal;
  out.foamMask = clampf(crestSum * 0.75f + std::fabs(rippleHeightAt(gx, gy)) * 2.0f, 0.0f, 1.0f);
  return out;
}

float WaterSimulation::evaluateCaustics(const Vec2& xz, float depth, float timeSeconds) const {
  const float d = std::max(0.0f, depth);
  const float c1 = noiseWorley2D(xz.x * 1.4f + timeSeconds * 0.45f, xz.y * 1.4f - timeSeconds * 0.35f, 51u);
  const float c2 = noiseWorley2D(xz.x * 2.3f - timeSeconds * 0.30f, xz.y * 2.3f + timeSeconds * 0.50f, 97u);
  const float ridge = std::pow(clampf(std::min(c1, c2) * 1.35f, 0.0f, 1.0f), 3.2f);
  const float depthAtten = std::exp(-d * 0.35f);
  return clampf(ridge * depthAtten * 2.2f, 0.0f, 2.0f);
}

float WaterSimulation::computeBuoyancyForce(const Vec3& bodyPos, float bodyVolume,
                                            float waterDensity, float timeSeconds) const {
  const WaterSample surf = evaluateGerstner(Vec2{bodyPos.x, bodyPos.z}, timeSeconds);
  const float submergence = clampf((surf.displacedPos.y - bodyPos.y) + 0.5f, 0.0f, 1.0f);
  constexpr float kGravity = 9.81f;
  return std::max(0.0f, waterDensity * std::max(0.0f, bodyVolume) * submergence * kGravity);
}

void WaterSimulation::addRippleImpulse(int gx, int gy, float strength) {
  if (gx <= 0 || gy <= 0 || gx >= gridSize_ - 1 || gy >= gridSize_ - 1) return;
  currHeight_[static_cast<std::size_t>(gy) * gridSize_ + gx] += clampf(strength, -2.0f, 2.0f);
}

void WaterSimulation::spawnSplash(const Vec3& worldPos, float intensity) {
  const float power = clampf(intensity, 0.2f, 5.0f);
  for (int i = 0; i < 6; ++i) {
    const float ang = (static_cast<float>(i) / 6.0f) * 2.0f * kPi;
    WaterSplash sp;
    sp.position = worldPos;
    sp.velocity = Vec3{std::cos(ang) * power * 1.1f, power * 2.4f, std::sin(ang) * power * 1.1f};
    sp.lifeSeconds = 0.0f;
    sp.maxLife = 0.7f;
    splashes_.push_back(sp);
  }
}

void WaterSimulation::step(float dtSeconds) {
  const float dt = clampf(dtSeconds, 0.0f, 0.05f);
  if (dt <= kEpsilon) return;

  // 2D damped wave equation PDE step.
  std::vector<float> next(currHeight_.size(), 0.0f);
  constexpr float kWaveSpeed = 0.42f;
  constexpr float kDamping = 0.985f;
  for (int y = 1; y < gridSize_ - 1; ++y) {
    for (int x = 1; x < gridSize_ - 1; ++x) {
      const std::size_t idx = static_cast<std::size_t>(y) * gridSize_ + x;
      const float laplacian = currHeight_[idx - 1] + currHeight_[idx + 1] +
                              currHeight_[idx - gridSize_] + currHeight_[idx + gridSize_] -
                              4.0f * currHeight_[idx];
      next[idx] = (2.0f * currHeight_[idx] - prevHeight_[idx] + kWaveSpeed * laplacian) * kDamping;
    }
  }
  prevHeight_.swap(currHeight_);
  currHeight_.swap(next);

  // Update splash droplets under gravity.
  for (auto& sp : splashes_) {
    sp.velocity.y -= 9.81f * dt;
    sp.position += sp.velocity * dt;
    sp.lifeSeconds += dt;
  }
  splashes_.erase(
      std::remove_if(splashes_.begin(), splashes_.end(),
                     [](const WaterSplash& s) { return s.lifeSeconds >= s.maxLife; }),
      splashes_.end());
}

float WaterSimulation::rippleHeightAt(int gx, int gy) const {
  const int cx = std::clamp(gx, 0, gridSize_ - 1);
  const int cy = std::clamp(gy, 0, gridSize_ - 1);
  return currHeight_[static_cast<std::size_t>(cy) * gridSize_ + cx];
}

// ---------------------------------------------------------------------------
// Terrain Materials & Physics (Sand, Gravel, Dirt, Grass)
// ---------------------------------------------------------------------------

GroundPhysicsResponse evaluateGroundPhysics(GroundMaterialType type, const Vec3& worldPos,
                                            float bodyMassKg, float wetness,
                                            const Vec3& windDir, float timeSeconds) {
  GroundPhysicsResponse out;
  const float mass = std::max(1.0f, bodyMassKg);
  const float w = clampf(wetness, 0.0f, 1.0f);
  const float grain = noiseFbm2D(worldPos.x * 0.8f, worldPos.z * 0.8f, 3, 303u) * 0.5f + 0.5f;

  switch (type) {
    case GroundMaterialType::Sand:
      out.frictionCoeff = lerpf(0.62f, 0.78f, w);  // damp sand compacts slightly
      out.sinkDepthMeters = clampf((mass / 1200.0f) * lerpf(0.08f, 0.03f, w), 0.005f, 0.16f);
      out.dragMultiplier = 1.38f;
      out.surfaceAlbedo = lerp(Vec3{0.76f, 0.67f, 0.48f}, Vec3{0.52f, 0.45f, 0.30f}, w);
      break;
    case GroundMaterialType::Gravel:
      out.frictionCoeff = lerpf(0.70f, 0.58f, w);
      out.sinkDepthMeters = clampf((mass / 1600.0f) * 0.03f, 0.002f, 0.06f);
      out.dragMultiplier = 1.18f;
      out.surfaceAlbedo = lerp(Vec3{0.44f, 0.43f, 0.42f}, Vec3{0.26f, 0.25f, 0.25f}, w);
      break;
    case GroundMaterialType::Dirt:
      out.frictionCoeff = lerpf(0.84f, 0.34f, w);  // wet dirt turns slick mud
      out.sinkDepthMeters = clampf((mass / 1000.0f) * lerpf(0.01f, 0.12f, w), 0.002f, 0.18f);
      out.dragMultiplier = lerpf(1.05f, 1.65f, w);
      out.surfaceAlbedo = lerp(Vec3{0.34f, 0.25f, 0.17f}, Vec3{0.16f, 0.11f, 0.07f}, w);
      break;
    case GroundMaterialType::Grass: {
      out.frictionCoeff = lerpf(0.78f, 0.48f, w);
      out.sinkDepthMeters = 0.008f;
      out.dragMultiplier = 1.08f;
      const float gust = std::sin(timeSeconds * 2.6f + worldPos.x * 0.7f + worldPos.z * 0.5f) * 0.5f + 0.5f;
      const Vec3 wn = length(windDir) > kEpsilon ? normalize(windDir) : Vec3{1.0f, 0.0f, 0.0f};
      out.grassWindBend = wn * (0.18f + 0.22f * gust * grain);
      out.surfaceAlbedo = lerp(Vec3{0.18f, 0.42f, 0.14f}, Vec3{0.11f, 0.28f, 0.09f}, w);
      break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Weather Particles (Rain, Snow, Mud)
// ---------------------------------------------------------------------------

WeatherParticleSystem::WeatherParticleSystem(WeatherParticleKind kind, int count)
    : kind_(kind) {
  const int n = std::clamp(count, 1, 2048);
  particles_.resize(static_cast<std::size_t>(n));
  for (int i = 0; i < n; ++i) {
    const float fx = static_cast<float>((i * 37) % 100) / 10.0f - 5.0f;
    const float fz = static_cast<float>((i * 73) % 100) / 10.0f - 5.0f;
    const float fy = 2.0f + static_cast<float>(i % 20) * 0.4f;
    WeatherParticle& p = particles_[static_cast<std::size_t>(i)];
    p.position = Vec3{fx, fy, fz};
    if (kind_ == WeatherParticleKind::Rain) {
      p.velocity = Vec3{0.0f, -9.5f, 0.0f};
      p.size = 0.02f;
    } else if (kind_ == WeatherParticleKind::Snow) {
      p.velocity = Vec3{0.2f, -1.2f, -0.1f};
      p.size = 0.045f;
    } else {
      // Mud splatter launched upward then falling under heavy gravity.
      p.position.y = 0.2f;
      p.velocity = Vec3{(fx * 0.4f), 3.2f, (fz * 0.4f)};
      p.size = 0.06f;
    }
  }
}

void WeatherParticleSystem::step(float dtSeconds, const Vec3& windVelocity, float groundY) {
  const float dt = clampf(dtSeconds, 0.0f, 0.1f);
  for (auto& p : particles_) {
    if (p.impacted) continue;
    if (kind_ == WeatherParticleKind::Rain) {
      p.velocity.y -= 9.81f * dt;
      p.velocity.x = lerpf(p.velocity.x, windVelocity.x * 0.45f, dt * 2.0f);
      p.velocity.z = lerpf(p.velocity.z, windVelocity.z * 0.45f, dt * 2.0f);
    } else if (kind_ == WeatherParticleKind::Snow) {
      p.velocity.y = std::max(-1.6f, p.velocity.y - 0.8f * dt);
      const float flutter = std::sin(p.position.y * 3.0f + p.position.x) * 0.5f;
      p.velocity.x = windVelocity.x * 0.85f + flutter;
      p.velocity.z = windVelocity.z * 0.85f;
    } else {
      // Mud clumps follow ballistic drag.
      p.velocity.y -= 12.5f * dt;
      p.velocity *= std::max(0.0f, 1.0f - 0.4f * dt);
    }
    p.position += p.velocity * dt;
    if (p.position.y <= groundY) {
      p.position.y = groundY;
      p.velocity = Vec3{0.0f, 0.0f, 0.0f};
      p.impacted = true;
    }
  }
}

int WeatherParticleSystem::impactedCount() const {
  int c = 0;
  for (const auto& p : particles_) {
    if (p.impacted) ++c;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Volumetric Smoke/Fog, Heat Haze, Fresnel Rim & Emissive
// ---------------------------------------------------------------------------

VolumetricResult raymarchVolumetricFogSmoke(const Vec3& rayOrigin, const Vec3& rayDir,
                                            float maxDist, const Vec3& lightDir,
                                            const Vec3& lightColor, float density,
                                            float anisotropyG, float timeSeconds, int steps) {
  VolumetricResult res;
  const int n = std::clamp(steps, 2, 64);
  const float dist = std::max(0.1f, maxDist);
  const float stepSize = dist / static_cast<float>(n);
  const Vec3 rd = normalize(rayDir);
  const Vec3 toLight = normalize(-lightDir);
  const float phase = henyeyGreenstein(dot(rd, toLight), clampf(anisotropyG, -0.85f, 0.85f));
  const float baseDens = std::max(0.0f, density);

  for (int i = 0; i < n; ++i) {
    const float t = (static_cast<float>(i) + 0.5f) * stepSize;
    const Vec3 p = rayOrigin + rd * t;
    const float swirl = noisePerlin3D(p.x * 0.35f + timeSeconds * 0.2f,
                                      p.y * 0.35f - timeSeconds * 0.35f,
                                      p.z * 0.35f, 404u) * 0.5f + 0.5f;
    const float heightFalloff = std::exp(-std::max(0.0f, p.y) * 0.18f);
    const float localDens = baseDens * (0.4f + 0.6f * swirl) * heightFalloff;
    const float ext = std::exp(-localDens * stepSize);
    const Vec3 scatter = lightColor * (localDens * stepSize * (0.25f + phase));
    res.inScattered += scatter * res.transmittance;
    res.transmittance *= ext;
    if (res.transmittance < 0.01f) break;
  }
  return res;
}

Vec2 computeHeatHazeOffset(const Vec2& uv, float timeSeconds, float intensity) {
  const float str = clampf(intensity, 0.0f, 0.1f);
  const float dx = noiseSimplex2D(uv.x * 9.0f, uv.y * 9.0f - timeSeconds * 3.2f, 601u);
  const float dy = noiseSimplex2D(uv.x * 9.0f + 13.7f, uv.y * 9.0f - timeSeconds * 3.8f, 607u);
  return Vec2{dx * str, dy * str};
}

Vec3 computeFresnelRimAndEmissive(const Vec3& normal, const Vec3& viewDir,
                                  const Vec3& rimColor, float rimPower, float rimStrength,
                                  const Vec3& emissiveColor, float emissiveIntensity) {
  const float ndotv = clampf(dot(normalize(normal), normalize(viewDir)), 0.0f, 1.0f);
  const float rim = std::pow(1.0f - ndotv, std::max(0.5f, rimPower)) * std::max(0.0f, rimStrength);
  return rimColor * rim + emissiveColor * std::max(0.0f, emissiveIntensity);
}

// ---------------------------------------------------------------------------
// Scanned Assets (LOD + Instancing), POM, Tessellation, Clipping Planes
// ---------------------------------------------------------------------------

const Mesh& ScannedAssetLod::selectLod(float distanceMeters) const {
  if (distanceMeters < 12.0f) return lod0;
  if (distanceMeters < 32.0f) return lod1;
  return lod2;
}

ScannedAssetLod buildScannedAssetLods(const Mesh& source, int maxTrianglesBudget) {
  ScannedAssetLod asset;
  const int budget = std::max(1, maxTrianglesBudget);
  const int srcTris = static_cast<int>(source.triangleCount());
  const int lod0Stride = srcTris > budget ? std::max(1, (srcTris + budget - 1) / budget) : 1;
  asset.lod0 = decimateStride(source, lod0Stride);
  asset.lod1 = decimateStride(asset.lod0, 2);
  asset.lod2 = decimateStride(asset.lod0, 4);
  return asset;
}

Vec2 computeParallaxOcclusionUv(const Vec2& uv, const Vec3& viewDirTangentSpace,
                                const Texture2D& heightMap, float heightScale,
                                int minLayers, int maxLayers) {
  const Vec3 v = normalize(viewDirTangentSpace);
  const int minL = std::clamp(minLayers, 2, 32);
  const int maxL = std::clamp(maxLayers, minL, 64);
  const float numLayers = lerpf(static_cast<float>(maxL), static_cast<float>(minL),
                                clampf(std::fabs(v.z), 0.0f, 1.0f));
  const float layerDepth = 1.0f / numLayers;
  const float safeZ = std::max(0.15f, std::fabs(v.z));
  const Vec2 deltaUv{(v.x / safeZ) * clampf(heightScale, 0.0f, 0.25f) / numLayers,
                     (v.y / safeZ) * clampf(heightScale, 0.0f, 0.25f) / numLayers};

  Vec2 curUv = uv;
  float curLayerDepth = 0.0f;
  float mapDepth = 1.0f - heightMap.sampleScalar(curUv);
  Vec2 prevUv = curUv;
  float prevDepth = mapDepth;

  for (int i = 0; i < maxL && curLayerDepth < mapDepth; ++i) {
    prevUv = curUv;
    prevDepth = mapDepth;
    curUv.x -= deltaUv.x;
    curUv.y -= deltaUv.y;
    curLayerDepth += layerDepth;
    mapDepth = 1.0f - heightMap.sampleScalar(curUv);
  }

  // Linear occlusion interpolation between bracketing layers.
  const float afterDepth = mapDepth - curLayerDepth;
  const float beforeDepth = prevDepth - (curLayerDepth - layerDepth);
  const float denom = afterDepth - beforeDepth;
  const float weight = std::fabs(denom) > kEpsilon ? clampf(afterDepth / denom, 0.0f, 1.0f) : 0.5f;
  return Vec2{lerpf(curUv.x, prevUv.x, weight), lerpf(curUv.y, prevUv.y, weight)};
}

Mesh tessellateAndDisplace(const Mesh& input, const Texture2D& displacementMap,
                           float displacementScale, int subdivisions) {
  Mesh current = input;
  const int levels = std::clamp(subdivisions, 0, 3);
  for (int lvl = 0; lvl < levels; ++lvl) {
    Mesh next;
    next.name = current.name;
    for (std::size_t i = 0; i + 2 < current.indices.size(); i += 3) {
      const Vertex& v0 = current.vertices[current.indices[i]];
      const Vertex& v1 = current.vertices[current.indices[i + 1]];
      const Vertex& v2 = current.vertices[current.indices[i + 2]];
      const Vertex m01 = lerpVertex(v0, v1, 0.5f);
      const Vertex m12 = lerpVertex(v1, v2, 0.5f);
      const Vertex m20 = lerpVertex(v2, v0, 0.5f);
      const std::uint32_t base = static_cast<std::uint32_t>(next.vertices.size());
      next.vertices.insert(next.vertices.end(), {v0, v1, v2, m01, m12, m20});
      next.indices.insert(next.indices.end(), {
          base + 0, base + 3, base + 5,
          base + 3, base + 1, base + 4,
          base + 5, base + 4, base + 2,
          base + 3, base + 4, base + 5,
      });
    }
    current = std::move(next);
  }

  // Displace vertices along their normals using the displacement map.
  if (std::fabs(displacementScale) > kEpsilon) {
    for (Vertex& v : current.vertices) {
      const float h = displacementMap.sampleScalar(v.uv) - 0.5f;
      v.position += normalize(v.normal) * (h * displacementScale);
    }
    current.recomputeNormals();
  }
  return current;
}

Mesh clipMeshByPlane(const Mesh& input, const Vec3& planeNormal, float planeD) {
  Mesh out;
  out.name = input.name + "_clipped";
  const Vec3 n = normalize(planeNormal);
  auto eval = [&](const Vertex& v) -> float { return dot(n, v.position) + planeD; };

  for (std::size_t i = 0; i + 2 < input.indices.size(); i += 3) {
    const Vertex poly[3] = {
        input.vertices[input.indices[i]],
        input.vertices[input.indices[i + 1]],
        input.vertices[input.indices[i + 2]],
    };
    std::vector<Vertex> clipped;
    for (int e = 0; e < 3; ++e) {
      const Vertex& a = poly[e];
      const Vertex& b = poly[(e + 1) % 3];
      const float da = eval(a);
      const float db = eval(b);
      const bool inA = da >= 0.0f;
      const bool inB = db >= 0.0f;
      if (inA && inB) {
        clipped.push_back(b);
      } else if (inA && !inB) {
        const float t = da / (da - db + kEpsilon);
        clipped.push_back(lerpVertex(a, b, clampf(t, 0.0f, 1.0f)));
      } else if (!inA && inB) {
        const float t = da / (da - db + kEpsilon);
        clipped.push_back(lerpVertex(a, b, clampf(t, 0.0f, 1.0f)));
        clipped.push_back(b);
      }
    }
    if (clipped.size() >= 3) {
      const std::uint32_t base = static_cast<std::uint32_t>(out.vertices.size());
      for (const Vertex& v : clipped) out.vertices.push_back(v);
      for (std::size_t k = 1; k + 1 < clipped.size(); ++k) {
        out.indices.push_back(base);
        out.indices.push_back(base + static_cast<std::uint32_t>(k));
        out.indices.push_back(base + static_cast<std::uint32_t>(k + 1));
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// AI Perception Component (APC)
// ---------------------------------------------------------------------------

AiPerceptionComponent::AiPerceptionComponent(const ApcConfig& cfg) : cfg_(cfg) {}

void AiPerceptionComponent::perceive(const Vec3& agentPos, const Vec3& agentForward,
                                     const std::vector<PerceptionStimulus>& stimuli,
                                     float dtSeconds) {
  const float dt = std::max(0.0f, dtSeconds);
  const Vec3 fwd = normalize(agentForward);

  // Decay existing memories.
  for (auto& m : memory_) {
    m.ageSeconds += dt;
    m.confidence = clampf(m.confidence - cfg_.memoryDecayPerSec * dt, 0.0f, 1.0f);
  }
  memory_.erase(
      std::remove_if(memory_.begin(), memory_.end(),
                     [](const PerceptionMemoryEntry& m) { return m.confidence <= 0.01f; }),
      memory_.end());

  // Process incoming stimuli.
  for (const auto& s : stimuli) {
    const Vec3 toTarget = s.position - agentPos;
    const float dist = length(toTarget);
    float detectedConf = 0.0f;

    if (cfg_.useSimplifiedFallback) {
      // Simplified low-budget fallback: radius-only proximity check.
      if (dist <= cfg_.sightRange) {
        detectedConf = clampf((1.0f - dist / std::max(1.0f, cfg_.sightRange)) * s.strength, 0.0f, 1.0f);
      }
    } else {
      switch (s.sense) {
        case SenseKind::Sight: {
          if (!s.lineOfSightBlocked && dist <= cfg_.sightRange) {
            const float cosAngle = dist > kEpsilon ? dot(fwd, toTarget / dist) : 1.0f;
            if (cosAngle >= cfg_.sightHalfFovCos) {
              detectedConf = clampf((1.0f - dist / std::max(1.0f, cfg_.sightRange)) * s.strength, 0.0f, 1.0f);
            }
          }
          break;
        }
        case SenseKind::Sound: {
          if (dist <= cfg_.soundRange) {
            const float atten = 1.0f - dist / std::max(1.0f, cfg_.soundRange);
            detectedConf = clampf(atten * s.strength, 0.0f, 1.0f);
          }
          break;
        }
        case SenseKind::Touch: {
          if (dist <= cfg_.touchRange) {
            detectedConf = 1.0f;
          }
          break;
        }
        case SenseKind::Smell: {
          if (dist <= cfg_.smellRange) {
            const float atten = 1.0f - dist / std::max(1.0f, cfg_.smellRange);
            detectedConf = clampf(atten * s.strength * 0.85f, 0.0f, 1.0f);
          }
          break;
        }
      }
    }

    if (detectedConf <= 0.01f) continue;

    bool updated = false;
    for (auto& m : memory_) {
      if (m.targetId == s.targetId) {
        m.lastKnownPos = s.position;
        if (detectedConf >= m.confidence) {
          m.confidence = detectedConf;
          m.strongestSense = s.sense;
        }
        m.ageSeconds = 0.0f;
        updated = true;
        break;
      }
    }
    if (!updated) {
      memory_.push_back(PerceptionMemoryEntry{s.targetId, s.position, s.sense, detectedConf, 0.0f});
    }
  }
}

const PerceptionMemoryEntry* AiPerceptionComponent::findTarget(std::uint32_t targetId) const {
  for (const auto& m : memory_) {
    if (m.targetId == targetId) return &m;
  }
  return nullptr;
}

}  // namespace tsbe
