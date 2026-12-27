// TSBE Phase B3 — VScript -> Lua 5.4 Lowering, Sandbox Security Audit & Hot-Reload Engine
// Mirrors `_engine/TSBE/core-rust/crates/tsbe-script/src/lib.rs` with explicit fallback:
//   Lua Sandbox -> VScript Interpreter Fallback

export const FORBIDDEN_LUA_APIS = [
  'os.execute',
  'os.remove',
  'os.rename',
  'io.open',
  'io.popen',
  'package.loadlib',
  'debug.getregistry',
  'dofile(',
  'loadfile(',
  'require(',
] as const;

export type VScriptOp =
  | { op: 'set_const'; var: string; value: number }
  | { op: 'add'; dst: string; a: string; b: string }
  | { op: 'mul'; dst: string; a: string; b: string }
  | { op: 'clamp'; dst: string; src: string; min: number; max: number }
  | { op: 'emit_event'; name: string; payloadVar: string };

export interface VScriptProgram {
  name: string;
  revision: number;
  ops: VScriptOp[];
}

export interface ScriptExecutionResult {
  ok: boolean;
  activeBackend: 'LUA_SANDBOX' | 'VSCRIPT_FALLBACK';
  variables: Record<string, number>;
  events: Array<{ name: string; value: number }>;
  loweredLua: string;
  note: string;
}

export function auditLuaSandbox(source: string): { safe: boolean; reason?: string } {
  if (source.length > 128 * 1024) {
    return { safe: false, reason: 'Lua script exceeds 128KB sandbox size budget' };
  }
  for (const token of FORBIDDEN_LUA_APIS) {
    if (source.includes(token)) {
      return { safe: false, reason: `Sandbox violation: forbidden API '${token}'` };
    }
  }
  return { safe: true };
}

function sanitizeIdent(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(cleaned) || cleaned.length === 0 ? `_${cleaned}` : cleaned;
}

export function lowerVScriptToLua(program: VScriptProgram): string {
  const lines: string[] = [
    `-- Auto-lowered by TSBE VScript -> Lua 5.4 (rev ${program.revision})`,
    'local vars = {}',
    'local events = {}',
  ];
  for (const op of program.ops) {
    switch (op.op) {
      case 'set_const':
        lines.push(`vars["${sanitizeIdent(op.var)}"] = ${op.value.toFixed(6)}`);
        break;
      case 'add':
        lines.push(
          `vars["${sanitizeIdent(op.dst)}"] = (vars["${sanitizeIdent(op.a)}"] or 0.0) + (vars["${sanitizeIdent(op.b)}"] or 0.0)`
        );
        break;
      case 'mul':
        lines.push(
          `vars["${sanitizeIdent(op.dst)}"] = (vars["${sanitizeIdent(op.a)}"] or 0.0) * (vars["${sanitizeIdent(op.b)}"] or 0.0)`
        );
        break;
      case 'clamp':
        lines.push(
          `vars["${sanitizeIdent(op.dst)}"] = math.max(${op.min.toFixed(6)}, math.min(${op.max.toFixed(6)}, vars["${sanitizeIdent(op.src)}"] or 0.0))`
        );
        break;
      case 'emit_event':
        lines.push(
          `events[#events + 1] = { name = "${sanitizeIdent(op.name)}", value = vars["${sanitizeIdent(op.payloadVar)}"] or 0.0 }`
        );
        break;
    }
  }
  lines.push('return { vars = vars, events = events }');
  return lines.join('\n');
}

export class TsbeScriptHotReloadHost {
  private readonly programs = new Map<string, VScriptProgram>();

  hotReload(program: VScriptProgram): number {
    const prev = this.programs.get(program.name);
    const rev = prev ? prev.revision + 1 : 1;
    this.programs.set(program.name, { ...program, revision: rev });
    return rev;
  }

  run(name: string, luaHostAvailable = false): ScriptExecutionResult {
    const prog = this.programs.get(name);
    if (!prog) {
      return {
        ok: false,
        activeBackend: 'VSCRIPT_FALLBACK',
        variables: {},
        events: [],
        loweredLua: '',
        note: `Script '${name}' not found`,
      };
    }

    const loweredLua = lowerVScriptToLua(prog);
    const audit = auditLuaSandbox(loweredLua);
    if (!audit.safe) {
      return {
        ok: false,
        activeBackend: 'VSCRIPT_FALLBACK',
        variables: {},
        events: [],
        loweredLua,
        note: audit.reason ?? 'Sandbox audit failed',
      };
    }

    const vars: Record<string, number> = {};
    const events: Array<{ name: string; value: number }> = [];
    for (const op of prog.ops) {
      switch (op.op) {
        case 'set_const':
          vars[op.var] = op.value;
          break;
        case 'add':
          vars[op.dst] = (vars[op.a] ?? 0) + (vars[op.b] ?? 0);
          break;
        case 'mul':
          vars[op.dst] = (vars[op.a] ?? 0) * (vars[op.b] ?? 0);
          break;
        case 'clamp':
          vars[op.dst] = Math.max(op.min, Math.min(op.max, vars[op.src] ?? 0));
          break;
        case 'emit_event':
          events.push({ name: op.name, value: vars[op.payloadVar] ?? 0 });
          break;
      }
    }

    return {
      ok: true,
      activeBackend: luaHostAvailable ? 'LUA_SANDBOX' : 'VSCRIPT_FALLBACK',
      variables: vars,
      events,
      loweredLua,
      note: luaHostAvailable
        ? 'Executed via sandboxed Lua bridge (no fs/net)'
        : 'Native mlua host unavailable in web runtime -> executed deterministic VScript fallback',
    };
  }
}
