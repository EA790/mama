#pragma once
// Authoritative C++ Vulkan 1.1 core (+ optional 1.3 extensions) device path.
//
// Design rules:
//   - Vulkan 1.1 is the mandatory baseline (broad Mali-G57 / Android + desktop).
//   - Vulkan 1.3 features (dynamic rendering, synchronization2) are probed and
//     enabled only when the physical device advertises them.
//   - All Vulkan entry points are loaded dynamically via dlopen("libvulkan.so.1")
//     and vkGetInstanceProcAddr / vkGetDeviceProcAddr (VK_NO_PROTOTYPES), so
//     the renderer builds cleanly on machines without a Vulkan loader installed.
//   - Offscreen readback is first-class for golden-image CI and headless tests;
//     a caller-supplied VkSurfaceKHR enables swapchain presentation on a real
//     desktop or Android display.
//   - VK_ERROR_DEVICE_LOST / VK_ERROR_OUT_OF_DATE_KHR trigger explicit recovery
//     with logged status rather than silent crashes.

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

#include "tsbe/framebuffer.hpp"
#include "tsbe/gpu.hpp"
#include "tsbe/math.hpp"
#include "tsbe/scene.hpp"

namespace tsbe {

/// std140 uniform buffer layout matching shaders/scene.vert and shaders/scene.frag
/// (set = 0, binding = 0). Byte size and offsets are asserted at compile time.
struct alignas(16) CameraBlock {
  float uViewProjection[16];     // offset 0   (64 bytes)
  float uEye[4];                 // offset 64  (16 bytes)
  float uKeyDir[4];              // offset 80  (16 bytes): xyz travel dir, w intensity
  float uKeyColor[4];            // offset 96  (16 bytes): rgb colour, w fill amount
  float uFillDir[4];             // offset 112 (16 bytes): xyz travel dir, w ambient
  float uAccent[4];              // offset 128 (16 bytes): rgb rim colour, w strength
  float uPointPosition[4][4];    // offset 144 (64 bytes): xyz position, w range
  float uPointColor[4][4];       // offset 208 (64 bytes): rgb colour, w intensity
  float uParams[4];              // offset 272 (16 bytes): x enabled point light count
};

static_assert(sizeof(CameraBlock) == 288, "CameraBlock must match std140 UBO layout");
static_assert(offsetof(CameraBlock, uEye) == 64, "uEye std140 offset mismatch");
static_assert(offsetof(CameraBlock, uPointPosition) == 144, "uPointPosition std140 offset mismatch");
static_assert(offsetof(CameraBlock, uPointColor) == 208, "uPointColor std140 offset mismatch");
static_assert(offsetof(CameraBlock, uParams) == 272, "uParams std140 offset mismatch");

/// Push constant block matching shaders/scene.vert and shaders/scene.frag.
struct alignas(16) PushDraw {
  float uModel[16];   // offset 0  (64 bytes)
  float uAlbedo[4];   // offset 64 (16 bytes): rgb albedo, w metallic
  float uParams[4];   // offset 80 (16 bytes): x roughness, yzw unused
};

static_assert(sizeof(PushDraw) == 96, "PushDraw must match 96-byte push constant range");
static_assert(offsetof(PushDraw, uAlbedo) == 64, "PushDraw::uAlbedo offset mismatch");
static_assert(offsetof(PushDraw, uParams) == 80, "PushDraw::uParams offset mismatch");

/// Packs Scene camera + lighting into the std140 CameraBlock shared by Vulkan.
CameraBlock packCameraBlock(const Scene& scene, float aspect);

/// Packs a single draw call's model matrix and PBR material into PushDraw.
PushDraw packPushDraw(const GpuDrawItem& item);

struct VulkanCapabilities {
  std::uint32_t apiVersion = 0;
  std::uint32_t major = 0;
  std::uint32_t minor = 0;
  std::uint32_t patch = 0;
  std::uint32_t vendorId = 0;
  std::uint32_t deviceId = 0;
  std::uint32_t deviceType = 0;
  std::uint32_t graphicsQueueFamily = UINT32_MAX;
  std::uint32_t presentQueueFamily = UINT32_MAX;
  std::uint32_t maxPushConstantsSize = 0;
  std::string deviceName;
  bool hasVulkan11 = false;
  bool hasVulkan13 = false;
  bool supportsDynamicRendering = false;
  bool supportsSynchronization2 = false;
  bool supportsSwapchain = false;

  std::string versionString() const;
};

struct VulkanSwapchainDesc {
  std::uint32_t width = 640;
  std::uint32_t height = 480;
  std::uint32_t minImageCount = 2;
  /// Non-zero opaque VkSurfaceKHR handle when presenting to an OS window/SurfaceView;
  /// 0 selects offscreen render target + staging readback.
  std::uint64_t surfaceHandle = 0;
};

enum class VulkanDeviceState : std::uint8_t {
  Uninitialized = 0,
  Ready = 1,
  DeviceLost = 2,
  Recovered = 3,
  Unavailable = 4,
};

struct VulkanDrawReport {
  bool ok = false;
  bool usedDynamicRendering = false;
  bool usedSynchronization2 = false;
  std::uint32_t batchedDraws = 0;
  std::uint32_t recoveryAttempts = 0;
  std::string reason;
};

/// Manages the Vulkan 1.1+ instance, physical/logical device, queues, swapchain
/// or offscreen render targets, SPIR-V graphics pipeline, batched command
/// buffers, readback staging buffer, and VK_ERROR_DEVICE_LOST recovery.
class VulkanBackend {
 public:
  VulkanBackend();
  ~VulkanBackend();

  VulkanBackend(const VulkanBackend&) = delete;
  VulkanBackend& operator=(const VulkanBackend&) = delete;

  /// Initializes Vulkan 1.1 core (+ optional 1.3 extensions) and builds the
  /// render pass / SPIR-V PBR graphics pipeline for `desc`.
  bool initialize(const VulkanSwapchainDesc& desc, std::string& reasonOut);

  /// Cleanly destroys all Vulkan objects and unloads libvulkan.
  void shutdown();

  /// Records a single batched command buffer for all draws in `frame`, submits
  /// it to the graphics queue, and reads RGBA8 pixels back into `target`.
  VulkanDrawReport renderBatch(const GpuFrame& frame, const Scene& scene, Framebuffer& target,
                               RenderStats& stats);

  /// Handles VK_ERROR_DEVICE_LOST / swapchain invalidation by tearing down and
  /// re-initializing all device resources.
  bool recoverDeviceLost(std::string& reasonOut);

  /// Simulates a device-loss transition so unit tests can exercise recovery
  /// state handling even on headless hosts without a Vulkan ICD.
  void notifyDeviceLostForTest(const std::string& cause);

  bool isReady() const {
    return state_ == VulkanDeviceState::Ready || state_ == VulkanDeviceState::Recovered;
  }
  VulkanDeviceState state() const { return state_; }
  const VulkanCapabilities& capabilities() const { return caps_; }
  std::uint32_t recoveryCount() const { return recoveryCount_; }
  const std::vector<std::string>& log() const { return log_; }

 private:
  struct Impl;
  Impl* impl_ = nullptr;
  VulkanDeviceState state_ = VulkanDeviceState::Uninitialized;
  VulkanCapabilities caps_;
  VulkanSwapchainDesc lastDesc_;
  std::uint32_t recoveryCount_ = 0;
  std::vector<std::string> log_;
};

}  // namespace tsbe
