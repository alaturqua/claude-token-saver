// Self-check for handover.js. Run: node handover.test.js
// Uses a temporary home folder, so your own settings and handovers are never read or touched.
const fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync, spawnSync } = require('child_process');
const h = path.join(__dirname, 'handover.js');
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'handovertest-'));
const home = path.join(d, 'home'), cwd = path.join(d, 'repo');
fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
fs.mkdirSync(cwd);
const slug = cwd.replace(/[:\\/]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(-120);
const hroot = path.join(home, '.claude-handovers'), hdir = path.join(hroot, slug);
const base = { ...process.env, HOME: home, USERPROFILE: home };
for (const k of ['HANDOVER_AT_TOKENS', 'HANDOVER_STRICT', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'DISABLE_AUTO_COMPACT',
  'CLAUDE_CODE_DISABLE_1M_CONTEXT']) delete base[k];
const userSettings = (s) => fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify(s));

function transcript(tokens, model = 'claude-opus-5-5') {
  const t = path.join(d, `t${tokens}-${model}.jsonl`);
  fs.writeFileSync(t, '{"type":"user","message":{"role":"user","content":"hi"}}\n' +
    `{"type":"assistant","message":{"id":"m1","model":"${model}","usage":{"input_tokens":1,"cache_creation_input_tokens":0,"cache_read_input_tokens":${tokens - 1},"output_tokens":5}}}\n`);
  return t;
}
const run = (mode, obj, env = {}) => execFileSync(process.execPath, [h, mode],
  { input: typeof obj === 'string' ? obj : JSON.stringify(obj), encoding: 'utf8', env: { ...base, ...env } });
let n = 0;
const fires = (tokens, extra = {}, env = {}, model) =>
  run('posttool', { session_id: `s${n++}`, cwd, transcript_path: transcript(tokens, model), ...extra }, env);
let fail = 0;
function check(name, ok) { if (!ok) fail++; console.log(`${name.padEnd(44)} ${ok ? 'PASS' : 'FAIL'}`); }

// Threshold follows the live auto-compact window, 50K (or 20% if smaller) before it.
check('auto window, 1M model: quiet at 340K', !fires(340000));
let o = fires(360000);
check('auto window, 1M model: fires at 360K', o.includes('near 400000') && o.includes('/clear') && o.includes('360000 tokens'));
check('auto window, 200K model: fires at 165K', fires(165000, { context_window: { context_window_size: 200000 } }).includes('near 200000'));
check('Haiku without window size: 200K', fires(165000, {}, {}, 'claude-haiku-5-5').includes('near 200000'));
check('DISABLE_1M_CONTEXT: 200K window', fires(165000, {}, { CLAUDE_CODE_DISABLE_1M_CONTEXT: '1' }).includes('near 200000'));
userSettings({ autoCompactWindow: 250000 });
check('user autoCompactWindow 250000: fires at 210K', fires(210000).includes('near 250000'));
userSettings({ autoCompactWindow: 250000, modelSettings: { 'claude-opus-5-5': { autoCompactWindow: '600k' } } });
check('per-model "600k" beats top-level', !fires(500000) && fires(560000, {}, {}, 'claude-opus-5-5[1m]').includes('near 600000'));
check('other model uses top-level', fires(210000, {}, {}, 'claude-sonnet-5-5').includes('near 250000'));
fs.mkdirSync(path.join(cwd, '.claude'));
fs.writeFileSync(path.join(cwd, '.claude', 'settings.local.json'), JSON.stringify({ autoCompactWindow: 'auto' }));
check('project local "auto" beats user', fires(360000, {}, {}, 'claude-sonnet-5-5').includes('near 400000'));
fs.rmSync(path.join(cwd, '.claude'), { recursive: true });
check('env CLAUDE_CODE_AUTO_COMPACT_WINDOW=300k', fires(260000, {}, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300k' }).includes('near 300000'));
userSettings({ autoCompactEnabled: false });
check('auto-compact off: window = context size', !fires(900000) && fires(960000).includes('near 1000000'));
fs.mkdirSync(path.join(cwd, '.claude'));
fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ autoCompactEnabled: true }));
check('project enabled beats user disabled', fires(360000).includes('near 400000'));
fs.rmSync(path.join(cwd, '.claude'), { recursive: true });
userSettings({});
check('HANDOVER_AT_TOKENS overrides', fires(120000, {}, { HANDOVER_AT_TOKENS: '100000' }).includes('PostToolUse'));

const sid = 'main-1', bigT = transcript(360000), big = { session_id: sid, cwd, transcript_path: bigT };
check('posttool in subagent: nothing', !run('posttool', { ...big, agent_id: 'a1' }));
check('posttool: fires once', run('posttool', big).includes('PostToolUse') && !run('posttool', big));
fs.mkdirSync(hdir, { recursive: true });
const own = path.join(hdir, `${sid}.md`);
fs.writeFileSync(own, '## Goal\nship it\n');
o = run('precompact', { session_id: sid, cwd, trigger: 'auto' });
check('precompact: instructions + path', o.includes('Preserve') && o.includes(`${sid}.md`));
check('after compaction: guard re-armed', run('posttool', big).includes('PostToolUse'));
o = JSON.parse(run('sessionstart', { session_id: sid, cwd, source: 'compact' }) || '{}');
check('sessionstart compact: loads own handover', /ship it/.test(o.hookSpecificOutput?.additionalContext || ''));
check('sessionstart compact, other session: none', !run('sessionstart', { session_id: 'other', cwd, source: 'compact' }));

// /clear: SessionEnd (old id) -> SessionStart clear (new id) loads the old handover once.
check('sessionend without handover: no pointer', !run('sessionend', { session_id: 'nofile', cwd, reason: 'clear' }) &&
  !fs.existsSync(path.join(hdir, '.last.json')));
run('sessionend', { session_id: sid, cwd, reason: 'clear' });
check('sessionstart clear, other cwd: nothing', !run('sessionstart', { session_id: 'new', cwd: path.join(d, 'x'), source: 'clear' }));
o = JSON.parse(run('sessionstart', { session_id: 'new', cwd, source: 'clear' }) || '{}');
check('sessionstart clear: loads old handover', /before \/clear[\s\S]*ship it/.test(o.hookSpecificOutput?.additionalContext || ''));
check('sessionstart clear: only once', !run('sessionstart', { session_id: 'new2', cwd, source: 'clear' }));
const hour = new Date(Date.now() - 3600e3); fs.utimesSync(own, hour, hour);
run('sessionend', { session_id: sid, cwd, reason: 'clear' });
check('stale handover (> 30 min): no pointer', !fs.existsSync(path.join(hdir, '.last.json')));
fs.utimesSync(own, new Date(), new Date());
run('sessionend', { session_id: sid, cwd, reason: 'prompt_input_exit' });
check('clear after an exit: not loaded', !run('sessionstart', { session_id: 'n3', cwd, source: 'clear' }));
o = JSON.parse(run('sessionstart', { session_id: 'n4', cwd, source: 'startup' }) || '{}').hookSpecificOutput?.additionalContext || '';
check('startup: names the last handover only', o.includes(`${sid}.md`) && !o.includes('ship it'));

const strict = (trigger) => spawnSync(process.execPath, [h, 'precompact'],
  { input: JSON.stringify({ session_id: sid, cwd, trigger }), encoding: 'utf8', env: { ...base, HANDOVER_STRICT: '1' } });
let r = strict('auto');
check('strict: blocks auto-compaction (exit 2)', r.status === 2 && r.stderr.includes('/clear'));
check('strict: manual /compact still works', strict('manual').status === 0);
check('strict off: auto-compaction allowed', run('precompact', { session_id: sid, cwd, trigger: 'auto' }).includes('Preserve'));
o = execFileSync(process.execPath, [h, 'path', 'abc'], { cwd, encoding: 'utf8', env: base }).trim();
check('path mode: prints this folder\'s file', o === path.join(hdir, 'abc.md').replace(/\\/g, '/'));

const oldDir = path.join(hroot, 'zz-purge-test'), old = path.join(oldDir, 'old.md');
fs.mkdirSync(oldDir, { recursive: true }); fs.writeFileSync(old, 'x');
const past = new Date(Date.now() - 31 * 864e5); fs.utimesSync(old, past, past);
run('precompact', { session_id: sid, cwd });
check('precompact: purges > 30 days + dir', !fs.existsSync(oldDir));
check('precompact: keeps fresh handover', fs.existsSync(own));
check('bad input: no crash, no output', !run('posttool', 'garbage'));

fs.rmSync(d, { recursive: true, force: true });
process.exit(fail);
