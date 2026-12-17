/* keyhtml desktop — decks on another machine, through ssh ("Open through SSH…").

   The deck `user@host:/dir/talk.html` is edited in a mirror on this Mac,
   <userData>/ssh/user@host/dir/talk.html (with talk_assets/ beside it), which the ordinary editor and
   server work on. A session keeps the mirror and the remote file in step with rsync over ssh:

     pull  the remote deck is fetched into a hidden base copy (.talk.html.khbase: the deck as the two
           sides last agreed). If that changed it, the remote file was edited there: the new version
           replaces the mirror's deck, and the editor merges it as it does any outside change.
     push  when the mirror's deck differs from the base (the editor saved), it is sent, with any new
           assets, and becomes the base.

   Both sides changed between two syncs: the remote version wins and this Mac's is kept beside the
   mirror as talk.conflict-<time>.html. ssh runs without prompts (BatchMode): keys, the agent and
   ~/.ssh/config apply. Nothing is ever deleted on the remote machine. */
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TARGET = /^([A-Za-z0-9_][\w.-]*@)?[A-Za-z0-9_][\w.-]*$/;
const RPATH = /^[\w@%+=,.\/-]+$/;

/* "user@host:/dir/talk.html" -> { target, rpath, home }: home when the path is relative to the remote
   home directory (given as ~/x or x). */
function parse(spec) {
  const m = /^([^:\s]+):(.+)$/.exec(String(spec || '').trim());
  if (!m) throw new Error('Write the deck as user@host:/path/to/deck.html');
  const target = m[1];
  let rpath = m[2].trim().replace(/^~\//, '').replace(/\/{2,}/g, '/');
  if (!TARGET.test(target)) throw new Error('“' + target + '” is not a user@host or a host name.');
  if (!/\.html?$/i.test(rpath)) throw new Error('The path must end in .html');
  if (!RPATH.test(rpath) || rpath.split('/').some((s) => s === '..' || s === '.' || s === '~') || /(^|\/)-/.test(rpath)) {
    throw new Error('keyhtml cannot pass this path through ssh: use letters, digits and _ - . + = , @ % only, without “..”.');
  }
  return { target, rpath, home: !rpath.startsWith('/') };
}
const label = (r) => r.target + ':' + (r.home ? '~/' : '') + r.rpath;
function localPath(root, r) {
  return path.join(root, r.target, r.home ? '~' : '', ...r.rpath.split('/').filter(Boolean));
}
/* The remote deck a mirror file stands for, or null for any other file. */
function specOf(root, file) {
  if (!file.startsWith(root + path.sep)) return null;
  const parts = file.slice(root.length + 1).split(path.sep);
  if (parts.length < 2) return null;
  const home = parts[1] === '~';
  try { return parse(parts[0] + ':' + (home ? '' : '/') + parts.slice(home ? 2 : 1).join('/')); } catch (e) { return null; }
}

/* The ssh command rsync runs. Connections are shared for two minutes (one login for a burst of saves)
   unless the user's own ssh configuration already shares them. KEYHTML_DESKTOP_RSH replaces it (tests). */
function rshFor(target) {
  if (process.env.KEYHTML_DESKTOP_RSH) return Promise.resolve(process.env.KEYHTML_DESKTOP_RSH);
  const base = 'ssh -o BatchMode=yes -o ConnectTimeout=10';
  return new Promise((resolve) => {
    if (!fs.existsSync(path.join(os.homedir(), '.ssh'))) return resolve(base);
    execFile('ssh', ['-G', target], { timeout: 5000 }, (err, out) => {
      const m = /^controlpath\s+(.+)$/mi.exec(String(out || ''));
      if (err || (m && m[1].trim() !== 'none')) return resolve(base);
      resolve(base + ' -o ControlMaster=auto -o ControlPath=~/.ssh/keyhtml-%C -o ControlPersist=120');
    });
  });
}

function read(file) { try { return fs.readFileSync(file); } catch (e) { return null; } }
function same(a, b) { return a !== null && b !== null && a.equals(b); }
function stamp() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}
function treeSignature(dir) { // names, sizes and times of the files under dir
  const out = [];
  (function walk(d, rel) {
    let names = [];
    try { names = fs.readdirSync(d).sort(); } catch (e) { return; }
    for (const n of names) {
      let st; try { st = fs.statSync(path.join(d, n)); } catch (e) { continue; }
      if (st.isDirectory()) walk(path.join(d, n), rel + n + '/'); else out.push(rel + n + ':' + st.size + ':' + Math.floor(st.mtimeMs));
    }
  })(dir, '');
  return out.join('\n');
}

class Session {
  constructor(r, local) {
    this.r = r; this.local = local; this.label = label(r);
    const dir = path.dirname(local), name = path.basename(local);
    this.base = path.join(dir, '.' + name + '.khbase');
    this.stage = path.join(dir, '.' + name + '.khpush');
    this.incoming = path.join(dir, '.' + name + '.khpull');
    const stem = name.replace(/\.[^.]*$/, '');
    this.assets = path.join(dir, stem + '_assets');
    this.remote = r.target + ':' + r.rpath;
    this.remoteAssets = r.target + ':' + r.rpath.replace(/\.[^./]*$/, '') + '_assets';
    this.allowCreate = false; // the remote file may be missing: the first push makes it
    this.rsh = null; this.chain = Promise.resolve(); this.pushedAssets = null;
    this.timer = null; this.poll = null; this.notify = null; this.failed = false; this.stopped = false;
  }
  rsync(args) {
    return new Promise((resolve) => {
      let err = '';
      const p = spawn('rsync', ['-e', this.rsh, '--timeout=60'].concat(args), { stdio: ['ignore', 'ignore', 'pipe'] });
      p.stderr.on('data', (b) => { err = (err + b).slice(-2000); });
      p.on('error', (e) => resolve({ code: -1, err: 'could not run rsync: ' + e.message }));
      p.on('exit', (code) => resolve({ code, err: err.trim() }));
    });
  }
  fail(what, r) {
    const lines = r.err.split('\n').filter((l) => l && !/^rsync.*(warning|unexpected end of file|error in rsync protocol)/i.test(l));
    return new Error(what + ' ' + this.r.target + ' failed.\n\n' + (lines.slice(-4).join('\n') || 'rsync stopped with code ' + r.code));
  }
  /* One round: pull, then push if this side has something new. Rounds never overlap. */
  sync() {
    const run = () => this.round();
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }
  async round() {
    if (!this.rsh) this.rsh = await rshFor(this.r.target);
    fs.mkdirSync(path.dirname(this.local), { recursive: true });
    const oldBase = read(this.base);
    // fetch into a copy of the base (same time and size: rsync then skips an unchanged file); it becomes
    // the base only once this side has taken the new version in
    fs.rmSync(this.incoming, { force: true });
    if (oldBase !== null) { const st = fs.statSync(this.base); fs.copyFileSync(this.base, this.incoming); fs.utimesSync(this.incoming, st.atime, st.mtime); }
    const got = await this.rsync(['-tz', this.remote, this.incoming]);
    let missing = false;
    if (got.code) {
      fs.rmSync(this.incoming, { force: true });
      if (got.code !== 23 || !/No such file or directory/i.test(got.err)) throw this.fail('Reading from', got);
      if (!this.allowCreate) { const e = new Error(this.label + ' does not exist.'); e.code = 'missing'; throw e; }
      missing = true; fs.rmSync(this.base, { force: true });
    }
    const newBase = missing ? null : read(this.incoming);
    const mine = read(this.local);
    const remoteChanged = newBase !== null && !same(newBase, oldBase);
    const localChanged = mine !== null && !same(mine, oldBase);
    if (remoteChanged) {
      const a = await this.rsync(['-rtzu', '--exclude=.*', this.remoteAssets + '/', this.assets + '/']);
      if (a.code && !/No such file or directory/i.test(a.err)) { fs.rmSync(this.incoming, { force: true }); throw this.fail('Fetching pictures and movies from', a); }
      let kept = '';
      if (!same(mine, newBase)) {
        if (localChanged) {
          kept = this.local.replace(/(\.[^.]*)$/, '.conflict-' + stamp() + '$1');
          fs.writeFileSync(kept, mine);
        }
        const tmp = this.local + '.khsync';
        fs.writeFileSync(tmp, newBase); fs.renameSync(tmp, this.local);
      }
      fs.renameSync(this.incoming, this.base);
      if (kept && this.notify) this.notify('conflict', kept);
      return 'pulled';
    }
    fs.rmSync(this.incoming, { force: true });
    if (!localChanged) return 'same';
    // push: the assets first (the deck refers to them), then the deck as it was read above
    const sig = treeSignature(this.assets);
    if (sig && sig !== this.pushedAssets) {
      const a = await this.rsync(['-rtzu', '--exclude=.*', this.assets + '/', this.remoteAssets + '/']);
      if (a.code) throw this.fail('Sending pictures and movies to', a);
      this.pushedAssets = sig;
    }
    fs.writeFileSync(this.stage, mine);
    const sent = await this.rsync(['-tz', this.stage, this.remote]);
    if (sent.code) { fs.rmSync(this.stage, { force: true }); throw this.fail('Saving to', sent); }
    fs.renameSync(this.stage, this.base);
    return 'pushed';
  }
  /* Keep in step from now on: push soon after each save of the mirror, look at the remote file every
     half minute. notify(kind, detail): 'error' (message) when syncing starts to fail, 'ok' when it works
     again, 'conflict' (path of the copy kept). */
  start(notify) {
    this.notify = notify;
    const round = () => {
      if (this.stopped) return;
      this.sync().then(() => {
        if (this.failed && !this.stopped) { this.failed = false; notify('ok', ''); }
      }, (e) => {
        if (!this.failed && !this.stopped) { this.failed = true; notify('error', e.message); }
      });
    };
    fs.watchFile(this.local, { interval: 400 }, () => { clearTimeout(this.timer); this.timer = setTimeout(round, 1200); });
    this.poll = setInterval(round, parseInt(process.env.KEYHTML_DESKTOP_SSH_POLL, 10) || 30000);
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.timer); clearInterval(this.poll);
    fs.unwatchFile(this.local);
  }
}

module.exports = { parse, label, localPath, specOf, Session };
