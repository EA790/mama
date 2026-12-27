import React, { useEffect, useRef, useState } from 'react';
import { Play, RotateCcw, Square } from 'lucide-react';
import { shouldRenderViewport, useViewportVisibility } from './performance';
import type {
  AnimationState,
  CameraPreset,
  GizmoMode,
  PrimitiveKind,
  SceneNode,
  StudioSettings,
  ViewportDisplayMode,
  ViewportMetrics,
} from './types';

interface WebGl2DebugViewportProps {
  nodes: SceneNode[];
  selectedNodeId: string;
  animation: AnimationState;
  settings: StudioSettings;
  displayMode: ViewportDisplayMode;
  gizmoMode: GizmoMode;
  cameraPreset: CameraPreset;
  playInEditor: boolean;
  isPageActive: boolean;
  isTouchLayout: boolean;
  onDisplayModeChange: (mode: ViewportDisplayMode) => void;
  onTogglePlayInEditor?: () => void;
  onCameraPresetChange?: (preset: CameraPreset) => void;
  onMetricsUpdate?: (metrics: ViewportMetrics) => void;
}

interface MeshBuffers {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  ibo: WebGLBuffer;
  wireIbo: WebGLBuffer;
  triIndexCount: number;
  wireIndexCount: number;
  triangleCount: number;
}

interface PerformanceWithMemory extends Performance {
  memory?: {
    usedJSHeapSize: number;
  };
}

const VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;

uniform mat4 uModel;
uniform mat4 uViewProj;
uniform float uSculptAmp;
uniform float uTime;

out vec3 vWorldPos;
out vec3 vNormal;

void main() {
    vec3 displaced = aPos;
    if (uSculptAmp > 0.0001) {
        float wave = sin(aPos.x * 8.0 + uTime * 1.4) * cos(aPos.y * 8.0 - uTime * 1.1) * sin(aPos.z * 8.0);
        displaced += normalize(aNormal) * (wave * uSculptAmp * 0.18);
    }
    vec4 world = uModel * vec4(displaced, 1.0);
    vWorldPos = world.xyz;
    vNormal = normalize(mat3(uModel) * aNormal);
    gl_Position = uViewProj * world;
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vNormal;

uniform vec3 uCamPos;
uniform vec3 uAlbedo;
uniform float uMetallic;
uniform float uRoughness;
uniform vec3 uEmissive;
uniform vec3 uPointLight0Pos;
uniform vec3 uPointLight1Pos;
uniform int uFlatWire;

out vec4 oColor;

const float PI = 3.14159265359;

float distributionGGX(vec3 N, vec3 H, float roughness) {
    float a = max(roughness * roughness, 0.002);
    float a2 = a * a;
    float ndh = max(dot(N, H), 0.0);
    float denom = ndh * ndh * (a2 - 1.0) + 1.0;
    return a2 / max(PI * denom * denom, 1e-6);
}

float geometrySmith(vec3 N, vec3 V, vec3 L, float roughness) {
    float r = roughness + 1.0;
    float k = (r * r) / 8.0;
    float ndv = max(dot(N, V), 0.0);
    float ndl = max(dot(N, L), 0.0);
    float gv = ndv / max(ndv * (1.0 - k) + k, 1e-6);
    float gl = ndl / max(ndl * (1.0 - k) + k, 1e-6);
    return gv * gl;
}

vec3 fresnelSchlick(float cosTheta, vec3 F0) {
    return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 evaluateLight(vec3 N, vec3 V, vec3 L, vec3 radiance, vec3 albedo, float metallic, float roughness, vec3 F0) {
    float ndl = max(dot(N, L), 0.0);
    if (ndl <= 0.0) return vec3(0.0);
    vec3 H = normalize(V + L);
    float D = distributionGGX(N, H, roughness);
    float G = geometrySmith(N, V, L, roughness);
    vec3 F = fresnelSchlick(max(dot(H, V), 0.0), F0);
    vec3 spec = (D * G * F) / max(4.0 * max(dot(N, V), 0.0) * ndl, 1e-4);
    vec3 kD = (vec3(1.0) - F) * (1.0 - metallic);
    return (kD * albedo / PI + spec) * radiance * ndl;
}

void main() {
    if (uFlatWire == 1) {
        oColor = vec4(uAlbedo, 1.0);
        return;
    }

    vec3 N = normalize(vNormal);
    vec3 V = normalize(uCamPos - vWorldPos);
    vec3 F0 = mix(vec3(0.04), uAlbedo, uMetallic);

    vec3 keyDir = normalize(vec3(0.55, 0.82, 0.45));
    vec3 Lo = evaluateLight(N, V, keyDir, vec3(2.8, 2.8, 2.9), uAlbedo, uMetallic, uRoughness, F0);

    vec3 toP0 = uPointLight0Pos - vWorldPos;
    float d0 = length(toP0);
    vec3 rad0 = vec3(0.29, 0.62, 1.0) * (7.5 / max(d0 * d0, 0.35));
    Lo += evaluateLight(N, V, toP0 / max(d0, 1e-4), rad0, uAlbedo, uMetallic, uRoughness, F0);

    vec3 toP1 = uPointLight1Pos - vWorldPos;
    float d1 = length(toP1);
    vec3 rad1 = vec3(0.95, 0.96, 1.0) * (4.2 / max(d1 * d1, 0.35));
    Lo += evaluateLight(N, V, toP1 / max(d1, 1e-4), rad1, uAlbedo, uMetallic, uRoughness, F0);

    float hemi = 0.5 * N.y + 0.5;
    vec3 ambient = mix(vec3(0.045, 0.045, 0.052), vec3(0.11, 0.13, 0.17), hemi) * uAlbedo * (1.0 - 0.5 * uMetallic);

    vec3 color = ambient + Lo + uEmissive;
    color = color / (color + vec3(1.0));
    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    oColor = vec4(color, 1.0);
}
`;

const LINE_VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aCol;
uniform mat4 uViewProj;
uniform mat4 uModel;
out vec3 vCol;
void main() {
    vCol = aCol;
    gl_Position = uViewProj * uModel * vec4(aPos, 1.0);
}
`;

const LINE_FRAG_SRC = `#version 300 es
precision highp float;
in vec3 vCol;
out vec4 oColor;
void main() {
    oColor = vec4(vCol, 1.0);
}
`;

function mat4Identity(): Float32Array {
  const m = new Float32Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

function mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

function mat4Perspective(fovRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const nf = 1.0 / (near - far);
  const m = new Float32Array(16);
  m[0] = f / Math.max(aspect, 0.01);
  m[5] = f;
  m[10] = (far + near) * nf;
  m[11] = -1;
  m[14] = 2 * far * near * nf;
  return m;
}

function mat4LookAt(eye: [number, number, number], target: [number, number, number]): Float32Array {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  const zLen = Math.hypot(zx, zy, zz) || 1;
  zx /= zLen;
  zy /= zLen;
  zz /= zLen;

  let xx = zz;
  let xy = 0;
  let xz = -zx;
  const xLen = Math.hypot(xx, xy, xz) || 1;
  if (xLen < 1e-4) {
    xx = 1;
    xy = 0;
    xz = 0;
  } else {
    xx /= xLen;
    xy /= xLen;
    xz /= xLen;
  }

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  const m = mat4Identity();
  m[0] = xx;
  m[4] = xy;
  m[8] = xz;
  m[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  m[1] = yx;
  m[5] = yy;
  m[9] = yz;
  m[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  m[2] = zx;
  m[6] = zy;
  m[10] = zz;
  m[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  return m;
}

function mat4TRS(
  tx: number,
  ty: number,
  tz: number,
  rotY: number,
  rotX: number,
  sx: number,
  sy: number,
  sz: number,
): Float32Array {
  const cy = Math.cos(rotY);
  const syr = Math.sin(rotY);
  const cx = Math.cos(rotX);
  const sxr = Math.sin(rotX);

  const m = mat4Identity();
  m[0] = cy * sx;
  m[2] = -syr * sx;
  m[4] = syr * sxr * sy;
  m[5] = cx * sy;
  m[6] = cy * sxr * sy;
  m[8] = syr * cx * sz;
  m[9] = -sxr * sz;
  m[10] = cy * cx * sz;
  m[12] = tx;
  m[13] = ty;
  m[14] = tz;
  return m;
}

function buildWireIndices(triIndices: number[]): Uint16Array {
  const edges: number[] = [];
  for (let i = 0; i < triIndices.length; i += 3) {
    const a = triIndices[i];
    const b = triIndices[i + 1];
    const c = triIndices[i + 2];
    edges.push(a, b, b, c, c, a);
  }
  return new Uint16Array(edges);
}

function createMeshBuffers(gl: WebGL2RenderingContext, vertices: number[], indices: number[]): MeshBuffers {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);

  const vbo = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);

  const ibo = gl.createBuffer()!;
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

  const wireIbo = gl.createBuffer()!;
  const wireIndices = buildWireIndices(indices);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIbo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, wireIndices, gl.STATIC_DRAW);

  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);

  gl.bindVertexArray(null);

  return {
    vao,
    vbo,
    ibo,
    wireIbo,
    triIndexCount: indices.length,
    wireIndexCount: wireIndices.length,
    triangleCount: Math.floor(indices.length / 3),
  };
}

function buildBoxGeometry(): { vertices: number[]; indices: number[] } {
  const faces: Array<{ n: [number, number, number]; v: Array<[number, number, number]> }> = [
    { n: [0, 0, 1], v: [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]] },
    { n: [0, 0, -1], v: [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]] },
    { n: [0, 1, 0], v: [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]] },
    { n: [0, -1, 0], v: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]] },
    { n: [1, 0, 0], v: [[0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]] },
    { n: [-1, 0, 0], v: [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]] },
  ];
  const vertices: number[] = [];
  const indices: number[] = [];
  faces.forEach((f, fi) => {
    const base = fi * 4;
    for (const p of f.v) vertices.push(p[0], p[1], p[2], f.n[0], f.n[1], f.n[2]);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });
  return { vertices, indices };
}

function buildPlaneGeometry(): { vertices: number[]; indices: number[] } {
  const vertices = [
    -0.8, 0, 0.8, 0, 1, 0,
    0.8, 0, 0.8, 0, 1, 0,
    0.8, 0, -0.8, 0, 1, 0,
    -0.8, 0, -0.8, 0, 1, 0,
  ];
  return { vertices, indices: [0, 1, 2, 0, 2, 3, 0, 2, 1, 0, 3, 2] };
}

function buildSphereGeometry(stacks = 18, slices = 28): { vertices: number[]; indices: number[] } {
  const vertices: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= stacks; i++) {
    const phi = (Math.PI * i) / stacks;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    for (let j = 0; j <= slices; j++) {
      const theta = (2 * Math.PI * j) / slices;
      const x = sinPhi * Math.cos(theta);
      const y = cosPhi;
      const z = sinPhi * Math.sin(theta);
      vertices.push(x, y, z, x, y, z);
    }
  }
  const ring = slices + 1;
  for (let i = 0; i < stacks; i++) {
    for (let j = 0; j < slices; j++) {
      const a = i * ring + j;
      const b = (i + 1) * ring + j;
      const c = (i + 1) * ring + j + 1;
      const d = i * ring + j + 1;
      indices.push(a, d, b, b, d, c);
    }
  }
  return { vertices, indices };
}

function buildCylinderGeometry(segments = 24): { vertices: number[]; indices: number[] } {
  const vertices: number[] = [];
  const indices: number[] = [];
  const halfH = 0.5;
  const r = 0.5;
  for (let i = 0; i <= segments; i++) {
    const t = (2 * Math.PI * i) / segments;
    const cx = Math.cos(t);
    const cz = Math.sin(t);
    vertices.push(cx * r, -halfH, cz * r, cx, 0, cz);
    vertices.push(cx * r, halfH, cz * r, cx, 0, cz);
  }
  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
  }
  const topCenter = vertices.length / 6;
  vertices.push(0, halfH, 0, 0, 1, 0);
  for (let i = 0; i <= segments; i++) {
    const t = (2 * Math.PI * i) / segments;
    vertices.push(Math.cos(t) * r, halfH, Math.sin(t) * r, 0, 1, 0);
  }
  for (let i = 0; i < segments; i++) indices.push(topCenter, topCenter + 2 + i, topCenter + 1 + i);

  const botCenter = vertices.length / 6;
  vertices.push(0, -halfH, 0, 0, -1, 0);
  for (let i = 0; i <= segments; i++) {
    const t = (2 * Math.PI * i) / segments;
    vertices.push(Math.cos(t) * r, -halfH, Math.sin(t) * r, 0, -1, 0);
  }
  for (let i = 0; i < segments; i++) indices.push(botCenter, botCenter + 1 + i, botCenter + 2 + i);
  return { vertices, indices };
}

function buildConeGeometry(segments = 24): { vertices: number[]; indices: number[] } {
  const vertices: number[] = [];
  const indices: number[] = [];
  const r = 0.55;
  const halfH = 0.55;
  for (let i = 0; i <= segments; i++) {
    const t = (2 * Math.PI * i) / segments;
    const cx = Math.cos(t);
    const cz = Math.sin(t);
    vertices.push(0, halfH, 0, cx * 0.7, 0.7, cz * 0.7);
    vertices.push(cx * r, -halfH, cz * r, cx * 0.9, 0.44, cz * 0.9);
  }
  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    indices.push(a, a + 3, a + 1);
  }
  const botCenter = vertices.length / 6;
  vertices.push(0, -halfH, 0, 0, -1, 0);
  for (let i = 0; i <= segments; i++) {
    const t = (2 * Math.PI * i) / segments;
    vertices.push(Math.cos(t) * r, -halfH, Math.sin(t) * r, 0, -1, 0);
  }
  for (let i = 0; i < segments; i++) indices.push(botCenter, botCenter + 1 + i, botCenter + 2 + i);
  return { vertices, indices };
}

function buildTorusGeometry(majorSeg = 26, minorSeg = 16): { vertices: number[]; indices: number[] } {
  const vertices: number[] = [];
  const indices: number[] = [];
  const R = 0.65;
  const r = 0.24;
  for (let i = 0; i <= majorSeg; i++) {
    const u = (2 * Math.PI * i) / majorSeg;
    const cu = Math.cos(u);
    const su = Math.sin(u);
    for (let j = 0; j <= minorSeg; j++) {
      const v = (2 * Math.PI * j) / minorSeg;
      const cv = Math.cos(v);
      const sv = Math.sin(v);
      vertices.push((R + r * cv) * cu, r * sv, (R + r * cv) * su, cv * cu, sv, cv * su);
    }
  }
  const ring = minorSeg + 1;
  for (let i = 0; i < majorSeg; i++) {
    for (let j = 0; j < minorSeg; j++) {
      const a = i * ring + j;
      const b = (i + 1) * ring + j;
      const c = (i + 1) * ring + j + 1;
      const d = i * ring + j + 1;
      indices.push(a, b, d, b, c, d);
    }
  }
  return { vertices, indices };
}

function compileProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram | null {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  if (!vs || !fs) return null;
  gl.shaderSource(vs, vertSrc);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.shaderSource(fs, fragSrc);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

const CAMERA_PRESETS: Record<CameraPreset, { yaw: number; pitch: number; distance: number }> = {
  perspective: { yaw: 0.42, pitch: 0.28, distance: 4.9 },
  front: { yaw: 0.0, pitch: 0.06, distance: 4.6 },
  top: { yaw: 0.0, pitch: 1.38, distance: 5.5 },
  side: { yaw: Math.PI / 2, pitch: 0.08, distance: 4.6 },
};

export const WebGl2DebugViewport: React.FC<WebGl2DebugViewportProps> = ({
  nodes,
  selectedNodeId,
  animation,
  settings,
  displayMode,
  gizmoMode,
  cameraPreset,
  playInEditor,
  isPageActive,
  isTouchLayout,
  onDisplayModeChange,
  onTogglePlayInEditor,
  onCameraPresetChange,
  onMetricsUpdate,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isIntersecting = useViewportVisibility(containerRef);
  const cameraRef = useRef({ ...CAMERA_PRESETS.perspective });
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchDistRef = useRef<number | null>(null);

  useEffect(() => {
    cameraRef.current = { ...CAMERA_PRESETS[cameraPreset] };
  }, [cameraPreset]);

  const stateRef = useRef({
    nodes,
    selectedNodeId,
    animation,
    settings,
    displayMode,
    gizmoMode,
    playInEditor,
    isPageActive,
    isIntersecting,
  });
  stateRef.current = {
    nodes,
    selectedNodeId,
    animation,
    settings,
    displayMode,
    gizmoMode,
    playInEditor,
    isPageActive,
    isIntersecting,
  };

  const [metrics, setMetrics] = useState<ViewportMetrics>({
    fps: 60,
    frameMs: 16.6,
    triangles: 0,
    ramMb: null,
    contextLost: false,
    webgl2Supported: true,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });

    if (!gl) {
      const unsupported: ViewportMetrics = {
        fps: 0,
        frameMs: 0,
        triangles: 5362,
        ramMb: null,
        contextLost: false,
        webgl2Supported: false,
      };
      setMetrics(unsupported);
      onMetricsUpdate?.(unsupported);
      return;
    }

    const pbrProg = compileProgram(gl, VERT_SRC, FRAG_SRC);
    const lineProg = compileProgram(gl, LINE_VERT_SRC, LINE_FRAG_SRC);
    if (!pbrProg || !lineProg) return;

    const boxGeom = buildBoxGeometry();
    const sphereGeom = buildSphereGeometry(18, 28);
    const cylGeom = buildCylinderGeometry(24);
    const torusGeom = buildTorusGeometry(26, 16);
    const coneGeom = buildConeGeometry(24);
    const planeGeom = buildPlaneGeometry();

    const meshes: Record<Exclude<PrimitiveKind, 'sentinel'>, MeshBuffers> = {
      cube: createMeshBuffers(gl, boxGeom.vertices, boxGeom.indices),
      sphere: createMeshBuffers(gl, sphereGeom.vertices, sphereGeom.indices),
      cylinder: createMeshBuffers(gl, cylGeom.vertices, cylGeom.indices),
      torus: createMeshBuffers(gl, torusGeom.vertices, torusGeom.indices),
      cone: createMeshBuffers(gl, coneGeom.vertices, coneGeom.indices),
      plane: createMeshBuffers(gl, planeGeom.vertices, planeGeom.indices),
    };

    // Ground grid buffer
    const gridVerts: number[] = [];
    const extent = 6;
    for (let i = -extent; i <= extent; i++) {
      const isAxis = i === 0;
      const r = isAxis ? 0.29 : 0.15;
      const g = isAxis ? 0.62 : 0.15;
      const b = isAxis ? 1.0 : 0.165;
      gridVerts.push(i, 0, -extent, r, g, b, i, 0, extent, r, g, b);
      gridVerts.push(-extent, 0, i, r, g, b, extent, 0, i, r, g, b);
    }
    const gridVao = gl.createVertexArray()!;
    const gridVbo = gl.createBuffer()!;
    gl.bindVertexArray(gridVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gridVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(gridVerts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindVertexArray(null);
    const gridVertexCount = gridVerts.length / 6;

    // 3D Gizmo buffer (strictly TSBE palette: #4A9EFF active primary, #FFFFFF secondary, #9A9AA5 tertiary)
    const gizmoVerts = [
      // X axis (#4A9EFF)
      0, 0, 0, 0.29, 0.62, 1.0, 1.15, 0, 0, 0.29, 0.62, 1.0,
      // Y axis (#FFFFFF)
      0, 0, 0, 1.0, 1.0, 1.0, 0, 1.15, 0, 1.0, 1.0, 1.0,
      // Z axis (#9A9AA5)
      0, 0, 0, 0.6, 0.6, 0.65, 0, 0, 1.15, 0.6, 0.6, 0.65,
    ];
    const gizmoVao = gl.createVertexArray()!;
    const gizmoVbo = gl.createBuffer()!;
    gl.bindVertexArray(gizmoVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gizmoVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(gizmoVerts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindVertexArray(null);

    const loc = {
      model: gl.getUniformLocation(pbrProg, 'uModel'),
      viewProj: gl.getUniformLocation(pbrProg, 'uViewProj'),
      sculptAmp: gl.getUniformLocation(pbrProg, 'uSculptAmp'),
      time: gl.getUniformLocation(pbrProg, 'uTime'),
      camPos: gl.getUniformLocation(pbrProg, 'uCamPos'),
      albedo: gl.getUniformLocation(pbrProg, 'uAlbedo'),
      metallic: gl.getUniformLocation(pbrProg, 'uMetallic'),
      roughness: gl.getUniformLocation(pbrProg, 'uRoughness'),
      emissive: gl.getUniformLocation(pbrProg, 'uEmissive'),
      p0: gl.getUniformLocation(pbrProg, 'uPointLight0Pos'),
      p1: gl.getUniformLocation(pbrProg, 'uPointLight1Pos'),
      flatWire: gl.getUniformLocation(pbrProg, 'uFlatWire'),
      lineVP: gl.getUniformLocation(lineProg, 'uViewProj'),
      lineModel: gl.getUniformLocation(lineProg, 'uModel'),
    };

    let contextLost = false;
    const handleContextLost = (e: Event) => {
      e.preventDefault();
      contextLost = true;
      setMetrics((prev) => ({ ...prev, contextLost: true }));
    };
    const handleContextRestored = () => {
      contextLost = false;
      setMetrics((prev) => ({ ...prev, contextLost: false }));
    };
    canvas.addEventListener('webglcontextlost', handleContextLost);
    canvas.addEventListener('webglcontextrestored', handleContextRestored);

    let rafId = 0;
    let lastTime = performance.now();
    let pieElapsed = 0;
    let fpsAccum = 0;
    let fpsFrames = 0;
    let lastHudUpdate = lastTime;

    const drawMesh = (
      mesh: MeshBuffers,
      model: Float32Array,
      albedo: [number, number, number],
      metallic: number,
      roughness: number,
      emissive: [number, number, number],
      sculptAmp: number,
      wireframe: boolean,
      highlightSelected: boolean,
    ): number => {
      gl.uniformMatrix4fv(loc.model, false, model);
      gl.uniform3fv(loc.albedo, albedo);
      gl.uniform1f(loc.metallic, metallic);
      gl.uniform1f(loc.roughness, Math.max(0.05, roughness));
      gl.uniform3fv(loc.emissive, emissive);
      gl.uniform1f(loc.sculptAmp, sculptAmp);
      gl.uniform1i(loc.flatWire, 0);

      gl.bindVertexArray(mesh.vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);
      gl.drawElements(gl.TRIANGLES, mesh.triIndexCount, gl.UNSIGNED_SHORT, 0);

      if (wireframe || highlightSelected) {
        gl.uniform1i(loc.flatWire, 1);
        gl.uniform3fv(loc.albedo, highlightSelected ? [0.29, 0.62, 1.0] : [0.6, 0.6, 0.65]);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.wireIbo);
        gl.drawElements(gl.LINES, mesh.wireIndexCount, gl.UNSIGNED_SHORT, 0);
      }
      return mesh.triangleCount;
    };

    const renderFrame = (now: number) => {
      rafId = requestAnimationFrame(renderFrame);
      const dt = Math.max(now - lastTime, 0.1);
      lastTime = now;

      const st = stateRef.current;
      const docVisible = typeof document === 'undefined' || document.visibilityState === 'visible';
      // Perf #9: Pause WebGL2 draw calls when viewport is offscreen, hidden, or inactive
      if (
        contextLost ||
        st.displayMode !== 'webgl2' ||
        !shouldRenderViewport(st.isIntersecting, st.isPageActive, docVisible)
      ) {
        return;
      }

      if (st.playInEditor) {
        pieElapsed += dt / 1000;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(1, Math.floor(rect.width * dpr));
      const targetH = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.clearColor(0.039, 0.039, 0.043, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const cam = cameraRef.current;
      const yaw = cam.yaw + (st.playInEditor ? pieElapsed * 0.45 : 0);
      const targetY = 0.92;
      const eyeX = Math.sin(yaw) * Math.cos(cam.pitch) * cam.distance;
      const eyeY = targetY + Math.sin(cam.pitch) * cam.distance;
      const eyeZ = Math.cos(yaw) * Math.cos(cam.pitch) * cam.distance;

      const proj = mat4Perspective((42 * Math.PI) / 180, canvas.width / canvas.height, 0.1, 60.0);
      const view = mat4LookAt([eyeX, eyeY, eyeZ], [0, targetY, 0]);
      const viewProj = mat4Multiply(proj, view);

      const phase = (st.animation.frame / Math.max(st.animation.totalFrames, 1)) * Math.PI * 2;
      const p0X = Math.cos(phase) * 2.2;
      const p0Z = Math.sin(phase) * 2.2;

      if (st.settings.showGrid) {
        gl.useProgram(lineProg);
        gl.uniformMatrix4fv(loc.lineVP, false, viewProj);
        gl.uniformMatrix4fv(loc.lineModel, false, mat4Identity());
        gl.bindVertexArray(gridVao);
        gl.drawArrays(gl.LINES, 0, gridVertexCount);
      }

      gl.useProgram(pbrProg);
      gl.uniformMatrix4fv(loc.viewProj, false, viewProj);
      gl.uniform3f(loc.camPos, eyeX, eyeY, eyeZ);
      gl.uniform1f(loc.time, phase);
      gl.uniform3f(loc.p0, p0X, 1.95, p0Z);
      gl.uniform3f(loc.p1, -2.2, 1.35, 1.75);

      // Extract Rig pose angles so Animation Rig bone edits live-drive the 3D Sentinel
      const deg = (v: number) => (v * Math.PI) / 180;
      const headBone = st.animation.rig.find((b) => b.name === 'Head');
      const armLBone = st.animation.rig.find((b) => b.name === 'Arm.L');
      const armRBone = st.animation.rig.find((b) => b.name === 'Arm.R');
      const spineBone = st.animation.rig.find((b) => b.name === 'Spine');

      let drawnTriangles = 0;
      let selectedPos: [number, number, number] | null = null;

      for (const node of st.nodes) {
        if (!node.visible) continue;
        const isSelected = node.id === st.selectedNodeId;
        if (isSelected) selectedPos = node.position;

        if (node.kind === 'sentinel') {
          const pieHop = st.playInEditor ? Math.abs(Math.sin(pieElapsed * 3.2)) * 0.14 : 0;
          const baseYaw = node.rotationY + Math.sin(phase) * 0.25 + deg(spineBone?.eulerDeg[1] ?? 0);
          const bob = Math.sin(phase * 2) * 0.04 + pieHop;
          const armSwingL = Math.sin(phase * 2) * 0.22 + deg(armLBone?.eulerDeg[0] ?? 0);
          const armSwingR = -Math.sin(phase * 2) * 0.22 + deg(armRBone?.eulerDeg[0] ?? 0);
          const headYaw = deg(headBone?.eulerDeg[1] ?? 0);
          const s = node.scale;
          const parentMat = mat4TRS(node.position[0], node.position[1], node.position[2], baseYaw, 0, s, s, s);

          const drawPart = (
            mesh: MeshBuffers,
            tx: number,
            ty: number,
            tz: number,
            ry: number,
            rx: number,
            sx: number,
            sy: number,
            sz: number,
            albedo: [number, number, number],
            metallic: number,
            roughness: number,
            emissive: [number, number, number] = [0, 0, 0],
            sculpt = node.sculptAmp,
          ) => {
            const local = mat4TRS(tx, ty, tz, ry, rx, sx, sy, sz);
            const world = mat4Multiply(parentMat, local);
            drawnTriangles += drawMesh(
              mesh,
              world,
              albedo,
              metallic,
              roughness,
              emissive,
              sculpt,
              st.settings.wireframe,
              isSelected && st.settings.wireframe,
            );
          };

          drawPart(meshes.cylinder, 0, 0.08, 0, 0, 0, 1.35, 0.16, 1.35, [0.22, 0.22, 0.25], 0.35, 0.65, [0, 0, 0], 0);
          drawPart(meshes.cube, -0.22, 0.52, 0, 0, armSwingL * 0.3, 0.24, 0.72, 0.26, [0.32, 0.34, 0.39], node.metallic * 0.85, Math.min(1, node.roughness + 0.12));
          drawPart(meshes.cube, 0.22, 0.52, 0, 0, armSwingR * 0.3, 0.24, 0.72, 0.26, [0.32, 0.34, 0.39], node.metallic * 0.85, Math.min(1, node.roughness + 0.12));
          drawPart(meshes.cube, 0, 1.18 + bob, 0, 0, 0, 0.76, 0.72, 0.44, node.albedo, node.metallic, node.roughness);
          drawPart(meshes.cube, 0, 1.24 + bob, 0.23, 0, 0, 0.22, 0.14, 0.05, [0.29, 0.62, 1.0], 0.2, 0.25, [0.22, 0.48, 0.82], 0);
          drawPart(meshes.sphere, -0.54, 1.44 + bob, 0, 0, 0, 0.22, 0.2, 0.22, node.albedo, Math.min(1, node.metallic + 0.12), Math.max(0.08, node.roughness - 0.08));
          drawPart(meshes.sphere, 0.54, 1.44 + bob, 0, 0, 0, 0.22, 0.2, 0.22, node.albedo, Math.min(1, node.metallic + 0.12), Math.max(0.08, node.roughness - 0.08));
          drawPart(meshes.cube, -0.58, 1.05 + bob, 0, 0, -armSwingL, 0.2, 0.62, 0.22, [0.42, 0.45, 0.52], node.metallic, node.roughness + 0.08);
          drawPart(meshes.cube, 0.58, 1.05 + bob, 0, 0, -armSwingR, 0.2, 0.62, 0.22, [0.42, 0.45, 0.52], node.metallic, node.roughness + 0.08);
          drawPart(meshes.sphere, 0, 1.78 + bob, 0, headYaw, 0, 0.28, 0.29, 0.28, node.albedo, Math.min(1, node.metallic + 0.1), Math.max(0.08, node.roughness - 0.05));
          const visorPulse = 0.55 + 0.25 * Math.sin(phase * 2);
          drawPart(meshes.cube, 0, 1.79 + bob, 0.24, headYaw, 0, 0.36, 0.085, 0.12, [0.29, 0.62, 1.0], 0.1, 0.2, [0.29 * visorPulse, 0.62 * visorPulse, 1.0 * visorPulse], 0);
        } else {
          const mesh = meshes[node.kind] ?? meshes.cube;
          const model = mat4TRS(
            node.position[0],
            node.position[1] + (st.playInEditor ? Math.sin(pieElapsed * 2.5 + node.position[0]) * 0.08 : 0),
            node.position[2],
            node.rotationY + (node.kind === 'torus' ? phase * 0.5 : 0),
            0,
            node.scale,
            node.scale,
            node.scale,
          );
          drawnTriangles += drawMesh(
            mesh,
            model,
            node.albedo,
            node.metallic,
            node.roughness,
            [0, 0, 0],
            node.sculptAmp,
            st.settings.wireframe,
            isSelected && st.settings.wireframe,
          );
        }
      }

      // Draw 3D transform gizmo at selected node when not in Play-in-Editor
      if (selectedPos && !st.playInEditor) {
        gl.disable(gl.DEPTH_TEST);
        gl.useProgram(lineProg);
        gl.uniformMatrix4fv(loc.lineVP, false, viewProj);
        const gScale = st.gizmoMode === 'scale' ? 1.25 : st.gizmoMode === 'rotate' ? 0.95 : 1.0;
        const gModel = mat4TRS(selectedPos[0], selectedPos[1] + 0.85, selectedPos[2], 0, 0, gScale, gScale, gScale);
        gl.uniformMatrix4fv(loc.lineModel, false, gModel);
        gl.bindVertexArray(gizmoVao);
        gl.drawArrays(gl.LINES, 0, 6);
        gl.enable(gl.DEPTH_TEST);
      }

      fpsAccum += dt;
      fpsFrames += 1;
      if (now - lastHudUpdate >= 260) {
        const avgMs = fpsAccum / Math.max(fpsFrames, 1);
        const fps = Math.round(1000 / Math.max(avgMs, 0.1));
        const perfMem = (performance as PerformanceWithMemory).memory;
        const ramMb = perfMem ? Number((perfMem.usedJSHeapSize / (1024 * 1024)).toFixed(1)) : null;

        const nextMetrics: ViewportMetrics = {
          fps,
          frameMs: Number(avgMs.toFixed(1)),
          triangles: drawnTriangles,
          ramMb,
          contextLost: false,
          webgl2Supported: true,
        };
        setMetrics(nextMetrics);
        onMetricsUpdate?.(nextMetrics);
        fpsAccum = 0;
        fpsFrames = 0;
        lastHudUpdate = now;
      }
    };

    rafId = requestAnimationFrame(renderFrame);

    // StrictMode-safe cleanup: free buffers/programs, NEVER call WEBGL_lose_context
    return () => {
      cancelAnimationFrame(rafId);
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored);
      Object.values(meshes).forEach((m) => {
        gl.deleteBuffer(m.vbo);
        gl.deleteBuffer(m.ibo);
        gl.deleteBuffer(m.wireIbo);
        gl.deleteVertexArray(m.vao);
      });
      gl.deleteBuffer(gridVbo);
      gl.deleteVertexArray(gridVao);
      gl.deleteBuffer(gizmoVbo);
      gl.deleteVertexArray(gizmoVao);
      gl.deleteProgram(pbrProg);
      gl.deleteProgram(lineProg);
    };
  }, [onMetricsUpdate]);

  // Multi-touch + mouse orbit & pinch-to-zoom handlers
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture(e.pointerId);
    if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      pinchDistRef.current = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    const prev = pointersRef.current.get(e.pointerId)!;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (pinchDistRef.current !== null) {
        const delta = pinchDistRef.current - dist;
        cameraRef.current.distance = Math.max(2.2, Math.min(11.0, cameraRef.current.distance + delta * 0.015));
      }
      pinchDistRef.current = dist;
    } else if (pointersRef.current.size === 1) {
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      cameraRef.current.yaw -= dx * 0.008;
      cameraRef.current.pitch = Math.max(-0.25, Math.min(1.4, cameraRef.current.pitch + dy * 0.007));
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchDistRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    cameraRef.current.distance = Math.max(2.2, Math.min(11.0, cameraRef.current.distance + e.deltaY * 0.004));
  };

  const btnMin = isTouchLayout ? 'min-h-[44px] min-w-[44px]' : 'h-[28px]';

  return (
    <div ref={containerRef} className="relative flex-1 min-h-[240px] bg-[#0A0A0B] overflow-hidden select-none">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        className={`h-full w-full block touch-none cursor-grab active:cursor-grabbing ${
          displayMode === 'webgl2' && metrics.webgl2Supported ? 'block' : 'hidden'
        }`}
      />

      {(displayMode === 'golden' || !metrics.webgl2Supported) && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0A0A0B] p-4 overflow-y-auto">
          <div className="w-full max-w-[720px] border border-[#26262A] rounded-[4px] bg-[#141416] overflow-hidden">
            <div className="flex items-center justify-between px-3 py-2 border-b border-[#26262A] bg-[#1E1E22] text-xs font-mono">
              <span className="text-[#FFFFFF] truncate">C++ Software PBR Golden Reference</span>
              <span className="text-[#9A9AA5] shrink-0">640x360 · 0x64daa462</span>
            </div>
            <div className="bg-[#0A0A0B] flex items-center justify-center p-3">
              <img
                src="/tsbe-golden-pbr.png"
                alt="TSBE C++ Software PBR Golden Render"
                className="w-full max-w-[640px] h-auto border border-[#26262A] rounded-[4px]"
              />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 px-3 py-2 border-t border-[#26262A] font-mono text-[11px] tabular-nums">
              <div>
                <div className="text-[#9A9AA5]">Path</div>
                <div className="text-[#FFFFFF]">Software PBR</div>
              </div>
              <div>
                <div className="text-[#9A9AA5]">Frame</div>
                <div className="text-[#FFFFFF]">76.47 ms</div>
              </div>
              <div>
                <div className="text-[#9A9AA5]">Triangles</div>
                <div className="text-[#FFFFFF]">5,362</div>
              </div>
              <div>
                <div className="text-[#9A9AA5]">Shadows</div>
                <div className="text-[#FFFFFF]">256x256 PCF</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Top-Left Camera + PIE Controls */}
      <div className="absolute top-2.5 left-2.5 flex flex-wrap items-center gap-1.5">
        {onTogglePlayInEditor && (
          <button
            type="button"
            onClick={onTogglePlayInEditor}
            className={`${btnMin} px-2.5 rounded-[4px] border text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
              playInEditor
                ? 'bg-[#4A9EFF] border-[#4A9EFF] text-[#0A0A0B]'
                : 'bg-[#141416] border-[#26262A] text-[#FFFFFF] hover:border-[#4A9EFF]'
            }`}
          >
            {playInEditor ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{playInEditor ? 'Stop PIE' : 'Play'}</span>
          </button>
        )}

        {onCameraPresetChange && displayMode === 'webgl2' && (
          <div className="flex bg-[#141416] border border-[#26262A] rounded-[4px] p-0.5 text-[11px] font-mono">
            {(['perspective', 'front', 'top', 'side'] as const).map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onCameraPresetChange(preset)}
                className={`${isTouchLayout ? 'min-h-[38px] px-2.5' : 'px-2 py-0.5'} rounded-[4px] capitalize cursor-pointer ${
                  cameraPreset === preset
                    ? 'bg-[#1E1E22] text-[#FFFFFF] border border-[#4A9EFF]'
                    : 'text-[#9A9AA5] hover:text-[#FFFFFF] border border-transparent'
                }`}
              >
                {preset === 'perspective' ? 'Persp' : preset}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Top-Right Debug / Golden Switch + Reset */}
      <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
        <div className="flex bg-[#141416] border border-[#26262A] rounded-[4px] p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => onDisplayModeChange('webgl2')}
            className={`${isTouchLayout ? 'min-h-[38px] px-2.5' : 'px-2 py-1'} rounded-[4px] cursor-pointer ${
              displayMode === 'webgl2'
                ? 'bg-[#1E1E22] text-[#FFFFFF] border border-[#4A9EFF]'
                : 'text-[#9A9AA5] hover:text-[#FFFFFF] border border-transparent'
            }`}
          >
            WebGL2 Debug
          </button>
          <button
            type="button"
            onClick={() => onDisplayModeChange('golden')}
            className={`${isTouchLayout ? 'min-h-[38px] px-2.5' : 'px-2 py-1'} rounded-[4px] cursor-pointer ${
              displayMode === 'golden'
                ? 'bg-[#1E1E22] text-[#FFFFFF] border border-[#4A9EFF]'
                : 'text-[#9A9AA5] hover:text-[#FFFFFF] border border-transparent'
            }`}
          >
            C++ Golden
          </button>
        </div>
        {displayMode === 'webgl2' && (
          <button
            type="button"
            onClick={() => {
              cameraRef.current = { ...CAMERA_PRESETS[cameraPreset] };
            }}
            title="Reset Camera"
            className={`${btnMin} w-[28px] flex items-center justify-center bg-[#141416] border border-[#26262A] rounded-[4px] text-[#9A9AA5] hover:text-[#FFFFFF] hover:border-[#4A9EFF] cursor-pointer`}
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Bottom-Left HUD: FPS · Frame ms · Triangles · RAM MB */}
      {settings.showHud && (
        <div className="absolute bottom-2.5 left-2.5 bg-[#141416] border border-[#26262A] rounded-[4px] px-2.5 py-1.5 font-mono text-[11px] tabular-nums text-[#FFFFFF] flex items-center gap-2.5">
          {displayMode === 'webgl2' && metrics.webgl2Supported ? (
            <>
              <span>
                <span className="text-[#4A9EFF]">{metrics.fps}</span>{' '}
                <span className="text-[#9A9AA5]">FPS</span>
              </span>
              <span className="text-[#26262A]">·</span>
              <span>
                {metrics.frameMs.toFixed(1)} <span className="text-[#9A9AA5]">ms</span>
              </span>
              <span className="text-[#26262A]">·</span>
              <span>
                {metrics.triangles.toLocaleString()} <span className="text-[#9A9AA5]">tris</span>
              </span>
              <span className="text-[#26262A]">·</span>
              <span>
                {metrics.ramMb !== null ? `${metrics.ramMb}` : '—'}{' '}
                <span className="text-[#9A9AA5]">MB</span>
              </span>
            </>
          ) : (
            <>
              <span>
                <span className="text-[#4A9EFF]">13.1</span>{' '}
                <span className="text-[#9A9AA5]">FPS</span>
              </span>
              <span className="text-[#26262A]">·</span>
              <span>76.47 ms</span>
              <span className="text-[#26262A]">·</span>
              <span>5,362 tris</span>
              <span className="text-[#26262A]">·</span>
              <span>— MB</span>
            </>
          )}
        </div>
      )}

      {/* Bottom-Right Gizmo & Interaction Hint */}
      {displayMode === 'webgl2' && metrics.webgl2Supported && !isTouchLayout && (
        <div className="absolute bottom-2.5 right-2.5 bg-[#141416] border border-[#26262A] rounded-[4px] px-2.5 py-1 text-[11px] font-mono text-[#9A9AA5]">
          Gizmo: <span className="text-[#4A9EFF]">{gizmoMode}</span> · Drag Orbit · Scroll Zoom
        </div>
      )}
    </div>
  );
};
