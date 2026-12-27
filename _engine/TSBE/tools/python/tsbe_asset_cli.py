#!/usr/bin/env python3
"""TSBE Phase B3 — Offline Python Asset Pipeline CLI.

Strictly offline tooling (CPython is NEVER embedded in the TSBE runtime).
Fallback when Python is unavailable on a developer host: `tsbe-studio` Rust CLI.

Capabilities:
  - Parse Wavefront OBJ files and export valid glTF 2.0 JSON assets.
  - Validate triangle counts against the Mali-G57 100k tri/model mobile budget.
  - Validate TSBE Stories of Empires JSON packs (schema & event count checks).
  - Generate SHA-256 asset manifest checksums.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import struct
import sys
from pathlib import Path
from typing import Dict, List, Tuple

MALI_G57_MAX_TRIS = 100_000


def parse_obj_text(text: str) -> Tuple[List[Tuple[float, float, float]], List[int]]:
    vertices: List[Tuple[float, float, float]] = []
    indices: List[int] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if parts[0] == "v" and len(parts) >= 4:
            vertices.append((float(parts[1]), float(parts[2]), float(parts[3])))
        elif parts[0] == "f" and len(parts) >= 4:
            face_verts: List[int] = []
            for token in parts[1:]:
                idx_str = token.split("/")[0]
                v_idx = int(idx_str)
                resolved = v_idx - 1 if v_idx > 0 else len(vertices) + v_idx
                if resolved < 0 or resolved >= len(vertices):
                    raise ValueError(f"OBJ vertex index out of bounds: {v_idx}")
                face_verts.append(resolved)
            for i in range(1, len(face_verts) - 1):
                indices.extend([face_verts[0], face_verts[i], face_verts[i + 1]])
    return vertices, indices


def build_gltf_document(
    name: str,
    vertices: List[Tuple[float, float, float]],
    indices: List[int],
    max_tris_budget: int = MALI_G57_MAX_TRIS,
) -> Dict[str, object]:
    if not vertices or not indices:
        raise ValueError("Cannot build glTF document from empty geometry")
    tri_count = len(indices) // 3
    if tri_count > max_tris_budget:
        raise ValueError(
            f"Mesh '{name}' has {tri_count} triangles, exceeding Mali-G57 budget ({max_tris_budget})"
        )

    pos_bytes = b"".join(struct.pack("<fff", x, y, z) for x, y, z in vertices)
    idx_bytes = b"".join(struct.pack("<I", i) for i in indices)
    blob = pos_bytes + idx_bytes
    b64 = base64.b64encode(blob).decode("ascii")

    xs = [v[0] for v in vertices]
    ys = [v[1] for v in vertices]
    zs = [v[2] for v in vertices]

    return {
        "asset": {"version": "2.0", "generator": "TSBE Offline Python Asset CLI"},
        "scene": 0,
        "scenes": [{"name": name, "nodes": [0]}],
        "nodes": [{"name": name, "mesh": 0}],
        "meshes": [
            {
                "name": name,
                "primitives": [{"attributes": {"POSITION": 0}, "indices": 1, "mode": 4}],
            }
        ],
        "buffers": [
            {
                "uri": f"data:application/octet-stream;base64,{b64}",
                "byteLength": len(blob),
            }
        ],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(pos_bytes), "target": 34962},
            {"buffer": 0, "byteOffset": len(pos_bytes), "byteLength": len(idx_bytes), "target": 34963},
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": len(vertices),
                "type": "VEC3",
                "min": [min(xs), min(ys), min(zs)],
                "max": [max(xs), max(ys), max(zs)],
            },
            {
                "bufferView": 1,
                "componentType": 5125,
                "count": len(indices),
                "type": "SCALAR",
            },
        ],
        "extras": {"tsbeTriangleCount": tri_count, "tsbeBudgetVerified": True},
    }


def validate_story_pack_file(path: Path) -> Dict[str, object]:
    data = json.loads(path.read_text(encoding="utf-8"))
    events = data.get("events")
    if not isinstance(events, list) or len(events) == 0:
        raise ValueError(f"Story pack {path.name} missing non-empty 'events' array")
    event_ids = set()
    for ev in events:
        eid = ev.get("id")
        if not isinstance(eid, str) or not eid:
            raise ValueError(f"Story pack {path.name} contains event without valid string 'id'")
        if eid in event_ids:
            raise ValueError(f"Duplicate event id '{eid}' in {path.name}")
        event_ids.add(eid)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()[:16]
    return {"file": path.name, "eventCount": len(events), "sha256Prefix": digest}


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="TSBE Offline Asset Pipeline CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_obj = sub.add_parser("obj-to-gltf", help="Convert Wavefront OBJ to glTF 2.0 JSON")
    p_obj.add_argument("input_obj", type=Path)
    p_obj.add_argument("output_gltf", type=Path)
    p_obj.add_argument("--budget", type=int, default=MALI_G57_MAX_TRIS)

    p_story = sub.add_parser("validate-stories", help="Validate TSBE story JSON packs")
    p_story.add_argument("story_dir", type=Path)

    args = parser.parse_args(argv)
    if args.cmd == "obj-to-gltf":
        verts, idxs = parse_obj_text(args.input_obj.read_text(encoding="utf-8"))
        doc = build_gltf_document(args.input_obj.stem, verts, idxs, max_tris_budget=args.budget)
        args.output_gltf.write_text(json.dumps(doc, indent=2), encoding="utf-8")
        print(f"Exported {args.output_gltf} ({len(idxs) // 3} tris)")
        return 0

    if args.cmd == "validate-stories":
        reports = [validate_story_pack_file(p) for p in sorted(args.story_dir.glob("*.json"))]
        print(json.dumps({"packs": reports, "totalEvents": sum(r["eventCount"] for r in reports)}))
        return 0
    return 1


if __name__ == "__main__":
    sys.exit(main())
