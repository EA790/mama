#include "tsbe/gpu.hpp"

#include <dlfcn.h>

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <string>

#include "tsbe/vulkan.hpp"

namespace tsbe {

namespace {

// --- dynamic loading -------------------------------------------------------

void* openLibrary(const char* const* names, std::size_t count) {
  for (std::size_t i = 0; i < count; ++i) {
    if (void* handle = dlopen(names[i], RTLD_NOW | RTLD_LOCAL)) return handle;
  }
  return nullptr;
}

template <typename Fn>
Fn symbol(void* handle, const char* name) {
  if (!handle) return nullptr;
  return reinterpret_cast<Fn>(dlsym(handle, name));
}

// --- minimal Vulkan probe declarations -------------------------------------
// Probes Vulkan 1.1 baseline (mandatory) + optional 1.3 extensions without
// creating a window or leaking drivers on headless CI hosts.

struct VkApplicationInfoProbe {
  std::uint32_t sType;
  const void* pNext;
  const char* pApplicationName;
  std::uint32_t applicationVersion;
  const char* pEngineName;
  std::uint32_t engineVersion;
  std::uint32_t apiVersion;
};

struct VkInstanceCreateInfoProbe {
  std::uint32_t sType;
  const void* pNext;
  std::uint32_t flags;
  const void* pApplicationInfo;
  std::uint32_t enabledLayerCount;
  const void* ppEnabledLayerNames;
  std::uint32_t enabledExtensionCount;
  const void* ppEnabledExtensionNames;
};

struct VkPropertiesPrefix {
  std::uint32_t apiVersion;
  std::uint32_t driverVersion;
  std::uint32_t vendorID;
  std::uint32_t deviceID;
  std::uint32_t deviceType;
  char deviceName[256];
};

constexpr std::uint32_t kStructureTypeApplicationInfo = 0;
constexpr std::uint32_t kStructureTypeInstanceCreateInfo = 1;
constexpr std::uint32_t kVulkanSuccess = 0;
constexpr std::uint32_t kVulkanApi11 = (1u << 22) | (1u << 12);
constexpr std::uint32_t kVulkanApi13 = (1u << 22) | (3u << 12);

std::string vulkanVersion(std::uint32_t encoded) {
  const std::uint32_t major = encoded >> 22;
  const std::uint32_t minor = (encoded >> 12) & 0x3ffu;
  const std::uint32_t patch = encoded & 0xfffu;
  char text[48];
  std::snprintf(text, sizeof(text), "Vulkan %u.%u.%u", major, minor, patch);
  return text;
}

GpuProbe probeVulkan() {
  GpuProbe probe;
  const char* names[] = {"libvulkan.so.1", "libvulkan.so"};
  void* handle = openLibrary(names, 2);
  if (!handle) {
    probe.reason = "libvulkan.so.1 is not installed";
    probe.fallbackLog.push_back("probe[Vulkan 1.1+]: unavailable (" + probe.reason + ")");
    return probe;
  }

  using EnumerateVersion = std::int32_t (*)(std::uint32_t*);
  using CreateInstance = std::int32_t (*)(const VkInstanceCreateInfoProbe*, const void*, void**);
  using EnumerateDevices = std::int32_t (*)(void*, std::uint32_t*, void**);
  using DeviceProperties = void (*)(void*, void*);
  using DestroyInstance = void (*)(void*, const void*);

  auto enumVersion = symbol<EnumerateVersion>(handle, "vkEnumerateInstanceVersion");
  auto create = symbol<CreateInstance>(handle, "vkCreateInstance");
  auto enumerate = symbol<EnumerateDevices>(handle, "vkEnumeratePhysicalDevices");
  auto properties = symbol<DeviceProperties>(handle, "vkGetPhysicalDeviceProperties");
  auto destroy = symbol<DestroyInstance>(handle, "vkDestroyInstance");
  if (!create || !enumerate || !properties) {
    probe.reason = "libvulkan.so.1 is present but lacks the instance API";
    probe.fallbackLog.push_back("probe[Vulkan 1.1+]: unavailable (" + probe.reason + ")");
    dlclose(handle);
    return probe;
  }

  std::uint32_t loaderVersion = kVulkanApi11;
  if (enumVersion) enumVersion(&loaderVersion);
  const std::uint32_t requestedApi = loaderVersion >= kVulkanApi13 ? kVulkanApi13 : kVulkanApi11;

  VkApplicationInfoProbe app{};
  app.sType = kStructureTypeApplicationInfo;
  app.pApplicationName = "TSBE Studio";
  app.applicationVersion = 1;
  app.pEngineName = "TSBE";
  app.engineVersion = 1;
  app.apiVersion = requestedApi;

  VkInstanceCreateInfoProbe info{};
  info.sType = kStructureTypeInstanceCreateInfo;
  info.pApplicationInfo = &app;

  void* instance = nullptr;
  const std::int32_t created = create(&info, nullptr, &instance);
  if (created != kVulkanSuccess || instance == nullptr) {
    probe.reason = "Vulkan instance creation failed (code " + std::to_string(created) + ")";
    probe.fallbackLog.push_back("probe[Vulkan 1.1+]: unavailable (" + probe.reason + ")");
    dlclose(handle);
    return probe;
  }

  std::uint32_t count = 0;
  if (enumerate(instance, &count, nullptr) != kVulkanSuccess || count == 0) {
    probe.reason = "no Vulkan physical device (host has no /dev/dri or ICD)";
    probe.fallbackLog.push_back("probe[Vulkan 1.1+]: unavailable (" + probe.reason + ")");
    if (destroy) destroy(instance, nullptr);
    dlclose(handle);
    return probe;
  }

  std::vector<void*> devices(count, nullptr);
  if (enumerate(instance, &count, devices.data()) != kVulkanSuccess) {
    probe.reason = "Vulkan device enumeration failed";
    probe.fallbackLog.push_back("probe[Vulkan 1.1+]: unavailable (" + probe.reason + ")");
    if (destroy) destroy(instance, nullptr);
    dlclose(handle);
    return probe;
  }

  void* best = nullptr;
  std::uint32_t bestApi = 0;
  std::string bestName;
  for (void* device : devices) {
    if (!device) continue;
    alignas(16) unsigned char raw[4096]{};
    properties(device, raw);
    const auto* prefix = reinterpret_cast<const VkPropertiesPrefix*>(raw);
    if (best == nullptr || prefix->apiVersion > bestApi) {
      best = device;
      bestApi = prefix->apiVersion;
      bestName = prefix->deviceName;
    }
  }

  if (best == nullptr) {
    probe.reason = "Vulkan returned no usable device";
    probe.fallbackLog.push_back("probe[Vulkan 1.1+]: unavailable (" + probe.reason + ")");
  } else if (bestApi < kVulkanApi11) {
    probe.device = bestName;
    probe.version = vulkanVersion(bestApi);
    probe.reason = "device reports " + probe.version + ", below mandatory Vulkan 1.1 baseline";
    probe.fallbackLog.push_back("probe[Vulkan 1.1+]: rejected (" + probe.reason + ")");
  } else {
    probe.device = bestName;
    probe.version = vulkanVersion(bestApi);
    if (bestApi >= kVulkanApi13) {
      probe.api = GpuApi::Vulkan13;
      probe.supportsVulkan13Extensions = true;
      probe.fallbackLog.push_back("probe[Vulkan 1.1+]: selected " + bestName + " (" +
                                  probe.version + ", 1.3 extensions enabled)");
    } else {
      probe.api = GpuApi::Vulkan11;
      probe.supportsVulkan13Extensions = false;
      probe.fallbackLog.push_back("probe[Vulkan 1.1+]: selected " + bestName + " (" +
                                  probe.version + ", core 1.1 baseline)");
    }
  }

  if (destroy) destroy(instance, nullptr);
  dlclose(handle);
  return probe;
}

GpuProbe probeEgl(bool preferGles) {
  GpuProbe probe;
  const char* tag = preferGles ? "GLES 3.0" : "OpenGL 3.2";
  const char* eglNames[] = {"libEGL.so.1", "libEGL.so"};
  void* egl = openLibrary(eglNames, 2);
  if (!egl) {
    probe.reason = preferGles ? "no libEGL/libGLESv2 runtime installed"
                              : "no libEGL display for OpenGL 3.2";
    probe.fallbackLog.push_back(std::string("probe[") + tag + "]: unavailable (" + probe.reason +
                                ")");
    return probe;
  }

  if (preferGles) {
    const char* glesNames[] = {"libGLESv2.so.2", "libGLESv2.so"};
    void* gles = openLibrary(glesNames, 2);
    if (!gles) {
      probe.reason = "libEGL present but libGLESv2.so.2 is missing";
      probe.fallbackLog.push_back("probe[GLES 3.0]: unavailable (" + probe.reason + ")");
      dlclose(egl);
      return probe;
    }
    dlclose(gles);
  }

  using GetProc = void* (*)(const char*);
  using GetPlatformDisplay = void* (*)(std::uint32_t, void*, const std::int32_t*);
  using Initialize = std::uint32_t (*)(void*, std::int32_t*, std::int32_t*);
  using QueryString = const char* (*)(void*, std::int32_t);
  using Terminate = std::uint32_t (*)(void*);

  auto getProc = symbol<GetProc>(egl, "eglGetProcAddress");
  auto initialize = symbol<Initialize>(egl, "eglInitialize");
  auto query = symbol<QueryString>(egl, "eglQueryString");
  auto terminate = symbol<Terminate>(egl, "eglTerminate");
  GetPlatformDisplay getPlatform = nullptr;
  if (getProc) {
    getPlatform =
        reinterpret_cast<GetPlatformDisplay>(getProc("eglGetPlatformDisplayEXT"));
  }
  if (!getPlatform || !initialize || !query) {
    probe.reason = "libEGL cannot create a surfaceless display";
    probe.fallbackLog.push_back(std::string("probe[") + tag + "]: unavailable (" + probe.reason +
                                ")");
    dlclose(egl);
    return probe;
  }

  constexpr std::uint32_t kSurfacelessMesa = 0x31dd;
  constexpr std::int32_t kEglVersion = 0x3054;
  void* display = getPlatform(kSurfacelessMesa, nullptr, nullptr);
  if (!display) {
    probe.reason = "EGL has no surfaceless platform";
    probe.fallbackLog.push_back(std::string("probe[") + tag + "]: unavailable (" + probe.reason +
                                ")");
    dlclose(egl);
    return probe;
  }

  std::int32_t major = 0;
  std::int32_t minor = 0;
  if (initialize(display, &major, &minor) == 0) {
    probe.reason = "EGL display could not be initialised";
    probe.fallbackLog.push_back(std::string("probe[") + tag + "]: unavailable (" + probe.reason +
                                ")");
    dlclose(egl);
    return probe;
  }

  const char* version = query(display, kEglVersion);
  probe.api = preferGles ? GpuApi::Gles30 : GpuApi::OpenGl32;
  probe.device = preferGles ? "EGL GLES 3.0" : "EGL OpenGL 3.2";
  probe.version = version ? version : "EGL";
  probe.fallbackLog.push_back(std::string("probe[") + tag + "]: selected (" + probe.version + ")");
  if (terminate) terminate(display);
  dlclose(egl);
  return probe;
}

// --- OpenGL 3.2 & GLES 3.0 shared dispatch ---------------------------------

using GlEnum = unsigned int;
using GlUint = unsigned int;
using GlInt = int;
using GlSizei = int;
using GlFloat = float;
using GlSizeiptr = std::ptrdiff_t;
using GlChar = char;

struct Gl {
  GlEnum (*getError)() = nullptr;
  const unsigned char* (*getString)(GlEnum) = nullptr;
  void (*genVertexArrays)(GlSizei, GlUint*) = nullptr;
  void (*bindVertexArray)(GlUint) = nullptr;
  void (*deleteVertexArrays)(GlSizei, const GlUint*) = nullptr;
  void (*genBuffers)(GlSizei, GlUint*) = nullptr;
  void (*bindBuffer)(GlEnum, GlUint) = nullptr;
  void (*bufferData)(GlEnum, GlSizeiptr, const void*, GlEnum) = nullptr;
  void (*deleteBuffers)(GlSizei, const GlUint*) = nullptr;
  void (*enableVertexAttribArray)(GlUint) = nullptr;
  void (*vertexAttribPointer)(GlUint, GlInt, GlEnum, unsigned char, GlSizei, const void*) = nullptr;
  GlUint (*createShader)(GlEnum) = nullptr;
  void (*shaderSource)(GlUint, GlSizei, const GlChar* const*, const GlInt*) = nullptr;
  void (*compileShader)(GlUint) = nullptr;
  void (*getShaderiv)(GlUint, GlEnum, GlInt*) = nullptr;
  GlUint (*createProgram)() = nullptr;
  void (*attachShader)(GlUint, GlUint) = nullptr;
  void (*bindAttribLocation)(GlUint, GlUint, const GlChar*) = nullptr;
  void (*linkProgram)(GlUint) = nullptr;
  void (*getProgramiv)(GlUint, GlEnum, GlInt*) = nullptr;
  void (*useProgram)(GlUint) = nullptr;
  void (*bindFragDataLocation)(GlUint, GlUint, const GlChar*) = nullptr;
  GlInt (*getUniformLocation)(GlUint, const GlChar*) = nullptr;
  void (*uniformMatrix4fv)(GlInt, GlSizei, unsigned char, const GlFloat*) = nullptr;
  void (*uniform3f)(GlInt, GlFloat, GlFloat, GlFloat) = nullptr;
  void (*uniform3fv)(GlInt, GlSizei, const GlFloat*) = nullptr;
  void (*uniform1f)(GlInt, GlFloat) = nullptr;
  void (*uniform1fv)(GlInt, GlSizei, const GlFloat*) = nullptr;
  void (*uniform1i)(GlInt, GlInt) = nullptr;
  void (*viewport)(GlInt, GlInt, GlSizei, GlSizei) = nullptr;
  void (*enable)(GlEnum) = nullptr;
  void (*cullFace)(GlEnum) = nullptr;
  void (*frontFace)(GlEnum) = nullptr;
  void (*depthFunc)(GlEnum) = nullptr;
  void (*clearColor)(GlFloat, GlFloat, GlFloat, GlFloat) = nullptr;
  void (*clear)(GlUint) = nullptr;
  void (*drawElements)(GlEnum, GlSizei, GlEnum, const void*) = nullptr;
  void (*readPixels)(GlInt, GlInt, GlSizei, GlSizei, GlEnum, GlEnum, void*) = nullptr;
  void (*deleteShader)(GlUint) = nullptr;
  void (*deleteProgram)(GlUint) = nullptr;
};

bool loadGlFamily(Gl& gl, bool gles) {
  const char* glNames[] = {"libGL.so.1", "libGL.so"};
  const char* glesNames[] = {"libGLESv2.so.2", "libGLESv2.so"};
  void* handle = gles ? openLibrary(glesNames, 2) : openLibrary(glNames, 2);
  if (!handle) return false;

#define TSBE_GL(field, name) gl.field = symbol<decltype(gl.field)>(handle, name)
  TSBE_GL(getError, "glGetError");
  TSBE_GL(getString, "glGetString");
  TSBE_GL(genVertexArrays, "glGenVertexArrays");
  TSBE_GL(bindVertexArray, "glBindVertexArray");
  TSBE_GL(deleteVertexArrays, "glDeleteVertexArrays");
  TSBE_GL(genBuffers, "glGenBuffers");
  TSBE_GL(bindBuffer, "glBindBuffer");
  TSBE_GL(bufferData, "glBufferData");
  TSBE_GL(deleteBuffers, "glDeleteBuffers");
  TSBE_GL(enableVertexAttribArray, "glEnableVertexAttribArray");
  TSBE_GL(vertexAttribPointer, "glVertexAttribPointer");
  TSBE_GL(createShader, "glCreateShader");
  TSBE_GL(shaderSource, "glShaderSource");
  TSBE_GL(compileShader, "glCompileShader");
  TSBE_GL(getShaderiv, "glGetShaderiv");
  TSBE_GL(createProgram, "glCreateProgram");
  TSBE_GL(attachShader, "glAttachShader");
  TSBE_GL(bindAttribLocation, "glBindAttribLocation");
  TSBE_GL(linkProgram, "glLinkProgram");
  TSBE_GL(getProgramiv, "glGetProgramiv");
  TSBE_GL(useProgram, "glUseProgram");
  TSBE_GL(bindFragDataLocation, "glBindFragDataLocation");
  TSBE_GL(getUniformLocation, "glGetUniformLocation");
  TSBE_GL(uniformMatrix4fv, "glUniformMatrix4fv");
  TSBE_GL(uniform3f, "glUniform3f");
  TSBE_GL(uniform3fv, "glUniform3fv");
  TSBE_GL(uniform1i, "glUniform1i");
  TSBE_GL(uniform1f, "glUniform1f");
  TSBE_GL(uniform1fv, "glUniform1fv");
  TSBE_GL(viewport, "glViewport");
  TSBE_GL(enable, "glEnable");
  TSBE_GL(cullFace, "glCullFace");
  TSBE_GL(frontFace, "glFrontFace");
  TSBE_GL(depthFunc, "glDepthFunc");
  TSBE_GL(clearColor, "glClearColor");
  TSBE_GL(clear, "glClear");
  TSBE_GL(drawElements, "glDrawElements");
  TSBE_GL(readPixels, "glReadPixels");
  TSBE_GL(deleteShader, "glDeleteShader");
  TSBE_GL(deleteProgram, "glDeleteProgram");
#undef TSBE_GL

  return gl.createShader && gl.createProgram && gl.drawElements && gl.readPixels &&
         gl.genVertexArrays && gl.genBuffers;
}

constexpr GlEnum kArrayBuffer = 0x8892;
constexpr GlEnum kElementArrayBuffer = 0x8893;
constexpr GlEnum kStaticDraw = 0x88e4;
constexpr GlEnum kFloat = 0x1406;
constexpr GlEnum kUnsignedInt = 0x1405;
constexpr GlEnum kTriangles = 0x0004;
constexpr GlEnum kVertexShader = 0x8b31;
constexpr GlEnum kFragmentShader = 0x8b30;
constexpr GlEnum kCompileStatus = 0x8b81;
constexpr GlEnum kLinkStatus = 0x8b82;
constexpr GlEnum kRgba = 0x1908;
constexpr GlEnum kUnsignedByte = 0x1401;
constexpr GlEnum kDepthTest = 0x0b71;
constexpr GlEnum kCullFace = 0x0b44;
constexpr GlEnum kBack = 0x0405;
constexpr GlEnum kCcw = 0x0901;
constexpr GlEnum kLess = 0x0201;
constexpr GlEnum kColorBufferBit = 0x4000;
constexpr GlEnum kDepthBufferBit = 0x0100;

GlUint compileShaderSrc(Gl& gl, GlEnum type, const char* source) {
  GlUint shader = gl.createShader(type);
  if (!shader) return 0;
  gl.shaderSource(shader, 1, &source, nullptr);
  gl.compileShader(shader);
  GlInt ok = 0;
  gl.getShaderiv(shader, kCompileStatus, &ok);
  if (!ok) {
    std::fprintf(stderr, "tsbe: GPU shader failed to compile\n");
    gl.deleteShader(shader);
    return 0;
  }
  return shader;
}

bool renderGlCommon(const GpuFrame& frame, Framebuffer& target, const Scene& scene,
                    RenderStats& stats, bool gles, std::string& reasonOut) {
  Gl gl;
  if (!loadGlFamily(gl, gles)) {
    reasonOut = gles ? "libGLESv2.so.2 could not be loaded" : "libGL.so.1 could not be loaded";
    return false;
  }
  if (!gl.getString || gl.getString(0x1f02) == nullptr) {
    reasonOut = gles ? "no active GLES 3.0 context on current thread"
                     : "no active OpenGL 3.2 context on current thread";
    return false;
  }

  const char* vertSrc = gles ? gpuGlesVertexShader() : gpuVertexShader();
  const char* fragSrc = gles ? gpuGlesFragmentShader() : gpuFragmentShader();
  const GlUint vertexShader = compileShaderSrc(gl, kVertexShader, vertSrc);
  const GlUint fragmentShader = compileShaderSrc(gl, kFragmentShader, fragSrc);
  if (!vertexShader || !fragmentShader) {
    if (vertexShader) gl.deleteShader(vertexShader);
    if (fragmentShader) gl.deleteShader(fragmentShader);
    reasonOut = gles ? "GLES 3.0 PBR shader compilation failed"
                     : "OpenGL 3.2 PBR shader compilation failed";
    return false;
  }

  const GlUint program = gl.createProgram();
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.bindAttribLocation(program, 0, "aPosition");
  gl.bindAttribLocation(program, 1, "aNormal");
  gl.bindAttribLocation(program, 2, "aUv");
  if (!gles && gl.bindFragDataLocation) {
    gl.bindFragDataLocation(program, 0, "fragColor");
  }
  gl.linkProgram(program);
  GlInt linked = 0;
  gl.getProgramiv(program, kLinkStatus, &linked);
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);
  if (!linked) {
    gl.deleteProgram(program);
    reasonOut = gles ? "GLES 3.0 program link failed" : "OpenGL 3.2 program link failed";
    return false;
  }

  GlUint vao = 0;
  GlUint vbo = 0;
  GlUint ibo = 0;
  gl.genVertexArrays(1, &vao);
  gl.bindVertexArray(vao);
  gl.genBuffers(1, &vbo);
  gl.bindBuffer(kArrayBuffer, vbo);
  gl.bufferData(kArrayBuffer,
                static_cast<GlSizeiptr>(frame.vertices.size() * sizeof(GpuVertex)),
                frame.vertices.data(), kStaticDraw);
  gl.genBuffers(1, &ibo);
  gl.bindBuffer(kElementArrayBuffer, ibo);
  gl.bufferData(kElementArrayBuffer,
                static_cast<GlSizeiptr>(frame.indices.size() * sizeof(std::uint32_t)),
                frame.indices.data(), kStaticDraw);

  constexpr GlSizei stride = static_cast<GlSizei>(sizeof(GpuVertex));
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, kFloat, 0, stride, nullptr);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, kFloat, 0, stride,
                         reinterpret_cast<const void*>(3 * sizeof(float)));
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 2, kFloat, 0, stride,
                         reinterpret_cast<const void*>(6 * sizeof(float)));

  gl.viewport(0, 0, target.width(), target.height());
  gl.enable(kDepthTest);
  gl.enable(kCullFace);
  gl.cullFace(kBack);
  gl.frontFace(kCcw);
  gl.depthFunc(kLess);
  gl.clearColor(10.0f / 255.0f, 10.0f / 255.0f, 11.0f / 255.0f, 1.0f);
  gl.clear(kColorBufferBit | kDepthBufferBit);

  gl.useProgram(program);
  const Mat4 viewProjection = scene.camera.viewProjection(target.aspect());
  gl.uniformMatrix4fv(gl.getUniformLocation(program, "uViewProjection"), 1, 0, viewProjection.m);

  const Lighting& light = scene.lighting;
  const Vec3 eye = scene.camera.eye();
  gl.uniform3f(gl.getUniformLocation(program, "uEye"), eye.x, eye.y, eye.z);
  gl.uniform3f(gl.getUniformLocation(program, "uKeyDir"), light.keyDirection.x,
               light.keyDirection.y, light.keyDirection.z);
  gl.uniform3f(gl.getUniformLocation(program, "uKeyColor"), light.keyColor.x, light.keyColor.y,
               light.keyColor.z);
  gl.uniform1f(gl.getUniformLocation(program, "uKeyIntensity"), light.keyIntensity);
  gl.uniform3f(gl.getUniformLocation(program, "uFillDir"), light.fillDirection.x,
               light.fillDirection.y, light.fillDirection.z);
  gl.uniform1f(gl.getUniformLocation(program, "uFillAmount"), light.fillAmount);
  gl.uniform1f(gl.getUniformLocation(program, "uAmbient"), light.ambient);
  gl.uniform3f(gl.getUniformLocation(program, "uAccent"), light.accent.x, light.accent.y,
               light.accent.z);
  gl.uniform1f(gl.getUniformLocation(program, "uFresnelStrength"), light.fresnelStrength);

  constexpr int kMaxPointLights = 4;
  GlFloat positions[kMaxPointLights * 3] = {0.0f};
  GlFloat colors[kMaxPointLights * 3] = {0.0f};
  GlFloat intensities[kMaxPointLights] = {0.0f};
  GlFloat ranges[kMaxPointLights] = {1.0f, 1.0f, 1.0f, 1.0f};
  int pointCount = 0;
  for (const PointLight& point : light.pointLights) {
    if (pointCount >= kMaxPointLights) break;
    if (!point.enabled || point.intensity <= 0.0f) continue;
    const int i = pointCount++;
    positions[i * 3 + 0] = point.position.x;
    positions[i * 3 + 1] = point.position.y;
    positions[i * 3 + 2] = point.position.z;
    colors[i * 3 + 0] = point.color.x;
    colors[i * 3 + 1] = point.color.y;
    colors[i * 3 + 2] = point.color.z;
    intensities[i] = point.intensity;
    ranges[i] = point.range > 0.0f ? point.range : 1.0f;
  }
  if (gl.uniform1i) gl.uniform1i(gl.getUniformLocation(program, "uPointCount"), pointCount);
  if (gl.uniform3fv) {
    gl.uniform3fv(gl.getUniformLocation(program, "uPointPosition[0]"), kMaxPointLights, positions);
    gl.uniform3fv(gl.getUniformLocation(program, "uPointColor[0]"), kMaxPointLights, colors);
  }
  if (gl.uniform1fv) {
    gl.uniform1fv(gl.getUniformLocation(program, "uPointIntensity[0]"), kMaxPointLights,
                  intensities);
    gl.uniform1fv(gl.getUniformLocation(program, "uPointRange[0]"), kMaxPointLights, ranges);
  }

  for (const GpuDrawItem& draw : frame.draws) {
    gl.uniformMatrix4fv(gl.getUniformLocation(program, "uModel"), 1, 0, draw.model.m);
    gl.uniform3f(gl.getUniformLocation(program, "uAlbedo"), draw.material.albedo.x,
                 draw.material.albedo.y, draw.material.albedo.z);
    gl.uniform1f(gl.getUniformLocation(program, "uMetallic"), draw.material.metallic);
    gl.uniform1f(gl.getUniformLocation(program, "uRoughness"), draw.material.roughness);
    gl.drawElements(kTriangles, static_cast<GlSizei>(draw.indexCount), kUnsignedInt,
                    reinterpret_cast<const void*>(
                        static_cast<std::size_t>(draw.firstIndex) * sizeof(std::uint32_t)));
    stats.trianglesSubmitted += draw.indexCount / 3;
    stats.trianglesDrawn += draw.indexCount / 3;
  }

  std::vector<unsigned char> pixels(static_cast<std::size_t>(target.width()) *
                                    static_cast<std::size_t>(target.height()) * 4);
  gl.readPixels(0, 0, target.width(), target.height(), kRgba, kUnsignedByte, pixels.data());
  for (int y = 0; y < target.height(); ++y) {
    for (int x = 0; x < target.width(); ++x) {
      const std::size_t src = (static_cast<std::size_t>(target.height() - 1 - y) *
                                   static_cast<std::size_t>(target.width()) +
                               static_cast<std::size_t>(x)) * 4;
      target.pixel(x, y) = Rgba{pixels[src], pixels[src + 1], pixels[src + 2], pixels[src + 3]};
    }
  }

  gl.deleteBuffers(1, &vbo);
  gl.deleteBuffers(1, &ibo);
  gl.deleteVertexArrays(1, &vao);
  gl.deleteProgram(program);
  return true;
}

}  // namespace

const char* gpuPathName(GpuPath path) {
  switch (path) {
    case GpuPath::Vulkan13: return "Vulkan 1.1 (+1.3 ext)";
    case GpuPath::Vulkan11: return "Vulkan 1.1";
    case GpuPath::OpenGl32: return "OpenGL 3.2";
    case GpuPath::Gles30: return "GLES 3.0";
    case GpuPath::Software: return "Software PBR";
  }
  return "Unknown";
}

std::string GpuProbe::summary() const {
  if (available()) {
    const char* label = "OpenGL 3.2 · ";
    if (api == GpuApi::Vulkan13) label = "Vulkan 1.1 (+1.3 ext) · ";
    else if (api == GpuApi::Vulkan11) label = "Vulkan 1.1 · ";
    else if (api == GpuApi::Gles30) label = "GLES 3.0 · ";
    return std::string(label) + (device.empty() ? "unknown device" : device) + " · " + version;
  }
  return "software PBR rasteriser · " + (reason.empty() ? "no GPU device" : reason);
}

GpuProbe probeGpu() {
  std::vector<std::string> audit;

  GpuProbe vulkan = probeVulkan();
  audit.insert(audit.end(), vulkan.fallbackLog.begin(), vulkan.fallbackLog.end());
  if (vulkan.api == GpuApi::Vulkan13 || vulkan.api == GpuApi::Vulkan11) {
    vulkan.fallbackLog = std::move(audit);
    return vulkan;
  }

  GpuProbe gl = probeEgl(false);
  audit.insert(audit.end(), gl.fallbackLog.begin(), gl.fallbackLog.end());
  if (gl.api == GpuApi::OpenGl32) {
    gl.fallbackLog = std::move(audit);
    return gl;
  }

  GpuProbe gles = probeEgl(true);
  audit.insert(audit.end(), gles.fallbackLog.begin(), gles.fallbackLog.end());
  if (gles.api == GpuApi::Gles30) {
    gles.fallbackLog = std::move(audit);
    return gles;
  }

  audit.push_back("probe[Software PBR]: selected as golden-image reference fallback");
  GpuProbe none;
  none.reason = vulkan.reason;
  if (!gl.reason.empty()) none.reason += "; " + gl.reason;
  if (!gles.reason.empty()) none.reason += "; " + gles.reason;
  none.fallbackLog = std::move(audit);
  return none;
}

GpuFrame buildGpuFrame(const Scene& scene) {
  GpuFrame frame;
  for (const Node& node : scene.nodes) {
    if (!node.visible || node.kind != NodeKind::Mesh) continue;
    if (node.meshIndex < 0 || node.meshIndex >= static_cast<int>(scene.meshes.size())) continue;
    const Mesh& mesh = scene.meshes[static_cast<std::size_t>(node.meshIndex)];
    if (mesh.empty()) continue;

    const std::uint32_t vertexBase = static_cast<std::uint32_t>(frame.vertices.size());
    GpuDrawItem draw;
    draw.firstIndex = static_cast<std::uint32_t>(frame.indices.size());
    draw.indexCount = static_cast<std::uint32_t>(mesh.indices.size());
    draw.model = scene.worldMatrix(node);
    draw.material = node.material;
    if (node.id == scene.selected) draw.material.albedo = draw.material.albedo * 1.08f;

    for (const Vertex& vertex : mesh.vertices) {
      GpuVertex out{};
      out.position[0] = vertex.position.x;
      out.position[1] = vertex.position.y;
      out.position[2] = vertex.position.z;
      out.normal[0] = vertex.normal.x;
      out.normal[1] = vertex.normal.y;
      out.normal[2] = vertex.normal.z;
      out.uv[0] = vertex.uv.x;
      out.uv[1] = vertex.uv.y;
      frame.vertices.push_back(out);
    }
    for (const std::uint32_t index : mesh.indices) {
      frame.indices.push_back(vertexBase + index);
    }
    frame.triangleCount += mesh.triangleCount();
    frame.draws.push_back(draw);
  }
  return frame;
}

const char* gpuVertexShader() {
  return R"GLSL(#version 150
in vec3 aPosition;
in vec3 aNormal;
uniform mat4 uViewProjection;
uniform mat4 uModel;
out vec3 vNormal;
out vec3 vWorld;
void main() {
  vec4 world = uModel * vec4(aPosition, 1.0);
  vNormal = mat3(uModel) * aNormal;
  vWorld = world.xyz;
  gl_Position = uViewProjection * world;
}
)GLSL";
}

const char* gpuFragmentShader() {
  return R"GLSL(#version 150
in vec3 vNormal;
in vec3 vWorld;
out vec4 fragColor;
uniform vec3 uEye;
uniform vec3 uAlbedo;
uniform float uMetallic;
uniform float uRoughness;
uniform vec3 uKeyDir;
uniform vec3 uKeyColor;
uniform float uKeyIntensity;
uniform vec3 uFillDir;
uniform float uFillAmount;
uniform float uAmbient;
uniform vec3 uAccent;
uniform float uFresnelStrength;
uniform int uPointCount;
uniform vec3 uPointPosition[4];
uniform vec3 uPointColor[4];
uniform float uPointIntensity[4];
uniform float uPointRange[4];

const float PI = 3.14159265;

float distributionGgx(float ndoth, float roughness) {
  float alpha = max(1e-3, roughness * roughness);
  float alpha2 = alpha * alpha;
  float d = ndoth * ndoth * (alpha2 - 1.0) + 1.0;
  return alpha2 / max(PI * d * d, 1e-7);
}

float geometrySchlickGgx(float ndot, float roughness) {
  float r = roughness + 1.0;
  float k = (r * r) / 8.0;
  return ndot / max(ndot * (1.0 - k) + k, 1e-7);
}

vec3 fresnelSchlick(float cosTheta, vec3 f0) {
  return f0 + (vec3(1.0) - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 direct(vec3 n, vec3 v, vec3 l, vec3 radiance) {
  float ndotl = max(dot(n, l), 0.0);
  if (ndotl <= 0.0) return vec3(0.0);
  float ndotv = max(dot(n, v), 1e-4);
  vec3 h = normalize(l + v);
  float ndoth = max(dot(n, h), 0.0);
  float vdoth = max(dot(v, h), 0.0);
  float metal = clamp(uMetallic, 0.0, 1.0);
  float rough = clamp(uRoughness, 0.0, 1.0);
  vec3 f0 = mix(vec3(0.04), uAlbedo, metal);
  vec3 f = fresnelSchlick(vdoth, f0);
  float d = distributionGgx(ndoth, rough);
  float g = geometrySchlickGgx(ndotv, rough) * geometrySchlickGgx(ndotl, rough);
  vec3 specular = f * (d * g / max(4.0 * ndotv * ndotl, 1e-6));
  vec3 kd = (vec3(1.0) - f) * (1.0 - metal);
  vec3 diffuse = kd * uAlbedo / PI;
  return (diffuse + specular) * radiance * ndotl;
}

void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(uEye - vWorld);
  float metal = clamp(uMetallic, 0.0, 1.0);
  float rough = clamp(uRoughness, 0.0, 1.0);
  float ndotv = clamp(dot(n, v), 0.0, 1.0);
  vec3 f0 = mix(vec3(0.04), uAlbedo, metal);

  vec3 colour = uAlbedo * (uAmbient * (1.0 - metal));
  colour += fresnelSchlick(ndotv, f0) * (uAmbient * (1.0 - rough) * 0.5);

  colour += direct(n, v, -normalize(uKeyDir), uKeyColor * uKeyIntensity);
  colour += direct(n, v, -normalize(uFillDir), uKeyColor * uFillAmount);

  for (int i = 0; i < 4; ++i) {
    if (i >= uPointCount) break;
    vec3 toLight = uPointPosition[i] - vWorld;
    float distance = length(toLight);
    if (distance <= 1e-4) continue;
    float ratio = clamp(distance / max(uPointRange[i], 1e-3), 0.0, 1.0);
    float window = 1.0 - ratio * ratio * ratio * ratio;
    float attenuation = clamp(window * window, 0.0, 1.0) / (1.0 + distance * distance);
    colour += direct(n, v, toLight / distance,
                     uPointColor[i] * (uPointIntensity[i] * attenuation));
  }

  float edge = pow(1.0 - ndotv, 3.0);
  colour += uAccent * (edge * uFresnelStrength);
  vec3 mapped = colour / (1.0 + colour);
  fragColor = vec4(pow(clamp(mapped, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}
)GLSL";
}

const char* gpuGlesVertexShader() {
  return R"GLSL(#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
uniform mat4 uViewProjection;
uniform mat4 uModel;
out vec3 vNormal;
out vec3 vWorld;
void main() {
  vec4 world = uModel * vec4(aPosition, 1.0);
  vNormal = mat3(uModel) * aNormal;
  vWorld = world.xyz;
  gl_Position = uViewProjection * world;
}
)GLSL";
}

const char* gpuGlesFragmentShader() {
  return R"GLSL(#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vWorld;
out vec4 fragColor;
uniform vec3 uEye;
uniform vec3 uAlbedo;
uniform float uMetallic;
uniform float uRoughness;
uniform vec3 uKeyDir;
uniform vec3 uKeyColor;
uniform float uKeyIntensity;
uniform vec3 uFillDir;
uniform float uFillAmount;
uniform float uAmbient;
uniform vec3 uAccent;
uniform float uFresnelStrength;
uniform int uPointCount;
uniform vec3 uPointPosition[4];
uniform vec3 uPointColor[4];
uniform float uPointIntensity[4];
uniform float uPointRange[4];

const float PI = 3.14159265;

float distributionGgx(float ndoth, float roughness) {
  float alpha = max(1e-3, roughness * roughness);
  float alpha2 = alpha * alpha;
  float d = ndoth * ndoth * (alpha2 - 1.0) + 1.0;
  return alpha2 / max(PI * d * d, 1e-7);
}

float geometrySchlickGgx(float ndot, float roughness) {
  float r = roughness + 1.0;
  float k = (r * r) / 8.0;
  return ndot / max(ndot * (1.0 - k) + k, 1e-7);
}

vec3 fresnelSchlick(float cosTheta, vec3 f0) {
  return f0 + (vec3(1.0) - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 direct(vec3 n, vec3 v, vec3 l, vec3 radiance) {
  float ndotl = max(dot(n, l), 0.0);
  if (ndotl <= 0.0) return vec3(0.0);
  float ndotv = max(dot(n, v), 1e-4);
  vec3 h = normalize(l + v);
  float ndoth = max(dot(n, h), 0.0);
  float vdoth = max(dot(v, h), 0.0);
  float metal = clamp(uMetallic, 0.0, 1.0);
  float rough = clamp(uRoughness, 0.0, 1.0);
  vec3 f0 = mix(vec3(0.04), uAlbedo, metal);
  vec3 f = fresnelSchlick(vdoth, f0);
  float d = distributionGgx(ndoth, rough);
  float g = geometrySchlickGgx(ndotv, rough) * geometrySchlickGgx(ndotl, rough);
  vec3 specular = f * (d * g / max(4.0 * ndotv * ndotl, 1e-6));
  vec3 kd = (vec3(1.0) - f) * (1.0 - metal);
  vec3 diffuse = kd * uAlbedo / PI;
  return (diffuse + specular) * radiance * ndotl;
}

void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(uEye - vWorld);
  float metal = clamp(uMetallic, 0.0, 1.0);
  float rough = clamp(uRoughness, 0.0, 1.0);
  float ndotv = clamp(dot(n, v), 0.0, 1.0);
  vec3 f0 = mix(vec3(0.04), uAlbedo, metal);

  vec3 colour = uAlbedo * (uAmbient * (1.0 - metal));
  colour += fresnelSchlick(ndotv, f0) * (uAmbient * (1.0 - rough) * 0.5);

  colour += direct(n, v, -normalize(uKeyDir), uKeyColor * uKeyIntensity);
  colour += direct(n, v, -normalize(uFillDir), uKeyColor * uFillAmount);

  for (int i = 0; i < 4; ++i) {
    if (i >= uPointCount) break;
    vec3 toLight = uPointPosition[i] - vWorld;
    float distance = length(toLight);
    if (distance <= 1e-4) continue;
    float ratio = clamp(distance / max(uPointRange[i], 1e-3), 0.0, 1.0);
    float window = 1.0 - ratio * ratio * ratio * ratio;
    float attenuation = clamp(window * window, 0.0, 1.0) / (1.0 + distance * distance);
    colour += direct(n, v, toLight / distance,
                     uPointColor[i] * (uPointIntensity[i] * attenuation));
  }

  float edge = pow(1.0 - ndotv, 3.0);
  colour += uAccent * (edge * uFresnelStrength);
  vec3 mapped = colour / (1.0 + colour);
  fragColor = vec4(pow(clamp(mapped, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}
)GLSL";
}

GpuRenderResult renderWithGpu(Framebuffer& target, const Scene& scene, const GpuProbe& probe,
                              bool contextCurrent) {
  GpuRenderResult result;
  const GpuFrame frame = buildGpuFrame(scene);

  // Stage 1: Vulkan 1.1 core (+ optional 1.3 extensions)
  if (probe.api == GpuApi::Vulkan13 || probe.api == GpuApi::Vulkan11) {
    VulkanBackend vk;
    VulkanSwapchainDesc desc{};
    desc.width = static_cast<std::uint32_t>(std::max(1, target.width()));
    desc.height = static_cast<std::uint32_t>(std::max(1, target.height()));
    std::string initReason;
    if (vk.initialize(desc, initReason)) {
      VulkanDrawReport rep = vk.renderBatch(frame, scene, target, result.stats);
      if (rep.ok) {
        result.path =
            vk.capabilities().hasVulkan13 ? GpuPath::Vulkan13 : GpuPath::Vulkan11;
        result.fallbackLog.push_back(std::string("render[") + gpuPathName(result.path) +
                                     "]: drew " + std::to_string(rep.batchedDraws) +
                                     " batched draws");
        return result;
      }
      result.fallbackLog.push_back("render[Vulkan 1.1+]: draw failed (" + rep.reason +
                                   ") -> falling back");
    } else {
      result.fallbackLog.push_back("render[Vulkan 1.1+]: init failed (" + initReason +
                                   ") -> falling back");
    }
  } else {
    result.fallbackLog.push_back("render[Vulkan 1.1+]: skipped (" +
                                 (probe.reason.empty() ? std::string("not selected by probe")
                                                       : probe.reason) +
                                 ") -> falling back to OpenGL 3.2");
  }

  // Stage 2: Desktop OpenGL 3.2
  if (contextCurrent) {
    std::string glReason;
    if (renderGlCommon(frame, target, scene, result.stats, false, glReason)) {
      result.path = GpuPath::OpenGl32;
      result.fallbackLog.push_back("render[OpenGL 3.2]: drew " +
                                   std::to_string(frame.draws.size()) + " meshes");
      return result;
    }
    result.fallbackLog.push_back("render[OpenGL 3.2]: failed (" + glReason +
                                 ") -> falling back to GLES 3.0");
  } else {
    result.fallbackLog.push_back(
        "render[OpenGL 3.2]: skipped (no current GL context) -> falling back to GLES 3.0");
  }

  // Stage 3: Mobile / Embedded GLES 3.0
  if (contextCurrent) {
    std::string glesReason;
    if (renderGlCommon(frame, target, scene, result.stats, true, glesReason)) {
      result.path = GpuPath::Gles30;
      result.fallbackLog.push_back("render[GLES 3.0]: drew " +
                                   std::to_string(frame.draws.size()) + " meshes");
      return result;
    }
    result.fallbackLog.push_back("render[GLES 3.0]: failed (" + glesReason +
                                 ") -> falling back to Software PBR");
  } else {
    result.fallbackLog.push_back(
        "render[GLES 3.0]: skipped (no current GLES context) -> falling back to Software PBR");
  }

  // Stage 4: Authoritative Software PBR golden-image reference
  result.path = GpuPath::Software;
  result.note = !probe.available()
                    ? probe.reason
                    : (contextCurrent ? "GPU backends rejected the draw; using Software PBR"
                                      : "no current GPU context; using Software PBR");
  result.fallbackLog.push_back("render[Software PBR]: active (" + result.note + ")");
  result.stats = renderScene(target, scene);
  return result;
}

}  // namespace tsbe
