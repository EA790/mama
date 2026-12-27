import test from 'node:test';
import assert from 'node:assert/strict';
import {
  auditLuaSandbox,
  lowerVScriptToLua,
  TsbeScriptHotReloadHost,
  VScriptProgram,
} from '../scriptingEngine.ts';

test('Phase B3: Lua sandbox blocks fs, os, package, and debug escape vectors', () => {
  assert.equal(auditLuaSandbox('local x = math.sin(1.2); return x').safe, true);
  assert.equal(auditLuaSandbox('os.execute("whoami")').safe, false);
  assert.equal(auditLuaSandbox('io.open("/etc/passwd", "r")').safe, false);
  assert.equal(auditLuaSandbox('package.loadlib("evil.so", "init")').safe, false);
  assert.equal(auditLuaSandbox('debug.getregistry()').safe, false);
});

test('Phase B3: VScript lowers cleanly to Lua 5.4, hot-reloads revisions, and executes VScript fallback', () => {
  const host = new TsbeScriptHotReloadHost();
  const v1: VScriptProgram = {
    name: 'siege_damage',
    revision: 0,
    ops: [
      { op: 'set_const', var: 'base', value: 45 },
      { op: 'set_const', var: 'mult', value: 1.5 },
      { op: 'mul', dst: 'raw', a: 'base', b: 'mult' },
      { op: 'clamp', dst: 'final', src: 'raw', min: 0, max: 60 },
      { op: 'emit_event', name: 'wall_breach', payloadVar: 'final' },
    ],
  };

  assert.equal(host.hotReload(v1), 1);
  const lowered = lowerVScriptToLua({ ...v1, revision: 1 });
  assert.ok(lowered.includes('TSBE VScript -> Lua 5.4 (rev 1)'));
  assert.ok(lowered.includes('math.max'));

  const res1 = host.run('siege_damage', false);
  assert.equal(res1.ok, true);
  assert.equal(res1.activeBackend, 'VSCRIPT_FALLBACK');
  assert.equal(res1.variables.final, 60);
  assert.equal(res1.events[0].name, 'wall_breach');

  // Hot-reload revision 2 with higher cap
  const v2: VScriptProgram = {
    ...v1,
    ops: [
      ...v1.ops.slice(0, 3),
      { op: 'clamp', dst: 'final', src: 'raw', min: 0, max: 100 },
      { op: 'emit_event', name: 'wall_breach', payloadVar: 'final' },
    ],
  };
  assert.equal(host.hotReload(v2), 2);
  const res2 = host.run('siege_damage', true);
  assert.equal(res2.activeBackend, 'LUA_SANDBOX');
  assert.equal(res2.variables.final, 67.5);
});
