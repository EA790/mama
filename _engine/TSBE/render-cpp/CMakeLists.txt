cmake_minimum_required(VERSION 3.20)
project(tsbe_render VERSION 0.1.0 LANGUAGES CXX)

# Authoritative C++ renderer: Vulkan 1.1+ (+ optional 1.3 extensions),
# OpenGL 3.2, GLES 3.0, and Software PBR reference rasteriser.
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

add_library(tsbe_render STATIC
  src/framebuffer.cpp
  src/sprite.cpp
  src/vulkan.cpp
  src/gpu.cpp
  src/skinning.cpp
  src/lighting_gi.cpp
  src/post_process.cpp
  src/materials_advanced.cpp
  src/environment_geom.cpp
)
target_include_directories(tsbe_render PUBLIC
  ${CMAKE_CURRENT_SOURCE_DIR}/include
  ${CMAKE_CURRENT_SOURCE_DIR}/third_party/vulkan/include
)
target_compile_options(tsbe_render PRIVATE -Wall -Wextra -Wpedantic -Wshadow -Wconversion)
target_link_libraries(tsbe_render PUBLIC ${CMAKE_DL_LIBS})

add_executable(tsbe_render_tests tests/render_tests.cpp)
target_link_libraries(tsbe_render_tests PRIVATE tsbe_render)

add_executable(tsbe_render_thumbnail tools/thumbnail.cpp)
target_link_libraries(tsbe_render_thumbnail PRIVATE tsbe_render)

add_executable(tsbe_scene_shot tools/scene_shot.cpp)
target_link_libraries(tsbe_scene_shot PRIVATE tsbe_render)

add_executable(tsbe_hardware_run tools/hardware_run.cpp)
target_link_libraries(tsbe_hardware_run PRIVATE tsbe_render)

enable_testing()
add_test(NAME render_tests COMMAND tsbe_render_tests)
