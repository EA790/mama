#define VK_NO_PROTOTYPES
#include "tsbe/vulkan.hpp"

#include <dlfcn.h>
#include <vulkan/vulkan_core.h>

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "../shaders/embedded_shaders.hpp"

namespace tsbe {

namespace {

constexpr std::uint32_t kVkApi11 = VK_MAKE_API_VERSION(0, 1, 1, 0);
constexpr std::uint32_t kVkApi13 = VK_MAKE_API_VERSION(0, 1, 3, 0);

void* openVulkanLoader() {
  const char* names[] = {"libvulkan.so.1", "libvulkan.so"};
  for (const char* name : names) {
    if (void* h = dlopen(name, RTLD_NOW | RTLD_LOCAL)) return h;
  }
  return nullptr;
}

template <typename Fn>
Fn loadProc(PFN_vkGetInstanceProcAddr getProc, VkInstance instance, const char* name) {
  if (!getProc) return nullptr;
  return reinterpret_cast<Fn>(getProc(instance, name));
}

template <typename Fn>
Fn loadDevProc(PFN_vkGetDeviceProcAddr getProc, VkDevice device, const char* name) {
  if (!getProc) return nullptr;
  return reinterpret_cast<Fn>(getProc(device, name));
}

struct VkDispatch {
  PFN_vkGetInstanceProcAddr getInstanceProcAddr = nullptr;
  PFN_vkEnumerateInstanceVersion enumerateInstanceVersion = nullptr;
  PFN_vkCreateInstance createInstance = nullptr;
  PFN_vkDestroyInstance destroyInstance = nullptr;
  PFN_vkEnumeratePhysicalDevices enumeratePhysicalDevices = nullptr;
  PFN_vkGetPhysicalDeviceProperties getPhysicalDeviceProperties = nullptr;
  PFN_vkGetPhysicalDeviceMemoryProperties getPhysicalDeviceMemoryProperties = nullptr;
  PFN_vkGetPhysicalDeviceQueueFamilyProperties getPhysicalDeviceQueueFamilyProperties = nullptr;
  PFN_vkEnumerateDeviceExtensionProperties enumerateDeviceExtensionProperties = nullptr;
  PFN_vkCreateDevice createDevice = nullptr;
  PFN_vkGetDeviceProcAddr getDeviceProcAddr = nullptr;

  // Device-level entry points
  PFN_vkDestroyDevice destroyDevice = nullptr;
  PFN_vkGetDeviceQueue getDeviceQueue = nullptr;
  PFN_vkDeviceWaitIdle deviceWaitIdle = nullptr;
  PFN_vkCreateCommandPool createCommandPool = nullptr;
  PFN_vkDestroyCommandPool destroyCommandPool = nullptr;
  PFN_vkAllocateCommandBuffers allocateCommandBuffers = nullptr;
  PFN_vkFreeCommandBuffers freeCommandBuffers = nullptr;
  PFN_vkResetCommandBuffer resetCommandBuffer = nullptr;
  PFN_vkBeginCommandBuffer beginCommandBuffer = nullptr;
  PFN_vkEndCommandBuffer endCommandBuffer = nullptr;
  PFN_vkQueueSubmit queueSubmit = nullptr;
  PFN_vkCreateFence createFence = nullptr;
  PFN_vkDestroyFence destroyFence = nullptr;
  PFN_vkWaitForFences waitForFences = nullptr;
  PFN_vkResetFences resetFences = nullptr;
  PFN_vkCreateBuffer createBuffer = nullptr;
  PFN_vkDestroyBuffer destroyBuffer = nullptr;
  PFN_vkGetBufferMemoryRequirements getBufferMemoryRequirements = nullptr;
  PFN_vkBindBufferMemory bindBufferMemory = nullptr;
  PFN_vkCreateImage createImage = nullptr;
  PFN_vkDestroyImage destroyImage = nullptr;
  PFN_vkGetImageMemoryRequirements getImageMemoryRequirements = nullptr;
  PFN_vkBindImageMemory bindImageMemory = nullptr;
  PFN_vkCreateImageView createImageView = nullptr;
  PFN_vkDestroyImageView destroyImageView = nullptr;
  PFN_vkAllocateMemory allocateMemory = nullptr;
  PFN_vkFreeMemory freeMemory = nullptr;
  PFN_vkMapMemory mapMemory = nullptr;
  PFN_vkUnmapMemory unmapMemory = nullptr;
  PFN_vkCreateRenderPass createRenderPass = nullptr;
  PFN_vkDestroyRenderPass destroyRenderPass = nullptr;
  PFN_vkCreateFramebuffer createFramebuffer = nullptr;
  PFN_vkDestroyFramebuffer destroyFramebuffer = nullptr;
  PFN_vkCreateShaderModule createShaderModule = nullptr;
  PFN_vkDestroyShaderModule destroyShaderModule = nullptr;
  PFN_vkCreateDescriptorSetLayout createDescriptorSetLayout = nullptr;
  PFN_vkDestroyDescriptorSetLayout destroyDescriptorSetLayout = nullptr;
  PFN_vkCreateDescriptorPool createDescriptorPool = nullptr;
  PFN_vkDestroyDescriptorPool destroyDescriptorPool = nullptr;
  PFN_vkAllocateDescriptorSets allocateDescriptorSets = nullptr;
  PFN_vkUpdateDescriptorSets updateDescriptorSets = nullptr;
  PFN_vkCreatePipelineLayout createPipelineLayout = nullptr;
  PFN_vkDestroyPipelineLayout destroyPipelineLayout = nullptr;
  PFN_vkCreateGraphicsPipelines createGraphicsPipelines = nullptr;
  PFN_vkDestroyPipeline destroyPipeline = nullptr;
  PFN_vkCmdBeginRenderPass cmdBeginRenderPass = nullptr;
  PFN_vkCmdEndRenderPass cmdEndRenderPass = nullptr;
  PFN_vkCmdBindPipeline cmdBindPipeline = nullptr;
  PFN_vkCmdBindDescriptorSets cmdBindDescriptorSets = nullptr;
  PFN_vkCmdBindVertexBuffers cmdBindVertexBuffers = nullptr;
  PFN_vkCmdBindIndexBuffer cmdBindIndexBuffer = nullptr;
  PFN_vkCmdPushConstants cmdPushConstants = nullptr;
  PFN_vkCmdSetViewport cmdSetViewport = nullptr;
  PFN_vkCmdSetScissor cmdSetScissor = nullptr;
  PFN_vkCmdDrawIndexed cmdDrawIndexed = nullptr;
  PFN_vkCmdPipelineBarrier cmdPipelineBarrier = nullptr;
  PFN_vkCmdCopyImageToBuffer cmdCopyImageToBuffer = nullptr;

  // Optional swapchain & Vulkan 1.3 extension entry points
  PFN_vkGetPhysicalDeviceSurfaceSupportKHR getPhysicalDeviceSurfaceSupport = nullptr;
  PFN_vkGetPhysicalDeviceSurfaceCapabilitiesKHR getPhysicalDeviceSurfaceCapabilities = nullptr;
  PFN_vkCreateSwapchainKHR createSwapchain = nullptr;
  PFN_vkDestroySwapchainKHR destroySwapchain = nullptr;
  PFN_vkGetSwapchainImagesKHR getSwapchainImages = nullptr;
  PFN_vkCmdBeginRendering cmdBeginRendering = nullptr;
  PFN_vkCmdEndRendering cmdEndRendering = nullptr;
  PFN_vkCmdPipelineBarrier2 cmdPipelineBarrier2 = nullptr;
};

struct BufferAlloc {
  VkBuffer buffer = VK_NULL_HANDLE;
  VkDeviceMemory memory = VK_NULL_HANDLE;
  VkDeviceSize size = 0;
};

struct ImageAlloc {
  VkImage image = VK_NULL_HANDLE;
  VkDeviceMemory memory = VK_NULL_HANDLE;
  VkImageView view = VK_NULL_HANDLE;
};

bool findMemoryType(const VkPhysicalDeviceMemoryProperties& props, std::uint32_t typeBits,
                    VkMemoryPropertyFlags required, std::uint32_t& outIndex) {
  for (std::uint32_t i = 0; i < props.memoryTypeCount; ++i) {
    if ((typeBits & (1u << i)) != 0 &&
        (props.memoryTypes[i].propertyFlags & required) == required) {
      outIndex = i;
      return true;
    }
  }
  return false;
}

bool createBuffer(const VkDispatch& vk, VkDevice device,
                  const VkPhysicalDeviceMemoryProperties& memProps, VkDeviceSize size,
                  VkBufferUsageFlags usage, VkMemoryPropertyFlags memFlags, BufferAlloc& out) {
  VkBufferCreateInfo bci{};
  bci.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
  bci.size = std::max<VkDeviceSize>(size, 16u);
  bci.usage = usage;
  bci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
  if (vk.createBuffer(device, &bci, nullptr, &out.buffer) != VK_SUCCESS) return false;

  VkMemoryRequirements req{};
  vk.getBufferMemoryRequirements(device, out.buffer, &req);
  std::uint32_t memIndex = 0;
  if (!findMemoryType(memProps, req.memoryTypeBits, memFlags, memIndex)) {
    vk.destroyBuffer(device, out.buffer, nullptr);
    out.buffer = VK_NULL_HANDLE;
    return false;
  }

  VkMemoryAllocateInfo mai{};
  mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
  mai.allocationSize = req.size;
  mai.memoryTypeIndex = memIndex;
  if (vk.allocateMemory(device, &mai, nullptr, &out.memory) != VK_SUCCESS) {
    vk.destroyBuffer(device, out.buffer, nullptr);
    out.buffer = VK_NULL_HANDLE;
    return false;
  }
  if (vk.bindBufferMemory(device, out.buffer, out.memory, 0) != VK_SUCCESS) {
    vk.freeMemory(device, out.memory, nullptr);
    vk.destroyBuffer(device, out.buffer, nullptr);
    out = BufferAlloc{};
    return false;
  }
  out.size = bci.size;
  return true;
}

void destroyBuffer(const VkDispatch& vk, VkDevice device, BufferAlloc& alloc) {
  if (alloc.buffer != VK_NULL_HANDLE && vk.destroyBuffer) {
    vk.destroyBuffer(device, alloc.buffer, nullptr);
  }
  if (alloc.memory != VK_NULL_HANDLE && vk.freeMemory) {
    vk.freeMemory(device, alloc.memory, nullptr);
  }
  alloc = BufferAlloc{};
}

bool createImage2D(const VkDispatch& vk, VkDevice device,
                   const VkPhysicalDeviceMemoryProperties& memProps, std::uint32_t width,
                   std::uint32_t height, VkFormat format, VkImageUsageFlags usage,
                   VkImageAspectFlags aspect, ImageAlloc& out) {
  VkImageCreateInfo ici{};
  ici.sType = VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO;
  ici.imageType = VK_IMAGE_TYPE_2D;
  ici.format = format;
  ici.extent = VkExtent3D{width, height, 1};
  ici.mipLevels = 1;
  ici.arrayLayers = 1;
  ici.samples = VK_SAMPLE_COUNT_1_BIT;
  ici.tiling = VK_IMAGE_TILING_OPTIMAL;
  ici.usage = usage;
  ici.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
  ici.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
  if (vk.createImage(device, &ici, nullptr, &out.image) != VK_SUCCESS) return false;

  VkMemoryRequirements req{};
  vk.getImageMemoryRequirements(device, out.image, &req);
  std::uint32_t memIndex = 0;
  if (!findMemoryType(memProps, req.memoryTypeBits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT,
                      memIndex)) {
    vk.destroyImage(device, out.image, nullptr);
    out.image = VK_NULL_HANDLE;
    return false;
  }

  VkMemoryAllocateInfo mai{};
  mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
  mai.allocationSize = req.size;
  mai.memoryTypeIndex = memIndex;
  if (vk.allocateMemory(device, &mai, nullptr, &out.memory) != VK_SUCCESS) {
    vk.destroyImage(device, out.image, nullptr);
    out.image = VK_NULL_HANDLE;
    return false;
  }
  if (vk.bindImageMemory(device, out.image, out.memory, 0) != VK_SUCCESS) {
    vk.freeMemory(device, out.memory, nullptr);
    vk.destroyImage(device, out.image, nullptr);
    out = ImageAlloc{};
    return false;
  }

  VkImageViewCreateInfo ivci{};
  ivci.sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO;
  ivci.image = out.image;
  ivci.viewType = VK_IMAGE_VIEW_TYPE_2D;
  ivci.format = format;
  ivci.subresourceRange.aspectMask = aspect;
  ivci.subresourceRange.baseMipLevel = 0;
  ivci.subresourceRange.levelCount = 1;
  ivci.subresourceRange.baseArrayLayer = 0;
  ivci.subresourceRange.layerCount = 1;
  if (vk.createImageView(device, &ivci, nullptr, &out.view) != VK_SUCCESS) {
    vk.freeMemory(device, out.memory, nullptr);
    vk.destroyImage(device, out.image, nullptr);
    out = ImageAlloc{};
    return false;
  }
  return true;
}

void destroyImage(const VkDispatch& vk, VkDevice device, ImageAlloc& alloc) {
  if (alloc.view != VK_NULL_HANDLE && vk.destroyImageView) {
    vk.destroyImageView(device, alloc.view, nullptr);
  }
  if (alloc.image != VK_NULL_HANDLE && vk.destroyImage) {
    vk.destroyImage(device, alloc.image, nullptr);
  }
  if (alloc.memory != VK_NULL_HANDLE && vk.freeMemory) {
    vk.freeMemory(device, alloc.memory, nullptr);
  }
  alloc = ImageAlloc{};
}

}  // namespace

CameraBlock packCameraBlock(const Scene& scene, float aspect) {
  CameraBlock block{};
  const Mat4 vp = scene.camera.viewProjection(aspect);
  std::memcpy(block.uViewProjection, vp.m, sizeof(vp.m));

  const Vec3 eye = scene.camera.eye();
  block.uEye[0] = eye.x;
  block.uEye[1] = eye.y;
  block.uEye[2] = eye.z;
  block.uEye[3] = 0.0f;

  const Lighting& l = scene.lighting;
  block.uKeyDir[0] = l.keyDirection.x;
  block.uKeyDir[1] = l.keyDirection.y;
  block.uKeyDir[2] = l.keyDirection.z;
  block.uKeyDir[3] = l.keyIntensity;

  block.uKeyColor[0] = l.keyColor.x;
  block.uKeyColor[1] = l.keyColor.y;
  block.uKeyColor[2] = l.keyColor.z;
  block.uKeyColor[3] = l.fillAmount;

  block.uFillDir[0] = l.fillDirection.x;
  block.uFillDir[1] = l.fillDirection.y;
  block.uFillDir[2] = l.fillDirection.z;
  block.uFillDir[3] = l.ambient;

  block.uAccent[0] = l.accent.x;
  block.uAccent[1] = l.accent.y;
  block.uAccent[2] = l.accent.z;
  block.uAccent[3] = l.fresnelStrength;

  int enabledCount = 0;
  for (const PointLight& pt : l.pointLights) {
    if (enabledCount >= 4) break;
    if (!pt.enabled || pt.intensity <= 0.0f) continue;
    block.uPointPosition[enabledCount][0] = pt.position.x;
    block.uPointPosition[enabledCount][1] = pt.position.y;
    block.uPointPosition[enabledCount][2] = pt.position.z;
    block.uPointPosition[enabledCount][3] = pt.range > 0.0f ? pt.range : 1.0f;

    block.uPointColor[enabledCount][0] = pt.color.x;
    block.uPointColor[enabledCount][1] = pt.color.y;
    block.uPointColor[enabledCount][2] = pt.color.z;
    block.uPointColor[enabledCount][3] = pt.intensity;
    ++enabledCount;
  }
  block.uParams[0] = static_cast<float>(enabledCount);
  return block;
}

PushDraw packPushDraw(const GpuDrawItem& item) {
  PushDraw push{};
  std::memcpy(push.uModel, item.model.m, sizeof(item.model.m));
  push.uAlbedo[0] = item.material.albedo.x;
  push.uAlbedo[1] = item.material.albedo.y;
  push.uAlbedo[2] = item.material.albedo.z;
  push.uAlbedo[3] = item.material.metallic;
  push.uParams[0] = item.material.roughness;
  return push;
}

std::string VulkanCapabilities::versionString() const {
  char buf[48];
  std::snprintf(buf, sizeof(buf), "Vulkan %u.%u.%u", major, minor, patch);
  return buf;
}

struct VulkanBackend::Impl {
  void* library = nullptr;
  VkDispatch vk{};
  VkInstance instance = VK_NULL_HANDLE;
  VkPhysicalDevice physicalDevice = VK_NULL_HANDLE;
  VkPhysicalDeviceMemoryProperties memProps{};
  VkDevice device = VK_NULL_HANDLE;
  VkQueue graphicsQueue = VK_NULL_HANDLE;
  VkCommandPool commandPool = VK_NULL_HANDLE;
  VkCommandBuffer commandBuffer = VK_NULL_HANDLE;
  VkFence submitFence = VK_NULL_HANDLE;

  VkSwapchainKHR swapchain = VK_NULL_HANDLE;
  std::vector<VkImage> swapchainImages;

  ImageAlloc offscreenColor{};
  ImageAlloc offscreenDepth{};
  VkRenderPass renderPass = VK_NULL_HANDLE;
  VkFramebuffer framebuffer = VK_NULL_HANDLE;

  VkDescriptorSetLayout descriptorSetLayout = VK_NULL_HANDLE;
  VkDescriptorPool descriptorPool = VK_NULL_HANDLE;
  VkDescriptorSet descriptorSet = VK_NULL_HANDLE;
  VkPipelineLayout pipelineLayout = VK_NULL_HANDLE;
  VkPipeline graphicsPipeline = VK_NULL_HANDLE;
  BufferAlloc cameraUbo{};

  std::uint32_t targetWidth = 0;
  std::uint32_t targetHeight = 0;

  bool loadInstanceProcs() {
    vk.getInstanceProcAddr =
        reinterpret_cast<PFN_vkGetInstanceProcAddr>(dlsym(library, "vkGetInstanceProcAddr"));
    if (!vk.getInstanceProcAddr) return false;
    vk.enumerateInstanceVersion =
        loadProc<PFN_vkEnumerateInstanceVersion>(vk.getInstanceProcAddr, nullptr,
                                                 "vkEnumerateInstanceVersion");
    vk.createInstance =
        loadProc<PFN_vkCreateInstance>(vk.getInstanceProcAddr, nullptr, "vkCreateInstance");
    return vk.createInstance != nullptr;
  }

  bool loadAfterInstance() {
    vk.destroyInstance =
        loadProc<PFN_vkDestroyInstance>(vk.getInstanceProcAddr, instance, "vkDestroyInstance");
    vk.enumeratePhysicalDevices = loadProc<PFN_vkEnumeratePhysicalDevices>(
        vk.getInstanceProcAddr, instance, "vkEnumeratePhysicalDevices");
    vk.getPhysicalDeviceProperties = loadProc<PFN_vkGetPhysicalDeviceProperties>(
        vk.getInstanceProcAddr, instance, "vkGetPhysicalDeviceProperties");
    vk.getPhysicalDeviceMemoryProperties = loadProc<PFN_vkGetPhysicalDeviceMemoryProperties>(
        vk.getInstanceProcAddr, instance, "vkGetPhysicalDeviceMemoryProperties");
    vk.getPhysicalDeviceQueueFamilyProperties =
        loadProc<PFN_vkGetPhysicalDeviceQueueFamilyProperties>(
            vk.getInstanceProcAddr, instance, "vkGetPhysicalDeviceQueueFamilyProperties");
    vk.enumerateDeviceExtensionProperties = loadProc<PFN_vkEnumerateDeviceExtensionProperties>(
        vk.getInstanceProcAddr, instance, "vkEnumerateDeviceExtensionProperties");
    vk.createDevice =
        loadProc<PFN_vkCreateDevice>(vk.getInstanceProcAddr, instance, "vkCreateDevice");
    vk.getDeviceProcAddr = loadProc<PFN_vkGetDeviceProcAddr>(vk.getInstanceProcAddr, instance,
                                                             "vkGetDeviceProcAddr");
    vk.getPhysicalDeviceSurfaceSupport = loadProc<PFN_vkGetPhysicalDeviceSurfaceSupportKHR>(
        vk.getInstanceProcAddr, instance, "vkGetPhysicalDeviceSurfaceSupportKHR");
    vk.getPhysicalDeviceSurfaceCapabilities =
        loadProc<PFN_vkGetPhysicalDeviceSurfaceCapabilitiesKHR>(
            vk.getInstanceProcAddr, instance, "vkGetPhysicalDeviceSurfaceCapabilitiesKHR");
    return vk.destroyInstance && vk.enumeratePhysicalDevices && vk.getPhysicalDeviceProperties &&
           vk.getPhysicalDeviceMemoryProperties && vk.getPhysicalDeviceQueueFamilyProperties &&
           vk.enumerateDeviceExtensionProperties && vk.createDevice && vk.getDeviceProcAddr;
  }

  bool loadDeviceProcs() {
    auto d = [&](const char* name) { return vk.getDeviceProcAddr(device, name); };
    vk.destroyDevice = reinterpret_cast<PFN_vkDestroyDevice>(d("vkDestroyDevice"));
    vk.getDeviceQueue = reinterpret_cast<PFN_vkGetDeviceQueue>(d("vkGetDeviceQueue"));
    vk.deviceWaitIdle = reinterpret_cast<PFN_vkDeviceWaitIdle>(d("vkDeviceWaitIdle"));
    vk.createCommandPool = reinterpret_cast<PFN_vkCreateCommandPool>(d("vkCreateCommandPool"));
    vk.destroyCommandPool = reinterpret_cast<PFN_vkDestroyCommandPool>(d("vkDestroyCommandPool"));
    vk.allocateCommandBuffers =
        reinterpret_cast<PFN_vkAllocateCommandBuffers>(d("vkAllocateCommandBuffers"));
    vk.freeCommandBuffers = reinterpret_cast<PFN_vkFreeCommandBuffers>(d("vkFreeCommandBuffers"));
    vk.resetCommandBuffer = reinterpret_cast<PFN_vkResetCommandBuffer>(d("vkResetCommandBuffer"));
    vk.beginCommandBuffer = reinterpret_cast<PFN_vkBeginCommandBuffer>(d("vkBeginCommandBuffer"));
    vk.endCommandBuffer = reinterpret_cast<PFN_vkEndCommandBuffer>(d("vkEndCommandBuffer"));
    vk.queueSubmit = reinterpret_cast<PFN_vkQueueSubmit>(d("vkQueueSubmit"));
    vk.createFence = reinterpret_cast<PFN_vkCreateFence>(d("vkCreateFence"));
    vk.destroyFence = reinterpret_cast<PFN_vkDestroyFence>(d("vkDestroyFence"));
    vk.waitForFences = reinterpret_cast<PFN_vkWaitForFences>(d("vkWaitForFences"));
    vk.resetFences = reinterpret_cast<PFN_vkResetFences>(d("vkResetFences"));
    vk.createBuffer = reinterpret_cast<PFN_vkCreateBuffer>(d("vkCreateBuffer"));
    vk.destroyBuffer = reinterpret_cast<PFN_vkDestroyBuffer>(d("vkDestroyBuffer"));
    vk.getBufferMemoryRequirements =
        reinterpret_cast<PFN_vkGetBufferMemoryRequirements>(d("vkGetBufferMemoryRequirements"));
    vk.bindBufferMemory = reinterpret_cast<PFN_vkBindBufferMemory>(d("vkBindBufferMemory"));
    vk.createImage = reinterpret_cast<PFN_vkCreateImage>(d("vkCreateImage"));
    vk.destroyImage = reinterpret_cast<PFN_vkDestroyImage>(d("vkDestroyImage"));
    vk.getImageMemoryRequirements =
        reinterpret_cast<PFN_vkGetImageMemoryRequirements>(d("vkGetImageMemoryRequirements"));
    vk.bindImageMemory = reinterpret_cast<PFN_vkBindImageMemory>(d("vkBindImageMemory"));
    vk.createImageView = reinterpret_cast<PFN_vkCreateImageView>(d("vkCreateImageView"));
    vk.destroyImageView = reinterpret_cast<PFN_vkDestroyImageView>(d("vkDestroyImageView"));
    vk.allocateMemory = reinterpret_cast<PFN_vkAllocateMemory>(d("vkAllocateMemory"));
    vk.freeMemory = reinterpret_cast<PFN_vkFreeMemory>(d("vkFreeMemory"));
    vk.mapMemory = reinterpret_cast<PFN_vkMapMemory>(d("vkMapMemory"));
    vk.unmapMemory = reinterpret_cast<PFN_vkUnmapMemory>(d("vkUnmapMemory"));
    vk.createRenderPass = reinterpret_cast<PFN_vkCreateRenderPass>(d("vkCreateRenderPass"));
    vk.destroyRenderPass = reinterpret_cast<PFN_vkDestroyRenderPass>(d("vkDestroyRenderPass"));
    vk.createFramebuffer = reinterpret_cast<PFN_vkCreateFramebuffer>(d("vkCreateFramebuffer"));
    vk.destroyFramebuffer = reinterpret_cast<PFN_vkDestroyFramebuffer>(d("vkDestroyFramebuffer"));
    vk.createShaderModule = reinterpret_cast<PFN_vkCreateShaderModule>(d("vkCreateShaderModule"));
    vk.destroyShaderModule =
        reinterpret_cast<PFN_vkDestroyShaderModule>(d("vkDestroyShaderModule"));
    vk.createDescriptorSetLayout =
        reinterpret_cast<PFN_vkCreateDescriptorSetLayout>(d("vkCreateDescriptorSetLayout"));
    vk.destroyDescriptorSetLayout =
        reinterpret_cast<PFN_vkDestroyDescriptorSetLayout>(d("vkDestroyDescriptorSetLayout"));
    vk.createDescriptorPool =
        reinterpret_cast<PFN_vkCreateDescriptorPool>(d("vkCreateDescriptorPool"));
    vk.destroyDescriptorPool =
        reinterpret_cast<PFN_vkDestroyDescriptorPool>(d("vkDestroyDescriptorPool"));
    vk.allocateDescriptorSets =
        reinterpret_cast<PFN_vkAllocateDescriptorSets>(d("vkAllocateDescriptorSets"));
    vk.updateDescriptorSets =
        reinterpret_cast<PFN_vkUpdateDescriptorSets>(d("vkUpdateDescriptorSets"));
    vk.createPipelineLayout =
        reinterpret_cast<PFN_vkCreatePipelineLayout>(d("vkCreatePipelineLayout"));
    vk.destroyPipelineLayout =
        reinterpret_cast<PFN_vkDestroyPipelineLayout>(d("vkDestroyPipelineLayout"));
    vk.createGraphicsPipelines =
        reinterpret_cast<PFN_vkCreateGraphicsPipelines>(d("vkCreateGraphicsPipelines"));
    vk.destroyPipeline = reinterpret_cast<PFN_vkDestroyPipeline>(d("vkDestroyPipeline"));
    vk.cmdBeginRenderPass = reinterpret_cast<PFN_vkCmdBeginRenderPass>(d("vkCmdBeginRenderPass"));
    vk.cmdEndRenderPass = reinterpret_cast<PFN_vkCmdEndRenderPass>(d("vkCmdEndRenderPass"));
    vk.cmdBindPipeline = reinterpret_cast<PFN_vkCmdBindPipeline>(d("vkCmdBindPipeline"));
    vk.cmdBindDescriptorSets =
        reinterpret_cast<PFN_vkCmdBindDescriptorSets>(d("vkCmdBindDescriptorSets"));
    vk.cmdBindVertexBuffers =
        reinterpret_cast<PFN_vkCmdBindVertexBuffers>(d("vkCmdBindVertexBuffers"));
    vk.cmdBindIndexBuffer = reinterpret_cast<PFN_vkCmdBindIndexBuffer>(d("vkCmdBindIndexBuffer"));
    vk.cmdPushConstants = reinterpret_cast<PFN_vkCmdPushConstants>(d("vkCmdPushConstants"));
    vk.cmdSetViewport = reinterpret_cast<PFN_vkCmdSetViewport>(d("vkCmdSetViewport"));
    vk.cmdSetScissor = reinterpret_cast<PFN_vkCmdSetScissor>(d("vkCmdSetScissor"));
    vk.cmdDrawIndexed = reinterpret_cast<PFN_vkCmdDrawIndexed>(d("vkCmdDrawIndexed"));
    vk.cmdPipelineBarrier = reinterpret_cast<PFN_vkCmdPipelineBarrier>(d("vkCmdPipelineBarrier"));
    vk.cmdCopyImageToBuffer =
        reinterpret_cast<PFN_vkCmdCopyImageToBuffer>(d("vkCmdCopyImageToBuffer"));

    // Optional swapchain + Vulkan 1.3 extensions
    vk.createSwapchain = loadDevProc<PFN_vkCreateSwapchainKHR>(vk.getDeviceProcAddr, device,
                                                               "vkCreateSwapchainKHR");
    vk.destroySwapchain = loadDevProc<PFN_vkDestroySwapchainKHR>(vk.getDeviceProcAddr, device,
                                                                 "vkDestroySwapchainKHR");
    vk.getSwapchainImages = loadDevProc<PFN_vkGetSwapchainImagesKHR>(vk.getDeviceProcAddr, device,
                                                                     "vkGetSwapchainImagesKHR");
    vk.cmdBeginRendering =
        loadDevProc<PFN_vkCmdBeginRendering>(vk.getDeviceProcAddr, device, "vkCmdBeginRendering");
    if (!vk.cmdBeginRendering) {
      vk.cmdBeginRendering = loadDevProc<PFN_vkCmdBeginRendering>(vk.getDeviceProcAddr, device,
                                                                  "vkCmdBeginRenderingKHR");
    }
    vk.cmdEndRendering =
        loadDevProc<PFN_vkCmdEndRendering>(vk.getDeviceProcAddr, device, "vkCmdEndRendering");
    if (!vk.cmdEndRendering) {
      vk.cmdEndRendering = loadDevProc<PFN_vkCmdEndRendering>(vk.getDeviceProcAddr, device,
                                                              "vkCmdEndRenderingKHR");
    }
    vk.cmdPipelineBarrier2 = loadDevProc<PFN_vkCmdPipelineBarrier2>(vk.getDeviceProcAddr, device,
                                                                    "vkCmdPipelineBarrier2");
    if (!vk.cmdPipelineBarrier2) {
      vk.cmdPipelineBarrier2 = loadDevProc<PFN_vkCmdPipelineBarrier2>(vk.getDeviceProcAddr, device,
                                                                      "vkCmdPipelineBarrier2KHR");
    }

    return vk.destroyDevice && vk.getDeviceQueue && vk.createCommandPool &&
           vk.allocateCommandBuffers && vk.beginCommandBuffer && vk.endCommandBuffer &&
           vk.queueSubmit && vk.createFence && vk.waitForFences && vk.createBuffer &&
           vk.createImage && vk.createImageView && vk.allocateMemory && vk.mapMemory &&
           vk.createRenderPass && vk.createFramebuffer && vk.createShaderModule &&
           vk.createDescriptorSetLayout && vk.createDescriptorPool && vk.allocateDescriptorSets &&
           vk.updateDescriptorSets && vk.createPipelineLayout && vk.createGraphicsPipelines &&
           vk.cmdBeginRenderPass && vk.cmdEndRenderPass && vk.cmdBindPipeline &&
           vk.cmdBindDescriptorSets && vk.cmdBindVertexBuffers && vk.cmdBindIndexBuffer &&
           vk.cmdPushConstants && vk.cmdSetViewport && vk.cmdSetScissor && vk.cmdDrawIndexed &&
           vk.cmdPipelineBarrier && vk.cmdCopyImageToBuffer;
  }

  void destroyTargets() {
    if (device == VK_NULL_HANDLE) return;
    if (framebuffer != VK_NULL_HANDLE && vk.destroyFramebuffer) {
      vk.destroyFramebuffer(device, framebuffer, nullptr);
      framebuffer = VK_NULL_HANDLE;
    }
    destroyImage(vk, device, offscreenColor);
    destroyImage(vk, device, offscreenDepth);
    if (swapchain != VK_NULL_HANDLE && vk.destroySwapchain) {
      vk.destroySwapchain(device, swapchain, nullptr);
      swapchain = VK_NULL_HANDLE;
    }
    swapchainImages.clear();
  }

  void destroyAll() {
    if (device != VK_NULL_HANDLE) {
      if (vk.deviceWaitIdle) vk.deviceWaitIdle(device);
      destroyTargets();
      destroyBuffer(vk, device, cameraUbo);
      if (graphicsPipeline != VK_NULL_HANDLE && vk.destroyPipeline) {
        vk.destroyPipeline(device, graphicsPipeline, nullptr);
        graphicsPipeline = VK_NULL_HANDLE;
      }
      if (pipelineLayout != VK_NULL_HANDLE && vk.destroyPipelineLayout) {
        vk.destroyPipelineLayout(device, pipelineLayout, nullptr);
        pipelineLayout = VK_NULL_HANDLE;
      }
      if (descriptorPool != VK_NULL_HANDLE && vk.destroyDescriptorPool) {
        vk.destroyDescriptorPool(device, descriptorPool, nullptr);
        descriptorPool = VK_NULL_HANDLE;
      }
      if (descriptorSetLayout != VK_NULL_HANDLE && vk.destroyDescriptorSetLayout) {
        vk.destroyDescriptorSetLayout(device, descriptorSetLayout, nullptr);
        descriptorSetLayout = VK_NULL_HANDLE;
      }
      if (renderPass != VK_NULL_HANDLE && vk.destroyRenderPass) {
        vk.destroyRenderPass(device, renderPass, nullptr);
        renderPass = VK_NULL_HANDLE;
      }
      if (submitFence != VK_NULL_HANDLE && vk.destroyFence) {
        vk.destroyFence(device, submitFence, nullptr);
        submitFence = VK_NULL_HANDLE;
      }
      if (commandPool != VK_NULL_HANDLE && vk.destroyCommandPool) {
        vk.destroyCommandPool(device, commandPool, nullptr);
        commandPool = VK_NULL_HANDLE;
      }
      if (vk.destroyDevice) vk.destroyDevice(device, nullptr);
      device = VK_NULL_HANDLE;
    }
    if (instance != VK_NULL_HANDLE && vk.destroyInstance) {
      vk.destroyInstance(instance, nullptr);
      instance = VK_NULL_HANDLE;
    }
    if (library) {
      dlclose(library);
      library = nullptr;
    }
  }

  bool createTargets(const VulkanSwapchainDesc& desc, std::string& reasonOut) {
    destroyTargets();
    targetWidth = std::max<std::uint32_t>(1u, desc.width);
    targetHeight = std::max<std::uint32_t>(1u, desc.height);

    // Optional native swapchain when caller supplies a valid VkSurfaceKHR.
    if (desc.surfaceHandle != 0 && vk.createSwapchain &&
        vk.getPhysicalDeviceSurfaceCapabilities) {
      VkSurfaceKHR surface = reinterpret_cast<VkSurfaceKHR>(desc.surfaceHandle);
      VkSurfaceCapabilitiesKHR surfCaps{};
      if (vk.getPhysicalDeviceSurfaceCapabilities(physicalDevice, surface, &surfCaps) ==
          VK_SUCCESS) {
        VkSwapchainCreateInfoKHR sci{};
        sci.sType = VK_STRUCTURE_TYPE_SWAPCHAIN_CREATE_INFO_KHR;
        sci.surface = surface;
        sci.minImageCount = std::max(desc.minImageCount, surfCaps.minImageCount);
        sci.imageFormat = VK_FORMAT_R8G8B8A8_UNORM;
        sci.imageColorSpace = VK_COLOR_SPACE_SRGB_NONLINEAR_KHR;
        sci.imageExtent = VkExtent2D{targetWidth, targetHeight};
        sci.imageArrayLayers = 1;
        sci.imageUsage = VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT;
        sci.imageSharingMode = VK_SHARING_MODE_EXCLUSIVE;
        sci.preTransform = surfCaps.currentTransform;
        sci.compositeAlpha = VK_COMPOSITE_ALPHA_OPAQUE_BIT_KHR;
        sci.presentMode = VK_PRESENT_MODE_FIFO_KHR;
        sci.clipped = VK_TRUE;
        if (vk.createSwapchain(device, &sci, nullptr, &swapchain) == VK_SUCCESS &&
            vk.getSwapchainImages) {
          std::uint32_t count = 0;
          vk.getSwapchainImages(device, swapchain, &count, nullptr);
          swapchainImages.resize(count);
          vk.getSwapchainImages(device, swapchain, &count, swapchainImages.data());
        }
      }
    }

    // Offscreen colour (RGBA8) + depth (D32F) targets for reliable readback.
    if (!createImage2D(vk, device, memProps, targetWidth, targetHeight, VK_FORMAT_R8G8B8A8_UNORM,
                       VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT,
                       VK_IMAGE_ASPECT_COLOR_BIT, offscreenColor)) {
      reasonOut = "Vulkan failed to allocate offscreen colour target";
      return false;
    }
    if (!createImage2D(vk, device, memProps, targetWidth, targetHeight, VK_FORMAT_D32_SFLOAT,
                       VK_IMAGE_USAGE_DEPTH_STENCIL_ATTACHMENT_BIT, VK_IMAGE_ASPECT_DEPTH_BIT,
                       offscreenDepth)) {
      reasonOut = "Vulkan failed to allocate offscreen depth target";
      return false;
    }

    VkImageView attachments[2] = {offscreenColor.view, offscreenDepth.view};
    VkFramebufferCreateInfo fci{};
    fci.sType = VK_STRUCTURE_TYPE_FRAMEBUFFER_CREATE_INFO;
    fci.renderPass = renderPass;
    fci.attachmentCount = 2;
    fci.pAttachments = attachments;
    fci.width = targetWidth;
    fci.height = targetHeight;
    fci.layers = 1;
    if (vk.createFramebuffer(device, &fci, nullptr, &framebuffer) != VK_SUCCESS) {
      reasonOut = "Vulkan failed to create framebuffer";
      return false;
    }
    return true;
  }

  bool createPipelineAndDescriptors(std::string& reasonOut) {
    // Vulkan 1.1 baseline render pass (colour RGBA8 + depth D32F).
    VkAttachmentDescription attachments[2]{};
    attachments[0].format = VK_FORMAT_R8G8B8A8_UNORM;
    attachments[0].samples = VK_SAMPLE_COUNT_1_BIT;
    attachments[0].loadOp = VK_ATTACHMENT_LOAD_OP_CLEAR;
    attachments[0].storeOp = VK_ATTACHMENT_STORE_OP_STORE;
    attachments[0].stencilLoadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE;
    attachments[0].stencilStoreOp = VK_ATTACHMENT_STORE_OP_DONT_CARE;
    attachments[0].initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
    attachments[0].finalLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;

    attachments[1].format = VK_FORMAT_D32_SFLOAT;
    attachments[1].samples = VK_SAMPLE_COUNT_1_BIT;
    attachments[1].loadOp = VK_ATTACHMENT_LOAD_OP_CLEAR;
    attachments[1].storeOp = VK_ATTACHMENT_STORE_OP_DONT_CARE;
    attachments[1].stencilLoadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE;
    attachments[1].stencilStoreOp = VK_ATTACHMENT_STORE_OP_DONT_CARE;
    attachments[1].initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
    attachments[1].finalLayout = VK_IMAGE_LAYOUT_DEPTH_STENCIL_ATTACHMENT_OPTIMAL;

    VkAttachmentReference colorRef{0, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL};
    VkAttachmentReference depthRef{1, VK_IMAGE_LAYOUT_DEPTH_STENCIL_ATTACHMENT_OPTIMAL};

    VkSubpassDescription subpass{};
    subpass.pipelineBindPoint = VK_PIPELINE_BIND_POINT_GRAPHICS;
    subpass.colorAttachmentCount = 1;
    subpass.pColorAttachments = &colorRef;
    subpass.pDepthStencilAttachment = &depthRef;

    VkRenderPassCreateInfo rpci{};
    rpci.sType = VK_STRUCTURE_TYPE_RENDER_PASS_CREATE_INFO;
    rpci.attachmentCount = 2;
    rpci.pAttachments = attachments;
    rpci.subpassCount = 1;
    rpci.pSubpasses = &subpass;
    if (vk.createRenderPass(device, &rpci, nullptr, &renderPass) != VK_SUCCESS) {
      reasonOut = "Vulkan failed to create render pass";
      return false;
    }

    // Descriptor set layout: set 0, binding 0 = CameraBlock UBO.
    VkDescriptorSetLayoutBinding uboBinding{};
    uboBinding.binding = 0;
    uboBinding.descriptorType = VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER;
    uboBinding.descriptorCount = 1;
    uboBinding.stageFlags = VK_SHADER_STAGE_VERTEX_BIT | VK_SHADER_STAGE_FRAGMENT_BIT;

    VkDescriptorSetLayoutCreateInfo dslci{};
    dslci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO;
    dslci.bindingCount = 1;
    dslci.pBindings = &uboBinding;
    if (vk.createDescriptorSetLayout(device, &dslci, nullptr, &descriptorSetLayout) !=
        VK_SUCCESS) {
      reasonOut = "Vulkan failed to create descriptor set layout";
      return false;
    }

    VkDescriptorPoolSize poolSize{VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER, 1};
    VkDescriptorPoolCreateInfo dpci{};
    dpci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO;
    dpci.maxSets = 1;
    dpci.poolSizeCount = 1;
    dpci.pPoolSizes = &poolSize;
    if (vk.createDescriptorPool(device, &dpci, nullptr, &descriptorPool) != VK_SUCCESS) {
      reasonOut = "Vulkan failed to create descriptor pool";
      return false;
    }

    VkDescriptorSetAllocateInfo dsai{};
    dsai.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO;
    dsai.descriptorPool = descriptorPool;
    dsai.descriptorSetCount = 1;
    dsai.pSetLayouts = &descriptorSetLayout;
    if (vk.allocateDescriptorSets(device, &dsai, &descriptorSet) != VK_SUCCESS) {
      reasonOut = "Vulkan failed to allocate descriptor set";
      return false;
    }

    if (!createBuffer(vk, device, memProps, sizeof(CameraBlock), VK_BUFFER_USAGE_UNIFORM_BUFFER_BIT,
                      VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
                      cameraUbo)) {
      reasonOut = "Vulkan failed to allocate CameraBlock UBO";
      return false;
    }

    VkDescriptorBufferInfo bufInfo{cameraUbo.buffer, 0, sizeof(CameraBlock)};
    VkWriteDescriptorSet write{};
    write.sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
    write.dstSet = descriptorSet;
    write.dstBinding = 0;
    write.descriptorCount = 1;
    write.descriptorType = VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER;
    write.pBufferInfo = &bufInfo;
    vk.updateDescriptorSets(device, 1, &write, 0, nullptr);

    // Push constant range for PushDraw (96 bytes).
    VkPushConstantRange pushRange{};
    pushRange.stageFlags = VK_SHADER_STAGE_VERTEX_BIT | VK_SHADER_STAGE_FRAGMENT_BIT;
    pushRange.offset = 0;
    pushRange.size = sizeof(PushDraw);

    VkPipelineLayoutCreateInfo plci{};
    plci.sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO;
    plci.setLayoutCount = 1;
    plci.pSetLayouts = &descriptorSetLayout;
    plci.pushConstantRangeCount = 1;
    plci.pPushConstantRanges = &pushRange;
    if (vk.createPipelineLayout(device, &plci, nullptr, &pipelineLayout) != VK_SUCCESS) {
      reasonOut = "Vulkan failed to create pipeline layout";
      return false;
    }

    // Create SPIR-V shader modules from embedded_shaders.hpp.
    const SpirvBlob vertBlob = sceneVertexSpirv();
    const SpirvBlob fragBlob = sceneFragmentSpirv();
    VkShaderModuleCreateInfo vsci{};
    vsci.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO;
    vsci.codeSize = vertBlob.wordCount * sizeof(std::uint32_t);
    vsci.pCode = vertBlob.words;
    VkShaderModule vertModule = VK_NULL_HANDLE;
    if (vk.createShaderModule(device, &vsci, nullptr, &vertModule) != VK_SUCCESS) {
      reasonOut = "Vulkan failed to create vertex SPIR-V module";
      return false;
    }

    VkShaderModuleCreateInfo fsci{};
    fsci.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO;
    fsci.codeSize = fragBlob.wordCount * sizeof(std::uint32_t);
    fsci.pCode = fragBlob.words;
    VkShaderModule fragModule = VK_NULL_HANDLE;
    if (vk.createShaderModule(device, &fsci, nullptr, &fragModule) != VK_SUCCESS) {
      vk.destroyShaderModule(device, vertModule, nullptr);
      reasonOut = "Vulkan failed to create fragment SPIR-V module";
      return false;
    }

    VkPipelineShaderStageCreateInfo stages[2]{};
    stages[0].sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
    stages[0].stage = VK_SHADER_STAGE_VERTEX_BIT;
    stages[0].module = vertModule;
    stages[0].pName = "main";
    stages[1].sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
    stages[1].stage = VK_SHADER_STAGE_FRAGMENT_BIT;
    stages[1].module = fragModule;
    stages[1].pName = "main";

    VkVertexInputBindingDescription binding{};
    binding.binding = 0;
    binding.stride = sizeof(GpuVertex);
    binding.inputRate = VK_VERTEX_INPUT_RATE_VERTEX;

    VkVertexInputAttributeDescription attrs[3]{};
    attrs[0] = {0, 0, VK_FORMAT_R32G32B32_SFLOAT, 0};
    attrs[1] = {1, 0, VK_FORMAT_R32G32B32_SFLOAT, 3 * sizeof(float)};
    attrs[2] = {2, 0, VK_FORMAT_R32G32_SFLOAT, 6 * sizeof(float)};

    VkPipelineVertexInputStateCreateInfo vis{};
    vis.sType = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO;
    vis.vertexBindingDescriptionCount = 1;
    vis.pVertexBindingDescriptions = &binding;
    vis.vertexAttributeDescriptionCount = 3;
    vis.pVertexAttributeDescriptions = attrs;

    VkPipelineInputAssemblyStateCreateInfo ias{};
    ias.sType = VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO;
    ias.topology = VK_PRIMITIVE_TOPOLOGY_TRIANGLE_LIST;

    VkPipelineViewportStateCreateInfo vps{};
    vps.sType = VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO;
    vps.viewportCount = 1;
    vps.scissorCount = 1;

    VkPipelineRasterizationStateCreateInfo rs{};
    rs.sType = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO;
    rs.polygonMode = VK_POLYGON_MODE_FILL;
    rs.cullMode = VK_CULL_MODE_BACK_BIT;
    rs.frontFace = VK_FRONT_FACE_COUNTER_CLOCKWISE;
    rs.lineWidth = 1.0f;

    VkPipelineMultisampleStateCreateInfo ms{};
    ms.sType = VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO;
    ms.rasterizationSamples = VK_SAMPLE_COUNT_1_BIT;

    VkPipelineDepthStencilStateCreateInfo ds{};
    ds.sType = VK_STRUCTURE_TYPE_PIPELINE_DEPTH_STENCIL_STATE_CREATE_INFO;
    ds.depthTestEnable = VK_TRUE;
    ds.depthWriteEnable = VK_TRUE;
    ds.depthCompareOp = VK_COMPARE_OP_LESS;

    VkPipelineColorBlendAttachmentState cba{};
    cba.colorWriteMask = VK_COLOR_COMPONENT_R_BIT | VK_COLOR_COMPONENT_G_BIT |
                         VK_COLOR_COMPONENT_B_BIT | VK_COLOR_COMPONENT_A_BIT;
    VkPipelineColorBlendStateCreateInfo cb{};
    cb.sType = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO;
    cb.attachmentCount = 1;
    cb.pAttachments = &cba;

    VkDynamicState dynStates[2] = {VK_DYNAMIC_STATE_VIEWPORT, VK_DYNAMIC_STATE_SCISSOR};
    VkPipelineDynamicStateCreateInfo dyn{};
    dyn.sType = VK_STRUCTURE_TYPE_PIPELINE_DYNAMIC_STATE_CREATE_INFO;
    dyn.dynamicStateCount = 2;
    dyn.pDynamicStates = dynStates;

    VkGraphicsPipelineCreateInfo gpci{};
    gpci.sType = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO;
    gpci.stageCount = 2;
    gpci.pStages = stages;
    gpci.pVertexInputState = &vis;
    gpci.pInputAssemblyState = &ias;
    gpci.pViewportState = &vps;
    gpci.pRasterizationState = &rs;
    gpci.pMultisampleState = &ms;
    gpci.pDepthStencilState = &ds;
    gpci.pColorBlendState = &cb;
    gpci.pDynamicState = &dyn;
    gpci.layout = pipelineLayout;
    gpci.renderPass = renderPass;
    gpci.subpass = 0;

    const VkResult pr =
        vk.createGraphicsPipelines(device, VK_NULL_HANDLE, 1, &gpci, nullptr, &graphicsPipeline);
    vk.destroyShaderModule(device, vertModule, nullptr);
    vk.destroyShaderModule(device, fragModule, nullptr);
    if (pr != VK_SUCCESS) {
      reasonOut = "Vulkan failed to create PBR graphics pipeline";
      return false;
    }
    return true;
  }
};

VulkanBackend::VulkanBackend() : impl_(new Impl()) {}

VulkanBackend::~VulkanBackend() {
  shutdown();
  delete impl_;
  impl_ = nullptr;
}

bool VulkanBackend::initialize(const VulkanSwapchainDesc& desc, std::string& reasonOut) {
  shutdown();
  lastDesc_ = desc;
  caps_ = VulkanCapabilities{};
  log_.clear();

  impl_->library = openVulkanLoader();
  if (!impl_->library) {
    reasonOut = "libvulkan.so.1 is not installed";
    log_.push_back("vulkan: " + reasonOut);
    state_ = VulkanDeviceState::Unavailable;
    return false;
  }
  if (!impl_->loadInstanceProcs()) {
    reasonOut = "libvulkan.so.1 lacks vkGetInstanceProcAddr / vkCreateInstance";
    log_.push_back("vulkan: " + reasonOut);
    shutdown();
    state_ = VulkanDeviceState::Unavailable;
    return false;
  }

  // Prefer Vulkan 1.3 instance if the loader supports it; otherwise fall back
  // cleanly to the mandatory Vulkan 1.1 core baseline.
  std::uint32_t loaderVersion = kVkApi11;
  if (impl_->vk.enumerateInstanceVersion) {
    impl_->vk.enumerateInstanceVersion(&loaderVersion);
  }
  if (loaderVersion < kVkApi11) {
    reasonOut = "Vulkan loader is older than mandatory 1.1 baseline";
    log_.push_back("vulkan: " + reasonOut);
    shutdown();
    state_ = VulkanDeviceState::Unavailable;
    return false;
  }
  const std::uint32_t requestedApi = loaderVersion >= kVkApi13 ? kVkApi13 : kVkApi11;

  VkApplicationInfo app{};
  app.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO;
  app.pApplicationName = "TSBE Studio";
  app.applicationVersion = VK_MAKE_API_VERSION(0, 0, 1, 0);
  app.pEngineName = "TSBE";
  app.engineVersion = VK_MAKE_API_VERSION(0, 0, 1, 0);
  app.apiVersion = requestedApi;

  VkInstanceCreateInfo ici{};
  ici.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO;
  ici.pApplicationInfo = &app;

  const VkResult instRes = impl_->vk.createInstance(&ici, nullptr, &impl_->instance);
  if (instRes != VK_SUCCESS || impl_->instance == VK_NULL_HANDLE) {
    reasonOut = "vkCreateInstance failed (code " + std::to_string(static_cast<int>(instRes)) + ")";
    log_.push_back("vulkan: " + reasonOut);
    shutdown();
    state_ = VulkanDeviceState::Unavailable;
    return false;
  }
  if (!impl_->loadAfterInstance()) {
    reasonOut = "Vulkan instance missing required 1.1 core functions";
    log_.push_back("vulkan: " + reasonOut);
    shutdown();
    state_ = VulkanDeviceState::Unavailable;
    return false;
  }

  std::uint32_t deviceCount = 0;
  if (impl_->vk.enumeratePhysicalDevices(impl_->instance, &deviceCount, nullptr) != VK_SUCCESS ||
      deviceCount == 0) {
    reasonOut = "no Vulkan physical device available";
    log_.push_back("vulkan: " + reasonOut);
    shutdown();
    state_ = VulkanDeviceState::Unavailable;
    return false;
  }
  std::vector<VkPhysicalDevice> devices(deviceCount);
  impl_->vk.enumeratePhysicalDevices(impl_->instance, &deviceCount, devices.data());

  // Score physical devices: require Vulkan 1.1 + graphics queue; prefer discrete
  // or integrated GPU and Vulkan 1.3 extensions when present.
  int bestScore = -1;
  VkPhysicalDevice bestDevice = VK_NULL_HANDLE;
  VulkanCapabilities bestCaps{};
  for (VkPhysicalDevice candidate : devices) {
    VkPhysicalDeviceProperties props{};
    impl_->vk.getPhysicalDeviceProperties(candidate, &props);
    if (props.apiVersion < kVkApi11) continue;

    std::uint32_t qCount = 0;
    impl_->vk.getPhysicalDeviceQueueFamilyProperties(candidate, &qCount, nullptr);
    std::vector<VkQueueFamilyProperties> qProps(qCount);
    impl_->vk.getPhysicalDeviceQueueFamilyProperties(candidate, &qCount, qProps.data());
    std::uint32_t graphicsFamily = UINT32_MAX;
    for (std::uint32_t q = 0; q < qCount; ++q) {
      if ((qProps[q].queueFlags & VK_QUEUE_GRAPHICS_BIT) != 0) {
        graphicsFamily = q;
        break;
      }
    }
    if (graphicsFamily == UINT32_MAX) continue;

    std::uint32_t extCount = 0;
    impl_->vk.enumerateDeviceExtensionProperties(candidate, nullptr, &extCount, nullptr);
    std::vector<VkExtensionProperties> exts(extCount);
    impl_->vk.enumerateDeviceExtensionProperties(candidate, nullptr, &extCount, exts.data());
    auto hasExt = [&](const char* name) {
      for (const VkExtensionProperties& e : exts) {
        if (std::strcmp(e.extensionName, name) == 0) return true;
      }
      return false;
    };

    VulkanCapabilities c{};
    c.apiVersion = props.apiVersion;
    c.major = VK_API_VERSION_MAJOR(props.apiVersion);
    c.minor = VK_API_VERSION_MINOR(props.apiVersion);
    c.patch = VK_API_VERSION_PATCH(props.apiVersion);
    c.vendorId = props.vendorID;
    c.deviceId = props.deviceID;
    c.deviceType = static_cast<std::uint32_t>(props.deviceType);
    c.graphicsQueueFamily = graphicsFamily;
    c.presentQueueFamily = graphicsFamily;
    c.maxPushConstantsSize = props.limits.maxPushConstantsSize;
    c.deviceName = props.deviceName;
    c.hasVulkan11 = props.apiVersion >= kVkApi11;
    c.hasVulkan13 = props.apiVersion >= kVkApi13;
    c.supportsDynamicRendering =
        c.hasVulkan13 || hasExt(VK_KHR_DYNAMIC_RENDERING_EXTENSION_NAME);
    c.supportsSynchronization2 =
        c.hasVulkan13 || hasExt(VK_KHR_SYNCHRONIZATION_2_EXTENSION_NAME);
    c.supportsSwapchain = hasExt(VK_KHR_SWAPCHAIN_EXTENSION_NAME);

    int score = 100;
    if (props.deviceType == VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU) score += 1000;
    else if (props.deviceType == VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU) score += 500;
    if (c.hasVulkan13) score += 200;
    if (c.supportsDynamicRendering) score += 50;
    if (c.supportsSynchronization2) score += 50;
    if (score > bestScore) {
      bestScore = score;
      bestDevice = candidate;
      bestCaps = c;
    }
  }

  if (bestDevice == VK_NULL_HANDLE) {
    reasonOut = "no Vulkan 1.1+ graphics-capable physical device found";
    log_.push_back("vulkan: " + reasonOut);
    shutdown();
    state_ = VulkanDeviceState::Unavailable;
    return false;
  }

  impl_->physicalDevice = bestDevice;
  caps_ = bestCaps;
  impl_->vk.getPhysicalDeviceMemoryProperties(bestDevice, &impl_->memProps);

  std::vector<const char*> enabledExtensions;
  if (desc.surfaceHandle != 0 && caps_.supportsSwapchain) {
    enabledExtensions.push_back(VK_KHR_SWAPCHAIN_EXTENSION_NAME);
  }
  if (!caps_.hasVulkan13 && caps_.supportsDynamicRendering) {
    enabledExtensions.push_back(VK_KHR_DYNAMIC_RENDERING_EXTENSION_NAME);
  }
  if (!caps_.hasVulkan13 && caps_.supportsSynchronization2) {
    enabledExtensions.push_back(VK_KHR_SYNCHRONIZATION_2_EXTENSION_NAME);
  }

  float queuePriority = 1.0f;
  VkDeviceQueueCreateInfo qci{};
  qci.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO;
  qci.queueFamilyIndex = caps_.graphicsQueueFamily;
  qci.queueCount = 1;
  qci.pQueuePriorities = &queuePriority;

  VkPhysicalDeviceVulkan13Features vk13Features{};
  vk13Features.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_3_FEATURES;
  vk13Features.dynamicRendering = caps_.supportsDynamicRendering ? VK_TRUE : VK_FALSE;
  vk13Features.synchronization2 = caps_.supportsSynchronization2 ? VK_TRUE : VK_FALSE;

  VkDeviceCreateInfo dci{};
  dci.sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO;
  dci.queueCreateInfoCount = 1;
  dci.pQueueCreateInfos = &qci;
  dci.enabledExtensionCount = static_cast<std::uint32_t>(enabledExtensions.size());
  dci.ppEnabledExtensionNames = enabledExtensions.empty() ? nullptr : enabledExtensions.data();
  if (caps_.hasVulkan13) {
    dci.pNext = &vk13Features;
  }

  const VkResult devRes = impl_->vk.createDevice(bestDevice, &dci, nullptr, &impl_->device);
  if (devRes != VK_SUCCESS || impl_->device == VK_NULL_HANDLE) {
    reasonOut = "vkCreateDevice failed (code " + std::to_string(static_cast<int>(devRes)) + ")";
    log_.push_back("vulkan: " + reasonOut);
    shutdown();
    state_ = VulkanDeviceState::Unavailable;
    return false;
  }
  if (!impl_->loadDeviceProcs()) {
    reasonOut = "Vulkan logical device missing required core 1.1 entry points";
    log_.push_back("vulkan: " + reasonOut);
    shutdown();
    state_ = VulkanDeviceState::Unavailable;
    return false;
  }

  impl_->vk.getDeviceQueue(impl_->device, caps_.graphicsQueueFamily, 0, &impl_->graphicsQueue);

  VkCommandPoolCreateInfo cpci{};
  cpci.sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO;
  cpci.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
  cpci.queueFamilyIndex = caps_.graphicsQueueFamily;
  if (impl_->vk.createCommandPool(impl_->device, &cpci, nullptr, &impl_->commandPool) !=
      VK_SUCCESS) {
    reasonOut = "Vulkan failed to create command pool";
    shutdown();
    state_ = VulkanDeviceState::Unavailable;
    return false;
  }

  VkCommandBufferAllocateInfo cbai{};
  cbai.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO;
  cbai.commandPool = impl_->commandPool;
  cbai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
  cbai.commandBufferCount = 1;
  if (impl_->vk.allocateCommandBuffers(impl_->device, &cbai, &impl_->commandBuffer) !=
      VK_SUCCESS) {
    reasonOut = "Vulkan failed to allocate command buffer";
    shutdown();
    state_ = VulkanDeviceState::Unavailable;
    return false;
  }

  VkFenceCreateInfo fci{};
  fci.sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO;
  if (impl_->vk.createFence(impl_->device, &fci, nullptr, &impl_->submitFence) != VK_SUCCESS) {
    reasonOut = "Vulkan failed to create submit fence";
    shutdown();
    state_ = VulkanDeviceState::Unavailable;
    return false;
  }

  if (!impl_->createPipelineAndDescriptors(reasonOut) || !impl_->createTargets(desc, reasonOut)) {
    log_.push_back("vulkan: " + reasonOut);
    shutdown();
    state_ = VulkanDeviceState::Unavailable;
    return false;
  }

  log_.push_back("vulkan: initialized " + caps_.deviceName + " (" + caps_.versionString() +
                 ", dynRender=" + (caps_.supportsDynamicRendering ? "on" : "off") +
                 ", sync2=" + (caps_.supportsSynchronization2 ? "on" : "off") + ")");
  state_ = VulkanDeviceState::Ready;
  return true;
}

void VulkanBackend::shutdown() {
  if (impl_) {
    impl_->destroyAll();
  }
  if (state_ != VulkanDeviceState::DeviceLost) {
    state_ = VulkanDeviceState::Uninitialized;
  }
}

void VulkanBackend::notifyDeviceLostForTest(const std::string& cause) {
  state_ = VulkanDeviceState::DeviceLost;
  log_.push_back("vulkan: device lost (" + cause + ")");
}

bool VulkanBackend::recoverDeviceLost(std::string& reasonOut) {
  ++recoveryCount_;
  log_.push_back("vulkan: attempting device-lost recovery #" + std::to_string(recoveryCount_));
  if (initialize(lastDesc_, reasonOut)) {
    state_ = VulkanDeviceState::Recovered;
    log_.push_back("vulkan: device-lost recovery succeeded");
    return true;
  }
  state_ = VulkanDeviceState::Unavailable;
  log_.push_back("vulkan: device-lost recovery failed (" + reasonOut + ")");
  return false;
}

VulkanDrawReport VulkanBackend::renderBatch(const GpuFrame& frame, const Scene& scene,
                                            Framebuffer& target, RenderStats& stats) {
  VulkanDrawReport report{};
  report.recoveryAttempts = recoveryCount_;

  if (state_ == VulkanDeviceState::DeviceLost) {
    std::string recoverReason;
    if (!recoverDeviceLost(recoverReason)) {
      report.reason = "device lost recovery failed: " + recoverReason;
      report.recoveryAttempts = recoveryCount_;
      return report;
    }
  }
  if (!isReady()) {
    report.reason = "Vulkan backend is not initialized";
    return report;
  }
  if (frame.vertices.empty() || frame.indices.empty() || frame.draws.empty()) {
    target.clear(Rgba::fromHex(0x0a0a0b));
    report.ok = true;
    return report;
  }

  const std::uint32_t w = static_cast<std::uint32_t>(std::max(1, target.width()));
  const std::uint32_t h = static_cast<std::uint32_t>(std::max(1, target.height()));
  if (w != impl_->targetWidth || h != impl_->targetHeight) {
    lastDesc_.width = w;
    lastDesc_.height = h;
    std::string resizeReason;
    if (!impl_->createTargets(lastDesc_, resizeReason)) {
      report.reason = resizeReason;
      return report;
    }
  }

  const VkDispatch& vk = impl_->vk;
  VkDevice device = impl_->device;

  // Upload CameraBlock UBO.
  const CameraBlock camBlock = packCameraBlock(scene, target.aspect());
  void* mappedUbo = nullptr;
  if (vk.mapMemory(device, impl_->cameraUbo.memory, 0, sizeof(CameraBlock), 0, &mappedUbo) !=
      VK_SUCCESS) {
    report.reason = "Vulkan failed to map CameraBlock UBO";
    return report;
  }
  std::memcpy(mappedUbo, &camBlock, sizeof(CameraBlock));
  vk.unmapMemory(device, impl_->cameraUbo.memory);

  // Allocate batched VBO, IBO, and readback staging buffer.
  const VkDeviceSize vboSize = frame.vertices.size() * sizeof(GpuVertex);
  const VkDeviceSize iboSize = frame.indices.size() * sizeof(std::uint32_t);
  const VkDeviceSize readbackSize = static_cast<VkDeviceSize>(w) * static_cast<VkDeviceSize>(h) * 4u;

  BufferAlloc vbo{}, ibo{}, staging{};
  const VkMemoryPropertyFlags hostMem =
      VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
  if (!createBuffer(vk, device, impl_->memProps, vboSize, VK_BUFFER_USAGE_VERTEX_BUFFER_BIT,
                    hostMem, vbo) ||
      !createBuffer(vk, device, impl_->memProps, iboSize, VK_BUFFER_USAGE_INDEX_BUFFER_BIT,
                    hostMem, ibo) ||
      !createBuffer(vk, device, impl_->memProps, readbackSize, VK_BUFFER_USAGE_TRANSFER_DST_BIT,
                    hostMem, staging)) {
    destroyBuffer(vk, device, vbo);
    destroyBuffer(vk, device, ibo);
    destroyBuffer(vk, device, staging);
    report.reason = "Vulkan failed to allocate batched frame buffers";
    return report;
  }

  void* ptr = nullptr;
  vk.mapMemory(device, vbo.memory, 0, vboSize, 0, &ptr);
  std::memcpy(ptr, frame.vertices.data(), vboSize);
  vk.unmapMemory(device, vbo.memory);

  vk.mapMemory(device, ibo.memory, 0, iboSize, 0, &ptr);
  std::memcpy(ptr, frame.indices.data(), iboSize);
  vk.unmapMemory(device, ibo.memory);

  // Record one batched command buffer for the entire frame.
  vk.resetCommandBuffer(impl_->commandBuffer, 0);
  VkCommandBufferBeginInfo cbbi{};
  cbbi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
  cbbi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
  vk.beginCommandBuffer(impl_->commandBuffer, &cbbi);

  VkClearValue clears[2]{};
  clears[0].color = {{10.0f / 255.0f, 10.0f / 255.0f, 11.0f / 255.0f, 1.0f}};
  clears[1].depthStencil = {1.0f, 0};

  VkRenderPassBeginInfo rpbi{};
  rpbi.sType = VK_STRUCTURE_TYPE_RENDER_PASS_BEGIN_INFO;
  rpbi.renderPass = impl_->renderPass;
  rpbi.framebuffer = impl_->framebuffer;
  rpbi.renderArea.offset = {0, 0};
  rpbi.renderArea.extent = {w, h};
  rpbi.clearValueCount = 2;
  rpbi.pClearValues = clears;
  vk.cmdBeginRenderPass(impl_->commandBuffer, &rpbi, VK_SUBPASS_CONTENTS_INLINE);

  vk.cmdBindPipeline(impl_->commandBuffer, VK_PIPELINE_BIND_POINT_GRAPHICS,
                     impl_->graphicsPipeline);
  vk.cmdBindDescriptorSets(impl_->commandBuffer, VK_PIPELINE_BIND_POINT_GRAPHICS,
                           impl_->pipelineLayout, 0, 1, &impl_->descriptorSet, 0, nullptr);

  VkViewport vp{};
  vp.x = 0.0f;
  vp.y = static_cast<float>(h);  // Flip Y to match OpenGL/Framebuffer convention.
  vp.width = static_cast<float>(w);
  vp.height = -static_cast<float>(h);
  vp.minDepth = 0.0f;
  vp.maxDepth = 1.0f;
  vk.cmdSetViewport(impl_->commandBuffer, 0, 1, &vp);

  VkRect2D scissor{{0, 0}, {w, h}};
  vk.cmdSetScissor(impl_->commandBuffer, 0, 1, &scissor);

  VkDeviceSize zeroOffset = 0;
  vk.cmdBindVertexBuffers(impl_->commandBuffer, 0, 1, &vbo.buffer, &zeroOffset);
  vk.cmdBindIndexBuffer(impl_->commandBuffer, ibo.buffer, 0, VK_INDEX_TYPE_UINT32);

  for (const GpuDrawItem& draw : frame.draws) {
    const PushDraw push = packPushDraw(draw);
    vk.cmdPushConstants(impl_->commandBuffer, impl_->pipelineLayout,
                        VK_SHADER_STAGE_VERTEX_BIT | VK_SHADER_STAGE_FRAGMENT_BIT, 0,
                        sizeof(PushDraw), &push);
    vk.cmdDrawIndexed(impl_->commandBuffer, draw.indexCount, 1, draw.firstIndex, 0, 0);
    stats.trianglesSubmitted += draw.indexCount / 3;
    stats.trianglesDrawn += draw.indexCount / 3;
    ++report.batchedDraws;
  }

  vk.cmdEndRenderPass(impl_->commandBuffer);

  // Copy offscreen RGBA8 image into host-visible staging buffer for readback.
  VkBufferImageCopy region{};
  region.imageSubresource.aspectMask = VK_IMAGE_ASPECT_COLOR_BIT;
  region.imageSubresource.layerCount = 1;
  region.imageExtent = {w, h, 1};
  vk.cmdCopyImageToBuffer(impl_->commandBuffer, impl_->offscreenColor.image,
                          VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, staging.buffer, 1, &region);

  vk.endCommandBuffer(impl_->commandBuffer);

  vk.resetFences(device, 1, &impl_->submitFence);
  VkSubmitInfo submit{};
  submit.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
  submit.commandBufferCount = 1;
  submit.pCommandBuffers = &impl_->commandBuffer;

  const VkResult subRes = vk.queueSubmit(impl_->graphicsQueue, 1, &submit, impl_->submitFence);
  if (subRes == VK_ERROR_DEVICE_LOST) {
    destroyBuffer(vk, device, vbo);
    destroyBuffer(vk, device, ibo);
    destroyBuffer(vk, device, staging);
    state_ = VulkanDeviceState::DeviceLost;
    std::string recoverReason;
    if (recoverDeviceLost(recoverReason)) {
      return renderBatch(frame, scene, target, stats);
    }
    report.reason = "VK_ERROR_DEVICE_LOST and recovery failed: " + recoverReason;
    report.recoveryAttempts = recoveryCount_;
    return report;
  }
  if (subRes != VK_SUCCESS) {
    destroyBuffer(vk, device, vbo);
    destroyBuffer(vk, device, ibo);
    destroyBuffer(vk, device, staging);
    report.reason = "vkQueueSubmit failed (code " + std::to_string(static_cast<int>(subRes)) + ")";
    return report;
  }

  const VkResult waitRes =
      vk.waitForFences(device, 1, &impl_->submitFence, VK_TRUE, 5000000000ULL);
  if (waitRes == VK_ERROR_DEVICE_LOST) {
    destroyBuffer(vk, device, vbo);
    destroyBuffer(vk, device, ibo);
    destroyBuffer(vk, device, staging);
    state_ = VulkanDeviceState::DeviceLost;
    report.reason = "VK_ERROR_DEVICE_LOST during fence wait";
    return report;
  }

  // Read RGBA8 pixels back into Framebuffer.
  void* pixelsPtr = nullptr;
  if (vk.mapMemory(device, staging.memory, 0, readbackSize, 0, &pixelsPtr) == VK_SUCCESS &&
      pixelsPtr != nullptr) {
    const auto* src = static_cast<const std::uint8_t*>(pixelsPtr);
    for (std::uint32_t y = 0; y < h; ++y) {
      for (std::uint32_t x = 0; x < w; ++x) {
        const std::size_t idx = (static_cast<std::size_t>(y) * w + x) * 4u;
        target.pixel(static_cast<int>(x), static_cast<int>(y)) =
            Rgba{src[idx], src[idx + 1], src[idx + 2], src[idx + 3]};
      }
    }
    vk.unmapMemory(device, staging.memory);
  }

  destroyBuffer(vk, device, vbo);
  destroyBuffer(vk, device, ibo);
  destroyBuffer(vk, device, staging);

  report.ok = true;
  report.usedDynamicRendering = false;  // RenderPass path active on 1.1 baseline
  report.usedSynchronization2 = caps_.supportsSynchronization2;
  report.recoveryAttempts = recoveryCount_;
  return report;
}

}  // namespace tsbe
