// AgentScout MCP check, a GitHub Action: finds the MCP servers and Claude Code plugins a repo uses, asks AgentScout
// about each one's source repo, writes a job summary, and can comment on the pull request and fail the job.
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { findServers } from './src/find.js';
import { checkAll, shouldFail } from './src/check.js';
import { MARKER, reportMd } from './src/report.js';

const input = (name, d = '') => (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim() || d;
const setOutput = (k, v) => { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${k}<<__AGENTSCOUT__\n${v}\n__AGENTSCOUT__\n`); };
const warn = (m) => console.log(`::warning::${m}`);

async function comment(body, token) {
  const ev = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')) : {};
  const n = ev.pull_request?.number;
  if (!n) { console.log('Not a pull request: no comment.'); return; }
  const api = process.env.GITHUB_API_URL || 'https://api.github.com';
  const repo = process.env.GITHUB_REPOSITORY;
  const h = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'agentscout-action/1', 'Content-Type': 'application/json' };
  const list = await fetch(`${api}/repos/${repo}/issues/${n}/comments?per_page=100`, { headers: h });
  if (!list.ok) { warn(`Could not read the pull request comments (${list.status}). A pull request from a fork gets a read-only token: the job summary has the report.`); return; }
  const mine = (await list.json()).find((c) => String(c.body || '').startsWith(MARKER));
  const r = await fetch(mine ? `${api}/repos/${repo}/issues/comments/${mine.id}` : `${api}/repos/${repo}/issues/${n}/comments`, { method: mine ? 'PATCH' : 'POST', headers: h, body: JSON.stringify({ body }) });
  if (!r.ok) warn(`Could not ${mine ? 'update' : 'write'} the pull request comment (${r.status}). Give the job "pull-requests: write", or read the job summary.`);
  else console.log(`${mine ? 'Updated' : 'Wrote'} the pull request comment.`);
}

async function main() {
  const root = resolve(process.env.GITHUB_WORKSPACE || '.', input('path', '.'));
  const failOn = input('fail-on', 'fake').toLowerCase();
  if (!['fake', 'attention', 'review', 'never'].includes(failOn)) throw new Error(`fail-on must be fake, attention, review or never, not "${failOn}"`);
  const servers = findServers(root);
  console.log(`Found ${servers.length} MCP servers and plugins in ${new Set(servers.map((s) => s.file)).size} config files.`);
  const rows = await checkAll(servers, { url: input('agentscout-url', 'https://scout.solutionwing.pk/mcp') });
  const failed = shouldFail(rows, failOn);
  const md = reportMd(rows, { failed, failOn });
  for (const r of rows) console.log(`${r.file} ${r.name}: ${r.src?.repo || r.src?.why || ''} ${r.verdict ? `→ ${r.verdict.error || r.verdict.label}` : ''}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
  setOutput('found', String(rows.length));
  setOutput('flagged', String(rows.filter((r) => ['fake', 'attention', 'review'].includes(r.verdict?.level)).length));
  setOutput('report', md);
  if (input('comment', 'false') === 'true') {
    const token = input('github-token');
    if (!token) warn('comment is true but no github-token was given.');
    else await comment(md, token).catch((e) => warn(`Pull request comment failed: ${e.message}`));
  }
  for (const r of rows) if (r.verdict?.level === 'fake') console.log(`::error file=${r.file}::${r.name} comes from ${r.src.repo}, which looks like a fake look-alike repo. Do not install it.`);
  if (failed) { console.log(`::error::AgentScout check failed (fail-on: ${failOn}). See the job summary.`); process.exitCode = 1; }
}

main().catch((e) => { console.log(`::error::${e.message}`); process.exitCode = 1; });
