import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const CATALOG_RS = path.join(ROOT, '_engine/TSBE/core-rust/crates/tsbe-studio/src/catalog.rs');
const AUDIO_BACKENDS_RS = path.join(ROOT, '_engine/TSBE/core-rust/crates/tsbe-studio/src/audio_backends.rs');
const CATALOG_MD = path.join(ROOT, '_agent_docs/FEATURE_CATALOG.md');

interface CatalogRow {
  id: number;
  part: number;
  name: string;
  status: 'I' | 'S' | 'D';
  module: string;
}

function parseCatalogRs(): CatalogRow[] {
  const src = fs.readFileSync(CATALOG_RS, 'utf8');
  const re = /\(\s*(\d+)\s*,\s*(\d+)\s*,\s*"([^"]+)"\s*,\s*'([ISD])'\s*,\s*"([^"]*)"\s*\)/g;
  const rows: CatalogRow[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(src)) !== null) {
    rows.push({
      id: Number(match[1]),
      part: Number(match[2]),
      name: match[3],
      status: match[4] as 'I' | 'S' | 'D',
      module: match[5],
    });
  }
  return rows;
}

function resolveModulePath(mod: string): string | null {
  if (!mod) return null;
  const candidates = [
    path.join(ROOT, '_engine/TSBE/core-rust/crates/tsbe-studio/src', mod),
    path.join(ROOT, '_engine/TSBE/core-rust/crates/tsbe-studio/src', `${mod}.rs`),
    path.join(ROOT, '_engine/TSBE/core-rust', mod),
    path.join(ROOT, '_engine/TSBE', mod),
    path.join(ROOT, mod),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile() && fs.statSync(candidate).size > 0) {
      return candidate;
    }
  }
  return null;
}

describe('Phase C5 — Feature Catalog Audit, Honesty & Palette Isolation', () => {
  it('verifies catalog.rs has 350 contiguous rows across 7 parts (50 per part)', () => {
    const rows = parseCatalogRs();
    assert.equal(rows.length, 350, 'Catalog must contain exactly 350 rows');

    for (let idx = 0; idx < rows.length; idx++) {
      assert.equal(rows[idx].id, idx + 1, `Row ${idx + 1} ID must be contiguous`);
      const expectedPart = Math.floor(idx / 50) + 1;
      assert.equal(rows[idx].part, expectedPart, `Row ${idx + 1} must belong to Part ${expectedPart}`);
    }
  });

  it('verifies _agent_docs/FEATURE_CATALOG.md matches catalog.rs and audio_backends.rs 1:1', () => {
    const rows = parseCatalogRs();
    const md = fs.readFileSync(CATALOG_MD, 'utf8');

    const iCount = rows.filter((r) => r.status === 'I').length;
    const sCount = rows.filter((r) => r.status === 'S').length;
    const dCount = rows.filter((r) => r.status === 'D').length;

    assert.ok(
      md.includes(`**Totals:** ${iCount} implemented, ${sCount} scaffolded, ${dCount} designed, 350 rows.`),
      'FEATURE_CATALOG.md totals header must match catalog.rs exactly',
    );

    for (let part = 1; part <= 7; part++) {
      const partRows = rows.filter((r) => r.part === part);
      const pi = partRows.filter((r) => r.status === 'I').length;
      const ps = partRows.filter((r) => r.status === 'S').length;
      const pd = partRows.filter((r) => r.status === 'D').length;
      const rowPattern = new RegExp(`\\| ${part} [^|]+ \\| ${pi} \\| ${ps} \\| ${pd} \\| 50 \\|`);
      assert.match(md, rowPattern, `Part ${part} summary row must match catalog.rs`);
    }

    const audSrc = fs.readFileSync(AUDIO_BACKENDS_RS, 'utf8');
    const backendMatches = audSrc.match(/Backend\s*\{\s*id:/g) ?? [];
    assert.equal(backendMatches.length, 100, 'audio_backends.rs must define 100 backends');
    assert.ok(md.includes('## Part 6 addendum - audio backends (100)'));
    assert.ok(md.includes('### Android (40 rows)'));
    assert.ok(md.includes('### Linux (30 rows)'));
    assert.ok(md.includes('### Windows (30 rows)'));
  });

  it('verifies every Implemented row in catalog.rs points to a real, non-empty file on disk', () => {
    const rows = parseCatalogRs();
    const implemented = rows.filter((r) => r.status === 'I');
    assert.ok(implemented.length >= 190, `Expected >= 190 implemented rows, found ${implemented.length}`);

    const missing: string[] = [];
    for (const row of implemented) {
      if (!resolveModulePath(row.module)) {
        missing.push(`#${row.id} (${row.name}) -> "${row.module}"`);
      }
    }
    assert.deepEqual(missing, [], `Implemented catalog rows point to missing files: ${missing.join(', ')}`);
  });

  it('verifies zero todo!(), unimplemented!(), or placeholder stubs in Phase B/C modules', () => {
    const filesToAudit = [
      '_engine/TSBE/core-rust/crates/tsbe-ai/src/lib.rs',
      '_engine/TSBE/core-rust/crates/tsbe-script/src/lib.rs',
      '_engine/TSBE/core-rust/crates/tsbe-net/src/lib.rs',
      '_engine/TSBE/render-cpp/src/lighting_gi.cpp',
      '_engine/TSBE/render-cpp/src/post_process.cpp',
      '_engine/TSBE/render-cpp/src/materials_advanced.cpp',
      '_engine/TSBE/render-cpp/src/environment_geom.cpp',
      '_engine/TSBE/tools/python/tsbe_asset_cli.py',
      '_engine/TSBE/tools/python/tsbe_blender_bridge.py',
      'src/studio/aiNavEngine.ts',
      'src/studio/scriptingEngine.ts',
      'src/studio/lockstepNetEngine.ts',
      'src/studio/uxPlatform.ts',
      'src/studio/HighEndComponents.tsx',
    ];

    const forbidden = /\b(todo!|unimplemented!)\s*\(|\/\/\s*TODO\b|#\s*TODO\b/;
    for (const rel of filesToAudit) {
      const full = path.join(ROOT, rel);
      assert.ok(fs.existsSync(full), `Expected Phase B/C file to exist: ${rel}`);
      const content = fs.readFileSync(full, 'utf8');
      assert.equal(forbidden.test(content), false, `Found stub/TODO marker in ${rel}`);
    }
  });

  it('enforces strict Gold Palette Isolation (no Stories of Empires gold in Studio chrome)', () => {
    const studioUiFiles = [
      'src/App.tsx',
      'src/studio/HighEndComponents.tsx',
      'src/studio/ShellPages.tsx',
      'src/studio/UiStates.tsx',
      'src/studio/pages/ViewportPage.tsx',
      'src/studio/pages/ModelingPage.tsx',
      'src/studio/pages/AnimationPage.tsx',
      'src/studio/pages/FilesPage.tsx',
      'src/studio/pages/TerminalPage.tsx',
      'src/studio/pages/CodeEditorPage.tsx',
    ];

    const forbiddenGold = /#d6b26e|#0a0907/i;
    for (const rel of studioUiFiles) {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.equal(forbiddenGold.test(content), false, `Studio chrome file ${rel} leaked Stories of Empires gold!`);
    }
  });
});
