#include "tsbe/lighting_gi.hpp"

#include <algorithm>
#include <cmath>
#include <limits>

namespace tsbe {
namespace {

constexpr float kTwoPi = 2.0f * kPi;

inline Vec3 equirectToDir(float u, float v) {
  const float theta = u * kTwoPi;
  const float phi = v * kPi;
  const float sp = std::sin(phi);
  return Vec3{sp * std::cos(theta), std::cos(phi), sp * std::sin(theta)};
}

inline Vec2 dirToEquirect(const Vec3& d) {
  const Vec3 n = normalize(d);
  float u = std::atan2(n.z, n.x) / kTwoPi;
  if (u < 0.0f) u += 1.0f;
  const float v = std::acos(clampf(n.y, -1.0f, 1.0f)) / kPi;
  return Vec2{clampf(u, 0.0f, 0.99999f), clampf(v, 0.0f, 0.99999f)};
}

inline Vec3 sampleBilinear2d(const std::vector<Vec3>& img, int w, int h, const Vec2& uv) {
  if (img.empty() || w <= 0 || h <= 0) return Vec3{0.0f, 0.0f, 0.0f};
  const float fx = clampf(uv.x, 0.0f, 1.0f) * static_cast<float>(w - 1);
  const float fy = clampf(uv.y, 0.0f, 1.0f) * static_cast<float>(h - 1);
  const int x0 = static_cast<int>(std::floor(fx));
  const int y0 = static_cast<int>(std::floor(fy));
  const int x1 = std::min(x0 + 1, w - 1);
  const int y1 = std::min(y0 + 1, h - 1);
  const float tx = fx - static_cast<float>(x0);
  const float ty = fy - static_cast<float>(y0);
  const Vec3 c00 = img[static_cast<std::size_t>(y0) * w + x0];
  const Vec3 c10 = img[static_cast<std::size_t>(y0) * w + x1];
  const Vec3 c01 = img[static_cast<std::size_t>(y1) * w + x0];
  const Vec3 c11 = img[static_cast<std::size_t>(y1) * w + x1];
  return lerp(lerp(c00, c10, tx), lerp(c01, c11, tx), ty);
}

inline float srgbToLinearChannel(std::uint8_t c) {
  const float s = static_cast<float>(c) / 255.0f;
  return s <= 0.04045f ? s / 12.92f : std::pow((s + 0.055f) / 1.055f, 2.4f);
}

inline Vec3 rgbaToLinear(const Rgba& px) {
  return Vec3{srgbToLinearChannel(px.r), srgbToLinearChannel(px.g), srgbToLinearChannel(px.b)};
}

inline float edge2d(const Vec2& a, const Vec2& b, const Vec2& c) {
  return (c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x);
}

inline Vec3 evaluateSkyRadiance(const Vec3& dir, const Vec3& zenith, const Vec3& horizon,
                                const Vec3& ground, const Vec3& sunDir, const Vec3& sunColor) {
  const Vec3 d = normalize(dir);
  const Vec3 s = normalize(-sunDir);  // direction toward sun
  Vec3 base;
  if (d.y >= 0.0f) {
    const float t = std::pow(clampf(d.y, 0.0f, 1.0f), 0.55f);
    base = lerp(horizon, zenith, t);
  } else {
    const float t = std::pow(clampf(-d.y, 0.0f, 1.0f), 0.5f);
    base = lerp(horizon * 0.6f, ground, t);
  }
  const float sunDot = clampf(dot(d, s), 0.0f, 1.0f);
  const float sunDisk = std::pow(sunDot, 48.0f) * 2.4f + std::pow(sunDot, 6.0f) * 0.25f;
  return base + sunColor * sunDisk;
}

inline float radicalInverseVdC(std::uint32_t bits) {
  bits = (bits << 16u) | (bits >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
  return static_cast<float>(bits) * 2.3283064365386963e-10f;
}

inline Vec2 hammersley(std::uint32_t i, std::uint32_t n) {
  return Vec2{static_cast<float>(i) / static_cast<float>(n), radicalInverseVdC(i)};
}

inline Vec3 importanceSampleGgx(const Vec2& xi, const Vec3& n, float roughness) {
  const float a = roughness * roughness;
  const float phi = kTwoPi * xi.x;
  const float cosTheta = std::sqrt((1.0f - xi.y) / (1.0f + (a * a - 1.0f) * xi.y + kEpsilon));
  const float sinTheta = std::sqrt(std::max(0.0f, 1.0f - cosTheta * cosTheta));
  const Vec3 hLocal{std::cos(phi) * sinTheta, std::sin(phi) * sinTheta, cosTheta};
  const Vec3 up = std::fabs(n.y) < 0.999f ? Vec3{0.0f, 1.0f, 0.0f} : Vec3{1.0f, 0.0f, 0.0f};
  const Vec3 tangent = normalize(cross(up, n));
  const Vec3 bitangent = cross(n, tangent);
  return normalize(tangent * hLocal.x + bitangent * hLocal.y + n * hLocal.z);
}

inline float geometrySchlickGgxIbl(float ndotv, float roughness) {
  const float k = (roughness * roughness) * 0.5f;
  return ndotv / (ndotv * (1.0f - k) + k + kEpsilon);
}

inline float geometrySmithIbl(float ndotv, float ndotl, float roughness) {
  return geometrySchlickGgxIbl(ndotv, roughness) * geometrySchlickGgxIbl(ndotl, roughness);
}

}  // namespace

// ---------------------------------------------------------------------------
// Cascaded Shadow Maps (CSM)
// ---------------------------------------------------------------------------

CascadedShadowMap::CascadedShadowMap(int cascadeCount, int resolution) {
  const int count = std::clamp(cascadeCount, 1, 4);
  resolution_ = std::clamp(resolution, 16, 1024);
  cascades_.resize(static_cast<std::size_t>(count));
  for (auto& c : cascades_) {
    c.resolution = resolution_;
    c.depth.assign(static_cast<std::size_t>(resolution_) * resolution_, 1.0f);
  }
}

const CascadeSlice& CascadedShadowMap::cascade(int idx) const {
  const int clamped = std::clamp(idx, 0, static_cast<int>(cascades_.size()) - 1);
  return cascades_[static_cast<std::size_t>(clamped)];
}

void CascadedShadowMap::updateSplits(const Camera& camera, const Vec3& lightDir, float lambda) {
  const int count = static_cast<int>(cascades_.size());
  const float n = std::max(camera.nearPlane, 0.01f);
  const float f = std::max(camera.farPlane, n + 1.0f);
  const float l = clampf(lambda, 0.0f, 1.0f);

  const Vec3 lDir = normalize(lightDir);
  const Vec3 upHint = std::fabs(lDir.y) > 0.98f ? Vec3{0.0f, 0.0f, 1.0f} : Vec3{0.0f, 1.0f, 0.0f};
  const Vec3 camPos = camera.eye();
  const Vec3 camFwd = camera.forward();
  const float tanHalfFov = std::tan(radians(camera.fovYDegrees) * 0.5f);

  float prevSplit = n;
  for (int i = 0; i < count; ++i) {
    const float p = static_cast<float>(i + 1) / static_cast<float>(count);
    const float logSplit = n * std::pow(f / n, p);
    const float uniSplit = n + (f - n) * p;
    const float splitFar = lerpf(uniSplit, logSplit, l);

    auto& slice = cascades_[static_cast<std::size_t>(i)];
    slice.splitNear = prevSplit;
    slice.splitFar = splitFar;

    // Bounding sphere around the camera sub-frustum slice.
    const float sliceCenterDist = 0.5f * (prevSplit + splitFar);
    const Vec3 center = camPos + camFwd * sliceCenterDist;
    const float halfLen = 0.5f * (splitFar - prevSplit);
    const float farHalfHeight = splitFar * tanHalfFov * 1.4f;
    const float radius = std::ceil(std::sqrt(halfLen * halfLen + farHalfHeight * farHalfHeight) * 4.0f) * 0.25f;

    // Build light view matrix centered at origin, then snap `center` to exact
    // shadow-map texel increments to completely suppress shadow swimming.
    const Mat4 lightViewNoSnap = Mat4::lookAt(Vec3{0.0f, 0.0f, 0.0f}, lDir, upHint);
    const float worldUnitsPerTexel = (2.0f * radius) / static_cast<float>(resolution_);
    Vec3 centerLS = lightViewNoSnap.transformPoint(center);
    if (worldUnitsPerTexel > kEpsilon) {
      centerLS.x = std::floor(centerLS.x / worldUnitsPerTexel) * worldUnitsPerTexel;
      centerLS.y = std::floor(centerLS.y / worldUnitsPerTexel) * worldUnitsPerTexel;
    }

    // Reconstruct snapped world center along light axes.
    const Vec3 right = Vec3{lightViewNoSnap.at(0, 0), lightViewNoSnap.at(0, 1), lightViewNoSnap.at(0, 2)};
    const Vec3 up = Vec3{lightViewNoSnap.at(1, 0), lightViewNoSnap.at(1, 1), lightViewNoSnap.at(1, 2)};
    const Vec3 back = Vec3{lightViewNoSnap.at(2, 0), lightViewNoSnap.at(2, 1), lightViewNoSnap.at(2, 2)};
    const Vec3 snappedCenter = right * centerLS.x + up * centerLS.y + back * centerLS.z;

    const float backOff = radius * 2.5f;
    const Mat4 lightView = Mat4::lookAt(snappedCenter - lDir * backOff, snappedCenter, upHint);
    const Mat4 lightProj = Mat4::orthographic(-radius, radius, -radius, radius, 0.05f, backOff + radius * 2.0f);
    slice.lightViewProj = lightProj * lightView;
    prevSplit = splitFar;
  }
}

void CascadedShadowMap::clearDepth() {
  for (auto& c : cascades_) {
    std::fill(c.depth.begin(), c.depth.end(), 1.0f);
  }
}

void CascadedShadowMap::rasterizeOccluder(const Mesh& mesh, const Mat4& model) {
  if (mesh.empty()) return;
  for (auto& slice : cascades_) {
    const Mat4 mvp = slice.lightViewProj * model;
    const int res = slice.resolution;
    const float fres = static_cast<float>(res);

    for (std::size_t i = 0; i + 2 < mesh.indices.size(); i += 3) {
      const Vec4 c0 = mvp * Vec4(mesh.vertices[mesh.indices[i]].position, 1.0f);
      const Vec4 c1 = mvp * Vec4(mesh.vertices[mesh.indices[i + 1]].position, 1.0f);
      const Vec4 c2 = mvp * Vec4(mesh.vertices[mesh.indices[i + 2]].position, 1.0f);
      if (std::fabs(c0.w) < kEpsilon || std::fabs(c1.w) < kEpsilon || std::fabs(c2.w) < kEpsilon) {
        continue;
      }
      const Vec3 ndc0{c0.x / c0.w, c0.y / c0.w, c0.z / c0.w};
      const Vec3 ndc1{c1.x / c1.w, c1.y / c1.w, c1.z / c1.w};
      const Vec3 ndc2{c2.x / c2.w, c2.y / c2.w, c2.z / c2.w};

      const Vec2 s0{(ndc0.x * 0.5f + 0.5f) * fres, (0.5f - ndc0.y * 0.5f) * fres};
      const Vec2 s1{(ndc1.x * 0.5f + 0.5f) * fres, (0.5f - ndc1.y * 0.5f) * fres};
      const Vec2 s2{(ndc2.x * 0.5f + 0.5f) * fres, (0.5f - ndc2.y * 0.5f) * fres};

      const float z0 = ndc0.z * 0.5f + 0.5f;
      const float z1 = ndc1.z * 0.5f + 0.5f;
      const float z2 = ndc2.z * 0.5f + 0.5f;

      float area = edge2d(s0, s1, s2);
      if (std::fabs(area) < 1e-5f) continue;

      const int minX = std::max(0, static_cast<int>(std::floor(std::min({s0.x, s1.x, s2.x}))));
      const int maxX = std::min(res - 1, static_cast<int>(std::ceil(std::max({s0.x, s1.x, s2.x}))));
      const int minY = std::max(0, static_cast<int>(std::floor(std::min({s0.y, s1.y, s2.y}))));
      const int maxY = std::min(res - 1, static_cast<int>(std::ceil(std::max({s0.y, s1.y, s2.y}))));

      const float invArea = 1.0f / area;
      for (int y = minY; y <= maxY; ++y) {
        for (int x = minX; x <= maxX; ++x) {
          const Vec2 p{static_cast<float>(x) + 0.5f, static_cast<float>(y) + 0.5f};
          const float w0 = edge2d(s1, s2, p) * invArea;
          const float w1 = edge2d(s2, s0, p) * invArea;
          const float w2 = edge2d(s0, s1, p) * invArea;
          if (w0 >= -1e-4f && w1 >= -1e-4f && w2 >= -1e-4f) {
            const float z = w0 * z0 + w1 * z1 + w2 * z2;
            if (z >= 0.0f && z <= 1.0f) {
              float& dst = slice.depth[static_cast<std::size_t>(y) * res + x];
              if (z < dst) dst = z;
            }
          }
        }
      }
    }
  }
}

float CascadedShadowMap::sampleVisibility(const Vec3& worldPos, float viewDepth,
                                          ShadowFilterMode filter, float bias) const {
  if (cascades_.empty()) return 1.0f;
  int cascadeIdx = static_cast<int>(cascades_.size()) - 1;
  for (int i = 0; i < static_cast<int>(cascades_.size()); ++i) {
    if (viewDepth <= cascades_[static_cast<std::size_t>(i)].splitFar) {
      cascadeIdx = i;
      break;
    }
  }
  const CascadeSlice& slice = cascades_[static_cast<std::size_t>(cascadeIdx)];
  const Vec4 clip = slice.lightViewProj * Vec4(worldPos, 1.0f);
  if (std::fabs(clip.w) < kEpsilon) return 1.0f;
  const Vec3 ndc{clip.x / clip.w, clip.y / clip.w, clip.z / clip.w};
  const float u = ndc.x * 0.5f + 0.5f;
  const float v = 0.5f - ndc.y * 0.5f;
  const float z = ndc.z * 0.5f + 0.5f;
  if (u < 0.0f || u > 1.0f || v < 0.0f || v > 1.0f || z < 0.0f || z > 1.0f) {
    return 1.0f;
  }

  const int res = slice.resolution;
  const int cx = std::clamp(static_cast<int>(u * static_cast<float>(res)), 0, res - 1);
  const int cy = std::clamp(static_cast<int>(v * static_cast<float>(res)), 0, res - 1);
  const float compareZ = z - std::max(0.0f, bias);

  auto testTexel = [&](int tx, int ty) -> float {
    const int sx = std::clamp(tx, 0, res - 1);
    const int sy = std::clamp(ty, 0, res - 1);
    return compareZ <= slice.depth[static_cast<std::size_t>(sy) * res + sx] ? 1.0f : 0.0f;
  };

  if (filter == ShadowFilterMode::Hard) {
    return testTexel(cx, cy);
  }
  if (filter == ShadowFilterMode::Pcf) {
    float sum = 0.0f;
    for (int dy = -1; dy <= 1; ++dy) {
      for (int dx = -1; dx <= 1; ++dx) {
        sum += testTexel(cx + dx, cy + dy);
      }
    }
    return sum / 9.0f;
  }
  // PCFSoft: 5x5 tent-weighted kernel for smooth penumbra.
  static constexpr float kTent[5] = {1.0f, 2.0f, 3.0f, 2.0f, 1.0f};
  float weighted = 0.0f;
  float totalWeight = 0.0f;
  for (int dy = -2; dy <= 2; ++dy) {
    for (int dx = -2; dx <= 2; ++dx) {
      const float w = kTent[dx + 2] * kTent[dy + 2];
      weighted += w * testTexel(cx + dx, cy + dy);
      totalWeight += w;
    }
  }
  return totalWeight > 0.0f ? weighted / totalWeight : 1.0f;
}

// ---------------------------------------------------------------------------
// Image-Based Lighting (IBL)
// ---------------------------------------------------------------------------

IblEnvironment::IblEnvironment() {
  irradiance_.assign(static_cast<std::size_t>(kIrradianceW) * kIrradianceH, Vec3{0.0f, 0.0f, 0.0f});
  for (int m = 0; m < kSpecMips; ++m) {
    const int w = std::max(4, 32 >> m);
    const int h = std::max(2, 16 >> m);
    prefiltered_[static_cast<std::size_t>(m)].assign(static_cast<std::size_t>(w) * h, Vec3{0.0f, 0.0f, 0.0f});
  }
  brdfLut_.assign(static_cast<std::size_t>(kLutSize) * kLutSize, Vec2{1.0f, 0.0f});
}

void IblEnvironment::bakeProceduralSky(const Vec3& zenithColor, const Vec3& horizonColor,
                                       const Vec3& groundColor, const Vec3& sunDir,
                                       const Vec3& sunColor) {
  // 1. Cosine-weighted irradiance map.
  for (int y = 0; y < kIrradianceH; ++y) {
    const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(kIrradianceH);
    for (int x = 0; x < kIrradianceW; ++x) {
      const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(kIrradianceW);
      const Vec3 n = equirectToDir(u, v);
      const Vec3 up = std::fabs(n.y) < 0.99f ? Vec3{0.0f, 1.0f, 0.0f} : Vec3{1.0f, 0.0f, 0.0f};
      const Vec3 right = normalize(cross(up, n));
      const Vec3 fwd = cross(n, right);
      Vec3 accum{0.0f, 0.0f, 0.0f};
      float weightSum = 0.0f;
      constexpr int kSamples = 24;
      for (int s = 0; s < kSamples; ++s) {
        const Vec2 xi = hammersley(static_cast<std::uint32_t>(s), kSamples);
        const float phi = xi.x * kTwoPi;
        const float cosTheta = std::sqrt(1.0f - xi.y);
        const float sinTheta = std::sqrt(xi.y);
        const Vec3 dir = normalize(right * (std::cos(phi) * sinTheta) +
                                   fwd * (std::sin(phi) * sinTheta) + n * cosTheta);
        accum += evaluateSkyRadiance(dir, zenithColor, horizonColor, groundColor, sunDir, sunColor) * cosTheta;
        weightSum += cosTheta;
      }
      irradiance_[static_cast<std::size_t>(y) * kIrradianceW + x] =
          weightSum > kEpsilon ? accum / weightSum : horizonColor;
    }
  }

  // 2. Roughness-prefiltered specular mip pyramid.
  for (int m = 0; m < kSpecMips; ++m) {
    const int w = std::max(4, 32 >> m);
    const int h = std::max(2, 16 >> m);
    const float roughness = static_cast<float>(m) / static_cast<float>(kSpecMips - 1);
    auto& dst = prefiltered_[static_cast<std::size_t>(m)];
    dst.assign(static_cast<std::size_t>(w) * h, Vec3{0.0f, 0.0f, 0.0f});
    for (int y = 0; y < h; ++y) {
      const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h);
      for (int x = 0; x < w; ++x) {
        const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w);
        const Vec3 n = equirectToDir(u, v);
        const Vec3 r = n;
        Vec3 accum{0.0f, 0.0f, 0.0f};
        float totalW = 0.0f;
        constexpr int kSpecSamples = 16;
        for (int s = 0; s < kSpecSamples; ++s) {
          const Vec2 xi = hammersley(static_cast<std::uint32_t>(s), kSpecSamples);
          const Vec3 hVec = importanceSampleGgx(xi, n, std::max(roughness, 0.04f));
          const Vec3 l = normalize(hVec * (2.0f * dot(r, hVec)) - r);
          const float ndotl = std::max(dot(n, l), 0.0f);
          if (ndotl > 0.0f) {
            accum += evaluateSkyRadiance(l, zenithColor, horizonColor, groundColor, sunDir, sunColor) * ndotl;
            totalW += ndotl;
          }
        }
        dst[static_cast<std::size_t>(y) * w + x] = totalW > kEpsilon ? accum / totalW : horizonColor;
      }
    }
  }

  // 3. Split-sum GGX BRDF integration LUT.
  for (int y = 0; y < kLutSize; ++y) {
    const float roughness = clampf((static_cast<float>(y) + 0.5f) / static_cast<float>(kLutSize), 0.04f, 1.0f);
    for (int x = 0; x < kLutSize; ++x) {
      const float ndotv = clampf((static_cast<float>(x) + 0.5f) / static_cast<float>(kLutSize), 0.02f, 1.0f);
      const Vec3 v{std::sqrt(std::max(0.0f, 1.0f - ndotv * ndotv)), 0.0f, ndotv};
      const Vec3 n{0.0f, 0.0f, 1.0f};
      float aSum = 0.0f;
      float bSum = 0.0f;
      constexpr int kLutSamples = 24;
      for (int s = 0; s < kLutSamples; ++s) {
        const Vec2 xi = hammersley(static_cast<std::uint32_t>(s), kLutSamples);
        const Vec3 h = importanceSampleGgx(xi, n, roughness);
        const Vec3 l = normalize(h * (2.0f * dot(v, h)) - v);
        const float ndotl = std::max(l.z, 0.0f);
        const float ndoth = std::max(h.z, 0.0f);
        const float vdoth = std::max(dot(v, h), 0.0f);
        if (ndotl > 0.0f && ndoth > kEpsilon) {
          const float g = geometrySmithIbl(ndotv, ndotl, roughness);
          const float gVis = (g * vdoth) / (ndoth * ndotv + kEpsilon);
          const float fc = std::pow(1.0f - vdoth, 5.0f);
          aSum += (1.0f - fc) * gVis;
          bSum += fc * gVis;
        }
      }
      brdfLut_[static_cast<std::size_t>(y) * kLutSize + x] =
          Vec2{clampf(aSum / static_cast<float>(kLutSamples), 0.0f, 1.0f),
               clampf(bSum / static_cast<float>(kLutSamples), 0.0f, 1.0f)};
    }
  }

  baked_ = true;
}

Vec3 IblEnvironment::sampleIrradiance(const Vec3& dir) const {
  if (!baked_) return Vec3{0.0f, 0.0f, 0.0f};
  return sampleBilinear2d(irradiance_, kIrradianceW, kIrradianceH, dirToEquirect(dir));
}

Vec3 IblEnvironment::samplePrefilteredSpecular(const Vec3& reflDir, float roughness) const {
  if (!baked_) return Vec3{0.0f, 0.0f, 0.0f};
  const Vec2 uv = dirToEquirect(reflDir);
  const float mipF = clampf(roughness, 0.0f, 1.0f) * static_cast<float>(kSpecMips - 1);
  const int m0 = std::clamp(static_cast<int>(std::floor(mipF)), 0, kSpecMips - 1);
  const int m1 = std::min(m0 + 1, kSpecMips - 1);
  const float t = mipF - static_cast<float>(m0);
  const int w0 = std::max(4, 32 >> m0);
  const int h0 = std::max(2, 16 >> m0);
  const int w1 = std::max(4, 32 >> m1);
  const int h1 = std::max(2, 16 >> m1);
  const Vec3 s0 = sampleBilinear2d(prefiltered_[static_cast<std::size_t>(m0)], w0, h0, uv);
  const Vec3 s1 = sampleBilinear2d(prefiltered_[static_cast<std::size_t>(m1)], w1, h1, uv);
  return lerp(s0, s1, t);
}

Vec2 IblEnvironment::sampleBrdfLut(float ndotv, float roughness) const {
  const float fx = clampf(ndotv, 0.0f, 1.0f) * static_cast<float>(kLutSize - 1);
  const float fy = clampf(roughness, 0.0f, 1.0f) * static_cast<float>(kLutSize - 1);
  const int x0 = std::clamp(static_cast<int>(std::floor(fx)), 0, kLutSize - 1);
  const int y0 = std::clamp(static_cast<int>(std::floor(fy)), 0, kLutSize - 1);
  const int x1 = std::min(x0 + 1, kLutSize - 1);
  const int y1 = std::min(y0 + 1, kLutSize - 1);
  const float tx = fx - static_cast<float>(x0);
  const float ty = fy - static_cast<float>(y0);
  const Vec2 a = brdfLut_[static_cast<std::size_t>(y0) * kLutSize + x0];
  const Vec2 b = brdfLut_[static_cast<std::size_t>(y0) * kLutSize + x1];
  const Vec2 c = brdfLut_[static_cast<std::size_t>(y1) * kLutSize + x0];
  const Vec2 d = brdfLut_[static_cast<std::size_t>(y1) * kLutSize + x1];
  const Vec2 ab{lerpf(a.x, b.x, tx), lerpf(a.y, b.y, tx)};
  const Vec2 cd{lerpf(c.x, d.x, tx), lerpf(c.y, d.y, tx)};
  return Vec2{lerpf(ab.x, cd.x, ty), lerpf(ab.y, cd.y, ty)};
}

Vec3 IblEnvironment::evaluate(const Vec3& n, const Vec3& v, const Vec3& albedo, float metallic,
                              float roughness, float fallbackAmbient) const {
  if (!baked_) {
    return pbrAmbient(n, v, albedo, metallic, roughness, fallbackAmbient);
  }
  const Vec3 N = normalize(n);
  const Vec3 V = normalize(v);
  const float ndotv = clampf(dot(N, V), 0.001f, 1.0f);
  const float metal = clampf(metallic, 0.0f, 1.0f);
  const float rough = clampf(roughness, 0.04f, 1.0f);
  const Vec3 f0 = lerp(Vec3{kPbrDielectricF0, kPbrDielectricF0, kPbrDielectricF0}, albedo, metal);
  const Vec3 kS = f0 + (max(Vec3{1.0f - rough, 1.0f - rough, 1.0f - rough}, f0) - f0) *
                           std::pow(1.0f - ndotv, 5.0f);
  const Vec3 kD = (Vec3{1.0f, 1.0f, 1.0f} - kS) * (1.0f - metal);
  const Vec3 diffuse = sampleIrradiance(N) * albedo * kD;
  const Vec3 r = normalize(reflect(-V, N));
  const Vec3 prefiltered = samplePrefilteredSpecular(r, rough);
  const Vec2 brdf = sampleBrdfLut(ndotv, rough);
  const Vec3 specular = prefiltered * (f0 * brdf.x + Vec3{brdf.y, brdf.y, brdf.y});
  return diffuse + specular;
}

// ---------------------------------------------------------------------------
// L2 Spherical Harmonics Light Probe & Grid
// ---------------------------------------------------------------------------

void ShL2Probe::clear() {
  for (auto& c : coeffs) c = Vec3{0.0f, 0.0f, 0.0f};
}

void ShL2Probe::accumulateDirectional(const Vec3& dir, const Vec3& radiance, float weight) {
  const Vec3 d = normalize(dir);
  const float x = d.x, y = d.y, z = d.z;
  const float basis[9] = {
      0.282095f,
      0.488603f * y,
      0.488603f * z,
      0.488603f * x,
      1.092548f * x * y,
      1.092548f * y * z,
      0.315392f * (3.0f * z * z - 1.0f),
      1.092548f * x * z,
      0.546274f * (x * x - y * y),
  };
  for (int i = 0; i < 9; ++i) {
    coeffs[static_cast<std::size_t>(i)] += radiance * (basis[i] * weight);
  }
}

Vec3 ShL2Probe::evaluateIrradiance(const Vec3& normal) const {
  const Vec3 n = normalize(normal);
  const float x = n.x, y = n.y, z = n.z;
  // Ramamoorthi & Hanrahan irradiance convolution weights (A0=pi, A1=2pi/3, A2=pi/4).
  constexpr float c0 = 3.141593f * 0.282095f;
  constexpr float c1 = 2.094395f * 0.488603f;
  constexpr float c2a = 0.785398f * 1.092548f;
  constexpr float c2b = 0.785398f * 0.315392f;
  constexpr float c2c = 0.785398f * 0.546274f;

  Vec3 out = coeffs[0] * c0 +
             coeffs[1] * (c1 * y) +
             coeffs[2] * (c1 * z) +
             coeffs[3] * (c1 * x) +
             coeffs[4] * (c2a * x * y) +
             coeffs[5] * (c2a * y * z) +
             coeffs[6] * (c2b * (3.0f * z * z - 1.0f)) +
             coeffs[7] * (c2a * x * z) +
             coeffs[8] * (c2c * (x * x - y * y));
  return max(out, Vec3{0.0f, 0.0f, 0.0f});
}

LightProbeGrid::LightProbeGrid(int nx, int ny, int nz, const Vec3& minBounds,
                               const Vec3& maxBounds)
    : nx_(std::max(1, nx)),
      ny_(std::max(1, ny)),
      nz_(std::max(1, nz)),
      minBounds_(minBounds),
      maxBounds_(maxBounds) {
  probes_.resize(static_cast<std::size_t>(nx_) * ny_ * nz_);
}

ShL2Probe& LightProbeGrid::at(int x, int y, int z) {
  const int cx = std::clamp(x, 0, nx_ - 1);
  const int cy = std::clamp(y, 0, ny_ - 1);
  const int cz = std::clamp(z, 0, nz_ - 1);
  return probes_[static_cast<std::size_t>((cz * ny_ + cy) * nx_ + cx)];
}

const ShL2Probe& LightProbeGrid::at(int x, int y, int z) const {
  const int cx = std::clamp(x, 0, nx_ - 1);
  const int cy = std::clamp(y, 0, ny_ - 1);
  const int cz = std::clamp(z, 0, nz_ - 1);
  return probes_[static_cast<std::size_t>((cz * ny_ + cy) * nx_ + cx)];
}

Vec3 LightProbeGrid::sampleTrilinear(const Vec3& worldPos, const Vec3& normal) const {
  auto axisCoord = [](float val, float lo, float hi, int n) -> float {
    if (n <= 1 || hi - lo <= kEpsilon) return 0.0f;
    return clampf((val - lo) / (hi - lo), 0.0f, 1.0f) * static_cast<float>(n - 1);
  };
  const float fx = axisCoord(worldPos.x, minBounds_.x, maxBounds_.x, nx_);
  const float fy = axisCoord(worldPos.y, minBounds_.y, maxBounds_.y, ny_);
  const float fz = axisCoord(worldPos.z, minBounds_.z, maxBounds_.z, nz_);
  const int x0 = static_cast<int>(std::floor(fx));
  const int y0 = static_cast<int>(std::floor(fy));
  const int z0 = static_cast<int>(std::floor(fz));
  const int x1 = std::min(x0 + 1, nx_ - 1);
  const int y1 = std::min(y0 + 1, ny_ - 1);
  const int z1 = std::min(z0 + 1, nz_ - 1);
  const float tx = fx - static_cast<float>(x0);
  const float ty = fy - static_cast<float>(y0);
  const float tz = fz - static_cast<float>(z0);

  const Vec3 c000 = at(x0, y0, z0).evaluateIrradiance(normal);
  const Vec3 c100 = at(x1, y0, z0).evaluateIrradiance(normal);
  const Vec3 c010 = at(x0, y1, z0).evaluateIrradiance(normal);
  const Vec3 c110 = at(x1, y1, z0).evaluateIrradiance(normal);
  const Vec3 c001 = at(x0, y0, z1).evaluateIrradiance(normal);
  const Vec3 c101 = at(x1, y0, z1).evaluateIrradiance(normal);
  const Vec3 c011 = at(x0, y1, z1).evaluateIrradiance(normal);
  const Vec3 c111 = at(x1, y1, z1).evaluateIrradiance(normal);

  const Vec3 c00 = lerp(c000, c100, tx);
  const Vec3 c10 = lerp(c010, c110, tx);
  const Vec3 c01 = lerp(c001, c101, tx);
  const Vec3 c11 = lerp(c011, c111, tx);
  return lerp(lerp(c00, c10, ty), lerp(c01, c11, ty), tz);
}

// ---------------------------------------------------------------------------
// Offline Baked GI Lightmap
// ---------------------------------------------------------------------------

BakedLightmap::BakedLightmap(int width, int height)
    : width_(std::clamp(width, 4, 1024)), height_(std::clamp(height, 4, 1024)) {
  texels_.assign(static_cast<std::size_t>(width_) * height_, Vec3{0.0f, 0.0f, 0.0f});
}

void BakedLightmap::bakeSimpleHemisphere(const Vec3& skyColor, const Vec3& groundColor,
                                         const Vec3& sunDir, const Vec3& sunColor) {
  const Vec3 toSun = normalize(-sunDir);
  for (int y = 0; y < height_; ++y) {
    const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(height_);
    for (int x = 0; x < width_; ++x) {
      const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(width_);
      const Vec3 surfNormal = equirectToDir(u, v);
      const float hemi = surfNormal.y * 0.5f + 0.5f;
      const Vec3 bounce = lerp(groundColor, skyColor, hemi);
      const float direct = std::max(dot(surfNormal, toSun), 0.0f);
      texels_[static_cast<std::size_t>(y) * width_ + x] = bounce * 0.65f + sunColor * (direct * 0.75f);
    }
  }
  baked_ = true;
}

Vec3 BakedLightmap::sample(const Vec2& uv) const {
  if (!baked_) return Vec3{0.0f, 0.0f, 0.0f};
  return sampleBilinear2d(texels_, width_, height_, uv);
}

// ---------------------------------------------------------------------------
// Contact Shadows, SSR, and Desktop RT Reflections with SSR Fallback
// ---------------------------------------------------------------------------

float computeContactShadow(const Framebuffer& fb, int px, int py,
                           const Vec2& screenLightDir, int maxSteps, float thickness) {
  if (px < 0 || py < 0 || px >= fb.width() || py >= fb.height()) return 1.0f;
  const float baseDepth = fb.depth(px, py);
  if (baseDepth >= 0.9999f) return 1.0f;

  const float dirLen = std::sqrt(screenLightDir.x * screenLightDir.x +
                                 screenLightDir.y * screenLightDir.y);
  if (dirLen < kEpsilon) return 1.0f;
  const Vec2 stepDir{screenLightDir.x / dirLen, screenLightDir.y / dirLen};
  const int steps = std::clamp(maxSteps, 1, 32);
  const float thick = std::max(thickness, 1e-4f);

  for (int s = 1; s <= steps; ++s) {
    const int sx = static_cast<int>(std::round(static_cast<float>(px) + stepDir.x * static_cast<float>(s)));
    const int sy = static_cast<int>(std::round(static_cast<float>(py) + stepDir.y * static_cast<float>(s)));
    if (sx < 0 || sy < 0 || sx >= fb.width() || sy >= fb.height()) break;
    const float sampleDepth = fb.depth(sx, sy);
    const float delta = baseDepth - sampleDepth;
    if (delta > 0.0005f && delta < thick) {
      const float fade = 1.0f - (static_cast<float>(s) / static_cast<float>(steps + 1));
      return clampf(1.0f - fade * 0.85f, 0.15f, 1.0f);
    }
  }
  return 1.0f;
}

ReflectionResult traceScreenSpaceReflection(const Framebuffer& fb, int px, int py,
                                            const Vec2& screenReflDir, int maxSteps) {
  ReflectionResult res;
  res.backendUsed = "SSR";
  if (px < 0 || py < 0 || px >= fb.width() || py >= fb.height()) return res;
  const float startDepth = fb.depth(px, py);
  if (startDepth >= 0.9999f) return res;

  const float dirLen = std::sqrt(screenReflDir.x * screenReflDir.x +
                                 screenReflDir.y * screenReflDir.y);
  if (dirLen < kEpsilon) return res;
  const Vec2 step{screenReflDir.x / dirLen, screenReflDir.y / dirLen};
  const int steps = std::clamp(maxSteps, 1, 64);

  for (int s = 2; s <= steps; ++s) {
    const int sx = static_cast<int>(std::round(static_cast<float>(px) + step.x * static_cast<float>(s)));
    const int sy = static_cast<int>(std::round(static_cast<float>(py) + step.y * static_cast<float>(s)));
    if (sx < 0 || sy < 0 || sx >= fb.width() || sy >= fb.height()) break;
    const float d = fb.depth(sx, sy);
    if (d < 0.9999f && d <= startDepth + 0.04f) {
      res.hit = true;
      res.color = rgbaToLinear(fb.pixel(sx, sy));
      const float edgeX = std::min(static_cast<float>(sx), static_cast<float>(fb.width() - 1 - sx)) /
                          std::max(1.0f, static_cast<float>(fb.width()) * 0.15f);
      const float edgeY = std::min(static_cast<float>(sy), static_cast<float>(fb.height() - 1 - sy)) /
                          std::max(1.0f, static_cast<float>(fb.height()) * 0.15f);
      const float distFade = 1.0f - static_cast<float>(s) / static_cast<float>(steps + 1);
      res.confidence = clampf(std::min({1.0f, edgeX, edgeY}) * distFade, 0.05f, 1.0f);
      return res;
    }
  }
  return res;
}

ReflectionResult traceReflectionWithFallback(bool desktopRayTracingSupported,
                                             const Vec3& origin, const Vec3& reflDir,
                                             const std::vector<RtSphere>& rtScene,
                                             const Framebuffer& fb, int px, int py,
                                             const Vec2& screenReflDir) {
  if (desktopRayTracingSupported && !rtScene.empty()) {
    const Vec3 d = normalize(reflDir);
    float bestT = std::numeric_limits<float>::max();
    const RtSphere* bestSphere = nullptr;
    for (const auto& sp : rtScene) {
      if (sp.radius <= kEpsilon) continue;
      const Vec3 oc = origin - sp.center;
      const float b = dot(oc, d);
      const float c = dot(oc, oc) - sp.radius * sp.radius;
      const float disc = b * b - c;
      if (disc >= 0.0f) {
        const float t = -b - std::sqrt(disc);
        if (t > 0.001f && t < bestT) {
          bestT = t;
          bestSphere = &sp;
        }
      }
    }
    if (bestSphere != nullptr) {
      ReflectionResult out;
      out.hit = true;
      out.color = bestSphere->color;
      out.confidence = 1.0f;
      out.backendUsed = "RT";
      return out;
    }
  }
  // Explicit fallback to SSR when RT is unavailable (mobile / non-RT GPU) or misses.
  return traceScreenSpaceReflection(fb, px, py, screenReflDir);
}

}  // namespace tsbe
