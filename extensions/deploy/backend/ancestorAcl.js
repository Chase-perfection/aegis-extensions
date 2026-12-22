/**
 * Lets a site or build account cross the folders above its own.
 *
 * The data root grants nothing to local accounts. A site account has read and
 * execute on its published folder and modify on its `data\` and run home
 * (runtime.js), a build account full control on its workspace (builder.js), and
 * nothing on the folders between those and the root. Windows lets any account
 * walk through a folder it cannot open, but Node does not stop there: it
 * resolves a module path with an `lstat` of every parent, and on a parent that
 * refuses to show its attributes a site cannot even load its entry point.
 *
 * So each parent under the root gets one entry per account: traverse, read
 * attributes and synchronize (`(X,RA,S)`), on that folder only.
 *  - Never list (`RD`) and never inherited: the account reaches its own folders
 *    and cannot list the folders beside them.
 *  - Synchronize, because opening a folder for its attributes asks for it, and
 *    so does making it the current directory: without it both are refused
 *    (tests/ancestorAcl.test.js, on NTFS). It reads no data.
 *  - By SID, from the local account database only: the hosts are localised,
 *    and a name that no longer exists locally must not resolve to a domain
 *    account of the same name.
 *
 * Added, never removed, and asked for on every start and build. A process
 * writes it once per folder and account, the folder identified by its file id,
 * so a boot with many sites does not rewrite the same DACL once per site, and a
 * folder removed and made again under the same name gets its entry back. The
 * installer rewrites the root's DACL on each update, which drops the entry on
 * the root, with the service stopped: the next process writes it again.
 *
 * One icacls at a time: two writes on the same DACL at once can each read it
 * before the other writes, and the second then drops the first one's entry.
 *
 * A folder outside the root is left alone, with a log line: it is not under the
 * installer's DACL and keeps what its own parent gives.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');

const machineStore = require('./machineStore');

const TRAVERSE = '(X,RA,S)';
const ACCOUNT_NAME_RE = /^[A-Za-z0-9._-]{1,20}$/;
// A local or domain account. A group or a well-known principal (Users is
// S-1-5-32-545, SYSTEM S-1-5-18) is never what a site runs as.
const ACCOUNT_SID_RE = /^S-1-5-21-\d+(-\d+)+$/;

let sids = new Map();
let granted = new Map();
let queue = Promise.resolve();
let reported = new Set();

function fail(message, cause) {
    const detail = cause ? String(cause.stderr || cause.stdout || cause.message || cause).trim() : '';
    return Object.assign(new Error(detail ? `${message}: ${detail}` : message), { code: 'traverse_acl_failed' });
}

/** The data root: the folder holding the machine store, so one source of truth with it. */
function dataRoot() {
    return path.dirname(machineStore.storeDir());
}

/**
 * The parents of `target`, from its own up to `root` included, never above.
 * Empty when `target` is not strictly under `root`. `p` is a path flavour, so
 * the Windows rules can be tested anywhere.
 */
function ancestorsWithin(target, root, p = path) {
    const fold = p.sep === '\\' ? (s) => s.toLowerCase() : (s) => s;
    const r = p.resolve(root);
    const t = p.resolve(target);
    const prefix = fold(r.endsWith(p.sep) ? r : r + p.sep);
    if (!fold(t).startsWith(prefix) || fold(t) === fold(r)) return [];
    const out = [];
    let dir = p.dirname(t);
    for (;;) {
        out.push(dir);
        if (fold(dir) === fold(r)) return out;
        dir = p.dirname(dir);
    }
}

/**
 * The icacls arguments for one parent. `/L`: a link is never followed to its
 * target. No `/C`: with it, icacls exits 0 on a folder it could not write, and
 * the failure would be remembered as done.
 */
function traverseArgs(dir, sid) {
    if (!ACCOUNT_SID_RE.test(sid)) throw fail(`not an account SID: ${sid}`);
    return [dir, '/grant', `*${sid}:${TRAVERSE}`, '/L', '/Q'];
}

/** From System32 and not from PATH, which can hold a planted icacls.exe. */
function system32(relative) {
    const root = process.env.SystemRoot || process.env.windir;
    if (!root) throw fail(`cannot locate ${relative}: SystemRoot is not set`);
    return path.join(root, 'System32', relative);
}

/** execFile, looked up at each call so a test that replaces it is obeyed. */
function defaultRun(file, args, options) {
    return new Promise((resolve, reject) => {
        childProcess.execFile(file, args, Object.assign({ windowsHide: true }, options), (err, stdout, stderr) => {
            if (err) reject(Object.assign(err, { stdout, stderr }));
            else resolve(String(stdout || ''));
        });
    });
}

/**
 * The SID of a local account, by `Get-LocalUser`: the local account database
 * only, and a cmdlet, so it runs where PowerShell is in constrained language
 * mode. The name goes through the environment, never the command line. One
 * lookup per name, shared by every caller that asks while it runs; a failure is
 * forgotten so the next start asks again.
 */
function accountSid(name, { run = defaultRun } = {}) {
    if (typeof name !== 'string' || !ACCOUNT_NAME_RE.test(name)) {
        return Promise.reject(fail(`not a local account name: ${JSON.stringify(name)}`));
    }
    if (sids.has(name)) return sids.get(name);
    const lookup = (async () => {
        let out;
        try {
            out = await run(system32('WindowsPowerShell\\v1.0\\powershell.exe'), [
                '-NoProfile', '-NonInteractive', '-Command',
                'try { (Get-LocalUser -Name $env:AEGIS_SID_NAME -ErrorAction Stop).SID.Value } '
                + 'catch { if ($_.FullyQualifiedErrorId -like "UserNotFound*") { "missing" } else { throw } }'
            ], { env: Object.assign({}, process.env, { AEGIS_SID_NAME: name }) });
        } catch (e) {
            throw fail(`cannot find the local account ${name}`, e);
        }
        const sid = String(out).trim();
        if (sid === 'missing') throw Object.assign(fail(`cannot find the local account ${name}`), { missing: true });
        if (!ACCOUNT_SID_RE.test(sid)) throw fail(`no account SID for ${name}`, sid || 'empty answer');
        return sid;
    })();
    sids.set(name, lookup);
    lookup.catch(() => { if (sids.get(name) === lookup) sids.delete(name); });
    return lookup;
}

function serial(job) {
    const result = queue.then(job);
    queue = result.catch(() => {});
    return result;
}

/** The folder's file id and creation time, or null when it cannot be read. */
function identity(dir) {
    try {
        const st = fs.statSync(dir, { bigint: true });
        return `${st.ino}:${st.birthtimeNs}`;
    } catch {
        return null;
    }
}

function grantOne(dir, sid, run) {
    const id = identity(dir);
    const key = id && `${dir.toLowerCase()}|${sid}|${id}`;
    if (key && granted.has(key)) return granted.get(key);
    const write = serial(() => run(system32('icacls.exe'), traverseArgs(dir, sid), {}));
    if (key) {
        granted.set(key, write);
        write.catch(() => { if (granted.get(key) === write) granted.delete(key); });
    }
    return write;
}

/**
 * Gives `account` the traverse entry on every parent of `targets` under the
 * data root, from the root down. Rejects with `code: 'traverse_acl_failed'`.
 */
async function grantTraverse(targets, account, { run = defaultRun, root, platform = process.platform, log = console.warn } = {}) {
    if (platform !== 'win32') return;
    const top = root || dataRoot();
    // The root may itself be a junction (the operator's choice): a target
    // named by its real path, as a release behind `current` is, has its
    // parents under the real root.
    let realTop = null;
    try { realTop = fs.realpathSync.native(top); } catch { /* the lexical form is all there is */ }
    const isTop = (dir) => [top, realTop].some((r) => r && dir.toLowerCase() === path.resolve(r).toLowerCase());
    const seen = new Map();
    for (const target of targets) {
        let parents = ancestorsWithin(target, top);
        if (!parents.length && realTop) parents = ancestorsWithin(target, realTop);
        if (!parents.length && !reported.has(target)) {
            reported.add(target);
            log(`[Deploy] ${target} is not under the data root ${top}: no traverse entry set on its parents`);
        }
        for (const dir of parents) seen.set(dir.toLowerCase(), dir);
    }
    if (!seen.size) return;

    const parents = [...seen.values()].sort((a, b) => a.length - b.length);
    // `/L` keeps icacls off a link in the last component only. A parent below
    // the root that is a junction or a link would carry the entry to wherever
    // it points, so nothing is written. The root itself is the operator's
    // choice and may be one.
    // By real path, not `lstat`, which does not read every mount point as a
    // link. A parent that is one is a fault of the host, not of an account.
    for (const dir of parents) {
        if (isTop(dir)) continue;
        if (!require('./build/symlinkGuard').isPlainDir(dir)) {
            log(`[Deploy] ${dir} is a link: no traverse entry set for ${account}`);
            throw Object.assign(fail(`could not let ${account} cross ${dir}: it is a link`), { linked: true });
        }
    }
    const sid = await accountSid(account, { run });
    for (const dir of parents) {
        try {
            await grantOne(dir, sid, run);
        } catch (e) {
            throw fail(`could not let ${account} cross ${dir}`, e);
        }
    }
}

/** Test seam: forget every SID, entry and log line this process remembers. */
function _reset() {
    sids = new Map();
    granted = new Map();
    queue = Promise.resolve();
    reported = new Set();
}

module.exports = { dataRoot, ancestorsWithin, traverseArgs, accountSid, grantTraverse, TRAVERSE, _reset };
