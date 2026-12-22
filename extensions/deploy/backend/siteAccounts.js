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

/** The folders of a project a site account may have an entry on. */
function foldersOf(projectDir) {
    return [
        ...subfolders(projectDir).filter((d) => /^(data|current|data\.legacy-.*)$/.test(path.basename(d))),
        ...subfolders(path.join(projectDir, 'run-home')), ...subfolders(path.join(projectDir, 'releases'))
    ];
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
        const here = new Set();
        for (const dir of foldersOf(project)) {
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

/** icacls on `target` alone, from System32. No `/C`: it exits 0 on what it could not change. */
function icacls(target, args) {
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe');
    return new Promise((resolve, reject) => {
        childProcess.execFile(exe, [path.toNamespacedPath(target), ...args, '/L', '/Q'], { windowsHide: true },
            (err, stdout, stderr) => (err ? reject(new Error(String(stderr || stdout || err.message).trim().split(/\r?\n/)[0])) : resolve()));
    });
}

/**
 * Gives to the service everything `dirs` (`{ path, except }`) hold, with no access list of its own
 * (build/take-back.ps1). Not icacls, which cannot open what an account closed
 * to everyone else, even as SYSTEM.
 */
function takeBack(dirs) {
    const env = { AEGIS_TAKE_BACK: JSON.stringify(dirs) };
    for (const name of ['SystemRoot', 'windir', 'PATH', 'Path', 'TEMP', 'TMP', 'ComSpec', 'ProgramData', 'PSModulePath']) {
        if (process.env[name] !== undefined) env[name] = process.env[name];
    }
    return new Promise((resolve, reject) => {
        childProcess.execFile('pwsh', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'build', 'take-back.ps1')],
            { env, windowsHide: true }, (err, stdout, stderr) => (err
                ? reject(new Error(String(stderr || err.message).trim().split(/\r?\n/)[0])) : resolve(Number(stdout))));
    });
}

/**
 * Takes from `sid` everything it holds in a project nothing runs in.
 *
 * Only then: the walk changes what it lists. The entry of each folder goes first, then what the folder holds
 * is given to the service and inherits its list again. That drops what the
 * account set on its own files, and the entries an earlier release wrote on
 * every file. The keep file of a pinned `data` is left closed as it is; one
 * the account made itself goes like the rest.
 */
async function release(projectDir, sid, { run = icacls, give = takeBack, store = require('./projectStore') } = {}) {
    const dirs = foldersOf(projectDir);
    for (const dir of dirs) await run(dir, ['/remove', `*${sid}`]);
    // A link had its own entry removed, and is not entered.
    const plain = dirs.filter((dir) => guard.isPlainDir(dir));
    if (plain.length) await give(plain.map((dir) => ({ path: dir, except: store.isPinnedDir(dir) ? store.KEEP_FILE : null })));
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

module.exports = { choose, claim, release, exclusive, _read: read };
