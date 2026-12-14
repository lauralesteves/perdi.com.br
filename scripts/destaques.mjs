#!/usr/bin/env node
// Homepage highlights rotation: swaps the `featured: true` posts (hero slider + "escolha da casa" in the sidebar).
//   1. git pull --ff-only on main (aborts if the pull fails, if not on main or if something is already staged).
//   2. picks exactly sliderCount (hugo.toml) published, tracked memes that look good in the slider: an image, a
//      loop or anything with a poster (what thumb.html shows), at least MIN_WIDTH px wide. Mostly recent posts,
//      some older ones, varied categories, nothing featured in the last HISTORY rotations (read from git log).
//   3. drops `featured: true` from every featured post (the bot's #destaque too) and adds it to the picks; only
//      that front matter line changes.
//   4. stages only the changed content/memes files, commits `chore(destaques): rotate homepage highlights` and
//      pushes to origin main (Cloudflare Pages rebuilds the site).
// Log: .scout/logs/destaques-AAAA-MM-DD.log (kept 14 days, .scout/ is gitignored). Runs never overlap (lock dir).
// macOS notification when it rotates or fails (none on Linux).
//
//   node scripts/destaques.mjs             # make destaques; the Pi runs it at 12:30 and 16:30 (systemd timer)
//   node scripts/destaques.mjs --dry-run   # shows the picks and the diff, changes nothing (no pull either)
//   node scripts/destaques.mjs --no-push   # commits but does not push
import { execFileSync } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(repo);
process.env.PATH = [`${os.homedir()}/.local/bin`, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin', process.env.PATH].join(':');

const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry-run');
const PUSH = !args.has('--no-push');
const COMMIT_MSG = 'chore(destaques): rotate homepage highlights';
const HISTORY = 3; // rotations whose picks are not repeated
const MIN_WIDTH = 400; // tiny gifs look bad stretched in the slider
const RECENT = 40; // the newest RECENT eligible posts are the "recent" pool
const OLD_SHARE = 0.4; // share of picks from older posts

const dir = '.scout';
const logdir = path.join(dir, 'logs');
fs.mkdirSync(logdir, { recursive: true });
const today = new Date().toLocaleDateString('sv-SE'); // AAAA-MM-DD, local time
const logFile = path.join(logdir, `destaques-${today}.log`);
const say = (msg) => {
  const ts = new Date().toLocaleString('sv-SE');
  const line = `[${ts}] ${msg}`;
  console.log(line);
  fs.appendFileSync(logFile, line + '\n');
};
const notify = (msg) => {
  if (process.platform !== 'darwin') return;
  try { execFileSync('osascript', ['-e', `display notification ${JSON.stringify(msg)} with title "perdi"`], { stdio: 'ignore' }); } catch {}
};
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
const fail = (msg) => { say(`ERRO: ${msg}`); notify(`destaques: ${msg}`); process.exit(1); };

// Lock: mkdir is atomic; a lock left by a dead process is taken over.
const lock = path.join(dir, 'destaques.lock');
const takeLock = () => {
  try { fs.mkdirSync(lock); } catch {
    const old = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim() || 0) || 0;
    let alive = false;
    if (old) try { process.kill(old, 0); alive = true; } catch {}
    if (alive) { say(`outra rodada em andamento (pid ${old}), saindo`); process.exit(0); }
    say(`lock velho (pid ${old || '?'}), assumindo`);
    fs.rmSync(lock, { recursive: true, force: true });
    fs.mkdirSync(lock);
  }
  fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
  process.on('exit', () => fs.rmSync(lock, { recursive: true, force: true }));
};

const frontMatter = (text) => {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\s*(\r?\n|$)/);
  return m ? { fm: m[1], end: m[0].length } : null;
};
const field = (fm, key) => {
  const m = fm.match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'));
  if (!m) return undefined;
  return m[1].trim().replace(/^["'](.*)["']$/, '$1');
};
const FEATURED_RE = /^featured:[ \t]*true[ \t]*\r?\n/m;

// Returns the file text with `featured: true` removed (on = false) or added after `kind:` (on = true).
const setFeatured = (text, on) => {
  const f = frontMatter(text);
  if (!f) return text;
  let head = text.slice(0, f.end);
  const rest = text.slice(f.end);
  while (FEATURED_RE.test(head)) head = head.replace(FEATURED_RE, '');
  if (on) {
    const after = head.match(/^kind:.*\r?\n/m) || head.match(/^tags:.*\r?\n/m) || head.match(/^categorias:.*\r?\n/m);
    if (after) {
      const i = after.index + after[0].length;
      head = head.slice(0, i) + 'featured: true\n' + head.slice(i);
    } else {
      head = head.replace(/(\r?\n---\s*(\r?\n|$))$/, '\nfeatured: true$1');
    }
  }
  return head + rest;
};

const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// Picks n from pool, one per category first, then whatever is left (pool is already shuffled).
const pickVaried = (pool, n, usedCats) => {
  const out = [];
  for (const p of pool) if (out.length < n && !usedCats.has(p.cat)) { out.push(p); usedCats.add(p.cat); }
  for (const p of pool) if (out.length < n && !out.includes(p)) { out.push(p); usedCats.add(p.cat); }
  return out;
};

// ---------------------------------------------------------------------------------------------------------------

takeLock();
for (const f of fs.readdirSync(logdir)) {
  const p = path.join(logdir, f);
  if (/^destaques-.*\.log$/.test(f) && Date.now() - fs.statSync(p).mtimeMs > 14 * 864e5) fs.rmSync(p);
}
say(`### destaques começou${DRY ? ' (dry-run)' : ''}${PUSH ? '' : ' (sem push)'}`);

const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
if (branch !== 'main') fail(`não estou na main (${branch})`);
if (git('diff', '--cached', '--name-only')) fail('tem coisa staged no índice, não mexo');

// launchd fires a missed run right when the Mac wakes, often before the network is back: wait up to 5 min.
const waitNetwork = async () => {
  for (let i = 0; i < 30; i++) {
    try { await dns.lookup('github.com'); return; } catch { await new Promise((r) => setTimeout(r, 10_000)); }
  }
  fail('sem rede (github.com não resolve há 5 min)');
};

if (!DRY) {
  await waitNetwork();
  try { git('pull', '-q', '--ff-only', 'origin', 'main'); } catch (e) { fail(`git pull falhou: ${String(e.stderr || e.message).trim()}`); }
  say(`repo atualizado (${git('log', '-1', '--format=%h')})`);
}

const toml = fs.readFileSync('hugo.toml', 'utf8');
const count = Number((toml.match(/^\s*sliderCount\s*=\s*(\d+)/m) || [])[1] || 5);

// Only tracked files: untracked posts are someone else's work in progress and never get committed here.
const tracked = git('ls-files', '-z', '--', 'content/memes').split('\0').filter((f) => f.endsWith('.md'));
const dirty = new Set(git('diff', '--name-only', '-z', '--', 'content/memes').split('\0').filter(Boolean));
const now = Date.now();

const posts = [];
for (const file of tracked) {
  if (path.basename(file) === '_index.md' || path.basename(file).startsWith('rascunho-')) continue;
  if (!fs.existsSync(file)) continue;
  const text = fs.readFileSync(file, 'utf8');
  const f = frontMatter(text);
  if (!f) continue;
  const kind = field(f.fm, 'kind') || 'image';
  const media = field(f.fm, 'media');
  const poster = field(f.fm, 'poster');
  const width = Number(field(f.fm, 'width') || 0);
  const date = Date.parse(field(f.fm, 'date') || '');
  const cat = (f.fm.match(/^categorias:\s*\[\s*["']?([^"',\]]+)/m) || [])[1] || '?';
  const featured = FEATURED_RE.test(text.slice(0, f.end));
  const draft = field(f.fm, 'draft') === 'true';
  // What thumb.html / slider.html can show: a poster, an image, a loop video.
  const renders = Boolean(poster || (kind === 'image' && media) || (kind === 'loop' && media));
  const eligible = renders && !draft && !Number.isNaN(date) && date <= now && (!width || width >= MIN_WIDTH);
  posts.push({ file, text, kind, cat, date, featured, eligible, title: field(f.fm, 'title') || file });
}

const current = posts.filter((p) => p.featured);
const blocked = current.filter((p) => dirty.has(p.file));
if (blocked.length) fail(`destaque com mudança local não commitada: ${blocked.map((p) => p.file).join(', ')}`);

// Picks of the last HISTORY rotations, from their commits.
const recentPicks = new Set(current.map((p) => p.file));
const rotations = git('log', `-${HISTORY}`, '--fixed-strings', `--grep=${COMMIT_MSG}`, '--format=%H').split('\n').filter(Boolean);
for (const h of rotations) {
  let file = null;
  for (const line of git('show', '--format=', '-U0', h, '--', 'content/memes').split('\n')) {
    if (line.startsWith('+++ b/')) file = line.slice(6);
    else if (file && /^\+featured:\s*true\s*$/.test(line)) recentPicks.add(file);
  }
}

const eligible = posts.filter((p) => p.eligible && !dirty.has(p.file)).sort((a, b) => b.date - a.date);
let pool = eligible.filter((p) => !recentPicks.has(p.file));
if (pool.length < count) {
  say(`AVISO: só ${pool.length} candidatos fora do histórico, liberando o histórico`);
  pool = eligible.filter((p) => !current.some((c) => c.file === p.file));
  if (pool.length < count) pool = eligible;
}
if (pool.length < count) fail(`só ${pool.length} memes elegíveis, preciso de ${count}`);

const nOld = Math.round(count * OLD_SHARE);
const recent = shuffle(pool.slice(0, RECENT));
const older = shuffle(pool.slice(RECENT));
const used = new Set();
let picks = pickVaried(recent, count - Math.min(nOld, older.length), used);
picks = picks.concat(pickVaried(older, count - picks.length, used));
if (picks.length < count) picks = picks.concat(pickVaried(recent.filter((p) => !picks.includes(p)), count - picks.length, used));
picks.sort((a, b) => b.date - a.date);

say(`sliderCount ${count}; elegíveis ${eligible.length}, fora do histórico ${pool.length}; destaques atuais ${current.length}`);
for (const p of current) say(`  - ${p.file}`);
for (const p of picks) say(`  + ${p.file} [${p.kind}, ${p.cat}, ${new Date(p.date).toLocaleDateString('sv-SE')}] ${p.title}`);

// New contents: every currently featured post loses the line, every pick gets it.
const changes = new Map();
for (const p of current) changes.set(p.file, setFeatured(p.text, false));
for (const p of picks) changes.set(p.file, setFeatured(changes.get(p.file) ?? p.text, true));
for (const [file, text] of changes) if (text === posts.find((p) => p.file === file).text) changes.delete(file);
if (!changes.size) { say('nada mudou'); process.exit(0); }

if (DRY) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'destaques-'));
  for (const [file, text] of changes) {
    const out = path.join(tmp, path.basename(file));
    fs.writeFileSync(out, text);
    try { execFileSync('git', ['diff', '--no-index', '--no-color', '-U1', file, out], { encoding: 'utf8' }); } catch (e) {
      console.log(String(e.stdout).replace(new RegExp(`b?${out.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g'), file));
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  say(`### dry-run: ${changes.size} arquivos mudariam, nada foi alterado`);
  process.exit(0);
}

for (const [file, text] of changes) fs.writeFileSync(file, text);
const files = [...changes.keys()];
try {
  git('add', '--', ...files);
  git('commit', '-q', '-m', COMMIT_MSG);
} catch (e) {
  fail(`commit falhou: ${String(e.stderr || e.message).trim()}`);
}
say(`commit ${git('log', '-1', '--format=%h')} (${files.length} arquivos)`);

if (PUSH) {
  try {
    git('push', '-q', 'origin', 'main');
  } catch {
    // Someone pushed meanwhile (bot, approval): replay the rotation on top once.
    try {
      git('pull', '-q', '--rebase', 'origin', 'main');
      git('push', '-q', 'origin', 'main');
    } catch (e) {
      try { git('rebase', '--abort'); } catch {}
      fail(`push falhou (commit local ficou): ${String(e.stderr || e.message).trim()}`);
    }
  }
  say('push ok');
}
notify(`destaques trocados: ${picks.map((p) => p.title).join(' · ').slice(0, 180)}`);
say('### destaques terminou');
