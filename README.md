# AgentScout MCP check

A GitHub Action that finds the MCP servers and Claude Code plugins your repo uses and checks where each one comes from, with [AgentScout](https://scout.solutionwing.pk/): its daily code check, the signs of a fake look-alike repo, install checks (does the package come from the repo it claims?) and known vulnerabilities in the installed version and its dependencies (OSV.dev).

It writes a table to the job summary, can keep one comment on the pull request up to date, and fails the job when a server comes from a likely fake repo (you choose how strict).

```yaml
name: MCP check
on:
  pull_request:
    paths: ['**/.mcp.json', '**/mcp.json', '**/claude_desktop_config.json', '**/.gemini/settings.json', '**/.codex/config.toml', '**/.claude-plugin/**']
permissions:
  contents: read
  pull-requests: write   # only for comment: true
jobs:
  agentscout:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: MuhammadAwais98/agentscout-action@v1
        with:
          comment: true
          fail-on: fake
```

## What it reads

| File | Used by |
|---|---|
| `.mcp.json` | Claude Code |
| `.vscode/mcp.json` | VS Code (comments and trailing commas are fine) |
| `.cursor/mcp.json` | Cursor |
| `claude_desktop_config.json` | Claude Desktop |
| `.gemini/settings.json` | Gemini CLI |
| `.codex/config.toml` | Codex (`[mcp_servers.*]`) |
| `.claude-plugin/marketplace.json`, `plugin.json` | Claude Code plugins |

Up to 6 folders deep; never inside `node_modules`, `.git`, `vendor`, `dist`, `build` or virtual environments.

For each server it works out the source: `npx` / `bunx` / `pnpm dlx` / `npm exec` → an npm package; `uvx` / `uv tool run` / `pipx run` → a PyPI package; `docker run` / `podman run` → a container image (the repo is guessed only for `ghcr.io/owner/name`); a GitHub plugin source → that repo. The package's own page on npm or PyPI gives its GitHub repo, and AgentScout is asked about that repo (repos not in AgentScout's catalog are read live).

Remote servers (a `url`) and local commands (`node ./server.js`) are listed, with no code to check.

## Inputs

| Input | Default | |
|---|---|---|
| `path` | `.` | Folder to look in |
| `fail-on` | `fake` | `fake`: fail when a server comes from a likely fake look-alike repo. `attention`: also on "Needs attention". `review`: also on "Review suggested". `never`: report only |
| `comment` | `false` | `true`: one pull request comment, updated on every run (needs `pull-requests: write`; a pull request from a fork gets a read-only token, so it only writes the job summary) |
| `github-token` | `github.token` | For the comment |
| `agentscout-url` | `https://scout.solutionwing.pk/mcp` | AgentScout's MCP endpoint |

## Outputs

`found` (servers and plugins found), `flagged` (from a likely fake repo, or one that needs attention or has a review suggested), `report` (the Markdown).

## What is sent where

- Package names (and versions, when the config pins one) to `registry.npmjs.org` and `pypi.org`, to find the source repo.
- Public GitHub repo names to AgentScout.
- Nothing else: no env values, headers, arguments, URLs of remote servers, file contents or tokens leave the runner (the token is only used for GitHub's own API, for the comment).

## What it does not do

AgentScout's checks are automated pattern checks: a finding means a person should look at that line, and "No issues found" means nothing the checks look for matched. It is not a guarantee, and this action never calls a server safe. It does not install or run anything.

No dependencies; plain Node 24. MIT licence. Made by [SolutionWing](https://solutionwing.pk/).
