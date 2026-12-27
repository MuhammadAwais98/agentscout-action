// The Markdown report: the job summary and, when asked for, one pull request comment (updated, never repeated).
export const MARKER = '<!-- agentscout-action -->';

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const ICON = { fake: '⛔', attention: '🔴', review: '🟠', clean: '⚪', unknown: '❔' };

function source(r) {
  const t = r.target;
  if (t.type === 'npm') return `npm \`${t.id}${t.version ? `@${t.version}` : ''}\``;
  if (t.type === 'pypi') return `PyPI \`${t.id}${t.version ? `==${t.version}` : ''}\``;
  if (t.type === 'oci') return `image \`${t.id}\``;
  if (t.type === 'remote') return `remote \`${String(t.id).replace(/[?#].*$/, '')}\``;
  if (t.type === 'github') return `plugin \`${t.id}\``;
  if (t.type === 'local') return 'local command';
  return 'not recognised';
}

function result(r) {
  const v = r.verdict;
  if (!v) return `– ${cell(r.src?.why || '')}`;
  if (v.error) return `${ICON.unknown} ${cell(v.error)}`;
  const link = v.page ? `[${cell(v.label)}](${v.page})` : cell(v.label);
  return `${ICON[v.level] || ''} ${link}${v.level !== 'fake' && v.findings ? ` (${v.findings} finding${v.findings === 1 ? '' : 's'})` : ''}`;
}

function notes(r) {
  const v = r.verdict; const out = [];
  if (!v || v.error) return '';
  if (v.fake) out.push(`do not install: ${v.fake.campaign}`);
  if (v.installMedium?.length) out.push(v.installMedium.join(', '));
  if (v.vulns) out.push(`${v.vulns} known advisor${v.vulns === 1 ? 'y' : 'ies'}${v.vulnsHigh ? ` (${v.vulnsHigh} high)` : ''}`);
  if (v.hooks) out.push(v.hooks === 1 ? '1 hook that runs by itself' : `${v.hooks} hooks that run by themselves`);
  if (r.src?.guessed) out.push('repo guessed from the image name');
  return cell(out.join('; '));
}

/** The report for rows from checkAll. */
export function reportMd(rows, { failed = false, failOn = 'fake' } = {}) {
  const head = `${MARKER}\n### AgentScout check of the MCP servers and plugins in this repo\n\n`;
  if (!rows.length) return `${head}No MCP server or plugin config found (.mcp.json, .vscode/mcp.json, .cursor/mcp.json, claude_desktop_config.json, .gemini/settings.json, .codex/config.toml, .claude-plugin/).\n`;
  const counts = {};
  for (const r of rows) if (r.verdict && !r.verdict.error) counts[r.verdict.level] = (counts[r.verdict.level] || 0) + 1;
  const sum = [['fake', 'likely fake'], ['attention', 'need attention'], ['review', 'review suggested'], ['clean', 'no issues found']].filter(([k]) => counts[k]).map(([k, t]) => `${counts[k]} ${t}`).join(', ');
  const lines = rows.map((r) => `| \`${cell(r.name)}\` | \`${cell(r.file)}\` | ${source(r)} | ${r.src?.repo ? `[${cell(r.src.repo)}](https://github.com/${r.src.repo})` : '–'} | ${result(r)} | ${notes(r)} |`);
  return `${head}${rows.length} server${rows.length === 1 ? '' : 's'} and plugin${rows.length === 1 ? '' : 's'} found${sum ? `: ${sum}` : ''}.${failed ? ` **This check failed the job** (fail-on: ${failOn}).` : ''}\n\n| Name | File | Source | Repo | AgentScout | Notes |\n|---|---|---|---|---|---|\n${lines.join('\n')}\n\n<sub>From [AgentScout](https://scout.solutionwing.pk/)'s daily checks: automated pattern checks of the code, signs of fake look-alike repos, install checks and known vulnerabilities (OSV.dev). A finding means a person should look at that line; "No issues found" means nothing the checks look for matched; it is not a guarantee. Remote servers and local commands have no code to check here.</sub>\n`;
}
