#pragma once
// Live Skeletal Skinning for the authoritative C++ renderer (Phase A3).
//
// Supports up to 4 bone influences per vertex (JOINTS_0 / WEIGHTS_0 glTF 2.0
// layout) with Linear Blend Skinning (LBS) over column-major 4x4 bone palettes
// delivered via `TsbeBoneMatrixPacket` inside batched `FramePacket`s.
// Both positions and normals are skinned and renormalized so PBR GGX/Smith/
// Schlick lighting and shadow maps reflect animated character poses accurately.

#include <array>
#include <cstdint>
#include <vector>

#include "tsbe/frame_packet.hpp"
#include "tsbe/math.hpp"
#include "tsbe/mesh.hpp"

namespace tsbe {

struct SkinInfluence {
  std::array<std::uint16_t, 4> joints{0, 0, 0, 0};
  std::array<float, 4> weights{1.0f, 0.0f, 0.0f, 0.0f};
};

struct SkinnedMesh {
  Mesh bindPose;
  std::vector<SkinInfluence> influences;
  std::vector<Mat4> inverseBindMatrices;

  bool valid() const {
    return !bindPose.empty() && influences.size() == bindPose.vertices.size();
  }
};

// Converts a C-ABI `TsbeBoneMatrixPacket` (column-major 16 floats) to `tsbe::Mat4`.
Mat4 mat4FromBonePacket(const TsbeBoneMatrixPacket& pkt);

// Evaluates Linear Blend Skinning (LBS) on `skinned` using `bonePalette`
// (already premultiplied by inverse-bind matrices, or world skin matrices when
// `applyInverseBind` is true) and writes the deformed mesh to `outMesh`.
bool evaluateLinearBlendSkinning(const SkinnedMesh& skinned,
                                 const std::vector<Mat4>& bonePalette,
                                 Mesh& outMesh,
                                 bool applyInverseBind = false);

// Convenience overload consuming raw `FramePacket` bone packets directly.
bool evaluateFramePacketSkinning(const SkinnedMesh& skinned,
                                 const TsbeBoneMatrixPacket* bones,
                                 std::uint32_t boneOffset,
                                 std::uint32_t boneCount,
                                 Mesh& outMesh);

// Builds a procedural 2-bone articulated cylinder limb with smooth joint weights
// for live skinning verification and headless CI golden checks.
SkinnedMesh makeSkinnedLimb(float radius = 0.25f, float length = 2.0f, int rings = 12,
                            int segments = 16);

}  // namespace tsbe
