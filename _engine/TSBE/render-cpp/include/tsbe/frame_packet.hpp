#pragma once
// Unified C-ABI batched render command packet shared between Rust (tsbe-native)
// and C++ (render-cpp).
//
// One packet per frame carries camera state, visible mesh instances, skeletal
// bone matrices, PBR lights, and 2D UI quads in a single contiguous byte buffer.
// No per-entity FFI calls cross the Rust <-> C++ boundary.

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

#include "tsbe/framebuffer.hpp"
#include "tsbe/gpu.hpp"
#include "tsbe/math.hpp"
#include "tsbe/scene.hpp"

namespace tsbe {

inline constexpr std::uint32_t kFramePacketMagic = 0x54534245u;  // "TSBE"
inline constexpr std::uint32_t kFramePacketVersion = 1u;

struct alignas(16) TsbeCameraPacket {
  float viewProjection[16];
  float eye[4];
  std::uint32_t viewportWidth;
  std::uint32_t viewportHeight;
  float nearPlane;
  float farPlane;
};
static_assert(sizeof(TsbeCameraPacket) == 96, "TsbeCameraPacket C-ABI size must be 96 bytes");

struct alignas(16) TsbeMeshInstancePacket {
  std::uint32_t nodeId;
  std::uint32_t meshIndex;
  std::uint32_t boneOffset;
  std::uint32_t boneCount;
  float model[16];
  float albedo[4];   // rgb albedo, w metallic
  float params[4];   // x roughness, y selected (0|1), z castShadow (0|1), w flags
};
static_assert(sizeof(TsbeMeshInstancePacket) == 112,
              "TsbeMeshInstancePacket C-ABI size must be 112 bytes");

struct alignas(16) TsbeBoneMatrixPacket {
  float matrix[16];
};
static_assert(sizeof(TsbeBoneMatrixPacket) == 64,
              "TsbeBoneMatrixPacket C-ABI size must be 64 bytes");

enum class TsbeLightKind : std::uint32_t { Directional = 0, Point = 1 };

struct alignas(16) TsbePbrLightPacket {
  std::uint32_t kind;         // TsbeLightKind
  std::uint32_t enabled;      // 0 or 1
  std::uint32_t castShadow;   // 0 or 1
  std::uint32_t reserved;
  float positionOrDir[4];     // xyz position (point) or travel dir (directional), w range
  float colorIntensity[4];    // rgb linear colour, w intensity
};
static_assert(sizeof(TsbePbrLightPacket) == 48,
              "TsbePbrLightPacket C-ABI size must be 48 bytes");

struct alignas(16) TsbeUiQuadPacket {
  float rect[4];       // x, y, width, height in logical pixels
  float color[4];      // linear rgba
  float cornerRadius;
  std::uint32_t zOrder;
  std::uint32_t kind;  // 0 = solid panel, 1 = hairline border, 2 = glyph/icon
  std::uint32_t flags;
};
static_assert(sizeof(TsbeUiQuadPacket) == 48, "TsbeUiQuadPacket C-ABI size must be 48 bytes");

struct alignas(16) TsbeFramePacketHeader {
  std::uint32_t magic;
  std::uint32_t version;
  std::uint64_t frameIndex;
  std::uint64_t timestampMs;
  std::uint32_t meshCount;
  std::uint32_t boneCount;
  std::uint32_t lightCount;
  std::uint32_t uiQuadCount;
  std::uint32_t payloadBytes;
  std::uint32_t checksumFnv1a;
  std::uint64_t reserved;
  std::uint64_t reserved2;
  TsbeCameraPacket camera;
};
static_assert(sizeof(TsbeFramePacketHeader) == 160,
              "TsbeFramePacketHeader C-ABI size must be 160 bytes");

struct FramePacket {
  TsbeFramePacketHeader header{};
  std::vector<TsbeMeshInstancePacket> meshes;
  std::vector<TsbeBoneMatrixPacket> bones;
  std::vector<TsbePbrLightPacket> lights;
  std::vector<TsbeUiQuadPacket> uiQuads;
};

inline std::uint32_t fnv1a32(const std::uint8_t* data, std::size_t len) {
  std::uint32_t hash = 2166136261u;
  for (std::size_t i = 0; i < len; ++i) {
    hash ^= static_cast<std::uint32_t>(data[i]);
    hash *= 16777619u;
  }
  return hash;
}

/// Builds a single frame packet from a Scene, ready to cross the C-ABI boundary.
inline FramePacket buildFramePacket(const Scene& scene, std::uint32_t width, std::uint32_t height,
                                    std::uint64_t frameIndex, std::uint64_t timestampMs = 0) {
  FramePacket packet;
  packet.header.magic = kFramePacketMagic;
  packet.header.version = kFramePacketVersion;
  packet.header.frameIndex = frameIndex;
  packet.header.timestampMs = timestampMs;

  const float aspect =
      height > 0 ? static_cast<float>(width) / static_cast<float>(height) : 1.0f;
  const Mat4 vp = scene.camera.viewProjection(aspect);
  std::memcpy(packet.header.camera.viewProjection, vp.m, sizeof(vp.m));
  const Vec3 eye = scene.camera.eye();
  packet.header.camera.eye[0] = eye.x;
  packet.header.camera.eye[1] = eye.y;
  packet.header.camera.eye[2] = eye.z;
  packet.header.camera.eye[3] = 1.0f;
  packet.header.camera.viewportWidth = width;
  packet.header.camera.viewportHeight = height;
  packet.header.camera.nearPlane = scene.camera.nearPlane;
  packet.header.camera.farPlane = scene.camera.farPlane;

  // Visible mesh instances (frustum-culled once in core/scene space).
  const Frustum frustum = Frustum::fromViewProjection(vp);
  for (const Node& node : scene.nodes) {
    if (!node.visible || node.kind != NodeKind::Mesh) continue;
    if (node.meshIndex < 0 || node.meshIndex >= static_cast<int>(scene.meshes.size())) continue;
    const Mesh& mesh = scene.meshes[static_cast<std::size_t>(node.meshIndex)];
    if (mesh.empty()) continue;
    const Mat4 world = scene.worldMatrix(node);
    if (!frustum.intersects(mesh.bounds().transformed(world))) continue;

    TsbeMeshInstancePacket inst{};
    inst.nodeId = node.id;
    inst.meshIndex = static_cast<std::uint32_t>(node.meshIndex);
    inst.boneOffset = 0;
    inst.boneCount = 0;
    std::memcpy(inst.model, world.m, sizeof(world.m));
    inst.albedo[0] = node.material.albedo.x;
    inst.albedo[1] = node.material.albedo.y;
    inst.albedo[2] = node.material.albedo.z;
    inst.albedo[3] = node.material.metallic;
    inst.params[0] = node.material.roughness;
    inst.params[1] = (node.id == scene.selected) ? 1.0f : 0.0f;
    inst.params[2] = 1.0f;  // castShadow
    inst.params[3] = 0.0f;
    packet.meshes.push_back(inst);
  }

  // Directional key light + fill light + enabled point lights.
  TsbePbrLightPacket key{};
  key.kind = static_cast<std::uint32_t>(TsbeLightKind::Directional);
  key.enabled = 1;
  key.castShadow = 1;
  key.positionOrDir[0] = scene.lighting.keyDirection.x;
  key.positionOrDir[1] = scene.lighting.keyDirection.y;
  key.positionOrDir[2] = scene.lighting.keyDirection.z;
  key.positionOrDir[3] = 0.0f;
  key.colorIntensity[0] = scene.lighting.keyColor.x;
  key.colorIntensity[1] = scene.lighting.keyColor.y;
  key.colorIntensity[2] = scene.lighting.keyColor.z;
  key.colorIntensity[3] = scene.lighting.keyIntensity;
  packet.lights.push_back(key);

  for (const PointLight& pl : scene.lighting.pointLights) {
    TsbePbrLightPacket pt{};
    pt.kind = static_cast<std::uint32_t>(TsbeLightKind::Point);
    pt.enabled = pl.enabled ? 1u : 0u;
    pt.castShadow = 0u;
    pt.positionOrDir[0] = pl.position.x;
    pt.positionOrDir[1] = pl.position.y;
    pt.positionOrDir[2] = pl.position.z;
    pt.positionOrDir[3] = pl.range;
    pt.colorIntensity[0] = pl.color.x;
    pt.colorIntensity[1] = pl.color.y;
    pt.colorIntensity[2] = pl.color.z;
    pt.colorIntensity[3] = pl.intensity;
    packet.lights.push_back(pt);
  }

  return packet;
}

/// Serializes `packet` into a single contiguous binary blob with FNV-1a checksum.
inline std::vector<std::uint8_t> serializeFramePacket(const FramePacket& packet) {
  const std::size_t meshBytes = packet.meshes.size() * sizeof(TsbeMeshInstancePacket);
  const std::size_t boneBytes = packet.bones.size() * sizeof(TsbeBoneMatrixPacket);
  const std::size_t lightBytes = packet.lights.size() * sizeof(TsbePbrLightPacket);
  const std::size_t uiBytes = packet.uiQuads.size() * sizeof(TsbeUiQuadPacket);
  const std::size_t payloadBytes = meshBytes + boneBytes + lightBytes + uiBytes;

  std::vector<std::uint8_t> out(sizeof(TsbeFramePacketHeader) + payloadBytes);
  std::uint8_t* payload = out.data() + sizeof(TsbeFramePacketHeader);
  std::size_t offset = 0;
  if (meshBytes > 0) {
    std::memcpy(payload + offset, packet.meshes.data(), meshBytes);
    offset += meshBytes;
  }
  if (boneBytes > 0) {
    std::memcpy(payload + offset, packet.bones.data(), boneBytes);
    offset += boneBytes;
  }
  if (lightBytes > 0) {
    std::memcpy(payload + offset, packet.lights.data(), lightBytes);
    offset += lightBytes;
  }
  if (uiBytes > 0) {
    std::memcpy(payload + offset, packet.uiQuads.data(), uiBytes);
  }

  TsbeFramePacketHeader hdr = packet.header;
  hdr.magic = kFramePacketMagic;
  hdr.version = kFramePacketVersion;
  hdr.meshCount = static_cast<std::uint32_t>(packet.meshes.size());
  hdr.boneCount = static_cast<std::uint32_t>(packet.bones.size());
  hdr.lightCount = static_cast<std::uint32_t>(packet.lights.size());
  hdr.uiQuadCount = static_cast<std::uint32_t>(packet.uiQuads.size());
  hdr.payloadBytes = static_cast<std::uint32_t>(payloadBytes);
  hdr.checksumFnv1a = fnv1a32(payload, payloadBytes);
  std::memcpy(out.data(), &hdr, sizeof(hdr));
  return out;
}

/// Validates and decodes a binary frame packet. Rejects magic/version/size/checksum errors.
inline bool deserializeFramePacket(const std::uint8_t* bytes, std::size_t len, FramePacket& out,
                                   std::string& errorOut) {
  if (!bytes || len < sizeof(TsbeFramePacketHeader)) {
    errorOut = "frame packet truncated: smaller than header";
    return false;
  }
  TsbeFramePacketHeader hdr{};
  std::memcpy(&hdr, bytes, sizeof(hdr));
  if (hdr.magic != kFramePacketMagic) {
    errorOut = "invalid frame packet magic";
    return false;
  }
  if (hdr.version != kFramePacketVersion) {
    errorOut = "unsupported frame packet version";
    return false;
  }
  const std::size_t expectedPayload =
      static_cast<std::size_t>(hdr.meshCount) * sizeof(TsbeMeshInstancePacket) +
      static_cast<std::size_t>(hdr.boneCount) * sizeof(TsbeBoneMatrixPacket) +
      static_cast<std::size_t>(hdr.lightCount) * sizeof(TsbePbrLightPacket) +
      static_cast<std::size_t>(hdr.uiQuadCount) * sizeof(TsbeUiQuadPacket);
  if (expectedPayload != hdr.payloadBytes ||
      len != sizeof(TsbeFramePacketHeader) + expectedPayload) {
    errorOut = "frame packet payload length mismatch";
    return false;
  }
  const std::uint8_t* payload = bytes + sizeof(TsbeFramePacketHeader);
  const std::uint32_t actualChecksum = fnv1a32(payload, expectedPayload);
  if (actualChecksum != hdr.checksumFnv1a) {
    errorOut = "frame packet FNV-1a checksum mismatch";
    return false;
  }

  out.header = hdr;
  out.meshes.resize(hdr.meshCount);
  out.bones.resize(hdr.boneCount);
  out.lights.resize(hdr.lightCount);
  out.uiQuads.resize(hdr.uiQuadCount);
  std::size_t offset = 0;
  if (hdr.meshCount > 0) {
    const std::size_t n = out.meshes.size() * sizeof(TsbeMeshInstancePacket);
    std::memcpy(out.meshes.data(), payload + offset, n);
    offset += n;
  }
  if (hdr.boneCount > 0) {
    const std::size_t n = out.bones.size() * sizeof(TsbeBoneMatrixPacket);
    std::memcpy(out.bones.data(), payload + offset, n);
    offset += n;
  }
  if (hdr.lightCount > 0) {
    const std::size_t n = out.lights.size() * sizeof(TsbePbrLightPacket);
    std::memcpy(out.lights.data(), payload + offset, n);
    offset += n;
  }
  if (hdr.uiQuadCount > 0) {
    const std::size_t n = out.uiQuads.size() * sizeof(TsbeUiQuadPacket);
    std::memcpy(out.uiQuads.data(), payload + offset, n);
  }
  return true;
}

}  // namespace tsbe
