#include "tsbe/materials_advanced.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>

namespace tsbe {
namespace {

inline std::uint32_t hashInt(std::int32_t x, std::int32_t y, std::int32_t z, std::uint32_t seed) {
  std::uint32_t h = static_cast<std::uint32_t>(x) * 374761393u +
                    static_cast<std::uint32_t>(y) * 668265263u +
                    static_cast<std::uint32_t>(z) * 2147483647u +
                    seed * 1274126177u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  return h ^ (h >> 16u);
}

inline float fade5(float t) {
  return t * t * t * (t * (t * 6.0f - 15.0f) + 10.0f);
}

inline float grad2(std::uint32_t h, float x, float y) {
  switch (h & 7u) {
    case 0: return x + y;
    case 1: return -x + y;
    case 2: return x - y;
    case 3: return -x - y;
    case 4: return x;
    case 5: return -x;
    case 6: return y;
    default: return -y;
  }
}

inline float grad3(std::uint32_t h, float x, float y, float z) {
  const std::uint32_t g = h & 15u;
  const float u = g < 8u ? x : y;
  const float v = g < 4u ? y : (g == 12u || g == 14u ? x : z);
  return ((g & 1u) == 0u ? u : -u) + ((g & 2u) == 0u ? v : -v);
}

inline float hash01(std::int32_t x, std::int32_t y, std::uint32_t seed) {
  return static_cast<float>(hashInt(x, y, 0, seed) & 0xFFFFu) / 65535.0f;
}

inline void writeU32Le(std::vector<std::uint8_t>& out, std::uint32_t v) {
  out.push_back(static_cast<std::uint8_t>(v & 0xFFu));
  out.push_back(static_cast<std::uint8_t>((v >> 8u) & 0xFFu));
  out.push_back(static_cast<std::uint8_t>((v >> 16u) & 0xFFu));
  out.push_back(static_cast<std::uint8_t>((v >> 24u) & 0xFFu));
}

inline std::uint32_t readU32Le(const std::vector<std::uint8_t>& buf, std::size_t off) {
  return static_cast<std::uint32_t>(buf[off]) |
         (static_cast<std::uint32_t>(buf[off + 1]) << 8u) |
         (static_cast<std::uint32_t>(buf[off + 2]) << 16u) |
         (static_cast<std::uint32_t>(buf[off + 3]) << 24u);
}

constexpr std::uint8_t kKtx2Magic[12] = {
    0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A};

// Vulkan VkFormat numeric codes for KTX2 headers.
constexpr std::uint32_t kVkFormatR8G8B8A8Unorm = 37u;
constexpr std::uint32_t kVkFormatBc7UnormBlock = 145u;
constexpr std::uint32_t kVkFormatAstc4x4UnormBlock = 157u;

inline std::uint8_t clampByte(float v) {
  return static_cast<std::uint8_t>(std::clamp(std::round(v), 0.0f, 255.0f));
}

// Compact 16-byte endpoint+index block encoding for 4x4 RGBA blocks (deterministic
// block-compressed representation for BC7/ASTC offline & CPU transcode verification).
inline void encodeBlock4x4(const Texture2D& tex, int bx, int by, std::uint8_t outBlock[16]) {
  std::uint8_t minR = 255, minG = 255, minB = 255, minA = 255;
  std::uint8_t maxR = 0, maxG = 0, maxB = 0, maxA = 0;
  for (int dy = 0; dy < 4; ++dy) {
    for (int dx = 0; dx < 4; ++dx) {
      const int sx = std::min(bx * 4 + dx, tex.width - 1);
      const int sy = std::min(by * 4 + dy, tex.height - 1);
      const Rgba p = tex.pixels[static_cast<std::size_t>(sy) * tex.width + sx];
      minR = std::min(minR, p.r); maxR = std::max(maxR, p.r);
      minG = std::min(minG, p.g); maxG = std::max(maxG, p.g);
      minB = std::min(minB, p.b); maxB = std::max(maxB, p.b);
      minA = std::min(minA, p.a); maxA = std::max(maxA, p.a);
    }
  }
  outBlock[0] = minR; outBlock[1] = minG; outBlock[2] = minB; outBlock[3] = minA;
  outBlock[4] = maxR; outBlock[5] = maxG; outBlock[6] = maxB; outBlock[7] = maxA;

  // Store 16 4-bit interpolation weights (8 bytes total).
  std::memset(outBlock + 8, 0, 8);
  const float span = std::max(1.0f, static_cast<float>((maxR - minR) + (maxG - minG) + (maxB - minB)));
  for (int i = 0; i < 16; ++i) {
    const int dx = i & 3;
    const int dy = i >> 2;
    const int sx = std::min(bx * 4 + dx, tex.width - 1);
    const int sy = std::min(by * 4 + dy, tex.height - 1);
    const Rgba p = tex.pixels[static_cast<std::size_t>(sy) * tex.width + sx];
    const float dist = static_cast<float>((p.r - minR) + (p.g - minG) + (p.b - minB));
    const std::uint8_t q = static_cast<std::uint8_t>(std::clamp(std::round((dist / span) * 15.0f), 0.0f, 15.0f));
    const int byteIdx = 8 + (i >> 1);
    if ((i & 1) == 0) outBlock[byteIdx] |= q;
    else outBlock[byteIdx] |= static_cast<std::uint8_t>(q << 4u);
  }
}

inline void decodeBlock4x4(const std::uint8_t block[16], Texture2D& tex, int bx, int by) {
  const float r0 = block[0], g0 = block[1], b0 = block[2], a0 = block[3];
  const float r1 = block[4], g1 = block[5], b1 = block[6], a1 = block[7];
  for (int i = 0; i < 16; ++i) {
    const int dx = i & 3;
    const int dy = i >> 2;
    const int sx = bx * 4 + dx;
    const int sy = by * 4 + dy;
    if (sx >= tex.width || sy >= tex.height) continue;
    const std::uint8_t packed = block[8 + (i >> 1)];
    const std::uint8_t q = (i & 1) == 0 ? (packed & 0x0Fu) : ((packed >> 4u) & 0x0Fu);
    const float t = static_cast<float>(q) / 15.0f;
    tex.pixels[static_cast<std::size_t>(sy) * tex.width + sx] = Rgba{
        clampByte(lerpf(r0, r1, t)),
        clampByte(lerpf(g0, g1, t)),
        clampByte(lerpf(b0, b1, t)),
        clampByte(lerpf(a0, a1, t)),
    };
  }
}

}  // namespace

// ---------------------------------------------------------------------------
// Procedural Noise
// ---------------------------------------------------------------------------

float noisePerlin2D(float x, float y, std::uint32_t seed) {
  const std::int32_t xi = static_cast<std::int32_t>(std::floor(x));
  const std::int32_t yi = static_cast<std::int32_t>(std::floor(y));
  const float xf = x - static_cast<float>(xi);
  const float yf = y - static_cast<float>(yi);
  const float u = fade5(xf);
  const float v = fade5(yf);

  const float n00 = grad2(hashInt(xi, yi, 0, seed), xf, yf);
  const float n10 = grad2(hashInt(xi + 1, yi, 0, seed), xf - 1.0f, yf);
  const float n01 = grad2(hashInt(xi, yi + 1, 0, seed), xf, yf - 1.0f);
  const float n11 = grad2(hashInt(xi + 1, yi + 1, 0, seed), xf - 1.0f, yf - 1.0f);
  return clampf(lerpf(lerpf(n00, n10, u), lerpf(n01, n11, u), v), -1.0f, 1.0f);
}

float noisePerlin3D(float x, float y, float z, std::uint32_t seed) {
  const std::int32_t xi = static_cast<std::int32_t>(std::floor(x));
  const std::int32_t yi = static_cast<std::int32_t>(std::floor(y));
  const std::int32_t zi = static_cast<std::int32_t>(std::floor(z));
  const float xf = x - static_cast<float>(xi);
  const float yf = y - static_cast<float>(yi);
  const float zf = z - static_cast<float>(zi);
  const float u = fade5(xf), v = fade5(yf), w = fade5(zf);

  const float c000 = grad3(hashInt(xi, yi, zi, seed), xf, yf, zf);
  const float c100 = grad3(hashInt(xi + 1, yi, zi, seed), xf - 1.0f, yf, zf);
  const float c010 = grad3(hashInt(xi, yi + 1, zi, seed), xf, yf - 1.0f, zf);
  const float c110 = grad3(hashInt(xi + 1, yi + 1, zi, seed), xf - 1.0f, yf - 1.0f, zf);
  const float c001 = grad3(hashInt(xi, yi, zi + 1, seed), xf, yf, zf - 1.0f);
  const float c101 = grad3(hashInt(xi + 1, yi, zi + 1, seed), xf - 1.0f, yf, zf - 1.0f);
  const float c011 = grad3(hashInt(xi, yi + 1, zi + 1, seed), xf, yf - 1.0f, zf - 1.0f);
  const float c111 = grad3(hashInt(xi + 1, yi + 1, zi + 1, seed), xf - 1.0f, yf - 1.0f, zf - 1.0f);

  const float x00 = lerpf(c000, c100, u);
  const float x10 = lerpf(c010, c110, u);
  const float x01 = lerpf(c001, c101, u);
  const float x11 = lerpf(c011, c111, u);
  return clampf(lerpf(lerpf(x00, x10, v), lerpf(x01, x11, v), w), -1.0f, 1.0f);
}

float noiseSimplex2D(float x, float y, std::uint32_t seed) {
  constexpr float F2 = 0.36602540378f;  // 0.5 * (sqrt(3) - 1)
  constexpr float G2 = 0.21132486540f;  // (3 - sqrt(3)) / 6
  const float s = (x + y) * F2;
  const std::int32_t i = static_cast<std::int32_t>(std::floor(x + s));
  const std::int32_t j = static_cast<std::int32_t>(std::floor(y + s));
  const float t = static_cast<float>(i + j) * G2;
  const float x0 = x - (static_cast<float>(i) - t);
  const float y0 = y - (static_cast<float>(j) - t);
  const std::int32_t i1 = x0 > y0 ? 1 : 0;
  const std::int32_t j1 = x0 > y0 ? 0 : 1;
  const float x1 = x0 - static_cast<float>(i1) + G2;
  const float y1 = y0 - static_cast<float>(j1) + G2;
  const float x2 = x0 - 1.0f + 2.0f * G2;
  const float y2 = y0 - 1.0f + 2.0f * G2;

  auto contrib = [&](float dx, float dy, std::int32_t gx, std::int32_t gy) -> float {
    float tt = 0.5f - dx * dx - dy * dy;
    if (tt < 0.0f) return 0.0f;
    tt *= tt;
    return tt * tt * grad2(hashInt(gx, gy, 0, seed), dx, dy);
  };

  const float sum = contrib(x0, y0, i, j) + contrib(x1, y1, i + i1, j + j1) +
                    contrib(x2, y2, i + 1, j + 1);
  return clampf(45.0f * sum, -1.0f, 1.0f);
}

float noiseWorley2D(float x, float y, std::uint32_t seed) {
  const std::int32_t xi = static_cast<std::int32_t>(std::floor(x));
  const std::int32_t yi = static_cast<std::int32_t>(std::floor(y));
  float minDistSq = 1e9f;
  for (std::int32_t dy = -1; dy <= 1; ++dy) {
    for (std::int32_t dx = -1; dx <= 1; ++dx) {
      const std::int32_t cx = xi + dx;
      const std::int32_t cy = yi + dy;
      const float px = static_cast<float>(cx) + hash01(cx, cy, seed);
      const float py = static_cast<float>(cy) + hash01(cx, cy, seed + 97u);
      const float ddx = px - x;
      const float ddy = py - y;
      minDistSq = std::min(minDistSq, ddx * ddx + ddy * ddy);
    }
  }
  return clampf(std::sqrt(minDistSq), 0.0f, 1.4142f);
}

float noiseFbm2D(float x, float y, int octaves, std::uint32_t seed) {
  const int oct = std::clamp(octaves, 1, 8);
  float amp = 0.5f;
  float freq = 1.0f;
  float total = 0.0f;
  float norm = 0.0f;
  for (int i = 0; i < oct; ++i) {
    total += amp * noisePerlin2D(x * freq, y * freq, seed + static_cast<std::uint32_t>(i) * 31u);
    norm += amp;
    amp *= 0.5f;
    freq *= 2.0f;
  }
  return norm > kEpsilon ? total / norm : 0.0f;
}

// ---------------------------------------------------------------------------
// Texture2D Maps
// ---------------------------------------------------------------------------

Texture2D::Texture2D(int w, int h, Rgba fill)
    : width(std::clamp(w, 1, 4096)), height(std::clamp(h, 1, 4096)),
      pixels(static_cast<std::size_t>(width) * height, fill) {}

Vec4 Texture2D::sampleBilinear(const Vec2& uv) const {
  if (pixels.empty()) return Vec4{1.0f, 1.0f, 1.0f, 1.0f};
  const float u = uv.x - std::floor(uv.x);
  const float v = uv.y - std::floor(uv.y);
  const float fx = u * static_cast<float>(width - 1);
  const float fy = v * static_cast<float>(height - 1);
  const int x0 = std::clamp(static_cast<int>(std::floor(fx)), 0, width - 1);
  const int y0 = std::clamp(static_cast<int>(std::floor(fy)), 0, height - 1);
  const int x1 = std::min(x0 + 1, width - 1);
  const int y1 = std::min(y0 + 1, height - 1);
  const float tx = fx - static_cast<float>(x0);
  const float ty = fy - static_cast<float>(y0);

  auto toV4 = [&](int x, int y) -> Vec4 {
    const Rgba p = pixels[static_cast<std::size_t>(y) * width + x];
    return Vec4{p.r / 255.0f, p.g / 255.0f, p.b / 255.0f, p.a / 255.0f};
  };
  const Vec4 a = toV4(x0, y0) * (1.0f - tx) + toV4(x1, y0) * tx;
  const Vec4 b = toV4(x0, y1) * (1.0f - tx) + toV4(x1, y1) * tx;
  return a * (1.0f - ty) + b * ty;
}

float Texture2D::sampleScalar(const Vec2& uv) const {
  return sampleBilinear(uv).x;
}

Vec3 Texture2D::sampleNormalTangentSpace(const Vec2& uv, float strength) const {
  const Vec4 s = sampleBilinear(uv);
  const float str = clampf(strength, 0.0f, 4.0f);
  return normalize(Vec3{(s.x * 2.0f - 1.0f) * str, (s.y * 2.0f - 1.0f) * str,
                        std::max(0.05f, s.z * 2.0f - 1.0f)});
}

Vec3 applyNormalMap(const Vec3& geomNormal, const Vec3& tangent, const Vec3& tsNormal) {
  const Vec3 N = normalize(geomNormal);
  const Vec3 T = normalize(tangent - N * dot(N, tangent));
  const Vec3 B = normalize(cross(N, T));
  return normalize(T * tsNormal.x + B * tsNormal.y + N * tsNormal.z);
}

// ---------------------------------------------------------------------------
// KTX2 Codec
// ---------------------------------------------------------------------------

std::vector<std::uint8_t> encodeKtx2(const Texture2D& tex, Ktx2Compression compression) {
  std::vector<std::uint8_t> out;
  out.reserve(64 + static_cast<std::size_t>(tex.width) * tex.height * 4);
  for (std::uint8_t b : kKtx2Magic) out.push_back(b);

  const std::uint32_t vkFormat = compression == Ktx2Compression::Bc7Desktop
                                     ? kVkFormatBc7UnormBlock
                                     : compression == Ktx2Compression::Astc4x4Android
                                           ? kVkFormatAstc4x4UnormBlock
                                           : kVkFormatR8G8B8A8Unorm;
  writeU32Le(out, vkFormat);
  writeU32Le(out, 1u);                                      // typeSize
  writeU32Le(out, static_cast<std::uint32_t>(tex.width));   // pixelWidth
  writeU32Le(out, static_cast<std::uint32_t>(tex.height));  // pixelHeight
  writeU32Le(out, 0u);                                      // pixelDepth
  writeU32Le(out, 0u);                                      // layerCount
  writeU32Le(out, 1u);                                      // faceCount
  writeU32Le(out, 1u);                                      // levelCount
  writeU32Le(out, 0u);                                      // supercompressionScheme (none)

  if (compression == Ktx2Compression::Rgba8Uncompressed) {
    const std::uint32_t payloadSize = static_cast<std::uint32_t>(tex.width * tex.height * 4);
    writeU32Le(out, payloadSize);
    for (const Rgba& p : tex.pixels) {
      out.push_back(p.r);
      out.push_back(p.g);
      out.push_back(p.b);
      out.push_back(p.a);
    }
  } else {
    const int bxCount = (tex.width + 3) / 4;
    const int byCount = (tex.height + 3) / 4;
    const std::uint32_t payloadSize = static_cast<std::uint32_t>(bxCount * byCount * 16);
    writeU32Le(out, payloadSize);
    std::uint8_t block[16];
    for (int by = 0; by < byCount; ++by) {
      for (int bx = 0; bx < bxCount; ++bx) {
        encodeBlock4x4(tex, bx, by, block);
        out.insert(out.end(), block, block + 16);
      }
    }
  }
  return out;
}

Ktx2DecodeResult decodeKtx2(const std::vector<std::uint8_t>& bytes,
                            bool gpuSupportsBc7, bool gpuSupportsAstc) {
  Ktx2DecodeResult res;
  if (bytes.size() < 52 || std::memcmp(bytes.data(), kKtx2Magic, 12) != 0) {
    res.ok = false;
    res.activePath = "RGBA8_FALLBACK";
    res.texture = Texture2D(2, 2, Rgba{255, 0, 255, 255});  // diagnostic fallback magenta checker
    res.message = "Invalid KTX2 header; returned fallback RGBA8 texture";
    return res;
  }

  const std::uint32_t vkFormat = readU32Le(bytes, 12);
  const std::uint32_t width = readU32Le(bytes, 20);
  const std::uint32_t height = readU32Le(bytes, 24);
  const std::uint32_t payloadSize = readU32Le(bytes, 48);
  if (width == 0 || height == 0 || width > 4096 || height > 4096 ||
      bytes.size() < 52 + static_cast<std::size_t>(payloadSize)) {
    res.ok = false;
    res.activePath = "RGBA8_FALLBACK";
    res.texture = Texture2D(2, 2, Rgba{255, 0, 255, 255});
    res.message = "Truncated or out-of-bounds KTX2 payload";
    return res;
  }

  res.texture = Texture2D(static_cast<int>(width), static_cast<int>(height));
  if (vkFormat == kVkFormatR8G8B8A8Unorm) {
    if (payloadSize < width * height * 4) {
      res.ok = false;
      res.activePath = "RGBA8_FALLBACK";
      res.message = "RGBA8 payload too short";
      return res;
    }
    for (std::size_t i = 0; i < static_cast<std::size_t>(width) * height; ++i) {
      const std::size_t off = 52 + i * 4;
      res.texture.pixels[i] = Rgba{bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]};
    }
    res.ok = true;
    res.activePath = "RGBA8_FALLBACK";
    res.message = "Decoded uncompressed RGBA8 KTX2";
    return res;
  }

  const int bxCount = (static_cast<int>(width) + 3) / 4;
  const int byCount = (static_cast<int>(height) + 3) / 4;
  if (payloadSize < static_cast<std::uint32_t>(bxCount * byCount * 16)) {
    res.ok = false;
    res.activePath = "RGBA8_FALLBACK";
    res.message = "Compressed block payload truncated";
    return res;
  }

  std::size_t cursor = 52;
  for (int by = 0; by < byCount; ++by) {
    for (int bx = 0; bx < bxCount; ++bx) {
      decodeBlock4x4(bytes.data() + cursor, res.texture, bx, by);
      cursor += 16;
    }
  }

  res.ok = true;
  if (vkFormat == kVkFormatBc7UnormBlock) {
    res.activePath = gpuSupportsBc7 ? "BC7" : "RGBA8_FALLBACK";
    res.message = gpuSupportsBc7 ? "BC7 hardware path active" : "BC7 unsupported on device -> CPU transcoded to RGBA8";
  } else if (vkFormat == kVkFormatAstc4x4UnormBlock) {
    res.activePath = gpuSupportsAstc ? "ASTC_4x4" : "RGBA8_FALLBACK";
    res.message = gpuSupportsAstc ? "ASTC 4x4 Android path active" : "ASTC unsupported on device -> CPU transcoded to RGBA8";
  } else {
    res.activePath = "RGBA8_FALLBACK";
    res.message = "Unknown VkFormat transcoded to RGBA8";
  }
  return res;
}

// ---------------------------------------------------------------------------
// Advanced PBR Materials
// ---------------------------------------------------------------------------

Vec3 shadeClearCoatFlake(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                         const Vec3& lightColor, const ClearCoatFlakeParams& params) {
  const Vec3 N = normalize(surf.normal);
  const Vec3 V = normalize(viewDir);
  const Vec3 L = normalize(lightDir);
  const float ndotl = std::max(dot(N, L), 0.0f);
  if (ndotl <= 0.0f) return Vec3{0.0f, 0.0f, 0.0f};

  // Micro-flake normal perturbation using procedural cellular/Perlin noise.
  const float fx = noisePerlin2D(surf.uv.x * params.flakeDensity, surf.uv.y * params.flakeDensity, 41u);
  const float fy = noisePerlin2D(surf.uv.x * params.flakeDensity + 17.3f, surf.uv.y * params.flakeDensity, 83u);
  const float flakeSparkle = clampf(1.0f - noiseWorley2D(surf.uv.x * params.flakeDensity, surf.uv.y * params.flakeDensity, 19u), 0.0f, 1.0f);
  const Vec3 flakeN = normalize(N + (surf.tangent * fx + surf.bitangent * fy) * params.flakeStrength);

  const Vec3 baseCoat = pbrDirect(flakeN, V, L, lightColor,
                                  lerp(params.baseAlbedo, params.flakeTint, flakeSparkle * 0.35f),
                                  params.metallic, params.baseRoughness);

  // Clear coat dielectric layer (IOR = 1.5 -> F0 = 0.04).
  const Vec3 H = normalize(V + L);
  const float ndoth = std::max(dot(N, H), 0.0f);
  const float ndotv = std::max(dot(N, V), 0.001f);
  const float vdoth = std::max(dot(V, H), 0.0f);
  const float ccRough = clampf(params.clearCoatRoughness, 0.04f, 1.0f);
  const float d = pbrDistributionGgx(ndoth, ccRough);
  const float g = pbrGeometrySmith(ndotv, ndotl, ccRough);
  const float fc = 0.04f + 0.96f * std::pow(1.0f - vdoth, 5.0f);
  const float ccWeight = clampf(params.clearCoatWeight, 0.0f, 1.0f);
  const float ccSpec = (d * g * fc) / (4.0f * ndotv * ndotl + kEpsilon);

  return baseCoat * (1.0f - ccWeight * fc) + lightColor * (ccSpec * ccWeight * ndotl);
}

Vec3 shadeAnisotropicMetal(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                           const Vec3& lightColor, const AnisotropicParams& params) {
  const Vec3 N = normalize(surf.normal);
  const Vec3 T = normalize(surf.tangent);
  const Vec3 B = normalize(surf.bitangent);
  const Vec3 V = normalize(viewDir);
  const Vec3 L = normalize(lightDir);
  const float ndotl = std::max(dot(N, L), 0.0f);
  const float ndotv = std::max(dot(N, V), 0.001f);
  if (ndotl <= 0.0f) return Vec3{0.0f, 0.0f, 0.0f};

  const Vec3 H = normalize(V + L);
  const float ndoth = std::max(dot(N, H), 0.0f);
  const float tdoth = dot(T, H);
  const float bdoth = dot(B, H);
  const float vdoth = std::max(dot(V, H), 0.0f);

  const float rough = clampf(params.roughness, 0.04f, 1.0f);
  const float aniso = clampf(params.anisotropy, -0.95f, 0.95f);
  const float aspect = std::sqrt(std::max(0.05f, 1.0f - 0.9f * std::fabs(aniso)));
  const float ax = std::max(0.02f, aniso >= 0.0f ? (rough * rough) / aspect : (rough * rough) * aspect);
  const float ay = std::max(0.02f, aniso >= 0.0f ? (rough * rough) * aspect : (rough * rough) / aspect);

  // Anisotropic GGX NDF.
  const float denomTerm = (tdoth * tdoth) / (ax * ax) + (bdoth * bdoth) / (ay * ay) + ndoth * ndoth;
  const float dAniso = 1.0f / (kPi * ax * ay * denomTerm * denomTerm + kEpsilon);
  const float g = pbrGeometrySmith(ndotv, ndotl, rough);
  const Vec3 f0 = lerp(Vec3{kPbrDielectricF0, kPbrDielectricF0, kPbrDielectricF0}, params.albedo,
                       clampf(params.metallic, 0.0f, 1.0f));
  const Vec3 F = pbrFresnelSchlick(vdoth, f0);
  const Vec3 spec = F * ((dAniso * g) / (4.0f * ndotv * ndotl + kEpsilon));
  const Vec3 kD = (Vec3{1.0f, 1.0f, 1.0f} - F) * (1.0f - clampf(params.metallic, 0.0f, 1.0f));
  return (kD * params.albedo / kPi + spec) * lightColor * ndotl;
}

Vec3 shadeClothFabric(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                      const Vec3& lightColor, const ClothParams& params) {
  const Vec3 N = normalize(surf.normal);
  const Vec3 V = normalize(viewDir);
  const Vec3 L = normalize(lightDir);
  const float ndotl = std::max(dot(N, L), 0.0f);
  if (ndotl <= 0.0f) return Vec3{0.0f, 0.0f, 0.0f};

  // Procedural criss-cross fabric weave pattern.
  const float warp = std::sin(surf.uv.x * params.weaveScale * kPi * 2.0f);
  const float weft = std::sin(surf.uv.y * params.weaveScale * kPi * 2.0f);
  const float weave = 1.0f + (warp * weft) * clampf(params.weaveDepth, 0.0f, 0.5f);

  // Charlie sheen microfacet distribution for fuzzy fabric grazing highlights.
  const Vec3 H = normalize(V + L);
  const float ndoth = clampf(dot(N, H), 0.0f, 1.0f);
  const float invR = 1.0f / clampf(params.roughness, 0.08f, 1.0f);
  const float sin2h = std::max(0.001f, 1.0f - ndoth * ndoth);
  const float dCharlie = (2.0f + invR) * std::pow(sin2h, invR * 0.5f) / (2.0f * kPi);
  const float ndotv = std::max(dot(N, V), 0.001f);
  const float vis = 1.0f / (4.0f * (ndotl + ndotv - ndotl * ndotv) + kEpsilon);

  const Vec3 diffuse = (params.albedo * weave / kPi) * clampf((ndotl + 0.25f) / 1.25f, 0.0f, 1.0f);
  const Vec3 sheen = params.sheenColor * (dCharlie * vis * ndotl * 0.45f);
  return (diffuse + sheen) * lightColor;
}

Vec3 shadeHairMarschner(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                        const Vec3& lightColor, const HairParams& params) {
  // Strand tangent axis runs along surf.tangent.
  const Vec3 T = normalize(surf.tangent);
  const Vec3 V = normalize(viewDir);
  const Vec3 L = normalize(lightDir);

  const float sinThetaI = clampf(dot(L, T), -1.0f, 1.0f);
  const float sinThetaO = clampf(dot(V, T), -1.0f, 1.0f);
  const float thetaI = std::asin(sinThetaI);
  const float thetaO = std::asin(sinThetaO);
  const float thetaH = 0.5f * (thetaI + thetaO);

  const float betaR = clampf(params.longitudinalRoughness, 0.06f, 0.9f);
  const float betaTT = betaR * 0.5f;
  const float betaTRT = betaR * 1.6f;

  auto gauss = [](float x, float beta) {
    return std::exp(-(x * x) / (2.0f * beta * beta + kEpsilon));
  };

  // Azimuthal projections perpendicular to hair fiber.
  const Vec3 lPerp = normalize(L - T * sinThetaI);
  const Vec3 vPerp = normalize(V - T * sinThetaO);
  const float cosPhi = clampf(dot(lPerp, vPerp), -1.0f, 1.0f);

  // R (primary specular, white), TT (forward transmission), TRT (secondary coloured glint).
  const float lobeR = gauss(thetaH - params.cuticleShiftRad, betaR) * (0.25f + 0.75f * std::max(0.0f, cosPhi));
  const float lobeTT = gauss(thetaH + params.cuticleShiftRad * 0.5f, betaTT) * std::max(0.0f, -cosPhi);
  const float lobeTRT = gauss(thetaH + params.cuticleShiftRad * 1.5f, betaTRT) * (0.4f + 0.6f * std::fabs(cosPhi));

  const Vec3 rCol = Vec3{1.0f, 1.0f, 1.0f} * (lobeR * params.specularStrength * 0.35f);
  const Vec3 ttCol = params.baseColor * (lobeTT * 0.55f);
  const Vec3 trtCol = params.baseColor * params.baseColor * (lobeTRT * 0.65f);
  const Vec3 multiScatter = params.baseColor * (0.18f * std::max(0.0f, dot(normalize(surf.normal), L) * 0.5f + 0.5f));
  return (rCol + ttCol + trtCol + multiScatter) * lightColor;
}

Vec3 shadeSkinSss(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                  const Vec3& lightColor, const SkinParams& params) {
  // Procedural micro-pore perturbation.
  const float poreX = noisePerlin2D(surf.uv.x * params.poreScale, surf.uv.y * params.poreScale, 101u);
  const float poreY = noisePerlin2D(surf.uv.x * params.poreScale + 5.1f, surf.uv.y * params.poreScale, 202u);
  const Vec3 N = normalize(surf.normal + (surf.tangent * poreX + surf.bitangent * poreY) * params.poreStrength);
  const Vec3 V = normalize(viewDir);
  const Vec3 L = normalize(lightDir);

  // RGB subsurface wrapped diffusion (red scatters deepest through dermis).
  const float ndotl = dot(N, L);
  auto wrapDiff = [&](float wrap) {
    return clampf((ndotl + wrap) / ((1.0f + wrap) * (1.0f + wrap)), 0.0f, 1.0f);
  };
  const float s = clampf(params.sssStrength, 0.0f, 1.0f);
  const Vec3 sssDiff{
      wrapDiff(params.sssScatterRgb.x * s),
      wrapDiff(params.sssScatterRgb.y * s),
      wrapDiff(params.sssScatterRgb.z * s),
  };
  const Vec3 diffuse = params.albedo * sssDiff / kPi;

  // Dual specular lobes (primary skin roughness + secondary sebum/oil sheen).
  const Vec3 spec1 = pbrDirect(N, V, L, lightColor, Vec3{0.0f, 0.0f, 0.0f}, 0.0f, params.roughnessPrimary);
  const Vec3 spec2 = pbrDirect(N, V, L, lightColor, Vec3{0.0f, 0.0f, 0.0f}, 0.0f, params.roughnessOilLobe);
  return diffuse * lightColor + spec1 * 0.7f + spec2 * 0.35f;
}

void WetnessState::update(float dtSeconds, float rainIntensity) {
  const float dt = std::max(0.0f, dtSeconds);
  const float rain = clampf(rainIntensity, 0.0f, 2.0f);
  wetness = clampf(wetness + (rain * 0.45f - evaporationRate) * dt, 0.0f, 1.0f);
}

Vec3 shadeWetDrySurface(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                        const Vec3& lightColor, const Material& dryMat, const WetnessState& wet) {
  const float w = clampf(wet.wetness, 0.0f, 1.0f);
  const float darken = lerpf(1.0f, 1.0f - 0.52f * clampf(wet.porosity, 0.0f, 1.0f), w);
  const Vec3 wetAlbedo = dryMat.albedo * darken;
  const float wetRoughness = lerpf(dryMat.roughness, 0.08f, w * 0.85f);
  return pbrDirect(surf.normal, viewDir, lightDir, lightColor, wetAlbedo, dryMat.metallic, wetRoughness);
}

Vec3 shadeTranslucency(const SurfaceFrame& surf, const Vec3& viewDir, const Vec3& lightDir,
                       const Vec3& lightColor, const TranslucencyParams& params, bool isLeaf) {
  const Vec3 N = normalize(surf.normal);
  const Vec3 V = normalize(viewDir);
  const Vec3 L = normalize(lightDir);

  const Vec3 front = pbrDirect(N, V, L, lightColor, params.albedo, 0.0f, params.roughness);
  const Vec3 backDir = normalize(L + N * params.distortion);
  const float backDot = std::pow(clampf(dot(V, -backDir), 0.0f, 1.0f), std::max(1.0f, params.power));
  const float thinness = 1.0f - clampf(params.thickness, 0.0f, 1.0f);
  const float leafBoost = isLeaf ? 1.35f : 1.0f;
  const Vec3 transmit = params.transmissionTint * (backDot * thinness * leafBoost) * lightColor;
  return front + transmit;
}

Vec3 shadeSubsurfaceScattering(const Vec3& n, const Vec3& v, const Vec3& l, const Vec3& lightColor,
                               const Vec3& albedo, const Vec3& scatterRadiusRgb, float thickness) {
  const Vec3 N = normalize(n);
  const Vec3 V = normalize(v);
  const Vec3 L = normalize(l);
  const float ndotl = dot(N, L);
  const float thick = clampf(thickness, 0.02f, 4.0f);
  auto burleyBand = [&](float radius) -> float {
    const float r = std::max(0.01f, radius);
    const float wrap = clampf((ndotl + r) / (1.0f + r), 0.0f, 1.0f);
    const float back = std::exp(-thick / r) * clampf(dot(V, -L) * 0.5f + 0.5f, 0.0f, 1.0f);
    return wrap + back * 0.45f;
  };
  const Vec3 profile{burleyBand(scatterRadiusRgb.x), burleyBand(scatterRadiusRgb.y), burleyBand(scatterRadiusRgb.z)};
  return albedo * profile * lightColor / kPi;
}

Vec3 shadePlanarGlassReflection(const SurfaceFrame& surf, const Vec3& viewDir,
                                const Vec3& planarReflectionColor, const Vec3& backgroundRefraction,
                                const GlassParams& glass) {
  const Vec3 N = normalize(surf.normal);
  const Vec3 V = normalize(viewDir);
  const float ndotv = clampf(dot(N, V), 0.0f, 1.0f);
  const float ior = std::max(1.0f, glass.ior);
  const float r0 = ((ior - 1.0f) / (ior + 1.0f));
  const float f0 = r0 * r0;
  const float fresnel = f0 + (1.0f - f0) * std::pow(1.0f - ndotv, 5.0f);

  // Beer-Lambert glass absorption through thickness.
  const float t = clampf(glass.thickness, 0.0f, 4.0f);
  const Vec3 transmit{
      backgroundRefraction.x * std::pow(clampf(glass.tint.x, 0.05f, 1.0f), t * 2.0f),
      backgroundRefraction.y * std::pow(clampf(glass.tint.y, 0.05f, 1.0f), t * 2.0f),
      backgroundRefraction.z * std::pow(clampf(glass.tint.z, 0.05f, 1.0f), t * 2.0f),
  };
  return lerp(transmit, planarReflectionColor, clampf(fresnel, 0.0f, 1.0f));
}

PuddleResult evaluatePuddleSystem(const SurfaceFrame& surf, const Vec3& viewDir,
                                  const Vec3& lightDir, const Vec3& lightColor,
                                  const Vec3& skyReflection, const Material& groundMat,
                                  float rainAccumulation, float timeSeconds) {
  PuddleResult out;
  const float rain = clampf(rainAccumulation, 0.0f, 1.0f);
  const float basinNoise = noiseFbm2D(surf.worldPos.x * 0.35f, surf.worldPos.z * 0.35f, 3, 707u) * 0.5f + 0.5f;
  const float slopeMask = smoothstep(0.75f, 0.96f, surf.normal.y);
  const float rawDepth = (rain - (1.0f - basinNoise) * 0.75f) * slopeMask;
  const float puddle = smoothstep(0.02f, 0.16f, rawDepth);
  const float wetRim = smoothstep(-0.08f, 0.05f, rawDepth);

  // Dynamic concentric raindrop ripple perturbation inside puddles.
  const float rDist = noiseWorley2D(surf.worldPos.x * 1.8f, surf.worldPos.z * 1.8f, 99u);
  const float rippleWave = std::sin(rDist * 18.0f - timeSeconds * 7.0f) * 0.04f * puddle;
  const Vec3 waterN = normalize(Vec3{rippleWave, 1.0f, -rippleWave});

  WetnessState rimWet;
  rimWet.wetness = wetRim;
  const Vec3 groundCol = shadeWetDrySurface(surf, viewDir, lightDir, lightColor, groundMat, rimWet);
  const float ndotv = clampf(dot(waterN, normalize(viewDir)), 0.0f, 1.0f);
  const float waterFresnel = 0.02f + 0.98f * std::pow(1.0f - ndotv, 5.0f);
  const Vec3 waterSpec = pbrDirect(waterN, viewDir, lightDir, lightColor, Vec3{0.02f, 0.03f, 0.04f}, 0.0f, 0.05f);
  const Vec3 waterCol = lerp(groundCol * 0.45f, skyReflection, waterFresnel) + waterSpec;

  out.puddleMask = puddle;
  out.effectiveRoughness = lerpf(groundMat.roughness, 0.05f, puddle);
  out.shadedColor = lerp(groundCol, waterCol, puddle);
  return out;
}

}  // namespace tsbe
