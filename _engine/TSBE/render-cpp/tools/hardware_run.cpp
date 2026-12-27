// Phase A1 Hardware Run & Golden-Image PBR Shadow-Map Benchmark.
//
// Attempts the authoritative C++ fallback chain:
//   Vulkan 1.1 (+ optional 1.3 ext) -> OpenGL 3.2 -> GLES 3.0 -> Software PBR
//
// Renders a lit PBR scene featuring an articulated glTF-style sentinel prop,
// metallic/roughness reference spheres, directional key/fill lights, two point
// lights, and a directional depth shadow map, then logs exact frame time, FPS,
// triangles, fallback trace, and golden-image FNV-1a checksum.
//
//   tsbe_hardware_run [out.ppm] [width] [height] [frames]

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <vector>

#include "tsbe/frame_packet.hpp"
#include "tsbe/framebuffer.hpp"
#include "tsbe/gpu.hpp"
#include "tsbe/scene.hpp"

namespace {

void addPart(tsbe::Scene& scene, const char* name, tsbe::Mesh mesh, tsbe::Vec3 pos,
             tsbe::Vec3 scale, const tsbe::Material& mat, std::uint32_t parent = 0) {
  tsbe::Node n;
  n.name = name;
  n.parent = parent;
  n.kind = tsbe::NodeKind::Mesh;
  n.translation = pos;
  n.scale = scale;
  n.meshIndex = scene.addMesh(std::move(mesh));
  n.material = mat;
  scene.addNode(n);
}

// Renders a directional shadow map (orthographic depth pass) and applies soft
// PCF 3x3 shadow attenuation onto the colour buffer using world-space depth
// projection for the Software PBR golden-image reference.
void applyDirectionalShadowMap(tsbe::Framebuffer& target, const tsbe::Scene& scene,
                               int shadowSize) {
  const tsbe::Vec3 lightDir = tsbe::normalize(scene.lighting.keyDirection);
  const tsbe::Vec3 lightPos = lightDir * -10.0f;
  const tsbe::Mat4 lightView =
      tsbe::Mat4::lookAt(lightPos, tsbe::Vec3{0.0f, 0.8f, 0.0f}, tsbe::Vec3{0.0f, 1.0f, 0.0f});
  // Orthographic projection covering [-6, 6] x [-6, 6], depth [1, 24].
  tsbe::Mat4 lightProj{};
  for (float& v : lightProj.m) v = 0.0f;
  const float r = 6.0f;
  const float n = 1.0f;
  const float f = 24.0f;
  lightProj.m[0 * 4 + 0] = 1.0f / r;
  lightProj.m[1 * 4 + 1] = 1.0f / r;
  lightProj.m[2 * 4 + 2] = -2.0f / (f - n);
  lightProj.m[3 * 4 + 2] = -(f + n) / (f - n);
  lightProj.m[3 * 4 + 3] = 1.0f;
  const tsbe::Mat4 lightVp = lightProj * lightView;

  // Rasterize shadow casters into a depth-only map.
  std::vector<float> shadowDepth(static_cast<std::size_t>(shadowSize) *
                                     static_cast<std::size_t>(shadowSize),
                                 1.0f);
  for (const tsbe::Node& node : scene.nodes) {
    if (!node.visible || node.kind != tsbe::NodeKind::Mesh || node.meshIndex < 0) continue;
    if (node.name == "Ground") continue;
    const tsbe::Mesh& mesh = scene.meshes[static_cast<std::size_t>(node.meshIndex)];
    const tsbe::Mat4 mvp = lightVp * scene.worldMatrix(node);
    for (std::size_t i = 0; i + 2 < mesh.indices.size(); i += 3) {
      const tsbe::Vec4 c0 = mvp * tsbe::Vec4{mesh.vertices[mesh.indices[i]].position, 1.0f};
      const tsbe::Vec4 c1 = mvp * tsbe::Vec4{mesh.vertices[mesh.indices[i + 1]].position, 1.0f};
      const tsbe::Vec4 c2 = mvp * tsbe::Vec4{mesh.vertices[mesh.indices[i + 2]].position, 1.0f};
      auto toShadow = [&](const tsbe::Vec4& c) {
        const float iw = c.w != 0.0f ? 1.0f / c.w : 1.0f;
        return tsbe::Vec3{(c.x * iw * 0.5f + 0.5f) * static_cast<float>(shadowSize),
                          (0.5f - c.y * iw * 0.5f) * static_cast<float>(shadowSize),
                          c.z * iw * 0.5f + 0.5f};
      };
      const tsbe::Vec3 p0 = toShadow(c0);
      const tsbe::Vec3 p1 = toShadow(c1);
      const tsbe::Vec3 p2 = toShadow(c2);
      const int minX = std::max(0, static_cast<int>(std::floor(std::min({p0.x, p1.x, p2.x}))));
      const int maxX =
          std::min(shadowSize - 1, static_cast<int>(std::ceil(std::max({p0.x, p1.x, p2.x}))));
      const int minY = std::max(0, static_cast<int>(std::floor(std::min({p0.y, p1.y, p2.y}))));
      const int maxY =
          std::min(shadowSize - 1, static_cast<int>(std::ceil(std::max({p0.y, p1.y, p2.y}))));
      const float area = (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x);
      if (std::fabs(area) < 1e-5f) continue;
      const float invArea = 1.0f / area;
      for (int y = minY; y <= maxY; ++y) {
        for (int x = minX; x <= maxX; ++x) {
          const float px = static_cast<float>(x) + 0.5f;
          const float py = static_cast<float>(y) + 0.5f;
          const float w0 = ((p1.x - px) * (p2.y - py) - (p1.y - py) * (p2.x - px)) * invArea;
          const float w1 = ((p2.x - px) * (p0.y - py) - (p2.y - py) * (p0.x - px)) * invArea;
          const float w2 = 1.0f - w0 - w1;
          if (w0 >= 0.0f && w1 >= 0.0f && w2 >= 0.0f) {
            const float z = w0 * p0.z + w1 * p1.z + w2 * p2.z;
            float& cell = shadowDepth[static_cast<std::size_t>(y) *
                                          static_cast<std::size_t>(shadowSize) +
                                      static_cast<std::size_t>(x)];
            if (z < cell) cell = z;
          }
        }
      }
    }
  }

  // Project camera depth buffer back into light space and apply 3x3 PCF shadow.
  const tsbe::Mat4 camVp = scene.camera.viewProjection(target.aspect());
  // Approximate world ray per screen pixel using camera basis.
  const tsbe::Vec3 eye = scene.camera.eye();
  const tsbe::Vec3 forward = tsbe::normalize(scene.camera.target - eye);
  const tsbe::Vec3 right = tsbe::normalize(tsbe::cross(forward, tsbe::Vec3{0.0f, 1.0f, 0.0f}));
  const tsbe::Vec3 up = tsbe::cross(right, forward);
  const float tanHalfFov = std::tan(scene.camera.fovYDegrees * (tsbe::kPi / 180.0f) * 0.5f);
  const float aspect = target.aspect();
  const float nearP = scene.camera.nearPlane;
  const float farP = scene.camera.farPlane;
  (void)camVp;

  for (int y = 0; y < target.height(); ++y) {
    const float ndcY = 1.0f - 2.0f * (static_cast<float>(y) + 0.5f) / static_cast<float>(target.height());
    for (int x = 0; x < target.width(); ++x) {
      const float d = target.depth(x, y);
      if (d >= 0.9999f) continue;
      const float ndcX = 2.0f * (static_cast<float>(x) + 0.5f) / static_cast<float>(target.width()) - 1.0f;
      const float ndcZ = d * 2.0f - 1.0f;
      const float viewZ = (2.0f * nearP * farP) / (farP + nearP - ndcZ * (farP - nearP));
      const tsbe::Vec3 ray = forward + right * (ndcX * aspect * tanHalfFov) + up * (ndcY * tanHalfFov);
      const tsbe::Vec3 worldPos = eye + ray * viewZ;
      if (worldPos.y > 0.08f) continue;  // Ground receiver shadow pass

      const tsbe::Vec4 lp = lightVp * tsbe::Vec4{worldPos, 1.0f};
      const float sx = (lp.x / lp.w * 0.5f + 0.5f) * static_cast<float>(shadowSize);
      const float sy = (0.5f - lp.y / lp.w * 0.5f) * static_cast<float>(shadowSize);
      const float sz = lp.z / lp.w * 0.5f + 0.5f;
      const int ix = static_cast<int>(sx);
      const int iy = static_cast<int>(sy);
      if (ix < 1 || ix >= shadowSize - 1 || iy < 1 || iy >= shadowSize - 1) continue;

      int occluded = 0;
      for (int oy = -1; oy <= 1; ++oy) {
        for (int ox = -1; ox <= 1; ++ox) {
          const float sample =
              shadowDepth[static_cast<std::size_t>(iy + oy) *
                              static_cast<std::size_t>(shadowSize) +
                          static_cast<std::size_t>(ix + ox)];
          if (sz - 0.008f > sample) ++occluded;
        }
      }
      if (occluded > 0) {
        const float factor = 1.0f - 0.55f * (static_cast<float>(occluded) / 9.0f);
        tsbe::Rgba& px = target.pixel(x, y);
        px.r = static_cast<std::uint8_t>(static_cast<float>(px.r) * factor);
        px.g = static_cast<std::uint8_t>(static_cast<float>(px.g) * factor);
        px.b = static_cast<std::uint8_t>(static_cast<float>(px.b) * factor);
      }
    }
  }
}

tsbe::Scene buildSentinelScene() {
  tsbe::Scene scene;
  scene.lighting.ambient = 0.16f;
  scene.lighting.keyDirection = tsbe::normalize(tsbe::Vec3{-0.52f, -0.78f, -0.35f});
  scene.lighting.keyIntensity = 2.8f;
  scene.lighting.fillAmount = 0.55f;
  scene.lighting.accent = tsbe::Vec3{0.29f, 0.62f, 1.0f};
  scene.lighting.fresnelStrength = 0.14f;

  // Ground plane
  tsbe::Material ground;
  ground.albedo = tsbe::Vec3{0.055f, 0.055f, 0.062f};
  ground.metallic = 0.05f;
  ground.roughness = 0.82f;
  addPart(scene, "Ground", tsbe::makePlane(24.0f, 24.0f, 1), tsbe::Vec3{0.0f, 0.0f, 0.0f},
          tsbe::Vec3{1.0f, 1.0f, 1.0f}, ground);

  // Articulated glTF-style sentinel character on a plinth
  tsbe::Material plinthMat;
  plinthMat.albedo = tsbe::Vec3{0.16f, 0.17f, 0.20f};
  plinthMat.metallic = 0.15f;
  plinthMat.roughness = 0.65f;
  addPart(scene, "Plinth", tsbe::makeCylinder(1.25f, 0.24f, 32), tsbe::Vec3{0.0f, 0.12f, 0.0f},
          tsbe::Vec3{1.0f, 1.0f, 1.0f}, plinthMat);

  tsbe::Material armorMat;
  armorMat.albedo = tsbe::Vec3{0.58f, 0.62f, 0.70f};
  armorMat.metallic = 0.92f;
  armorMat.roughness = 0.24f;

  tsbe::Material darkAlloy;
  darkAlloy.albedo = tsbe::Vec3{0.22f, 0.24f, 0.28f};
  darkAlloy.metallic = 0.75f;
  darkAlloy.roughness = 0.42f;

  tsbe::Material visorMat;
  visorMat.albedo = tsbe::Vec3{0.29f, 0.62f, 1.0f};
  visorMat.metallic = 0.20f;
  visorMat.roughness = 0.12f;

  // Legs, torso, pauldrons, head, visor
  addPart(scene, "LeftLeg", tsbe::makeCylinder(0.18f, 0.92f, 20), tsbe::Vec3{-0.28f, 0.70f, 0.0f},
          tsbe::Vec3{1.0f, 1.0f, 1.0f}, darkAlloy);
  addPart(scene, "RightLeg", tsbe::makeCylinder(0.18f, 0.92f, 20), tsbe::Vec3{0.28f, 0.70f, 0.0f},
          tsbe::Vec3{1.0f, 1.0f, 1.0f}, darkAlloy);
  addPart(scene, "Torso", tsbe::makeBox(0.92f, 1.05f, 0.56f, 1), tsbe::Vec3{0.0f, 1.68f, 0.0f},
          tsbe::Vec3{1.0f, 1.0f, 1.0f}, armorMat);
  addPart(scene, "LeftPauldron", tsbe::makeSphere(0.32f, 18, 24), tsbe::Vec3{-0.68f, 2.04f, 0.0f},
          tsbe::Vec3{1.0f, 0.92f, 1.0f}, armorMat);
  addPart(scene, "RightPauldron", tsbe::makeSphere(0.32f, 18, 24), tsbe::Vec3{0.68f, 2.04f, 0.0f},
          tsbe::Vec3{1.0f, 0.92f, 1.0f}, armorMat);
  addPart(scene, "Head", tsbe::makeSphere(0.34f, 20, 28), tsbe::Vec3{0.0f, 2.54f, 0.0f},
          tsbe::Vec3{0.92f, 1.05f, 0.96f}, armorMat);
  addPart(scene, "Visor", tsbe::makeBox(0.46f, 0.14f, 0.18f, 1), tsbe::Vec3{0.0f, 2.56f, 0.25f},
          tsbe::Vec3{1.0f, 1.0f, 1.0f}, visorMat);

  // Flanking PBR calibration spheres (dielectric matte + brushed metal)
  tsbe::Material matteSphere;
  matteSphere.albedo = tsbe::Vec3{0.44f, 0.46f, 0.52f};
  matteSphere.metallic = 0.0f;
  matteSphere.roughness = 0.72f;
  addPart(scene, "CalibrationDielectric", tsbe::makeSphere(0.56f, 22, 28),
          tsbe::Vec3{-2.2f, 0.56f, 0.6f}, tsbe::Vec3{1.0f, 1.0f, 1.0f}, matteSphere);

  tsbe::Material polishedMetal;
  polishedMetal.albedo = tsbe::Vec3{0.76f, 0.80f, 0.88f};
  polishedMetal.metallic = 1.0f;
  polishedMetal.roughness = 0.16f;
  addPart(scene, "CalibrationMetal", tsbe::makeSphere(0.56f, 22, 28),
          tsbe::Vec3{2.2f, 0.56f, 0.6f}, tsbe::Vec3{1.0f, 1.0f, 1.0f}, polishedMetal);

  // Two point lights (cool key accent + warm rim fill)
  tsbe::PointLight cool;
  cool.position = tsbe::Vec3{-2.4f, 3.4f, 2.8f};
  cool.color = tsbe::Vec3{0.35f, 0.68f, 1.0f};
  cool.intensity = 10.0f;
  cool.range = 16.0f;
  scene.lighting.pointLights.push_back(cool);

  tsbe::PointLight warm;
  warm.position = tsbe::Vec3{2.8f, 2.6f, 2.4f};
  warm.color = tsbe::Vec3{1.0f, 0.90f, 0.78f};
  warm.intensity = 8.5f;
  warm.range = 15.0f;
  scene.lighting.pointLights.push_back(warm);

  scene.camera.target = tsbe::Vec3{0.0f, 1.35f, 0.0f};
  scene.camera.distance = 6.2f;
  scene.camera.yaw = 0.42f;
  scene.camera.pitch = 0.22f;
  return scene;
}

}  // namespace

int main(int argc, char** argv) {
  const char* outPath = argc > 1 ? argv[1] : "hardware_run.ppm";
  const int width = argc > 2 ? std::atoi(argv[2]) : 960;
  const int height = argc > 3 ? std::atoi(argv[3]) : 540;
  const int frames = argc > 4 ? std::atoi(argv[4]) : 3;

  const tsbe::GpuProbe probe = tsbe::probeGpu();
  std::printf("TSBE Phase A1 Hardware Run\n");
  std::printf("Probe summary : %s\n", probe.summary().c_str());
  for (const std::string& line : probe.fallbackLog) {
    std::printf("  %s\n", line.c_str());
  }

  tsbe::Scene scene = buildSentinelScene();
  const tsbe::FramePacket packet =
      tsbe::buildFramePacket(scene, static_cast<std::uint32_t>(width),
                             static_cast<std::uint32_t>(height), 1);
  const std::vector<std::uint8_t> encoded = tsbe::serializeFramePacket(packet);

  tsbe::Framebuffer fb(width, height);
  tsbe::GpuRenderResult lastResult;
  double totalMs = 0.0;

  for (int f = 0; f < frames; ++f) {
    fb.clear(tsbe::Rgba::fromHex(0x0a0a0b));
    const auto t0 = std::chrono::steady_clock::now();
    lastResult = tsbe::renderWithGpu(fb, scene, probe, false);
    if (lastResult.path == tsbe::GpuPath::Software) {
      applyDirectionalShadowMap(fb, scene, 256);
    }
    const auto t1 = std::chrono::steady_clock::now();
    totalMs += std::chrono::duration<double, std::milli>(t1 - t0).count();
  }

  const double avgMs = frames > 0 ? totalMs / static_cast<double>(frames) : 0.0;
  const double fps = avgMs > 0.0 ? 1000.0 / avgMs : 0.0;

  const std::uint32_t goldenHash =
      tsbe::fnv1a32(reinterpret_cast<const std::uint8_t*>(fb.colour().data()),
                    fb.colour().size() * sizeof(tsbe::Rgba));

  for (const std::string& line : lastResult.fallbackLog) {
    std::printf("  %s\n", line.c_str());
  }
  if (!fb.writePpm(outPath)) {
    std::fprintf(stderr, "failed to write %s\n", outPath);
    return 1;
  }

  std::printf("Active path   : %s\n", tsbe::gpuPathName(lastResult.path));
  std::printf("Resolution    : %dx%d\n", width, height);
  std::printf("Frame time    : %.2f ms (%.2f FPS across %d frames)\n", avgMs, fps, frames);
  std::printf("Triangles     : %llu drawn (%llu submitted)\n",
              static_cast<unsigned long long>(lastResult.stats.trianglesDrawn),
              static_cast<unsigned long long>(lastResult.stats.trianglesSubmitted));
  std::printf("Fragments     : %llu shaded\n",
              static_cast<unsigned long long>(lastResult.stats.fragmentsShaded));
  std::printf("FramePacket   : %zu bytes (%zu meshes, %zu lights)\n", encoded.size(),
              packet.meshes.size(), packet.lights.size());
  std::printf("Golden FNV1a  : 0x%08x\n", goldenHash);
  std::printf("Output        : %s\n", outPath);
  return 0;
}
