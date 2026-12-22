'use strict';

/**
 * Which project each site account holds rights on, so that it never holds
 * them on two.
 *
 * Accounts are lent by position: after a restart, or once a project stopped,
 * an account may serve another project, of another organisation. The rights it
 * was given on the first one stayed, and more than rights: it owns every file
 * it created there, and the owner of a file may rewrite its access list and
 * open it by its full path, whatever the folders above it say.
 *
 * So, before a project starts as an account (`claim`): that account is
 * released from every other project, and every other account is released from
 * this one. A release that fails refuses the start. Nothing runs in a project
 * being released: it is stopped, its account was ended just before, and the
 * account that serves it next waits in the same queue.
 *
 * The record is `site-accounts.json` in the machine store, which only SYSTEM
 * and Administrators write. An account it says nothing about (an install
 * older than this file, an account added since) is looked for on the access
 * lists of every project. Known limit: the entry that lets an account cross
 * the folders above a project is left there; it lists and reads nothing.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const ancestorAcl = require('./ancestorAcl');
const guard = require('./build/symlinkGuard');

const fold = (s) => String(s).toLowerCase();

function file() {
    return path.join(ancestorAcl.dataRoot(), 'deploy', 'site-accounts.json');
}

/** `{ <account, lower case>: { sid, projects: [folder relative to the data root] } }` */
function read() {
    try {
        const all = JSON.parse(fs.readFileSync(file(), 'utf8'));
        const ok = {};
        for (const [name, r] of Object.entries(all)) {
            if (r && typeof r.sid === 'string' && Array.isArray(r.projects)) ok[name] = { sid: r.sid, projects: r.projects.map(String) };
        }
        return ok;
    } catch (_) {
        // Missing or unreadable: nobody is known, and the lists are read again.
        return {};
    }
}

function write(all) {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const tmp = `${file()}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { flag: 'wx' });
    fs.renameSync(tmp, file());
}

const toRecord = (dir) => path.relative(ancestorAcl.dataRoot(), dir);
const fromRecord = (rel) => path.resolve(ancestorAcl.dataRoot(), rel);
const holds = (record, rel) => record.projects.some((p) => fold(p) === fold(rel));

/**
 * The account to start `projectDir` as, among `free`: the one that already
 * holds it, so that a restart moves nothing; else one that holds no project;
 * else the first.
 */
function choose(free, projectDir) {
    const all = read();
    const rel = projectDir && toRecord(projectDir);
    const record = (name) => all[fold(name)];
    return (rel && free.find((n) => record(n) && holds(record(n), rel)))
        || free.find((n) => !record(n) || !record(n).projects.some((p) => fs.existsSync(fromRecord(p))))
        || free[0];
}

function subfolders(dir) {
    try {
        return fs.readdirSync(dir, { withFileTypes: true })
            .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith('.')).map((e) => path.join(dir, e.name));
    } catch (e) {
        if (e.code === 'ENOENT') return [];
        throw e;
    }
}

/** What a site account may have rights on in a project: what it writes, and what it reads. */
function foldersOf(projectDir) {
    const top = subfolders(projectDir);
    const named = (test) => top.filter((d) => test(path.basename(d)));
    return {
        written: [...named((n) => n === 'data' || n.startsWith('data.legacy-')), ...subfolders(path.join(projectDir, 'run-home'))],
        read: [...named((n) => n === 'current'), ...subfolders(path.join(projectDir, 'releases'))]
    };
}

/** Every project folder of this host, from one of them: `<tenants>\<slug>\deploy\sites\<id>`. */
function allProjects(projectDir) {
    const sites = path.dirname(projectDir);
    const deploy = path.dirname(sites);
    if (path.basename(sites) !== 'sites' || path.basename(deploy) !== 'deploy') return [projectDir];
    return subfolders(path.dirname(path.dirname(deploy))).flatMap((tenant) => subfolders(path.join(tenant, 'deploy', 'sites')));
}

/** The projects each of `sids` holds an entry on, by their access lists. */
async function scan(sids, projectDir, acl) {
    const found = new Map(sids.map((s) => [s, []]));
    for (const project of allProjects(projectDir)) {
        const { written, read: readable } = foldersOf(project);
        const here = new Set();
        for (const dir of [...written, ...readable]) {
            let entries;
            try {
                entries = acl.daclEntries(dir).map((e) => e.sid);
            } catch (_) {
                // A list that cannot be read may hold any of them.
                entries = sids;
            }
            entries.forEach((s) => here.add(s));
            // Each list is a process: the backend answers in between.
            await new Promise((r) => setImmediate(r));
        }
        for (const s of sids) if (here.has(s)) found.get(s).push(toRecord(project));
    }
    return found;
}

/**
 * icacls, from System32. Never with `/C`: it then exits 0 on entries it could
 * not change, a path over 260 characters for one. For the same reason each
 * path is given in its extended form.
 */
function icacls(target, args) {
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe');
    return new Promise((resolve, reject) => {
        childProcess.execFile(exe, [target, ...args, '/L', '/Q'], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
            (err, stdout, stderr) => (err ? reject(new Error(String(stderr || stdout || err.message).trim().split(/\r?\n/)[0])) : resolve()));
    });
}

/**
 * The icacls targets that cover what `dir` holds and go through no link:
 * `/T` enters a junction it meets, `/L` or not. A folder with a link below is
 * taken one level at a time.
 *
 * `open` is given a folder the backend cannot read: an account may close one
 * of its own to everyone else. Without `open`, such a folder rejects.
 */
async function targetsBelow(dir, { realDir = fs.realpathSync.native(dir), open } = {}) {
    const list = () => fs.promises.readdir(dir, { withFileTypes: true });
    const entries = await list().catch(async (e) => {
        if (!open || !['EPERM', 'EACCES'].includes(e.code)) throw e;
        await open(dir);
        return list();
    });
    if (!entries.length) return { clean: true, targets: [] };
    const all = `${path.toNamespacedPath(dir)}\\*`;
    let clean = true;
    const below = [];
    for (const e of entries) {
        if (!e.isDirectory() && !e.isSymbolicLink()) continue;
        const full = path.join(dir, e.name);
        const plain = () => guard.isPlainDir(full, { dirent: e, realParent: realDir });
        // A closed folder does not resolve either, and must not pass for a link.
        if (open && !e.isSymbolicLink() && !plain()) await open(full);
        if (!plain()) { clean = false; continue; }
        const inside = await targetsBelow(full, { realDir: path.join(realDir, e.name), open });
        clean = clean && inside.clean;
        below.push(inside.clean ? { target: path.toNamespacedPath(full), recursive: true } : inside.targets);
    }
    return clean
        ? { clean, targets: [{ target: all, recursive: true }] }
        : { clean, targets: [{ target: all, recursive: false }, ...below.flat()] };
}

/**
 * Takes from `sid` everything it holds in a project nothing runs in.
 *
 * Only then: the tree is read, then changed by path, and for a moment the keep
 * file of `data` is open to whoever holds the folder.
 *
 * Where it wrote, each entry is given to the service and inherits its list
 * again: that drops what the account set on its own files as well. Where it
 * only read, its entries are removed, those an earlier release wrote on every
 * file included.
 */
async function release(projectDir, sid, { run = icacls, acl = require('./keyAcl'), store = require('./projectStore') } = {}) {
    const { written, read: readable } = foldersOf(projectDir);
    const me = `*${acl.serviceSid()}`;
    // One folder the account closed: owned, then inheriting again. The owner
    // may set the list but not the owner, SYSTEM the owner whatever the list.
    const open = async (dir) => {
        const target = path.toNamespacedPath(dir);
        await run(target, ['/setowner', me]).catch(() => { });
        await run(target, ['/reset']);
        await run(target, ['/setowner', me]);
    };
    const each = async (dir, args) => {
        for (const t of (await targetsBelow(dir, { open })).targets) await run(t.target, t.recursive ? [...args, '/T'] : args);
    };
    for (const dir of written) {
        // The account's own right first: from here on it opens nothing new.
        await run(path.toNamespacedPath(dir), ['/remove', `*${sid}`]);
        if (!guard.isPlainDir(dir)) continue;
        const pinned = store.isPinnedDir(dir);
        await run(path.toNamespacedPath(dir), ['/setowner', me]);
        await each(dir, ['/setowner', me]);
        await each(dir, ['/reset']);
        // The keep file inherits like the rest now: closed again.
        if (pinned) store.protectKeepFile(dir, { acl });
    }
    for (const dir of readable) {
        await run(path.toNamespacedPath(dir), ['/remove', `*${sid}`]);
        if (guard.isPlainDir(dir)) await each(dir, ['/remove', `*${sid}`]);
    }
}

let queue = Promise.resolve();

/**
 * Before `projectDir` starts as `account` with no version of it running:
 * makes them each other's only one. `accounts` are the configured site
 * accounts. Rejects with `runtime_acl_failed`, and the record then still names
 * what is left to release.
 */
function claim(account, projectDir, accounts, deps) {
    const mine = queue.then(() => claimNow(account, projectDir, accounts, deps));
    queue = mine.catch(() => { });
    return mine;
}

async function claimNow(account, projectDir, accounts, {
    platform = process.platform,
    sidOf = (a) => ancestorAcl.accountSid(a),
    end = (a) => exclusive(a, () => require('./build/endAccount').endAccount(a)),
    free = release,
    acl = require('./keyAcl'),
    log = console.log
} = {}) {
    if (platform !== 'win32') return;
    try {
        const all = read();
        const configured = [...new Map([account, ...accounts].map((a) => [fold(a), a])).values()];
        const unknown = [];
        for (const name of configured) {
            let sid;
            try {
                sid = await sidOf(name);
            } catch (e) {
                // Listed but not on this host: it holds nothing under a SID
                // anyone has, and only its own sites cannot start.
                if (e.missing && name !== account) continue;
                throw e;
            }
            const known = all[fold(name)];
            // Made again under the same name, it is another account.
            if (!known || known.sid !== sid) unknown.push([name, sid]);
        }
        if (unknown.length) {
            const found = await scan(unknown.map(([, sid]) => sid), projectDir, acl);
            for (const [name, sid] of unknown) all[fold(name)] = { sid, projects: found.get(sid) };
            write(all);
        }

        const rel = toRecord(projectDir);
        const me = all[fold(account)];
        const stale = [];
        for (const [name, record] of Object.entries(all)) {
            for (const p of record.projects) {
                if ((record === me) !== (fold(p) === fold(rel))) stale.push({ name, record, p });
            }
        }
        const ended = new Set();
        for (const { name, record, p } of stale) {
            const dir = fromRecord(p);
            if (fs.existsSync(dir)) {
                if (!ended.has(name)) await end(name).catch((e) => { if (!e.missing) throw e; });
                ended.add(name);
                // A deployment of that project can rename a release meanwhile.
                for (let left = 2; ; left--) {
                    try {
                        await free(dir, record.sid);
                        break;
                    } catch (e) {
                        if (!left) throw e;
                        await new Promise((r) => setTimeout(r, 500));
                    }
                }
                log(`[Deploy] ${name} no longer has any right on ${p}`);
            }
            record.projects = record.projects.filter((q) => q !== p);
            write(all);
        }
        if (!holds(me, rel)) {
            // Written before the first right is given: a crash leaves a name
            // too many, never one too few.
            me.projects.push(rel);
            write(all);
        }
    } catch (e) {
        throw Object.assign(new Error(`could not take back the rights of site accounts before starting as ${account}: ${e.message}`),
            { code: 'runtime_acl_failed' });
    }
}

const busy = new Map();

/**
 * Runs `job` alone among those that use `account` outside a site: ending all
 * its processes must not cut short the removal of a deleted project.
 */
function exclusive(account, job) {
    const key = fold(account);
    const mine = (busy.get(key) || Promise.resolve()).then(job);
    const settled = mine.catch(() => { });
    busy.set(key, settled);
    settled.then(() => { if (busy.get(key) === settled) busy.delete(key); });
    return mine;
}

module.exports = { choose, claim, release, exclusive, targetsBelow, foldersOf, _read: read };
