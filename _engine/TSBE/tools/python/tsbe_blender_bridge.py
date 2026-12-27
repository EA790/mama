#!/usr/bin/env python3
"""TSBE Phase B3 — Blender glTF 2.0 Export Bridge (Offline Tooling Only).

Runs either:
  1. Inside Blender (`blender --background scene.blend --python tsbe_blender_bridge.py -- out.gltf`)
     using `bpy.ops.export_scene.gltf`.
  2. Standalone offline mode (when `bpy` is absent) converting a JSON mesh descriptor
     directly into a valid TSBE glTF 2.0 file with Mali-G57 budget validation.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Dict

from tsbe_asset_cli import MALI_G57_MAX_TRIS, build_gltf_document


def has_blender_bpy() -> bool:
    try:
        import bpy  # type: ignore  # noqa: F401
        return True
    except ImportError:
        return False


def export_bridge(input_path: Path, output_gltf: Path, max_tris: int = MALI_G57_MAX_TRIS) -> Dict[str, Any]:
    if has_blender_bpy():
        import bpy  # type: ignore

        if input_path.suffix.lower() == ".blend":
            bpy.ops.wm.open_mainfile(filepath=str(input_path))
        bpy.ops.export_scene.gltf(
            filepath=str(output_gltf),
            export_format="GLTF_SEPARATE",
            export_yup=True,
            export_apply=True,
        )
        return {"backend": "BLENDER_BPY", "output": str(output_gltf), "ok": True}

    # Explicit offline fallback when executed outside Blender's embedded Python.
    raw = json.loads(input_path.read_text(encoding="utf-8"))
    name = str(raw.get("name", input_path.stem))
    vertices = [tuple(float(c) for c in v) for v in raw["vertices"]]
    indices = [int(i) for i in raw["indices"]]
    doc = build_gltf_document(name, vertices, indices, max_tris_budget=max_tris)
    output_gltf.write_text(json.dumps(doc, indent=2), encoding="utf-8")
    return {
        "backend": "STANDALONE_GLTF_FALLBACK",
        "output": str(output_gltf),
        "triangles": len(indices) // 3,
        "ok": True,
    }


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]
    if len(argv) < 2:
        print("Usage: tsbe_blender_bridge.py <input.blend|mesh.json> <output.gltf>", file=sys.stderr)
        sys.exit(2)
    res = export_bridge(Path(argv[0]), Path(argv[1]))
    print(json.dumps(res))
