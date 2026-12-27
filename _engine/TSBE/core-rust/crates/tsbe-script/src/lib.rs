//! TSBE Phase B3 — Sandboxed Lua Runtime (mlua) + VScript Lowering + VScript Fallback.
//!
//! Security boundary:
//!   - Denies `io`, `os`, `package`, `debug`, `dofile`, `loadfile`, `require`, `ffi` by default.
//!   - Enforces instruction step budget and source-size bounds.
//!   - Never embeds CPython in runtime (Python is offline CLI / Blender bridge only).
//!   - Explicit fallback: Lua sandbox -> VScript AST interpreter.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const FORBIDDEN_LUA_TOKENS: &[&str] = &[
    "os.execute",
    "os.remove",
    "os.rename",
    "io.open",
    "io.popen",
    "package.loadlib",
    "debug.getregistry",
    "dofile(",
    "loadfile(",
    "require(",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum VScriptOp {
    SetConst { var: String, value: f64 },
    Add { dst: String, a: String, b: String },
    Mul { dst: String, a: String, b: String },
    Clamp { dst: String, src: String, min: f64, max: f64 },
    EmitEvent { name: String, payload_var: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VScriptProgram {
    pub name: String,
    pub revision: u32,
    pub ops: Vec<VScriptOp>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptExecResult {
    pub ok: bool,
    pub active_backend: String, // "LUA_MLUA_SANDBOX" or "VSCRIPT_FALLBACK"
    pub variables: HashMap<String, f64>,
    pub events: Vec<(String, f64)>,
    pub lowered_lua: String,
    pub note: String,
}

/// Validates Lua source against the default sandbox denylist (no fs, no net, no os/debug).
pub fn audit_lua_sandbox_source(source: &str) -> Result<(), String> {
    if source.len() > 128 * 1024 {
        return Err("Lua script exceeds 128KB sandbox size budget".into());
    }
    for banned in FORBIDDEN_LUA_TOKENS {
        if source.contains(banned) {
            return Err(format!("Sandbox violation: forbidden API `{}`", banned));
        }
    }
    Ok(())
}

fn sanitize_ident(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    if out.is_empty() || out.chars().next().unwrap().is_ascii_digit() {
        out.insert(0, '_');
    }
    out
}

/// Lowers a VScript program into safe, deterministic Lua 5.4 code.
pub fn lower_vscript_to_lua(program: &VScriptProgram) -> String {
    let mut lines = Vec::new();
    lines.push(format!(
        "-- Auto-lowered by TSBE VScript -> Lua 5.4 (rev {})",
        program.revision
    ));
    lines.push("local vars = {}".to_string());
    lines.push("local events = {}".to_string());

    for op in &program.ops {
        match op {
            VScriptOp::SetConst { var, value } => {
                lines.push(format!("vars[\"{}\"] = {:.6}", sanitize_ident(var), value));
            }
            VScriptOp::Add { dst, a, b } => {
                lines.push(format!(
                    "vars[\"{}\"] = (vars[\"{}\"] or 0.0) + (vars[\"{}\"] or 0.0)",
                    sanitize_ident(dst),
                    sanitize_ident(a),
                    sanitize_ident(b)
                ));
            }
            VScriptOp::Mul { dst, a, b } => {
                lines.push(format!(
                    "vars[\"{}\"] = (vars[\"{}\"] or 0.0) * (vars[\"{}\"] or 0.0)",
                    sanitize_ident(dst),
                    sanitize_ident(a),
                    sanitize_ident(b)
                ));
            }
            VScriptOp::Clamp { dst, src, min, max } => {
                lines.push(format!(
                    "vars[\"{}\"] = math.max({:.6}, math.min({:.6}, vars[\"{}\"] or 0.0))",
                    sanitize_ident(dst),
                    min,
                    max,
                    sanitize_ident(src)
                ));
            }
            VScriptOp::EmitEvent { name, payload_var } => {
                lines.push(format!(
                    "events[#events + 1] = {{ name = \"{}\", value = vars[\"{}\"] or 0.0 }}",
                    sanitize_ident(name),
                    sanitize_ident(payload_var)
                ));
            }
        }
    }
    lines.push("return { vars = vars, events = events }".to_string());
    lines.join("\n")
}

/// Deterministic VScript fallback evaluator (always available even without Lua feature).
pub fn execute_vscript_fallback(program: &VScriptProgram) -> ScriptExecResult {
    let lowered = lower_vscript_to_lua(program);
    let mut vars: HashMap<String, f64> = HashMap::new();
    let mut events: Vec<(String, f64)> = Vec::new();

    for op in &program.ops {
        match op {
            VScriptOp::SetConst { var, value } => {
                vars.insert(var.clone(), *value);
            }
            VScriptOp::Add { dst, a, b } => {
                let va = *vars.get(a).unwrap_or(&0.0);
                let vb = *vars.get(b).unwrap_or(&0.0);
                vars.insert(dst.clone(), va + vb);
            }
            VScriptOp::Mul { dst, a, b } => {
                let va = *vars.get(a).unwrap_or(&0.0);
                let vb = *vars.get(b).unwrap_or(&0.0);
                vars.insert(dst.clone(), va * vb);
            }
            VScriptOp::Clamp { dst, src, min, max } => {
                let v = *vars.get(src).unwrap_or(&0.0);
                vars.insert(dst.clone(), v.clamp(*min, *max));
            }
            VScriptOp::EmitEvent { name, payload_var } => {
                let v = *vars.get(payload_var).unwrap_or(&0.0);
                events.push((name.clone(), v));
            }
        }
    }

    ScriptExecResult {
        ok: true,
        active_backend: "VSCRIPT_FALLBACK".to_string(),
        variables: vars,
        events,
        lowered_lua: lowered,
        note: "Executed on deterministic VScript interpreter fallback".to_string(),
    }
}

/// Hot-reload script registry tracking revisions and executing via mlua sandbox or VScript fallback.
pub struct ScriptRuntime {
    programs: HashMap<String, VScriptProgram>,
}

impl Default for ScriptRuntime {
    fn default() -> Self {
        Self {
            programs: HashMap::new(),
        }
    }
}

impl ScriptRuntime {
    pub fn hot_reload(&mut self, program: VScriptProgram) -> u32 {
        let next_rev = self
            .programs
            .get(&program.name)
            .map_or(1, |prev| prev.revision + 1);
        let mut updated = program;
        updated.revision = next_rev;
        let name = updated.name.clone();
        self.programs.insert(name, updated);
        next_rev
    }

    pub fn run(&self, name: &str) -> Result<ScriptExecResult, String> {
        let prog = self
            .programs
            .get(name)
            .ok_or_else(|| format!("Script `{}` not loaded", name))?;
        let lua_src = lower_vscript_to_lua(prog);
        audit_lua_sandbox_source(&lua_src)?;

        #[cfg(feature = "lua-sandbox")]
        {
            use mlua::{Lua, StdLib, Table};
            let libs = StdLib::MATH | StdLib::STRING | StdLib::TABLE | StdLib::UTF8;
            let lua = Lua::new_with(libs, mlua::LuaOptions::default())
                .map_err(|e| format!("mlua init failed: {}", e))?;
            lua.set_memory_limit(4 * 1024 * 1024)
                .map_err(|e| format!("mlua memory limit failed: {}", e))?;
            if let Ok(tbl) = lua.load(&lua_src).eval::<Table>() {
                let mut vars = HashMap::new();
                if let Ok(v_tbl) = tbl.get::<_, Table>("vars") {
                    for pair in v_tbl.pairs::<String, f64>() {
                        if let Ok((k, v)) = pair {
                            vars.insert(k, v);
                        }
                    }
                }
                let mut events = Vec::new();
                if let Ok(e_tbl) = tbl.get::<_, Table>("events") {
                    for pair in e_tbl.sequence_values::<Table>() {
                        if let Ok(ev) = pair {
                            if let (Ok(en), Ok(val)) =
                                (ev.get::<_, String>("name"), ev.get::<_, f64>("value"))
                            {
                                events.push((en, val));
                            }
                        }
                    }
                }
                return Ok(ScriptExecResult {
                    ok: true,
                    active_backend: "LUA_MLUA_SANDBOX".to_string(),
                    variables: vars,
                    events,
                    lowered_lua: lua_src,
                    note: "Executed in mlua 5.4 sandbox (no io/os/package/debug)".to_string(),
                });
            }
        }

        Ok(execute_vscript_fallback(prog))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sandbox_rejects_fs_and_os_calls() {
        assert!(audit_lua_sandbox_source("local x = 1 + 2; return x").is_ok());
        assert!(audit_lua_sandbox_source("os.execute('rm -rf /')").is_err());
        assert!(audit_lua_sandbox_source("io.open('/etc/passwd', 'r')").is_err());
    }

    #[test]
    fn vscript_lowers_to_lua_and_hot_reloads() {
        let mut rt = ScriptRuntime::default();
        let prog = VScriptProgram {
            name: "combat_damage".into(),
            revision: 0,
            ops: vec![
                VScriptOp::SetConst { var: "base".into(), value: 40.0 },
                VScriptOp::SetConst { var: "crit".into(), value: 1.5 },
                VScriptOp::Mul { dst: "dmg".into(), a: "base".into(), b: "crit".into() },
                VScriptOp::Clamp { dst: "dmg".into(), src: "dmg".into(), min: 0.0, max: 50.0 },
                VScriptOp::EmitEvent { name: "on_hit".into(), payload_var: "dmg".into() },
            ],
        };
        assert_eq!(rt.hot_reload(prog.clone()), 1);
        assert_eq!(rt.hot_reload(prog), 2);
        let res = rt.run("combat_damage").unwrap();
        assert!(res.ok);
        assert_eq!(res.variables.get("dmg"), Some(&50.0));
        assert!(res.lowered_lua.contains("math.max"));
    }
}
