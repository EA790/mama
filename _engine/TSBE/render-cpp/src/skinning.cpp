#include "tsbe/skinning.hpp"

#include <algorithm>
#include <cmath>

namespace tsbe {

Mat4 mat4FromBonePacket(const TsbeBoneMatrixPacket& pkt) {
  Mat4 m{};
  for (int i = 0; i < 16; ++i) {
    m.m[i] = pkt.matrix[i];
  }
  return m;
}

bool evaluateLinearBlendSkinning(const SkinnedMesh& skinned,
                                 const std::vector<Mat4>& bonePalette,
                                 Mesh& outMesh,
                                 bool applyInverseBind) {
  if (!skinned.valid() || bonePalette.empty()) return false;

  std::vector<Mat4> skinMats(bonePalette.size());
  for (std::size_t i = 0; i < bonePalette.size(); ++i) {
    if (applyInverseBind && i < skinned.inverseBindMatrices.size()) {
      skinMats[i] = bonePalette[i] * skinned.inverseBindMatrices[i];
    } else {
      skinMats[i] = bonePalette[i];
    }
  }

  outMesh.name = skinned.bindPose.name;
  outMesh.indices = skinned.bindPose.indices;
  outMesh.vertices.resize(skinned.bindPose.vertices.size());

  const std::size_t boneCount = skinMats.size();
  for (std::size_t vIdx = 0; vIdx < skinned.bindPose.vertices.size(); ++vIdx) {
    const Vertex& src = skinned.bindPose.vertices[vIdx];
    const SkinInfluence& inf = skinned.influences[vIdx];

    Vec3 pos{0.0f, 0.0f, 0.0f};
    Vec3 norm{0.0f, 0.0f, 0.0f};
    float weightSum = 0.0f;

    for (int k = 0; k < 4; ++k) {
      const float w = inf.weights[static_cast<std::size_t>(k)];
      if (w <= 0.0f) continue;
      const std::size_t joint = std::min<std::size_t>(
          inf.joints[static_cast<std::size_t>(k)], boneCount - 1);
      const Mat4& bm = skinMats[joint];
      pos += bm.transformPoint(src.position) * w;
      norm += bm.transformDirection(src.normal) * w;
      weightSum += w;
    }

    if (weightSum <= 1e-6f) {
      pos = src.position;
      norm = src.normal;
    } else if (std::fabs(weightSum - 1.0f) > 1e-4f) {
      const float inv = 1.0f / weightSum;
      pos = pos * inv;
      norm = norm * inv;
    }

    outMesh.vertices[vIdx] = Vertex{pos, normalize(norm), src.uv};
  }
  return true;
}

bool evaluateFramePacketSkinning(const SkinnedMesh& skinned,
                                 const TsbeBoneMatrixPacket* bones,
                                 std::uint32_t boneOffset,
                                 std::uint32_t boneCount,
                                 Mesh& outMesh) {
  if (!bones || boneCount == 0) return false;
  std::vector<Mat4> palette;
  palette.reserve(boneCount);
  for (std::uint32_t i = 0; i < boneCount; ++i) {
    palette.push_back(mat4FromBonePacket(bones[boneOffset + i]));
  }
  return evaluateLinearBlendSkinning(skinned, palette, outMesh, false);
}

SkinnedMesh makeSkinnedLimb(float radius, float length, int rings, int segments) {
  SkinnedMesh sm;
  sm.bindPose.name = "skinned_limb";
  const int r = rings < 2 ? 2 : rings;
  const int s = segments < 3 ? 3 : segments;

  for (int ring = 0; ring <= r; ++ring) {
    const float t = static_cast<float>(ring) / static_cast<float>(r);
    const float y = t * length;
    // Smooth blend across the elbow joint at t = 0.5
    const float w1 = std::clamp((t - 0.3f) / 0.4f, 0.0f, 1.0f);
    const float w0 = 1.0f - w1;
    for (int seg = 0; seg <= s; ++seg) {
      const float u = static_cast<float>(seg) / static_cast<float>(s);
      const float theta = u * 2.0f * kPi;
      const Vec3 n{std::cos(theta), 0.0f, std::sin(theta)};
      sm.bindPose.vertices.push_back(
          Vertex{Vec3{n.x * radius, y, n.z * radius}, n, Vec2{u, t}});
      SkinInfluence inf;
      inf.joints = {0, 1, 0, 0};
      inf.weights = {w0, w1, 0.0f, 0.0f};
      sm.influences.push_back(inf);
    }
  }

  const int stride = s + 1;
  for (int ring = 0; ring < r; ++ring) {
    for (int seg = 0; seg < s; ++seg) {
      const std::uint32_t i0 = static_cast<std::uint32_t>(ring * stride + seg);
      const std::uint32_t i1 = i0 + 1;
      const std::uint32_t i2 = i0 + static_cast<std::uint32_t>(stride);
      const std::uint32_t i3 = i2 + 1;
      sm.bindPose.indices.insert(sm.bindPose.indices.end(), {i0, i1, i2, i1, i3, i2});
    }
  }

  sm.inverseBindMatrices = {
      Mat4::identity(),
      Mat4::translation(Vec3{0.0f, -length * 0.5f, 0.0f}),
  };
  return sm;
}

}  // namespace tsbe
