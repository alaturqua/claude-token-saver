// Handover hooks: hand over to a fresh context (/clear) instead of stacking compaction summaries.
// Usage: node handover.js posttool|precompact|sessionend|sessionstart   (hook input on stdin)
//        node handover.js path <session_id>                              (prints this folder's handover path)
//   posttool:     once context nears the auto-compact window (read live from your settings, see compactWindow), append a
//                 one-time request to the tool result: write the handover, finish the current step, tell the user to /clear.
//                 Mid-turn, so it adds no Stop and also covers long turns. Re-armed after each compaction.
//   precompact:   stdout = instructions for the compaction summary; re-arms the guard; purges handovers > 30 days.
//                 HANDOVER_STRICT=1: blocks auto-compaction once a handover exists (exit 2), so /clear is the way on.
//   sessionend:   remembers this session's handover, so the session /clear starts can pick it up.
//   sessionstart: compact = load own handover; clear = load the one from before /clear; startup = name the last one.
// Files: ~/.claude-handovers/<cwd-slug>/<session_id>.md (not under ~/.claude: protected path, writes there prompt or fail)
const fs = require('fs'), path = require('path'), os = require('os');

const mode = process.argv[2];
if (mode === 'path') {
  process.stdout.write(paths(process.cwd(), process.argv[3]).file.replace(/\\/g, '/') + '\n');
} else {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    try {
      const input = JSON.parse(raw || '{}');
      const p = paths(input.cwd || process.cwd(), input.session_id);
      if (mode === 'posttool') posttool(input, p);
      else if (mode === 'precompact') { precompact(input, p); purge(path.dirname(p.dir)); }
      else if (mode === 'sessionend') sessionend(input, p);
      else if (mode === 'sessionstart') sessionstart(input, p);
    } catch {
      // never break a session because the hook itself failed
    }
  });
}

function paths(cwd, sid = 'unknown') {
  const dir = path.join(os.homedir(), '.claude-handovers', slug(cwd));
  return { dir, file: path.join(dir, `${sid}.md`), marker: path.join(dir, `.${sid}.armed-off`), last: path.join(dir, '.last.json') };
}

function slug(cwd) {
  return cwd.replace(/[:\\/]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(-120);
}

const fwd = (f) => f.replace(/\\/g, '/');

// Context size = input + cache tokens of the last main-thread assistant message; model from the same message.
function lastUsage(transcript) {
  const size = fs.statSync(transcript).size, len = Math.min(size, 1 << 20);
  const buf = Buffer.alloc(len), fd = fs.openSync(transcript, 'r');
  fs.readSync(fd, buf, 0, len, size - len);
  fs.closeSync(fd);
  const lines = buf.toString('utf8').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"usage"')) continue;
    let j; try { j = JSON.parse(lines[i]); } catch { continue; }
    const u = j.message && j.message.usage;
    if (j.type === 'assistant' && u && !j.isSidechain)
      return { tokens: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0),
        model: j.message.model };
  }
  return { tokens: 0 };
}

// "250000", 250000, "250k", "1M" -> number; "auto" or junk -> 0.
function parseSize(v) {
  const m = String(v ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*([kKmM]?)$/);
  return m ? Math.round(m[1] * ({ k: 1e3, m: 1e6 }[m[2].toLowerCase()] || 1)) : 0;
}

const norm = (id) => String(id || '').toLowerCase().replace(/\[.*?\]/g, '').replace(/^.*\//, '').trim();

// Settings files, highest priority first. shortcut: managed settings are not read; add them if an org sets the window.
function settingsFiles(cwd) {
  const out = [];
  for (const f of [path.join(cwd, '.claude', 'settings.local.json'), path.join(cwd, '.claude', 'settings.json'),
    path.join(os.homedir(), '.claude', 'settings.json')]) {
    try { out.push(JSON.parse(fs.readFileSync(f, 'utf8'))); } catch {}
  }
  return out;
}

// Where Claude Code will auto-compact: follows /autocompact, /config, settings and env, so 400K means 400K.
function compactWindow(input, model) {
  // context_window_size reaches tool hooks from 2.1.345. shortcut: before that, Haiku counts as 200K and every other
  // model as 1M (Opus, Sonnet, Fable); drop the guess once 2.1.345 is the minimum.
  const size = input.context_window?.context_window_size ||
    (process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT === '1' || /haiku/.test(norm(model)) ? 200000 : 1000000);
  const files = settingsFiles(input.cwd || process.cwd());
  const enabled = files.find((s) => s.autoCompactEnabled != null)?.autoCompactEnabled;
  if (process.env.DISABLE_AUTO_COMPACT === '1' || enabled === false) return size;
  let v = process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
  for (const s of files) {
    if (v != null) break;
    const key = Object.keys(s.modelSettings || {}).find((k) => norm(k) === norm(model));
    v = (key && s.modelSettings[key].autoCompactWindow) ?? s.autoCompactWindow;
  }
  const n = parseSize(v);
  return n ? Math.min(n, size) : size >= 1e6 ? 400000 : size; // "auto": near 400K on 1M models since 2.1.334
}

function posttool(input, p) {
  if (input.agent_id || !input.transcript_path || fs.existsSync(p.marker)) return;
  const { tokens, model: tmodel } = lastUsage(input.transcript_path);
  const model = input.model?.id || (typeof input.model === 'string' && input.model) || tmodel; // input.model: 2.1.345+
  const window = compactWindow(input, model);
  const min = parseInt(process.env.HANDOVER_AT_TOKENS, 10) || window - Math.min(50000, Math.round(window / 5));
  if (tokens < min) return;
  fs.mkdirSync(p.dir, { recursive: true });
  fs.writeFileSync(p.marker, String(tokens));
  const additionalContext =
    `Context is at ${tokens} tokens; auto-compaction starts near ${window}. Write (or update) the handover file ${fwd(p.file)} now ` +
    '(Read it first if it exists: the Write tool refuses a file changed since your last Read; never append to it from a shell), ' +
    'then rewrite it whole with the Write tool, under 80 lines, plain markdown: ## Goal (the user\'s request in their words), ## State (done / in progress, ' +
    'with evidence), ## Decisions (each with why), ## Open items and risks, ## Next step (exact command or edit), ## Key refs ' +
    '(absolute paths, PR/ticket IDs, run IDs, profiles, branch). Facts only, mark anything unverified. Then finish only the step ' +
    'you are on, start nothing new, and end your turn telling the user: "Handover saved. Run /clear to continue in a fresh ' +
    'context; the handover loads automatically."';
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext } }));
}

function purge(root) {
  const cutoff = Date.now() - 30 * 864e5;
  for (const d of fs.readdirSync(root)) {
    const sub = path.join(root, d);
    if (!fs.statSync(sub).isDirectory()) continue;
    for (const f of fs.readdirSync(sub)) {
      const p = path.join(sub, f);
      if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
    }
    if (!fs.readdirSync(sub).length) fs.rmdirSync(sub);
  }
}

function precompact(input, p) {
  const has = fs.existsSync(p.file);
  // Blocked proactively, the session continues uncompacted; blocked at the hard limit, the request fails until /clear.
  if (process.env.HANDOVER_STRICT === '1' && input.trigger === 'auto' && has) {
    process.stderr.write(`token-saver: auto-compaction blocked (HANDOVER_STRICT=1). Handover: ${fwd(p.file)}. Run /clear to continue fresh.`);
    process.exit(2);
  }
  try { fs.unlinkSync(p.marker); } catch {}
  const hint = has ? ` A handover file exists at ${fwd(p.file)}; name its path in the summary.` : '';
  process.stdout.write(
    'Preserve in the summary: the user\'s goal in their words; decisions with their reasons; what is done and verified ' +
    'vs. unverified; open items and the next step; exact absolute paths, commands, branch, PR/ticket/run IDs, environment ' +
    'or profile names; user preferences and corrections given in this session. Drop tool output that is no longer needed.' + hint);
}

// The session /clear starts has a new session_id; this pointer is the only link back to the old one's handover.
function sessionend(input, p) {
  // Only a fresh handover: one left from a finished task must not steer an unrelated /clear.
  if (!fs.existsSync(p.file) || Date.now() - fs.statSync(p.file).mtimeMs > 30 * 60e3) return;
  fs.writeFileSync(p.last, JSON.stringify({ file: p.file, reason: input.reason || 'other', at: Date.now() }));
}

function sessionstart(input, p) {
  let file = p.file, intro = 'Handover written before the last compaction';
  if (input.source !== 'compact') {
    let last; try { last = JSON.parse(fs.readFileSync(p.last, 'utf8')); } catch { return; }
    if (!fs.existsSync(last.file)) return;
    const age = Date.now() - last.at;
    if (input.source === 'clear' && last.reason === 'clear' && age < 10 * 60e3) {
      fs.unlinkSync(p.last);
      file = last.file; intro = 'Handover from the conversation before /clear';
    } else if (input.source === 'startup' && age < 7 * 864e5) {
      // Name it only: a newest-in-folder pick may be a parallel or finished task.
      return out(`A handover from an earlier session in this folder exists at ${fwd(last.file)} ` +
        `(${new Date(last.at).toISOString().slice(0, 16)}Z). Read it only if the user's request continues that work.`);
    } else return;
  }
  if (!fs.existsSync(file)) return;
  const body = fs.readFileSync(file, 'utf8').slice(0, 8000);
  out(`${intro} (${fwd(file)}). Continue from it:\n\n${body}`);
}

function out(additionalContext) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }));
}
