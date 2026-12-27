#include "tsbe/post_process.hpp"

#include <algorithm>
#include <cmath>

namespace tsbe {
namespace {

inline float luma(const Vec3& c) {
  return 0.2126f * c.x + 0.7152f * c.y + 0.0722f * c.z;
}

inline Vec3 sampleBilinearHdr(const HdrBuffer& buf, float u, float v) {
  const float fx = clampf(u, 0.0f, 1.0f) * static_cast<float>(buf.width() - 1);
  const float fy = clampf(v, 0.0f, 1.0f) * static_cast<float>(buf.height() - 1);
  const int x0 = std::clamp(static_cast<int>(std::floor(fx)), 0, buf.width() - 1);
  const int y0 = std::clamp(static_cast<int>(std::floor(fy)), 0, buf.height() - 1);
  const int x1 = std::min(x0 + 1, buf.width() - 1);
  const int y1 = std::min(y0 + 1, buf.height() - 1);
  const float tx = fx - static_cast<float>(x0);
  const float ty = fy - static_cast<float>(y0);
  const Vec3 c00 = buf.color(x0, y0);
  const Vec3 c10 = buf.color(x1, y0);
  const Vec3 c01 = buf.color(x0, y1);
  const Vec3 c11 = buf.color(x1, y1);
  return lerp(lerp(c00, c10, tx), lerp(c01, c11, tx), ty);
}

inline float deterministicGrainHash(int x, int y, std::uint32_t frame) {
  std::uint32_t h = static_cast<std::uint32_t>(x) * 374761393u +
                    static_cast<std::uint32_t>(y) * 668265263u +
                    frame * 2246822519u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h ^= (h >> 16u);
  return (static_cast<float>(h & 0xFFFFu) / 65535.0f) * 2.0f - 1.0f;
}

}  // namespace

// ---------------------------------------------------------------------------
// Backend Fallback Chain
// ---------------------------------------------------------------------------

RendererFallbackReport resolveBackendFallbackChain(const DeviceCapabilities& caps) {
  RendererFallbackReport r;
  r.msaaSupported = caps.msaaSupported;
  r.rayTracingSupported = caps.rayTracingSupported && (caps.tier == GpuBudgetTier::DesktopUltra);
  r.maxTrianglesPerModel = caps.tier == GpuBudgetTier::LowEndMobile ? 40000
                           : caps.tier == GpuBudgetTier::MaliG57    ? 100000
                                                                    : 500000;

  if (caps.vulkan13Ext && caps.vulkan11) {
    r.activeBackend = "Vulkan 1.3 ext";
    r.fallbackLog.push_back("Selected Vulkan 1.3 extensions (dynamic_rendering + synchronization2)");
    return r;
  }
  r.fallbackLog.push_back("Vulkan 1.3 ext unavailable -> trying Vulkan 1.1 core");
  if (caps.vulkan11) {
    r.activeBackend = "Vulkan 1.1";
    r.fallbackLog.push_back("Selected Vulkan 1.1 core");
    return r;
  }
  r.fallbackLog.push_back("Vulkan 1.1 unavailable -> trying OpenGL 3.2");
  if (caps.openGl32) {
    r.activeBackend = "OpenGL 3.2";
    r.fallbackLog.push_back("Selected OpenGL 3.2 desktop fallback");
    return r;
  }
  r.fallbackLog.push_back("OpenGL 3.2 unavailable -> trying GLES 3.0");
  if (caps.gles30) {
    r.activeBackend = "GLES 3.0";
    r.fallbackLog.push_back("Selected GLES 3.0 mobile fallback");
    return r;
  }
  r.fallbackLog.push_back("GLES 3.0 unavailable -> falling back to Software PBR");
  r.activeBackend = "Software PBR";
  return r;
}

// ---------------------------------------------------------------------------
// HdrBuffer
// ---------------------------------------------------------------------------

HdrBuffer::HdrBuffer(int width, int height)
    : width_(std::clamp(width, 1, 4096)), height_(std::clamp(height, 1, 4096)) {
  const std::size_t n = static_cast<std::size_t>(width_) * height_;
  color_.assign(n, Vec3{0.0f, 0.0f, 0.0f});
  depth_.assign(n, 1.0f);
  velocity_.assign(n, Vec2{0.0f, 0.0f});
}

void HdrBuffer::clear(const Vec3& color, float depthVal) {
  std::fill(color_.begin(), color_.end(), color);
  std::fill(depth_.begin(), depth_.end(), depthVal);
  std::fill(velocity_.begin(), velocity_.end(), Vec2{0.0f, 0.0f});
}

Vec3& HdrBuffer::color(int x, int y) {
  const int cx = std::clamp(x, 0, width_ - 1);
  const int cy = std::clamp(y, 0, height_ - 1);
  return color_[static_cast<std::size_t>(cy) * width_ + cx];
}

const Vec3& HdrBuffer::color(int x, int y) const {
  const int cx = std::clamp(x, 0, width_ - 1);
  const int cy = std::clamp(y, 0, height_ - 1);
  return color_[static_cast<std::size_t>(cy) * width_ + cx];
}

float& HdrBuffer::depth(int x, int y) {
  const int cx = std::clamp(x, 0, width_ - 1);
  const int cy = std::clamp(y, 0, height_ - 1);
  return depth_[static_cast<std::size_t>(cy) * width_ + cx];
}

float HdrBuffer::depth(int x, int y) const {
  const int cx = std::clamp(x, 0, width_ - 1);
  const int cy = std::clamp(y, 0, height_ - 1);
  return depth_[static_cast<std::size_t>(cy) * width_ + cx];
}

Vec2& HdrBuffer::velocity(int x, int y) {
  const int cx = std::clamp(x, 0, width_ - 1);
  const int cy = std::clamp(y, 0, height_ - 1);
  return velocity_[static_cast<std::size_t>(cy) * width_ + cx];
}

const Vec2& HdrBuffer::velocity(int x, int y) const {
  const int cx = std::clamp(x, 0, width_ - 1);
  const int cy = std::clamp(y, 0, height_ - 1);
  return velocity_[static_cast<std::size_t>(cy) * width_ + cx];
}

// ---------------------------------------------------------------------------
// 3D Color LUT
// ---------------------------------------------------------------------------

ColorLut3D::ColorLut3D(int size) : size_(std::clamp(size, 2, 32)) {
  table_.resize(static_cast<std::size_t>(size_) * size_ * size_);
  buildIdentity();
}

void ColorLut3D::buildIdentity() {
  const float inv = 1.0f / static_cast<float>(size_ - 1);
  for (int b = 0; b < size_; ++b) {
    for (int g = 0; g < size_; ++g) {
      for (int r = 0; r < size_; ++r) {
        const std::size_t idx = static_cast<std::size_t>((b * size_ + g) * size_ + r);
        table_[idx] = Vec3{r * inv, g * inv, b * inv};
      }
    }
  }
}

void ColorLut3D::buildFilmicWarmContrast(float contrast, float warmth) {
  const float inv = 1.0f / static_cast<float>(size_ - 1);
  for (int b = 0; b < size_; ++b) {
    for (int g = 0; g < size_; ++g) {
      for (int r = 0; r < size_; ++r) {
        const Vec3 base{r * inv, g * inv, b * inv};
        Vec3 c{
            clampf((base.x - 0.5f) * contrast + 0.5f + warmth, 0.0f, 1.0f),
            clampf((base.y - 0.5f) * contrast + 0.5f + warmth * 0.35f, 0.0f, 1.0f),
            clampf((base.z - 0.5f) * contrast + 0.5f - warmth * 0.5f, 0.0f, 1.0f),
        };
        const std::size_t idx = static_cast<std::size_t>((b * size_ + g) * size_ + r);
        table_[idx] = c;
      }
    }
  }
}

Vec3 ColorLut3D::sample(const Vec3& rgb) const {
  const float scale = static_cast<float>(size_ - 1);
  const float fr = clampf(rgb.x, 0.0f, 1.0f) * scale;
  const float fg = clampf(rgb.y, 0.0f, 1.0f) * scale;
  const float fb = clampf(rgb.z, 0.0f, 1.0f) * scale;
  const int r0 = std::clamp(static_cast<int>(std::floor(fr)), 0, size_ - 1);
  const int g0 = std::clamp(static_cast<int>(std::floor(fg)), 0, size_ - 1);
  const int b0 = std::clamp(static_cast<int>(std::floor(fb)), 0, size_ - 1);
  const int r1 = std::min(r0 + 1, size_ - 1);
  const int g1 = std::min(g0 + 1, size_ - 1);
  const int b1 = std::min(b0 + 1, size_ - 1);
  const float tr = fr - static_cast<float>(r0);
  const float tg = fg - static_cast<float>(g0);
  const float tb = fb - static_cast<float>(b0);

  auto at = [&](int r, int g, int b) -> const Vec3& {
    return table_[static_cast<std::size_t>((b * size_ + g) * size_ + r)];
  };

  const Vec3 c00 = lerp(at(r0, g0, b0), at(r1, g0, b0), tr);
  const Vec3 c10 = lerp(at(r0, g1, b0), at(r1, g1, b0), tr);
  const Vec3 c01 = lerp(at(r0, g0, b1), at(r1, g0, b1), tr);
  const Vec3 c11 = lerp(at(r0, g1, b1), at(r1, g1, b1), tr);
  return lerp(lerp(c00, c10, tg), lerp(c01, c11, tg), tb);
}

// ---------------------------------------------------------------------------
// Tone Mapping
// ---------------------------------------------------------------------------

Vec3 acesFilmicToneMap(const Vec3& hdr) {
  auto curve = [](float x) -> float {
    const float v = std::max(0.0f, x);
    constexpr float a = 2.51f;
    constexpr float b = 0.03f;
    constexpr float c = 2.43f;
    constexpr float d = 0.59f;
    constexpr float e = 0.14f;
    return clampf((v * (a * v + b)) / (v * (c * v + d) + e), 0.0f, 1.0f);
  };
  return Vec3{curve(hdr.x), curve(hdr.y), curve(hdr.z)};
}

Vec3 reinhardToneMap(const Vec3& hdr) {
  auto curve = [](float x) -> float {
    const float v = std::max(0.0f, x);
    return v / (1.0f + v);
  };
  return Vec3{curve(hdr.x), curve(hdr.y), curve(hdr.z)};
}

// ---------------------------------------------------------------------------
// Post-Processing Passes
// ---------------------------------------------------------------------------

void applySsaoPass(HdrBuffer& hdr, float radiusPx, float strength) {
  const int w = hdr.width();
  const int h = hdr.height();
  const float rad = clampf(radiusPx, 1.0f, 12.0f);
  const float str = clampf(strength, 0.0f, 1.0f);
  static const Vec2 kOffsets[8] = {
      {1.0f, 0.0f},    {-1.0f, 0.0f},   {0.0f, 1.0f},    {0.0f, -1.0f},
      {0.707f, 0.707f}, {-0.707f, 0.707f}, {0.707f, -0.707f}, {-0.707f, -0.707f},
  };
  std::vector<float> ao(static_cast<std::size_t>(w) * h, 1.0f);
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      const float centerD = hdr.depth(x, y);
      if (centerD >= 0.9999f) continue;
      float occluded = 0.0f;
      for (const auto& o : kOffsets) {
        const int sx = std::clamp(static_cast<int>(std::round(x + o.x * rad)), 0, w - 1);
        const int sy = std::clamp(static_cast<int>(std::round(y + o.y * rad)), 0, h - 1);
        const float sampleD = hdr.depth(sx, sy);
        const float diff = centerD - sampleD;
        if (diff > 0.001f && diff < 0.08f) {
          occluded += 1.0f - (diff / 0.08f) * 0.5f;
        }
      }
      const float factor = 1.0f - (occluded / 8.0f) * str;
      ao[static_cast<std::size_t>(y) * w + x] = clampf(factor, 0.2f, 1.0f);
    }
  }
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      hdr.color(x, y) *= ao[static_cast<std::size_t>(y) * w + x];
    }
  }
}

void applyHdrBloomPass(HdrBuffer& hdr, float threshold, float intensity) {
  const int w = hdr.width();
  const int h = hdr.height();
  const float thresh = std::max(0.05f, threshold);
  const float intens = clampf(intensity, 0.0f, 4.0f);
  if (intens <= kEpsilon) return;

  std::vector<Vec3> bright(static_cast<std::size_t>(w) * h, Vec3{0.0f, 0.0f, 0.0f});
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      const Vec3 c = hdr.color(x, y);
      const float l = luma(c);
      if (l > thresh) {
        const float excess = (l - thresh) / std::max(l, kEpsilon);
        bright[static_cast<std::size_t>(y) * w + x] = c * excess;
      }
    }
  }

  // Separable 5-tap Gaussian blur (horizontal then vertical).
  static constexpr float kKernel[5] = {0.06136f, 0.24477f, 0.38774f, 0.24477f, 0.06136f};
  std::vector<Vec3> tmp(bright.size(), Vec3{0.0f, 0.0f, 0.0f});
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      Vec3 sum{0.0f, 0.0f, 0.0f};
      for (int k = -2; k <= 2; ++k) {
        const int sx = std::clamp(x + k, 0, w - 1);
        sum += bright[static_cast<std::size_t>(y) * w + sx] * kKernel[k + 2];
      }
      tmp[static_cast<std::size_t>(y) * w + x] = sum;
    }
  }
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      Vec3 sum{0.0f, 0.0f, 0.0f};
      for (int k = -2; k <= 2; ++k) {
        const int sy = std::clamp(y + k, 0, h - 1);
        sum += tmp[static_cast<std::size_t>(sy) * w + x] * kKernel[k + 2];
      }
      hdr.color(x, y) += sum * intens;
    }
  }
}

void applySunShaftsPass(HdrBuffer& hdr, const Vec2& sunUv, const Vec3& sunColor, float intensity) {
  const int w = hdr.width();
  const int h = hdr.height();
  const float intens = clampf(intensity, 0.0f, 2.0f);
  if (intens <= kEpsilon) return;
  constexpr int kSamples = 12;
  constexpr float kDecay = 0.88f;

  for (int y = 0; y < h; ++y) {
    const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h);
    for (int x = 0; x < w; ++x) {
      const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w);
      Vec2 cur{u, v};
      const Vec2 delta{(sunUv.x - u) / static_cast<float>(kSamples),
                       (sunUv.y - v) / static_cast<float>(kSamples)};
      float illum = 1.0f;
      float shaft = 0.0f;
      for (int s = 0; s < kSamples; ++s) {
        cur.x += delta.x;
        cur.y += delta.y;
        const int sx = std::clamp(static_cast<int>(cur.x * static_cast<float>(w)), 0, w - 1);
        const int sy = std::clamp(static_cast<int>(cur.y * static_cast<float>(h)), 0, h - 1);
        const float skyVis = hdr.depth(sx, sy) >= 0.999f ? 1.0f : 0.0f;
        shaft += skyVis * illum;
        illum *= kDecay;
      }
      const float dist = std::sqrt((u - sunUv.x) * (u - sunUv.x) + (v - sunUv.y) * (v - sunUv.y));
      const float falloff = clampf(1.0f - dist * 1.25f, 0.0f, 1.0f);
      hdr.color(x, y) += sunColor * ((shaft / static_cast<float>(kSamples)) * falloff * intens);
    }
  }
}

void applyLensFlarePass(HdrBuffer& hdr, float threshold, float intensity) {
  const int w = hdr.width();
  const int h = hdr.height();
  const float intens = clampf(intensity, 0.0f, 2.0f);
  if (intens <= kEpsilon) return;
  const HdrBuffer src = hdr;
  static constexpr float kGhostScales[3] = {0.45f, 0.85f, 1.35f};
  static const Vec3 kGhostTints[3] = {
      {1.0f, 0.85f, 0.65f},
      {0.65f, 0.92f, 1.0f},
      {0.95f, 0.72f, 1.0f},
  };

  for (int y = 0; y < h; ++y) {
    const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h);
    for (int x = 0; x < w; ++x) {
      const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w);
      const Vec2 toCenter{0.5f - u, 0.5f - v};
      Vec3 flare{0.0f, 0.0f, 0.0f};
      for (int g = 0; g < 3; ++g) {
        const float su = clampf(0.5f + toCenter.x * kGhostScales[g], 0.0f, 1.0f);
        const float sv = clampf(0.5f + toCenter.y * kGhostScales[g], 0.0f, 1.0f);
        const Vec3 sample = sampleBilinearHdr(src, su, sv);
        const float l = luma(sample);
        if (l > threshold) {
          flare += sample * kGhostTints[g] * ((l - threshold) / std::max(l, kEpsilon));
        }
      }
      hdr.color(x, y) += flare * (intens * 0.35f);
    }
  }
}

float computeAutofocusDepth(const HdrBuffer& hdr) {
  const int cx = hdr.width() / 2;
  const int cy = hdr.height() / 2;
  float sum = 0.0f;
  int count = 0;
  for (int dy = -2; dy <= 2; ++dy) {
    for (int dx = -2; dx <= 2; ++dx) {
      const int x = std::clamp(cx + dx, 0, hdr.width() - 1);
      const int y = std::clamp(cy + dy, 0, hdr.height() - 1);
      sum += hdr.depth(x, y);
      ++count;
    }
  }
  return count > 0 ? sum / static_cast<float>(count) : 0.5f;
}

void applyDepthOfFieldPass(HdrBuffer& hdr, float focusDepth, float aperture) {
  const int w = hdr.width();
  const int h = hdr.height();
  const float ap = clampf(aperture, 0.0f, 2.0f);
  if (ap <= kEpsilon) return;
  const HdrBuffer src = hdr;
  static const Vec2 kBokehDisk[8] = {
      {1.0f, 0.0f},    {-1.0f, 0.0f},   {0.0f, 1.0f},    {0.0f, -1.0f},
      {0.707f, 0.707f}, {-0.707f, 0.707f}, {0.707f, -0.707f}, {-0.707f, -0.707f},
  };

  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      const float d = src.depth(x, y);
      const float coc = clampf(std::fabs(d - focusDepth) * ap * 18.0f, 0.0f, 4.0f);
      if (coc < 0.25f) continue;
      Vec3 accum = src.color(x, y);
      float weight = 1.0f;
      for (const auto& tap : kBokehDisk) {
        const float su = (static_cast<float>(x) + tap.x * coc + 0.5f) / static_cast<float>(w);
        const float sv = (static_cast<float>(y) + tap.y * coc + 0.5f) / static_cast<float>(h);
        accum += sampleBilinearHdr(src, su, sv);
        weight += 1.0f;
      }
      hdr.color(x, y) = accum / weight;
    }
  }
}

void applyMotionBlurPass(HdrBuffer& hdr, const Vec2& cameraVelocity, float strength) {
  const int w = hdr.width();
  const int h = hdr.height();
  const float str = clampf(strength, 0.0f, 2.0f);
  if (str <= kEpsilon) return;
  const HdrBuffer src = hdr;
  constexpr int kTaps = 5;

  for (int y = 0; y < h; ++y) {
    const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h);
    for (int x = 0; x < w; ++x) {
      const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w);
      const Vec2 objVel = src.velocity(x, y);
      const Vec2 totalVel{(objVel.x + cameraVelocity.x) * str,
                          (objVel.y + cameraVelocity.y) * str};
      if (std::fabs(totalVel.x) + std::fabs(totalVel.y) < 1e-4f) continue;
      Vec3 accum{0.0f, 0.0f, 0.0f};
      for (int t = 0; t < kTaps; ++t) {
        const float frac = (static_cast<float>(t) / static_cast<float>(kTaps - 1)) - 0.5f;
        accum += sampleBilinearHdr(src, u + totalVel.x * frac, v + totalVel.y * frac);
      }
      hdr.color(x, y) = accum / static_cast<float>(kTaps);
    }
  }
}

void applyTaaPass(HdrBuffer& current, const HdrBuffer& history, float blendAlpha) {
  if (current.width() != history.width() || current.height() != history.height()) return;
  const int w = current.width();
  const int h = current.height();
  const float alpha = clampf(blendAlpha, 0.05f, 1.0f);
  const HdrBuffer curCopy = current;

  for (int y = 0; y < h; ++y) {
    const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h);
    for (int x = 0; x < w; ++x) {
      const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w);
      Vec3 nMin{1e9f, 1e9f, 1e9f};
      Vec3 nMax{-1e9f, -1e9f, -1e9f};
      for (int dy = -1; dy <= 1; ++dy) {
        for (int dx = -1; dx <= 1; ++dx) {
          const Vec3 nb = curCopy.color(x + dx, y + dy);
          nMin = min(nMin, nb);
          nMax = max(nMax, nb);
        }
      }
      const Vec2 vel = curCopy.velocity(x, y);
      const Vec3 hist = sampleBilinearHdr(history, u - vel.x, v - vel.y);
      const Vec3 clampedHist{
          clampf(hist.x, nMin.x, nMax.x),
          clampf(hist.y, nMin.y, nMax.y),
          clampf(hist.z, nMin.z, nMax.z),
      };
      current.color(x, y) = lerp(clampedHist, curCopy.color(x, y), alpha);
    }
  }
}

void applyFxaaPass(HdrBuffer& hdr) {
  const int w = hdr.width();
  const int h = hdr.height();
  const HdrBuffer src = hdr;
  constexpr float kEdgeThreshold = 0.08f;

  for (int y = 1; y < h - 1; ++y) {
    for (int x = 1; x < w - 1; ++x) {
      const Vec3 cM = src.color(x, y);
      const Vec3 cN = src.color(x, y - 1);
      const Vec3 cS = src.color(x, y + 1);
      const Vec3 cW = src.color(x - 1, y);
      const Vec3 cE = src.color(x + 1, y);
      const float lM = luma(cM), lN = luma(cN), lS = luma(cS), lW = luma(cW), lE = luma(cE);
      const float lMin = std::min({lM, lN, lS, lW, lE});
      const float lMax = std::max({lM, lN, lS, lW, lE});
      const float contrast = lMax - lMin;
      if (contrast < kEdgeThreshold) continue;
      const float horiz = std::fabs(lW + lE - 2.0f * lM);
      const float vert = std::fabs(lN + lS - 2.0f * lM);
      const Vec3 edgeAvg = horiz >= vert ? (cW + cE) * 0.5f : (cN + cS) * 0.5f;
      const float blend = clampf(contrast * 0.65f, 0.0f, 0.5f);
      hdr.color(x, y) = lerp(cM, edgeAvg, blend);
    }
  }
}

HdrBuffer resolveMsaaBuffer(const std::vector<HdrBuffer>& subsamples) {
  if (subsamples.empty()) return HdrBuffer(1, 1);
  const int w = subsamples[0].width();
  const int h = subsamples[0].height();
  HdrBuffer out(w, h);
  const float inv = 1.0f / static_cast<float>(subsamples.size());
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      Vec3 c{0.0f, 0.0f, 0.0f};
      float d = 1.0f;
      for (const auto& s : subsamples) {
        if (s.width() == w && s.height() == h) {
          c += s.color(x, y);
          d = std::min(d, s.depth(x, y));
        }
      }
      out.color(x, y) = c * inv;
      out.depth(x, y) = d;
    }
  }
  return out;
}

HdrBuffer downsampleSsaa2x(const HdrBuffer& highRes) {
  const int outW = std::max(1, highRes.width() / 2);
  const int outH = std::max(1, highRes.height() / 2);
  HdrBuffer out(outW, outH);
  for (int y = 0; y < outH; ++y) {
    for (int x = 0; x < outW; ++x) {
      const int sx = x * 2;
      const int sy = y * 2;
      out.color(x, y) = (highRes.color(sx, sy) + highRes.color(sx + 1, sy) +
                         highRes.color(sx, sy + 1) + highRes.color(sx + 1, sy + 1)) * 0.25f;
      out.depth(x, y) = std::min({highRes.depth(sx, sy), highRes.depth(sx + 1, sy),
                                  highRes.depth(sx, sy + 1), highRes.depth(sx + 1, sy + 1)});
    }
  }
  return out;
}

void applyChromaticAberrationPass(HdrBuffer& hdr, float strength) {
  const int w = hdr.width();
  const int h = hdr.height();
  const float str = clampf(strength, 0.0f, 0.08f);
  if (str <= kEpsilon) return;
  const HdrBuffer src = hdr;
  for (int y = 0; y < h; ++y) {
    const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h);
    for (int x = 0; x < w; ++x) {
      const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w);
      const Vec2 dir{u - 0.5f, v - 0.5f};
      const Vec3 rTap = sampleBilinearHdr(src, u + dir.x * str, v + dir.y * str);
      const Vec3 gTap = src.color(x, y);
      const Vec3 bTap = sampleBilinearHdr(src, u - dir.x * str, v - dir.y * str);
      hdr.color(x, y) = Vec3{rTap.x, gTap.y, bTap.z};
    }
  }
}

void applyVignettePass(HdrBuffer& hdr, float strength) {
  const int w = hdr.width();
  const int h = hdr.height();
  const float str = clampf(strength, 0.0f, 1.0f);
  if (str <= kEpsilon) return;
  for (int y = 0; y < h; ++y) {
    const float ny = ((static_cast<float>(y) + 0.5f) / static_cast<float>(h)) * 2.0f - 1.0f;
    for (int x = 0; x < w; ++x) {
      const float nx = ((static_cast<float>(x) + 0.5f) / static_cast<float>(w)) * 2.0f - 1.0f;
      const float r2 = nx * nx + ny * ny;
      const float factor = clampf(1.0f - r2 * 0.5f * str, 0.15f, 1.0f);
      hdr.color(x, y) *= factor;
    }
  }
}

void applyFilmGrainPass(HdrBuffer& hdr, float strength, std::uint32_t frameIndex) {
  const int w = hdr.width();
  const int h = hdr.height();
  const float str = clampf(strength, 0.0f, 0.25f);
  if (str <= kEpsilon) return;
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      const float n = deterministicGrainHash(x, y, frameIndex) * str;
      Vec3 c = hdr.color(x, y);
      c.x = std::max(0.0f, c.x + n);
      c.y = std::max(0.0f, c.y + n);
      c.z = std::max(0.0f, c.z + n);
      hdr.color(x, y) = c;
    }
  }
}

void applyColorGradingPass(HdrBuffer& hdr, const ColorLut3D* lut,
                           const Vec3& lift, const Vec3& gamma, const Vec3& gain) {
  const int w = hdr.width();
  const int h = hdr.height();
  const Vec3 safeGamma{std::max(0.1f, gamma.x), std::max(0.1f, gamma.y), std::max(0.1f, gamma.z)};
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      Vec3 c = hdr.color(x, y);
      c.x = std::pow(clampf(c.x * gain.x + lift.x, 0.0f, 1.0f), 1.0f / safeGamma.x);
      c.y = std::pow(clampf(c.y * gain.y + lift.y, 0.0f, 1.0f), 1.0f / safeGamma.y);
      c.z = std::pow(clampf(c.z * gain.z + lift.z, 0.0f, 1.0f), 1.0f / safeGamma.z);
      if (lut != nullptr) {
        c = lut->sample(c);
      }
      hdr.color(x, y) = c;
    }
  }
}

// ---------------------------------------------------------------------------
// Budget Adaptation & Complete Post Chain
// ---------------------------------------------------------------------------

PostProcessConfig adaptConfigForBudget(const PostProcessConfig& in, bool* degradedOut) {
  PostProcessConfig cfg = in;
  bool degraded = false;
  if (cfg.budgetTier == GpuBudgetTier::LowEndMobile) {
    if (cfg.enableSsao || cfg.enableDof || cfg.enableMotionBlur || cfg.enableSunShafts) {
      degraded = true;
    }
    cfg.enableSsao = false;
    cfg.enableDof = false;
    cfg.enableMotionBlur = false;
    cfg.enableSunShafts = false;
    cfg.enableLensFlare = false;
    if (cfg.aaMode == AntiAliasingMode::Ssaa2x || cfg.aaMode == AntiAliasingMode::Msaa4x) {
      cfg.aaMode = AntiAliasingMode::Fxaa;
      degraded = true;
    }
  } else if (cfg.budgetTier == GpuBudgetTier::MaliG57) {
    // Mali-G57 graceful mobile profile: keep Bloom, FXAA/TAA, ToneMap, Grading; drop SSAA 2x.
    if (cfg.aaMode == AntiAliasingMode::Ssaa2x) {
      cfg.aaMode = AntiAliasingMode::Fxaa;
      degraded = true;
    }
    if ((cfg.aaMode == AntiAliasingMode::Msaa2x || cfg.aaMode == AntiAliasingMode::Msaa4x) &&
        !cfg.msaaHardwareSupported) {
      cfg.aaMode = AntiAliasingMode::Fxaa;
      degraded = true;
    }
  }
  if (degradedOut != nullptr) *degradedOut = degraded;
  return cfg;
}

Framebuffer runPostProcessChain(const HdrBuffer& input, const PostProcessConfig& config,
                                const HdrBuffer* taaHistory, const ColorLut3D* lut,
                                PostProcessDiagnostics* diagOut) {
  bool degraded = false;
  const PostProcessConfig cfg = adaptConfigForBudget(config, &degraded);
  HdrBuffer work = input;

  if (cfg.enableSsao) applySsaoPass(work, cfg.ssaoRadius, cfg.ssaoStrength);
  if (cfg.enableSunShafts) applySunShaftsPass(work, cfg.sunScreenUv, cfg.sunShaftColor, cfg.sunShaftIntensity);
  if (cfg.enableLensFlare) applyLensFlarePass(work, cfg.lensFlareThreshold, cfg.lensFlareIntensity);
  if (cfg.enableBloom) applyHdrBloomPass(work, cfg.bloomThreshold, cfg.bloomIntensity);

  float focusDepth = cfg.dofFocusDepth;
  if (cfg.enableDof) {
    if (cfg.dofAutofocus) focusDepth = computeAutofocusDepth(work);
    applyDepthOfFieldPass(work, focusDepth, cfg.dofAperture);
  }
  if (cfg.enableMotionBlur) {
    applyMotionBlurPass(work, cfg.cameraVelocity, cfg.motionBlurStrength);
  }

  std::string effectiveAa = "None";
  if (cfg.aaMode == AntiAliasingMode::Taa && taaHistory != nullptr) {
    applyTaaPass(work, *taaHistory);
    effectiveAa = "TAA";
  } else if (cfg.aaMode == AntiAliasingMode::Fxaa || cfg.aaMode == AntiAliasingMode::Taa) {
    applyFxaaPass(work);
    effectiveAa = "FXAA";
  } else if (cfg.aaMode == AntiAliasingMode::Msaa2x || cfg.aaMode == AntiAliasingMode::Msaa4x) {
    if (cfg.msaaHardwareSupported) {
      effectiveAa = cfg.aaMode == AntiAliasingMode::Msaa4x ? "MSAA4x" : "MSAA2x";
    } else {
      applyFxaaPass(work);
      effectiveAa = "FXAA (MSAA fallback)";
    }
  } else if (cfg.aaMode == AntiAliasingMode::Ssaa2x) {
    work = downsampleSsaa2x(work);
    effectiveAa = "SSAA2x";
  }

  if (cfg.enableChromaticAberration) {
    applyChromaticAberrationPass(work, cfg.chromaticAberrationStrength);
  }

  // Exposure + Tone Mapping (HDR -> LDR [0, 1]).
  const float exp = std::max(0.05f, cfg.exposure);
  for (int y = 0; y < work.height(); ++y) {
    for (int x = 0; x < work.width(); ++x) {
      const Vec3 exposed = work.color(x, y) * exp;
      work.color(x, y) = cfg.toneMap == ToneMapMode::AcesFilmic ? acesFilmicToneMap(exposed)
                                                                : reinhardToneMap(exposed);
    }
  }

  if (cfg.enableColorGrading) {
    applyColorGradingPass(work, lut, cfg.lift, cfg.gamma, cfg.gain);
  }
  if (cfg.enableVignette) applyVignettePass(work, cfg.vignetteStrength);
  if (cfg.enableFilmGrain) applyFilmGrainPass(work, cfg.filmGrainStrength, cfg.frameIndex);

  Framebuffer fb(work.width(), work.height());
  for (int y = 0; y < work.height(); ++y) {
    for (int x = 0; x < work.width(); ++x) {
      fb.pixel(x, y) = Rgba::fromLinear(work.color(x, y), 1.0f);
      fb.depth(x, y) = work.depth(x, y);
    }
  }

  if (diagOut != nullptr) {
    diagOut->effectiveAa = effectiveAa;
    diagOut->degradedForMobileBudget = degraded;
    diagOut->autofocusDepth = focusDepth;
    diagOut->outputHashFnv1a = fnv1aFramebufferHash(fb);
  }
  return fb;
}

std::uint64_t fnv1aFramebufferHash(const Framebuffer& fb) {
  std::uint64_t hash = 14695981039346656037ULL;
  for (const Rgba& px : fb.colour()) {
    hash ^= px.r;
    hash *= 1099511628211ULL;
    hash ^= px.g;
    hash *= 1099511628211ULL;
    hash ^= px.b;
    hash *= 1099511628211ULL;
  }
  return hash;
}

}  // namespace tsbe
