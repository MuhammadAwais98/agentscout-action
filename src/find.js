// Finds the MCP servers and Claude Code plugins a repo uses, from its config files, and says where each one comes
// from: an npm or PyPI package, a container image, a remote URL, a GitHub repo, or a local command. Reads files only.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'vendor', '.venv', 'venv', '__pycache__', '.next', 'coverage', 'target']);
const CONFIG = [
  /(^|\/)\.?mcp\.json$/i, // .mcp.json (Claude Code), mcp.json (VS Code .vscode/mcp.json, Cursor .cursor/mcp.json)
  /(^|\/)claude_desktop_config\.json$/i,
  /(^|\/)\.gemini\/settings\.json$/i,
  /(^|\/)\.claude-plugin\/(plugin|marketplace)\.json$/i,
  /(^|\/)\.codex\/config\.toml$/i,
];
export const isConfig = (p) => CONFIG.some((re) => re.test(p));

/** Config files under root (relative paths with /), at most `max`, never inside node_modules, .git and the like. */
export function findConfigs(root, { max = 200, depth = 6 } = {}) {
  const out = [];
  const walk = (dir, d) => {
    if (d > depth || out.length >= max) return;
    let names = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names.sort()) {
      if (out.length >= max) return;
      const full = join(dir, n);
      let st; try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) { if (!SKIP.has(n)) walk(full, d + 1); continue; }
      const rel = relative(root, full).split(sep).join('/');
      if (st.size < 512 * 1024 && isConfig(rel)) out.push(rel);
    }
  };
  walk(root, 0);
  return out;
}

/** JSON with comments and trailing commas (VS Code's mcp.json allows both). */
export function parseJsonc(text) {
  let out = ''; let i = 0; let str = false;
  const s = String(text).replace(/^﻿/, '');
  while (i < s.length) {
    const ch = s[i];
    if (str) { out += ch; if (ch === '\\') { out += s[i + 1] ?? ''; i += 2; continue; } if (ch === '"') str = false; i += 1; continue; }
    if (ch === '"') { str = true; out += ch; i += 1; continue; }
    if (ch === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i += 1; continue; }
    if (ch === '/' && s[i + 1] === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i += 1; i += 2; continue; }
    out += ch; i += 1;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** The [mcp_servers.<name>] tables of a Codex config.toml: { name: { command, args, url } } (only these keys). */
export function parseCodexToml(text) {
  const out = {};
  let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    const h = line.match(/^\[mcp_servers\.("?)([^"\]]+)\1\]$/);
    if (h) { cur = out[h[2]] = {}; continue; }
    if (/^\[/.test(line)) { cur = null; continue; }
    if (!cur) continue;
    const kv = line.match(/^(command|url|args)\s*=\s*(.+)$/);
    if (!kv) continue;
    try { cur[kv[1]] = JSON.parse(kv[2].replace(/'/g, '"')); } catch { /* not a plain string or array */ }
  }
  return out;
}

/** The servers and plugins one config file names: [{ file, name, command?, args?, url? } | { file, name, plugin: source }]. */
export function entriesOf(file, text) {
  const out = [];
  if (/\.toml$/i.test(file)) {
    for (const [name, s] of Object.entries(parseCodexToml(text))) out.push({ file, name, command: s.command, args: Array.isArray(s.args) ? s.args : [], url: s.url });
    return out;
  }
  let d;
  try { d = parseJsonc(text); } catch { return [{ file, name: '(file)', error: 'not valid JSON' }]; }
  if (!d || typeof d !== 'object') return out;
  const servers = [d.mcpServers, d.servers, d.mcp?.servers].find((x) => x && typeof x === 'object' && !Array.isArray(x)) || {};
  for (const [name, s] of Object.entries(servers)) {
    if (!s || typeof s !== 'object') continue;
    out.push({ file, name, command: typeof s.command === 'string' ? s.command : '', args: Array.isArray(s.args) ? s.args.map(String) : [], url: typeof s.url === 'string' ? s.url : typeof s.serverUrl === 'string' ? s.serverUrl : '' });
  }
  if (/marketplace\.json$/i.test(file) && Array.isArray(d.plugins)) {
    for (const p of d.plugins) if (p && typeof p === 'object') out.push({ file, name: String(p.name || '(no name)'), plugin: p.source });
  }
  return out;
}

const base = (c) => String(c || '').split(/[\\/]/).pop().toLowerCase().replace(/\.(cmd|exe|bat|ps1)$/, '');
const VALUE_FLAGS = new Set(['-p', '--package', '--from', '-e', '--env', '-v', '--volume', '--name', '--network', '--mount', '-w', '--workdir', '--entrypoint', '--user', '-u', '--platform', '--env-file', '--with', '--python', '--index-url', '-c', '--cache']);

/** The first argument that is not a flag (and not a flag's value). */
function firstPositional(args, extraValueFlags = []) {
  const vf = new Set([...VALUE_FLAGS, ...extraValueFlags]);
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '--') return args[i + 1] ? String(args[i + 1]) : '';
    if (a.startsWith('-')) { if (vf.has(a)) i += 1; continue; }
    return a;
  }
  return '';
}
const flagValue = (args, names) => { for (let i = 0; i < args.length; i++) { const a = String(args[i]); for (const n of names) { if (a === n) return String(args[i + 1] || ''); if (a.startsWith(`${n}=`)) return a.slice(n.length + 1); } } return ''; };

/** '@scope/name@1.2' → { id: '@scope/name', version: '1.2' }. */
export function npmSpec(s) {
  const m = String(s).match(/^(@[^/@\s]+\/[^@\s]+|[^@\s/][^@\s]*)(?:@([^\s]+))?$/);
  if (!m || /^[.~/]|:\/\//.test(s) || /\.(js|mjs|cjs|ts)$/.test(m[1])) return null;
  return { id: m[1], version: m[2] && m[2] !== 'latest' ? m[2] : '' };
}
/** 'name[extra]==1.2' or 'name@1.2' → { id, version }. */
export function pypiSpec(s) {
  const m = String(s).match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?(?:(?:==|@)([^\s,;]+))?$/);
  return m ? { id: m[1], version: m[2] && m[2] !== 'latest' ? m[2] : '' } : null;
}

/** Where a server comes from: { type: 'npm' | 'pypi' | 'oci' | 'remote' | 'github' | 'local' | 'unknown', id?, version? }. */
export function targetOf(e) {
  if (e.plugin !== undefined) {
    const p = e.plugin;
    if (typeof p === 'string') return /^\.{0,2}\//.test(p) ? { type: 'local', id: p } : { type: 'unknown', id: p };
    if (p?.source === 'github' && p.repo) return { type: 'github', id: String(p.repo) };
    if (p?.url) { const r = ghRepoOf(p.url); return r ? { type: 'github', id: r } : { type: 'unknown', id: String(p.url) }; }
    return { type: 'unknown', id: '' };
  }
  if (e.url && !e.command) return { type: 'remote', id: e.url };
  const c = base(e.command); const a = e.args || [];
  const npm = (s) => { const x = npmSpec(s); return x ? { type: 'npm', ...x } : { type: 'unknown', id: s }; };
  const pypi = (s) => { const x = pypiSpec(s); return x ? { type: 'pypi', ...x } : { type: 'unknown', id: s }; };
  if (['npx', 'bunx', 'pnpx'].includes(c)) return npm(flagValue(a, ['-p', '--package']) || firstPositional(a));
  if (['pnpm', 'yarn', 'bun'].includes(c) && ['dlx', 'x'].includes(a[0])) return npm(flagValue(a, ['-p', '--package']) || firstPositional(a.slice(1)));
  if (c === 'npm' && ['exec', 'x'].includes(a[0])) return npm(flagValue(a, ['-p', '--package']) || firstPositional(a.slice(1)));
  if (c === 'uvx') return pypi(flagValue(a, ['--from']) || firstPositional(a));
  if (c === 'uv' && a[0] === 'tool' && a[1] === 'run') return pypi(flagValue(a, ['--from']) || firstPositional(a.slice(2)));
  if (c === 'pipx' && a[0] === 'run') return pypi(flagValue(a, ['--spec']) || firstPositional(a.slice(1), ['--spec']));
  if (['docker', 'podman'].includes(c) && a[0] === 'run') { const img = firstPositional(a.slice(1)); return img ? { type: 'oci', id: img } : { type: 'unknown', id: '' }; }
  if (!c) return { type: 'unknown', id: '' };
  return { type: 'local', id: [e.command, ...a].join(' ').slice(0, 120) };
}

/** owner/name from a GitHub URL in the forms package pages use, or ''. */
export function ghRepoOf(u) {
  const s = String(u || '').trim();
  const m = s.match(/^(?:git\+)?(?:https?:\/\/|git:\/\/|ssh:\/\/git@|git@)(?:www\.)?github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?].*)?$/i) || s.match(/^github:([\w.-]+)\/([\w.-]+?)(?:\.git)?$/i);
  return m ? `${m[1]}/${m[2]}` : '';
}

/** Every server and plugin under root, with where it comes from. */
export function findServers(root) {
  const out = [];
  for (const f of findConfigs(root)) {
    let text = ''; try { text = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    for (const e of entriesOf(f, text)) out.push({ ...e, target: e.error ? { type: 'unknown', id: '' } : targetOf(e) });
  }
  return out;
}
