#pragma once
#ifndef TSBE_NATIVE_H
#define TSBE_NATIVE_H

/* Generated / synced header for tsbe-native — sole extern C ABI surface.
 * Regenerate via:
 *   cbindgen --config cbindgen.toml --crate tsbe-native --output include/tsbe_native.h
 */

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define TSBE_FRAME_PACKET_MAGIC   0x54534245u
#define TSBE_FRAME_PACKET_VERSION 1u

typedef enum TsbeLightKind {
  TSBE_LIGHT_DIRECTIONAL = 0,
  TSBE_LIGHT_POINT = 1
} TsbeLightKind;

typedef struct TsbeCameraPacket {
  float view_projection[16];
  float eye[4];
  uint32_t viewport_width;
  uint32_t viewport_height;
  float near_plane;
  float far_plane;
} TsbeCameraPacket;

typedef struct TsbeMeshInstancePacket {
  uint32_t node_id;
  uint32_t mesh_index;
  uint32_t bone_offset;
  uint32_t bone_count;
  float model[16];
  float albedo[4];
  float params[4];
} TsbeMeshInstancePacket;

typedef struct TsbeBoneMatrixPacket {
  float matrix[16];
} TsbeBoneMatrixPacket;

typedef struct TsbePbrLightPacket {
  uint32_t kind;
  uint32_t enabled;
  uint32_t cast_shadow;
  uint32_t reserved;
  float position_or_dir[4];
  float color_intensity[4];
} TsbePbrLightPacket;

typedef struct TsbeUiQuadPacket {
  float rect[4];
  float color[4];
  float corner_radius;
  uint32_t z_order;
  uint32_t kind;
  uint32_t flags;
} TsbeUiQuadPacket;

typedef struct TsbeFramePacketHeader {
  uint32_t magic;
  uint32_t version;
  uint64_t frame_index;
  uint64_t timestamp_ms;
  uint32_t mesh_count;
  uint32_t bone_count;
  uint32_t light_count;
  uint32_t ui_quad_count;
  uint32_t payload_bytes;
  uint32_t checksum_fnv1a;
  uint64_t reserved;
  uint64_t reserved2;
  TsbeCameraPacket camera;
} TsbeFramePacketHeader;

typedef struct TsbeByteSlice {
  uint8_t *ptr;
  size_t len;
  size_t cap;
} TsbeByteSlice;

void tsbe_worker_start(void);
uint64_t tsbe_submit_run_all(void);
uint64_t tsbe_submit_navmesh_path(const char *rows, float from_x, float from_z,
                                  float to_x, float to_z);
char *tsbe_wait_json(uint64_t id);
char *tsbe_take_json(uint64_t id);
char *tsbe_run_now(const char *kind);

TsbeByteSlice tsbe_frame_packet_encode(
    uint64_t frame_index,
    uint64_t timestamp_ms,
    const TsbeCameraPacket *camera,
    const TsbeMeshInstancePacket *meshes,
    size_t mesh_count,
    const TsbeBoneMatrixPacket *bones,
    size_t bone_count,
    const TsbePbrLightPacket *lights,
    size_t light_count,
    const TsbeUiQuadPacket *ui_quads,
    size_t ui_quad_count);

#define TSBE_ABI_VERSION          0x00010000u

uint32_t tsbe_abi_version(void);
int32_t tsbe_audio_pull_stereo(float *out_interleaved, size_t frame_count);
int32_t tsbe_anim_eval_blend_space_2d(float x, float y, float *out_params_4);
char *tsbe_content_validate_story_json(const char *story_json);
uint32_t tsbe_sim_hex_war_run(uint64_t seed, uint32_t max_ticks);

int32_t tsbe_frame_packet_validate(const uint8_t *ptr, size_t len);
void tsbe_free_bytes(TsbeByteSlice slice);
char *tsbe_renderer_fallback_chain_json(void);
void tsbe_free_string(char *pointer);

#ifdef __cplusplus
}
#endif

#endif /* TSBE_NATIVE_H */
