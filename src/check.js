// Turns each server into a GitHub repo (from its npm or PyPI page, or the plugin source) and asks AgentScout about it.
// What is sent: package names to registry.npmjs.org and pypi.org, public repo names to AgentScout. Nothing from the
// config files' env, headers or arguments is sent anywhere.
import { ghRepoOf } from './find.js';

const UA = 'agentscout-action/1 (+https://github.com/MuhammadAwais98/agentscout-action)';

async function get(url, fetchImpl, { method = 'GET', body = null, timeout = 30000 } = {}) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetchImpl(url, { method, headers: { 'User-Agent': UA, Accept: 'application/json, text/event-stream', ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: ac.signal });
    const text = await r.text();
    return { ok: r.ok, status: r.status, text };
  } catch (e) { return { ok: false, status: 0, text: String(e?.message || e) }; } finally { clearTimeout(t); }
}

/** The GitHub repo an npm or PyPI package names as its source: { repo, via } or { repo: '', why }. */
export async function repoOfPackage(t, { fetchImpl = globalThis.fetch } = {}) {
  if (t.type === 'npm') {
    const id = t.id.startsWith('@') ? `@${encodeURIComponent(t.id.slice(1))}` : encodeURIComponent(t.id);
    const r = await get(`https://registry.npmjs.org/${id}/${t.version ? encodeURIComponent(t.version) : 'latest'}`, fetchImpl);
    if (!r.ok) return { repo: '', why: r.status === 404 ? 'not on npm' : 'npm did not answer' };
    let d; try { d = JSON.parse(r.text); } catch { return { repo: '', why: 'npm did not answer' }; }
    const repo = ghRepoOf(typeof d.repository === 'string' ? d.repository : d.repository?.url) || ghRepoOf(d.homepage) || ghRepoOf(typeof d.bugs === 'string' ? d.bugs : d.bugs?.url);
    return repo ? { repo: repo.replace(/\/(issues|tree|blob)$/, ''), via: `npm ${t.id}`, version: d.version || '' } : { repo: '', why: 'the npm package names no GitHub repo' };
  }
  if (t.type === 'pypi') {
    const r = await get(`https://pypi.org/pypi/${encodeURIComponent(t.id)}/${t.version ? `${encodeURIComponent(t.version)}/` : ''}json`, fetchImpl);
    if (!r.ok) return { repo: '', why: r.status === 404 ? 'not on PyPI' : 'PyPI did not answer' };
    let d; try { d = JSON.parse(r.text); } catch { return { repo: '', why: 'PyPI did not answer' }; }
    const i = d.info || {};
    const repo = [i.home_page, i.download_url, ...Object.values(i.project_urls || {})].map(ghRepoOf).find(Boolean);
    return repo ? { repo: repo.replace(/\/(issues|tree|blob)$/, ''), via: `PyPI ${t.id}`, version: i.version || '' } : { repo: '', why: 'the PyPI package names no GitHub repo' };
  }
  if (t.type === 'oci') {
    const m = String(t.id).match(/^ghcr\.io\/([\w.-]+)\/([\w.-]+)/i);
    return m ? { repo: `${m[1]}/${m[2]}`, via: `image ${t.id} (repo guessed from ghcr.io)`, guessed: true } : { repo: '', why: 'a container image AgentScout cannot match to a repo' };
  }
  if (t.type === 'github') return { repo: t.id, via: 'plugin source' };
  if (t.type === 'remote') return { repo: '', why: 'a remote server: no code to check' };
  if (t.type === 'local') return { repo: '', why: 'a local command' };
  return { repo: '', why: 'not recognised' };
}

/** AgentScout's check_safety answer for a public GitHub repo (its MCP endpoint), or { error }. */
export async function askAgentScout(repo, { url = 'https://scout.solutionwing.pk/mcp', fetchImpl = globalThis.fetch } = {}) {
  const r = await get(url, fetchImpl, { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_safety', arguments: { repo } } }, timeout: 60000 });
  if (!r.ok) return { error: `AgentScout answered ${r.status || 'nothing'}` };
  const json = r.text.trim().startsWith('{') ? r.text : (r.text.split('\n').find((l) => l.startsWith('data: ')) || '').slice(6);
  try {
    const msg = JSON.parse(json);
    const t = msg.result?.content?.[0]?.text;
    if (msg.result?.isError) return { error: String(t || 'error').slice(0, 200) };
    return JSON.parse(t);
  } catch { return { error: 'AgentScout gave an answer this action cannot read' }; }
}

const LEVEL = { 'No issues found': 'clean', 'Review suggested': 'review', 'Needs attention': 'attention' };

/** One row of the report from a server and AgentScout's answer. */
export function verdictOf(a) {
  if (!a || a.error) return { level: 'unknown', error: a?.error || 'not checked' };
  const vulns = (a.knownVulnerabilities || []).filter((x) => x.severity === 'high' || x.severity === 'medium');
  return {
    level: a.fakeRepo ? 'fake' : LEVEL[a.result] || 'unknown',
    label: a.fakeRepo ? 'Likely fake look-alike repo' : a.result || 'not checked',
    findings: a.findings || 0,
    page: a.page || '',
    fake: a.fakeRepo ? { campaign: a.fakeRepo.campaign, advice: a.fakeRepo.advice } : null,
    installMedium: (a.installChecks || []).filter((x) => x.severity === 'medium').map((x) => x.check),
    vulns: vulns.length,
    vulnsHigh: vulns.filter((x) => x.severity === 'high').length,
    hooks: a.runsAutomatically?.total || 0,
    checkedAt: String(a.checkedAt || '').slice(0, 10),
  };
}

/** Each server with its repo and AgentScout's verdict, `n` at a time; one question per repo. */
export async function checkAll(servers, { url, fetchImpl = globalThis.fetch, n = 4, max = 40 } = {}) {
  const repos = new Map();
  const rows = servers.map((s) => ({ ...s }));
  for (const r of rows) r.src = await repoOfPackage(r.target, { fetchImpl });
  const want = [...new Set(rows.map((r) => r.src.repo).filter(Boolean))].slice(0, max);
  const q = [...want];
  await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => { for (let repo; (repo = q.shift());) repos.set(repo, verdictOf(await askAgentScout(repo, { url, fetchImpl }))); }));
  for (const r of rows) r.verdict = r.src.repo ? repos.get(r.src.repo) || { level: 'unknown', error: `not asked: more than ${max} repos` } : null;
  return rows;
}

const ORDER = { never: 0, fake: 1, attention: 2, review: 3 };
const HIT = { fake: 1, attention: 2, review: 3 };
/** Whether the job should fail: `failOn` 'fake' (default), 'attention', 'review' or 'never'. */
export function shouldFail(rows, failOn = 'fake') {
  const lim = ORDER[failOn] ?? 1;
  return rows.some((r) => r.verdict && HIT[r.verdict.level] && HIT[r.verdict.level] <= lim);
}
