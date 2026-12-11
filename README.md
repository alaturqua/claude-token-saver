# claude-token-saver

[![Sponsor](https://img.shields.io/github/sponsors/alaturqua?label=Sponsor&logo=githubsponsors&color=ea4aaa)](https://github.com/sponsors/alaturqua)
[![License](https://img.shields.io/github/license/alaturqua/claude-token-saver)](LICENSE)
[![Stars](https://img.shields.io/github/stars/alaturqua/claude-token-saver?style=social)](https://github.com/alaturqua/claude-token-saver)

A Claude Code plugin that cuts context use and cost:

- **Read-size guard** (PreToolUse hook): blocks a full `Read` of text files over 400 lines and bare `cat`/`Get-Content` dumps. Claude is told to read a line range or use `bulk-read`.
- **bulk-read** (skill): sends large files and one question to Haiku in a one-shot headless `claude -p` call. Only the answer, with `file:line` references, enters your context. Uses your normal Claude Code login.
- **Handover instead of compaction** (hooks + `/handoff`): about 50K tokens before your auto-compact window, Claude writes a short handover file (goal, state, decisions, next step) to `~/.claude-handovers/`, finishes its current step and asks you to run `/clear`. The fresh session loads the handover automatically, so you continue with a clean context instead of a summary of a summary. Run `/handoff [goal]` to do the same at any time. If compaction happens anyway, the handover goes into its summary and is loaded back after it.
- **Subagents**: `runner` (Haiku) runs tests or builds and returns only the failures; `reviewer` (Sonnet) reviews a diff before a commit.

## Install

```bash
claude plugin marketplace add alaturqua/claude-token-saver
```

```bash
claude plugin install token-saver@token-saver
```

Then run the one-time setup from a clone (needs Node):

```bash
git clone https://github.com/alaturqua/claude-token-saver && node claude-token-saver/setup/setup.js
```

A plugin can't do these, so the setup script does them in `~/.claude/`:

- Adds allow rules `Edit(~/.claude-handovers/**)` and `Read(~/.claude-handovers/**)`, so the handover write doesn't prompt.
- Copies a Haiku `Explore` agent to `~/.claude/agents/` (it replaces the built-in Explore; a plugin agent can't). Skip with `--no-explore`.
- Removes hook entries from an older manual install of these scripts, so nothing runs twice.

It backs up `settings.json` to `~/.claude/backups/token-saver-<time>/` first and is safe to re-run. Undo with `node setup/setup.js --uninstall`, then `claude plugin uninstall token-saver@token-saver`.

Start a new session afterwards.

## Requirements

Node 18 or newer. Everything (hooks, bulk-read, setup, tests) is plain Node, so it runs the same on Windows, macOS, Linux and WSL. Tested on Windows; macOS and Linux are untested.

## Tuning

Set these in your shell, not in `settings.json` `env` (that would override per-session values):

| Variable | Default | Effect |
|---|---|---|
| `HANDOVER_AT_TOKENS` | auto-compact window − 50K | Fixed context size that triggers the handover request, instead of following the window. |
| `HANDOVER_STRICT` | off | `1` blocks automatic compaction once a handover exists, so `/clear` is the only way on. Blocked before the hard limit, the session continues uncompacted; at the hard limit the request fails until you `/clear`. Manual `/compact` still works. |

The handover threshold follows the window Claude Code will really compact at, read on each check: `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, then `autoCompactWindow` per model (`modelSettings`, what `/autocompact` saves) or top-level, in `.claude/settings.local.json`, `.claude/settings.json` and `~/.claude/settings.json`. `auto` means about 400K on 1M-context models and the full window on smaller ones. With auto-compact off (`autoCompactEnabled: false` or `DISABLE_AUTO_COMPACT=1`), the window is the model's context size. So a 400K window hands over at 350K, a 250K window at 200K.

### How `/clear` picks up the handover

`/clear` starts a session with a new ID. The SessionEnd hook remembers the old session's handover, and the SessionStart hook (source `clear`) in the same folder loads it, once, within 10 minutes. A plain new session (`startup`) only gets the path of the last handover from the past 7 days, with a note to read it if your request continues that work. Claude can't run `/clear` for you, so each handover costs one keystroke.

Handover files older than 30 days are deleted automatically.

## Tests

```bash
node plugins/token-saver/hooks/check-read-size.test.js
```

```bash
node plugins/token-saver/hooks/handover.test.js
```

## Notes

- `bulk-read` does not use `claude -p --bare`, because `--bare` only accepts `ANTHROPIC_API_KEY` and fails with a subscription login. It uses `--setting-sources "" --strict-mcp-config` instead.
- Haiku's price jumps above about 100K prompt tokens, so `bulk-read` caps input at about 380K characters. Split larger sets into several calls.
- Works with [Code Mode](https://code.claude.com/docs/en/code-mode). Every hook is set to `onFailure: continue`, so a slow or failed hook never refuses a tool call that Claude's code makes.
- Don't rely on Haiku for debugging, security or review decisions. Read the relevant lines yourself.

## About the author

Built by [Isa Inalcik](https://isainalcik.dev), a data platform architect with about fifteen years in data. I build lakehouses on Databricks, Trino and Apache Iceberg, and connect AI to governed data through MCP servers and LLM functions in SQL.

More of my open source work:

- [tower-mods](https://github.com/alaturqua/tower-mods): Claude Code mods for running many sessions across many repos from one control tower.
- [skill-canvas](https://github.com/alaturqua/skill-canvas): a VS Code extension for building agents and skills in a GUI.
- [mcp-trino-python](https://github.com/alaturqua/mcp-trino-python): an MCP server for Trino.
- [trino-ai](https://github.com/alaturqua/trino-ai): LLM calls as Trino SQL functions.
- [dbt-hodor](https://github.com/alaturqua/dbt-hodor): rebuild only the dbt nodes whose code or upstream data changed.

If this saves you tokens, a star helps others find it, and [sponsoring me on GitHub](https://github.com/sponsors/alaturqua) keeps it maintained.

## License

Apache-2.0
