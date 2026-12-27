import json
import tempfile
import unittest
from pathlib import Path

from tsbe_asset_cli import (
    MALI_G57_MAX_TRIS,
    build_gltf_document,
    parse_obj_text,
    validate_story_pack_file,
)
from tsbe_blender_bridge import export_bridge


class TestTsbePythonTools(unittest.TestCase):
    def test_obj_to_gltf_export_and_budget_enforcement(self) -> None:
        cube_obj = """
        v 0 0 0
        v 1 0 0
        v 1 1 0
        v 0 1 0
        f 1 2 3 4
        """
        verts, idxs = parse_obj_text(cube_obj)
        self.assertEqual(len(verts), 4)
        self.assertEqual(len(idxs), 6)  # triangulated quad = 2 tris

        gltf = build_gltf_document("unit_quad", verts, idxs)
        self.assertEqual(gltf["asset"]["version"], "2.0")
        self.assertEqual(gltf["extras"]["tsbeTriangleCount"], 2)

        with self.assertRaises(ValueError):
            build_gltf_document("over_budget", verts, idxs, max_tris_budget=1)

    def test_blender_bridge_standalone_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mesh_json = Path(tmp) / "prop.json"
            out_gltf = Path(tmp) / "prop.gltf"
            mesh_json.write_text(
                json.dumps(
                    {
                        "name": "shield",
                        "vertices": [[0, 0, 0], [1, 0, 0], [0.5, 1, 0]],
                        "indices": [0, 1, 2],
                    }
                ),
                encoding="utf-8",
            )
            result = export_bridge(mesh_json, out_gltf, max_tris=MALI_G57_MAX_TRIS)
            self.assertTrue(result["ok"])
            self.assertEqual(result["backend"], "STANDALONE_GLTF_FALLBACK")
            parsed = json.loads(out_gltf.read_text(encoding="utf-8"))
            self.assertEqual(parsed["asset"]["version"], "2.0")

    def test_validates_live_stories_of_empires_packs(self) -> None:
        story_dir = Path("data/stories")
        if story_dir.exists():
            total = 0
            for pack in sorted(story_dir.glob("*.json")):
                rep = validate_story_pack_file(pack)
                total += int(rep["eventCount"])
            self.assertEqual(total, 94)


if __name__ == "__main__":
    unittest.main()
