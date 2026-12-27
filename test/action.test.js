import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { entriesOf, findConfigs, findServers, ghRepoOf, npmSpec, parseJsonc, pypiSpec, targetOf } from '../src/find.js';
import { askAgentScout, checkAll, repoOfPackage, shouldFail, verdictOf } from '../src/check.js';
import { MARKER, reportMd } from '../src/report.js';

const FIX = fileURLToPath(new URL('./fixture', import.meta.url));

test('finds the config files, not in vendor folders', () => {
  assert.deepEqual(findConfigs(FIX), ['.claude-plugin/marketplace.json', '.codex/config.toml', '.mcp.json', '.vscode/mcp.json']);
});

test('reads every kind of server and says where it comes from', () => {
  const s = findServers(FIX);
  const by = Object.fromEntries(s.map((x) => [x.name, x.target]));
  assert.deepEqual(by.playwright, { type: 'npm', id: '@playwright/mcp', version: '' });
  assert.deepEqual(by.fetch, { type: 'pypi', id: 'mcp-server-fetch', version: '' });
  assert.deepEqual(by.github, { type: 'oci', id: 'ghcr.io/github/github-mcp-server' });
  assert.equal(by.local.type, 'local');
  assert.equal(by.docs.type, 'remote');
  assert.deepEqual(by.lookalike, { type: 'npm', id: 'lookalike-mcp', version: '' });
  assert.deepEqual(by.superpowers, { type: 'github', id: 'obra/superpowers' });
  assert.equal(by.here.type, 'local');
  assert.deepEqual(by.context7, { type: 'npm', id: '@upstash/context7-mcp', version: '' });
  assert.ok(!('never' in by));
});

test('specs, flags and URLs', () => {
  assert.deepEqual(npmSpec('@scope/name@1.2.3'), { id: '@scope/name', version: '1.2.3' });
  assert.deepEqual(npmSpec('name'), { id: 'name', version: '' });
  assert.equal(npmSpec('./local.js'), null);
  assert.deepEqual(pypiSpec('mcp-server[cli]==0.4'), { id: 'mcp-server', version: '0.4' });
  assert.deepEqual(targetOf({ command: 'npx', args: ['-y', '--package=@a/b@2', 'b-bin'] }), { type: 'npm', id: '@a/b', version: '2' });
  assert.deepEqual(targetOf({ command: 'uvx', args: ['--from', 'git-mcp==1.0', 'git-mcp-cli'] }), { type: 'pypi', id: 'git-mcp', version: '1.0' });
  assert.deepEqual(targetOf({ command: 'C:\\Program Files\\nodejs\\npx.cmd', args: ['tool'] }), { type: 'npm', id: 'tool', version: '' });
  assert.deepEqual(targetOf({ command: 'pnpm', args: ['dlx', 'x-mcp'] }), { type: 'npm', id: 'x-mcp', version: '' });
  assert.equal(ghRepoOf('git+https://github.com/acme/x.git'), 'acme/x');
  assert.deepEqual(parseJsonc('{"a": "http://x//y", /* c */ "b": [1,],}'), { a: 'http://x//y', b: [1] });
  assert.equal(entriesOf('x/.mcp.json', '{oops')[0].error, 'not valid JSON');
});

const answers = {
  'microsoft/playwright-mcp': { repo: 'microsoft/playwright-mcp', page: 'https://scout.solutionwing.pk/t/microsoft/playwright-mcp/', result: 'Review suggested', findings: 2, checkedAt: '2026-12-27T00:00:00Z', installChecks: [], knownVulnerabilities: [{ severity: 'high' }, { severity: 'low' }] },
  'stranger/lookalike-mcp': { repo: 'stranger/lookalike-mcp', page: 'https://scout.solutionwing.pk/t/stranger/lookalike-mcp/', result: 'No issues found', findings: 0, fakeRepo: { verdict: 'Looks like a fake look-alike repo', campaign: '7 repos created on 2026-12-22 with 428–436 stars', advice: 'Do not install' } },
};
const fetchImpl = async (u, o = {}) => {
  if (u.startsWith('https://registry.npmjs.org/')) {
    const id = decodeURIComponent(u.split('/').slice(3, -1).join('/'));
    const repo = { '@playwright/mcp': 'git+https://github.com/microsoft/playwright-mcp.git', 'lookalike-mcp': 'github:stranger/lookalike-mcp' }[id];
    return repo ? new Response(JSON.stringify({ version: '1.0.0', repository: { url: repo } })) : new Response('{}', { status: 404 });
  }
  if (u.startsWith('https://pypi.org/')) return new Response(JSON.stringify({ info: { version: '1', project_urls: { Source: 'https://github.com/modelcontextprotocol/servers/tree/main' } } }));
  if (u === 'https://scout.test/mcp') {
    const repo = JSON.parse(o.body).params.arguments.repo;
    const a = answers[repo] || { repo, result: 'No issues found', findings: 0 };
    return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(a) }] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }
  return new Response('no', { status: 500 });
};

test('asks npm, PyPI and AgentScout, one question per repo, and reads the verdicts', async () => {
  const rows = await checkAll(findServers(FIX), { url: 'https://scout.test/mcp', fetchImpl });
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.equal(by.playwright.src.repo, 'microsoft/playwright-mcp');
  assert.equal(by.playwright.verdict.level, 'review');
  assert.equal(by.playwright.verdict.vulns, 1);
  assert.equal(by.fetch.src.repo, 'modelcontextprotocol/servers');
  assert.equal(by.github.src.guessed, true);
  assert.equal(by.lookalike.verdict.level, 'fake');
  assert.equal(by.docs.verdict, null);
  assert.equal(by.context7.src.why, 'not on npm');
  assert.equal(shouldFail(rows), true, 'a fake fails the job by default');
  assert.equal(shouldFail(rows, 'never'), false);
  assert.equal(shouldFail(rows.filter((r) => r.name !== 'lookalike'), 'fake'), false);
  assert.equal(shouldFail(rows.filter((r) => r.name !== 'lookalike'), 'review'), true);
  const md = reportMd(rows, { failed: true });
  assert.ok(md.startsWith(MARKER));
  assert.match(md, /do not install: 7 repos created/);
  assert.match(md, /1 known advisory \(1 high\)/);
  assert.match(md, /remote `https:\/\/mcp\.example\.com\/mcp`/, 'the query string (a key) is never shown');
  assert.doesNotMatch(md, /secret/);
  assert.doesNotMatch(md, /\bis safe\b|\bsafe to\b/i);
});

test('AgentScout errors and unknown answers are reported, not guessed', async () => {
  assert.deepEqual(await askAgentScout('a/b', { url: 'https://down.test/mcp', fetchImpl: async () => new Response('x', { status: 503 }) }), { error: 'AgentScout answered 503' });
  assert.equal(verdictOf({ error: 'x' }).level, 'unknown');
  assert.equal((await repoOfPackage({ type: 'remote', id: 'https://x' })).why, 'a remote server: no code to check');
  assert.match(reportMd([]), /No MCP server or plugin config found/);
});
