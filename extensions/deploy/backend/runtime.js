/**
 * Long-running application processes: the node runtime.
 *
 * Everything else in this extension serves files. A project that needs server
 * rendering, API routes or middleware needs a process running its code on this
 * machine, and this machine is a domain's audit server. So this module is behind
 * two locks that nothing else here has:
 *
 * `AEGIS_DEPLOY_RUNTIME=1` on the host, which is a change-management decision
 * and not a form field, exactly like `AEGIS_DEPLOY_ENABLED`. And
 * `AEGIS_RUNTIME_ACCOUNTS`, the restricted local accounts a server process runs
 * as -- separate names from the build accounts, because a build borrows a slot
 * for two minutes and a runtime holds one until the project is deleted. Sharing
 * the pool would mean one SSR project starving every build on the install.
 *
 * The isolation is the one the build sandbox already established: a restricted
 * local account, a Job Object with KILL_ON_JOB_CLOSE, no domain rights. The
 * process is a child of a pwsh that stays alive for its lifetime, so killing
 * pwsh takes the job and the server with it and nothing is orphaned under an
 * account nobody looks at.
 *
 * The swap is two slots, not one. A new version starts on the port the running
 * one is not using, answers a health check there, and only then becomes the
 * proxy's target. A single port would mean every push taking the site down for
 * as long as the application takes to boot, which for a Next.js server is
 * seconds an intranet user would notice. The outgoing process then stays, as
 * `draining`, for the visitors already on it (see DRAIN_IDLE_MS below).
 *
 * ponytail: no WebSocket upgrade, no streaming request bodies beyond what
 * `pipe` gives, two processes per project at most and no autoscaling. Each of
 * those is a second server on the same machine; ask before adding one.
 */

'use strict';

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const machineStore = require('./machineStore');
const hostTools = require('./build/hostTools');
const ancestorAcl = require('./ancestorAcl');
const siteAccounts = require('./siteAccounts');
const { makeSystemDir, removeTree } = require('./build/symlinkGuard');

const SCRIPT_PATH = path.join(__dirname, 'runtime', 'run-sandboxed-server.ps1');

/**
 * The internal port range, and how a project's slot maps into it.
 *
 * Derived from the site port rather than allocated, so nothing has to be stored
 * and two projects can never be handed the same one: a site port is already
 * unique across the install, and each gets two consecutive internal ports.
 * `AEGIS_SITES_PORT_BASE` moves the site range and this follows it.
 */
const DEFAULT_RUNTIME_BASE = 3200;

function runtimeBase() {
    return Number(process.env.AEGIS_RUNTIME_PORT_BASE || DEFAULT_RUNTIME_BASE);
}

/** How long an application gets to answer on its port before it is a failure. */
const HEALTH_TIMEOUT_MS = 60000;
const HEALTH_INTERVAL_MS = 500;

/** How long the outgoing process keeps serving after the new one took over. */
const DRAIN_MS = 5000;

/*
 * A deployment keeps the outgoing version for the people still on it.
 *
 * Killing it five seconds after the flip cut whoever was halfway through a form,
 * so a push had to wait for nobody to be using the site. Now the outgoing
 * process stays as `draining`: the proxy keeps sending it the visitors whose
 * affinity cookie names it, and new visitors go to the new version. It is
 * stopped once nobody has used it for DRAIN_IDLE_MS, or DRAIN_MAX_MS after the
 * flip whatever happens, which bounds what the machine holds.
 *
 * Two versions at most. A deployment that arrives while one is draining is
 * refused with `slot_busy` and waits (deployService); only a forced restart
 * (a rollback, "deploy now") stops the draining one first. A third process
 * would need a third internal port per site, and every port is the site's
 * resource, not this module's.
 */
const DRAIN_IDLE_MS = Number(process.env.AEGIS_DRAIN_IDLE_MS || 30 * 60 * 1000);
const DRAIN_MAX_MS = Number(process.env.AEGIS_DRAIN_MAX_MS || 8 * 60 * 60 * 1000);
const REAP_EVERY_MS = 60 * 1000;

/** The accounts a server process may run as. Empty means the runtime is off. */
function accounts() {
    return String(process.env.AEGIS_RUNTIME_ACCOUNTS || '')
        .split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Whether this host allows a process to run for a project at all.
 *
 * Both halves are the host's, not the tenant's. A tenant admin can tick every
 * box on the page and still not get a process on this server.
 */
function isEnabled() {
    return process.env.AEGIS_DEPLOY_RUNTIME === '1' && accounts().length > 0;
}

/**
 * The internal port for one site port and one slot.
 *
 * Two per site, laid out so that neither can collide with another project's or
 * with the site range itself.
 */
function portFor(sitePort, slot, sitesBase, range) {
    const base = Number(sitesBase || process.env.AEGIS_SITES_PORT_BASE || 3081);
    const width = Number(range || 100);
    const index = Number(sitePort) - base;
    if (!Number.isFinite(index) || index < 0 || index >= width) {
        throw Object.assign(new Error(`site port ${sitePort} is outside the site range`),
            { code: 'bad_site_port' });
    }
    return runtimeBase() + (index * 2) + (slot === 1 ? 1 : 0);
}

/** `<slug>/<projectId>` -> { slot, port, child, account, startedAt, proxyKey, sha }. */
const running = new Map();

/**
 * The start in progress of each project: `{ account, child, cancelled }`.
 *
 * `running` learns about a process once it answers, seconds later. At boot every
 * project starts at once, so without this two of them took the same account, and
 * the second one's firewall path replaced the first one's: that project could no
 * longer reach its database and stopped.
 */
const starting = new Map();

/** `<slug>/<projectId>` -> settles when the last `restart` asked for is over. */
const queue = new Map();

/** `<slug>/<projectId>` -> the outgoing version, plus `since` and `lastSeen`. */
const draining = new Map();

/** `<slug>/<projectId>` -> the processes `stop` killed, until they exited (`waitStopped`). */
const stopping = new Map();

function exited(child) {
    return typeof child.exitCode === 'number' || Boolean(child.signalCode);
}

/** Kills `child` and remembers it for `waitStopped`. */
function killFor(k, child) {
    if (!child) return;
    try { child.kill(); } catch (_) { /* already gone */ }
    if (typeof child.once !== 'function') return;
    if (exited(child)) return;
    const list = stopping.get(k) || [];
    list.push(child);
    stopping.set(k, list);
    // Forgotten once it exits, awaited or not: a stop with no waitStopped
    // after it must not keep the process object.
    child.once('exit', () => {
        const left = (stopping.get(k) || []).filter((c) => c !== child);
        if (left.length) stopping.set(k, left);
        else stopping.delete(k);
    });
}

/** Called with (slug, projectId) when a draining version is stopped. */
const freeListeners = [];

function key(slug, projectId) {
    return `${slug}/${projectId}`;
}

/** The port the proxy should send this project's requests to, or null. */
function targetFor(slug, projectId) {
    const held = running.get(key(slug, projectId));
    return held ? held.port : null;
}

/**
 * Where one request goes: the port, the proxy key, and the version it reaches.
 *
 * `release` is the visitor's affinity cookie. When it names the draining
 * version, the visitor stays on it and the request counts as activity, unless
 * `background` says it is a poll and not a person. Any other value, or none,
 * reaches the active version.
 */
function targetForRequest(slug, projectId, opts) {
    const k = key(slug, projectId);
    const o = opts || {};
    const old = draining.get(k);
    if (o.release && old && old.sha && o.release === old.sha) {
        if (!o.background) old.lastSeen = Date.now();
        return { port: old.port, proxyKey: old.proxyKey, sha: old.sha, draining: true };
    }
    const held = running.get(k);
    return held ? { port: held.port, proxyKey: held.proxyKey, sha: held.sha || null, draining: false } : null;
}

/** The version new visitors get and the one still serving its own, for the page. */
function versions(slug, projectId) {
    const k = key(slug, projectId);
    const held = running.get(k);
    const old = draining.get(k);
    return {
        active: held ? (held.sha || null) : null,
        draining: old ? { sha: old.sha || null, since: old.since, lastSeen: old.lastSeen } : null
    };
}

function isRunning(slug, projectId) {
    return running.has(key(slug, projectId));
}

/** When the process now serving started, or null when there is none. */
function startedAt(slug, projectId) {
    const held = running.get(key(slug, projectId));
    return held ? held.startedAt : null;
}

function isDraining(slug, projectId) {
    return draining.has(key(slug, projectId));
}

/** Registers `fn(slug, projectId)`, called each time a draining version stops. */
function onSlotFree(fn) {
    freeListeners.push(fn);
}

function stopDraining(k, why) {
    const old = draining.get(k);
    if (!old) return false;
    draining.delete(k);
    try { old.child.kill(); } catch (_) { /* already gone */ }
    if (why) console.log(`[Deploy] ${k}: ${String(old.sha || '').slice(0, 8)} stopped (${why})`);
    const cut = k.indexOf('/');
    const slug = k.slice(0, cut);
    const projectId = k.slice(cut + 1);
    freeListeners.forEach((fn) => {
        try { fn(slug, projectId); } catch (e) { console.warn(`[Deploy] ${k}: after drain: ${e.message}`); }
    });
    return true;
}

/**
 * Stops every draining version nobody uses any more. Takes `now` so the
 * thresholds are testable without waiting thirty minutes.
 */
function reap(now) {
    const t = now === undefined ? Date.now() : now;
    Array.from(draining.entries()).forEach(([k, old]) => {
        if (t - old.lastSeen >= DRAIN_IDLE_MS) stopDraining(k, 'idle');
        else if (t - old.since >= DRAIN_MAX_MS) stopDraining(k, 'held too long');
    });
}

let reaper = null;
function ensureReaper() {
    if (reaper) return;
    reaper = setInterval(() => reap(), REAP_EVERY_MS);
    if (reaper.unref) reaper.unref();
}

/**
 * An account for this project, chosen and held.
 *
 * By position rather than from a queue: a runtime keeps its account until the
 * project is deleted, so a pool with a `borrow` that blocks would queue a
 * deployment forever behind a project that is simply still running. The count of
 * node projects an install can hold is the count of accounts it was given, and
 * the refusal says so.
 *
 * Among the free ones, the account that already holds rights on `projectDir`
 * first (siteAccounts.js): a restart then moves no right.
 */
function accountFor(slug, projectId, projectDir) {
    const k = key(slug, projectId);
    const held = running.get(k);
    if (held) return held.account;
    if (starting.has(k)) return starting.get(k).account;

    const names = accounts();
    const taken = new Set([...Array.from(running.values()).map((r) => r.account), ...Array.from(starting.values()).map((s) => s.account)]);
    const free = siteAccounts.choose(names.filter((name) => !taken.has(name)), projectDir);
    if (!free) {
        throw Object.assign(
            new Error(`every runtime account is in use (${names.length} configured)`),
            { code: 'no_runtime_account' });
    }
    return free;
}

/** Whether something is answering HTTP on this port. Any status counts. */
function health(port, timeoutMs) {
    return new Promise((resolve) => {
        const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: timeoutMs || 2000 }, (res) => {
            res.resume();
            resolve(true);
        });
        req.on('timeout', () => { req.destroy(); resolve(false); });
        req.on('error', () => resolve(false));
    });
}

/** Polls until the application answers, or gives up. */
async function waitHealthy(port, { timeoutMs, intervalMs, alive, sleep } = {}) {
    const deadline = Date.now() + (timeoutMs || HEALTH_TIMEOUT_MS);
    const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    while (Date.now() < deadline) {
        if (alive && !alive()) return false;      // the process died: no point waiting
        if (await health(port, 2000)) return true;
        await wait(intervalMs || HEALTH_INTERVAL_MS);
    }
    return false;
}

/**
 * Starts one server process. Resolves once it is answering on its port.
 *
 * `spawn` is injected so the flip below is testable without pwsh, a restricted
 * account or an application: production passes `spawnSandboxed`, the tests pass
 * a stub that starts a plain `http` server.
 */
async function startProcess({ dir, account, startCmd, port, env, spawn, report, dataDir, proxyKey, keepPorts }) {
    const say = report || { stage() { }, log() { } };
    const child = await (spawn || spawnSandboxed)({ dir, account, startCmd, port, env, dataDir, proxyKey, keepPorts: keepPorts || [] });

    let exited = false;
    let exitInfo = null;
    child.on('exit', (code, signal) => {
        exited = true;
        exitInfo = `exit ${code === null ? signal : code}`;
    });
    if (child.stdout) child.stdout.on('data', (b) => say.log(String(b)));
    if (child.stderr) child.stderr.on('data', (b) => say.log(String(b)));

    const healthy = await waitHealthy(port, { alive: () => !exited });
    if (!healthy || exited) {
        try { child.kill(); } catch (_) { /* already gone */ }
        throw Object.assign(
            new Error(exited
                ? `the start command stopped before answering on port ${port} (${exitInfo})`
                : `nothing answered on port ${port} within ${Math.round(HEALTH_TIMEOUT_MS / 1000)}s`),
            { code: exited ? 'start_failed' : 'unhealthy' });
    }
    return child;
}

/**
 * Puts a new version of a project's server behind its port.
 *
 * The order is what makes a push not drop requests: start the new process on the
 * free slot, wait for it to answer, move the proxy, then drain and kill the old
 * one. A new process that never answers leaves the old one exactly where it was
 * and throws, so the deployment fails with the site still up.
 *
 * One at a time per project: two at once would both pick the free slot, and a
 * deployment can arrive while `keepRunning` is putting the process back.
 */
function restart(args) {
    const k = key(args.slug, args.project.id);
    const before = queue.get(k);
    const run = before ? before.then(() => restartNow(args)) : restartNow(args);
    const over = run.then(() => {}, () => {}).then(() => {
        if (queue.get(k) === over) queue.delete(k);
    });
    queue.set(k, over);
    return run;
}

async function restartNow({ slug, project, dir, startCmd, env, spawn, report, drainMs, dataDir, prepare, sha, keep, force }) {
    if (!isEnabled()) {
        throw Object.assign(new Error('the node runtime is not enabled on this host'),
            { code: 'runtime_disabled' });
    }
    const k = key(slug, project.id);
    // Two versions at most. A deployment that would keep the outgoing one
    // while another still drains waits for it; anything else -- a rollback, a
    // forced deployment, a restart that does not keep -- stops it first.
    if (draining.has(k)) {
        if (keep && !force) {
            const old = draining.get(k);
            throw Object.assign(
                new Error(`${String(old.sha || 'the previous version').slice(0, 8)} is still serving its visitors`),
                { code: 'slot_busy' });
        }
        stopDraining(k, 'replaced');
    }
    const previous = running.get(k) || null;
    const slot = previous && previous.slot === 0 ? 1 : 0;
    const port = portFor(project.port, slot);
    const account = accountFor(slug, project.id, projectDirOf(dir));
    const start = { account, child: null, cancelled: false };
    starting.set(k, start);
    try {
        return await startOn({ k, start, slug, project, dir, startCmd, env, spawn, report, drainMs, dataDir, prepare, sha, keep, previous, slot, port, account });
    } finally {
        starting.delete(k);
    }
}

/** The rest of `restart`, once its account is reserved. */
async function startOn({ k, start, slug, project, dir, startCmd, env, spawn, report, drainMs, dataDir, prepare, sha, keep, previous, slot, port, account }) {
    const proxyKey = crypto.randomBytes(32).toString('base64url');

    // What the host has to hold for this account before the process exists,
    // which today is the firewall path to the project's database
    // (`storageNetwork.js`). Here and not at the callers, because the account
    // is only known here, and it can differ from the one this project held
    // before the service restarted. A failure is logged and the start goes
    // on: a process that cannot reach what it needs stops at boot, and the
    // health check below is what turns that into a refused deployment.
    if (prepare) {
        try {
            await prepare(account);
        } catch (e) {
            console.warn(`[Deploy] ${slug}: ${project.id} could not prepare ${account}: ${e.message}`);
        }
    }

    const child = await startProcess({
        dir, account, startCmd, port, env, report, dataDir, proxyKey,
        // The outgoing version still writes its log, by port (prepareRunLog).
        keepPorts: previous ? [previous.port] : [],
        // Held from its first instant, so `stop` reaches a process that has
        // not answered yet.
        spawn: async (opts) => {
            start.child = await (spawn || spawnSandboxed)(opts);
            if (start.cancelled) killFor(k, start.child);
            return start.child;
        }
    });
    if (start.cancelled) {
        try { child.kill(); } catch (_) { /* already gone */ }
        throw Object.assign(new Error('stopped while it was starting'), { code: 'start_cancelled' });
    }

    running.set(k, { slot, port, child, account, startedAt: Date.now(), proxyKey, sha: sha || null });
    // A process that stops by itself is no longer the one to send requests to.
    // `stop` and a newer version take the entry away first, so this says
    // nothing about those. `keepRunning` starts it again.
    child.once('exit', (code, signal) => {
        const held = running.get(k);
        if (!held || held.child !== child) return;
        running.delete(k);
        console.error(`[Deploy] ${k}: the application stopped (exit ${code === null ? signal : code})`);
    });

    if (previous && keep) {
        const now = Date.now();
        draining.set(k, Object.assign({}, previous, { since: now, lastSeen: now }));
        ensureReaper();
    } else if (previous) {
        // Killed on a timer, not at once: a request the old process is halfway
        // through answering is a page somebody is looking at.
        const grace = drainMs === undefined ? DRAIN_MS : drainMs;
        const finish = () => { try { previous.child.kill(); } catch (_) { } };
        if (grace > 0) {
            const timer = setTimeout(finish, grace);
            if (timer.unref) timer.unref();
        } else {
            finish();
        }
    }
    return { port, slot };
}

/** Stops a project's process, if it has one. */
function stop(slug, projectId) {
    const k = key(slug, projectId);
    // The draining version goes too: a project that is stopped or deleted
    // must not keep a process on the machine for its last visitors.
    const hadOld = draining.has(k);
    if (hadOld) {
        killFor(k, draining.get(k).child);
        draining.delete(k);
    }
    // One that has not answered yet would otherwise come up after this.
    const start = starting.get(k);
    if (start) {
        start.cancelled = true;
        killFor(k, start.child);
    }
    const held = running.get(k);
    if (!held) return hadOld;
    running.delete(k);
    killFor(k, held.child);
    return true;
}

/**
 * Settles once every process `stop` killed for the project has exited:
 * `{ timedOut: false }`, or `{ timedOut: true }` after `ms` (thirty seconds). A kill is a
 * request; a deleted project's folder is moved and its account's files are
 * removed only once nothing of it runs any more.
 */
function waitStopped(slug, projectId, ms = 30000) {
    const k = key(slug, projectId);
    const alive = (stopping.get(k) || []).filter((c) => !exited(c));
    if (!alive.length) {
        stopping.delete(k);
        return Promise.resolve({ timedOut: false });
    }
    return new Promise((resolve) => {
        let left = alive.length;
        const timer = setTimeout(() => resolve({ timedOut: true }), ms);
        for (const child of alive) {
            child.once('exit', () => {
                left -= 1;
                if (left) return;
                clearTimeout(timer);
                resolve({ timedOut: false });
            });
        }
    });
}

/**
 * Starts pwsh, which creates the Job Object and starts the application inside
 * it.
 *
 * The account password goes through this process's environment and never a
 * command line, same as the build launcher. The application's own variables go
 * the same way, as one JSON blob, and pwsh drops both from its own environment
 * before it starts anything.
 */
/** icacls off the event loop. Rejects on a non-zero exit, as execFileSync threw. */
function icacls(args) {
    return new Promise((resolve, reject) => {
        execFile('icacls', args, { windowsHide: true }, (err) => (err ? reject(err) : resolve()));
    });
}

/**
 * Lets the runtime account read the folder it is about to run in.
 *
 * The build sandbox never needed this: a build runs in a workspace under
 * ProgramData that `Create-BuildAccounts.ps1` already gave the account an ACL
 * on. A server process runs in the tenant's published folder, which belongs to
 * SYSTEM and which no restricted account can even list, so `Process.Start`
 * fails with access denied before the application gets a chance to boot.
 *
 * Read and execute, inherited, and never write: the process serves this folder
 * and has no business changing it. Aegis replaces it wholesale on the next
 * deployment.
 *
 * Idempotent, so it runs on every start rather than being remembered anywhere:
 * `icacls /grant` on a right the account already has is a no-op, and a folder
 * that was replaced by a publish has lost the grant the last one had.
 *
 * Set on the folder itself and carried to what it holds by inheritance, never
 * written entry by entry. `/T` goes through a junction, `/L` or not, and a
 * link left in a release, or placed by a site in a folder it writes, would
 * take the account's right to whatever it points to. `/L` makes a grant on a
 * junction land on the junction. No `/C`: on one folder it would only hide a
 * failure, and a folder that is not there exits 0 with it.
 */
async function grantAccess(dir, account) {
    if (process.platform !== 'win32') return;
    try {
        // Not execFileSync: Windows still visits every entry of the release
        // to carry the inherited right, node_modules included, and on a
        // 14,000-file site that held the backend for a minute at every start,
        // which an operator met as a frozen dashboard after opening a network
        // address or saving a variable.
        await icacls([dir, '/grant', `${account}:(OI)(CI)(RX)`, '/L', '/Q']);
    } catch (e) {
        throw Object.assign(
            new Error(`could not give ${account} read access to ${dir}: ${e.message}`),
            { code: 'runtime_acl_failed' });
    }
}

/**
 * Lets the runtime account write the one folder it is allowed to write.
 *
 * A second grant rather than widening the one above, because the asymmetry is
 * the point. The process reads what it serves and cannot change it: a process
 * that can rewrite `current/` is a process that can serve something nobody
 * deployed. It writes `data/` and nothing else.
 *
 * Modify and not full control: the account writes its files and does not get to
 * rewrite the ACL that constrains it.
 *
 * On the folder alone, as grantAccess, and for the same reason: the account
 * writes here, so a junction to another organisation's folder can be waiting
 * in it.
 *
 * The build accounts get neither grant here. A build runs `npm install`, which
 * executes arbitrary scripts from a branch's whole dependency tree, and that is
 * the threat the sandbox pool exists for.
 */
async function grantData(dir, account) {
    if (process.platform !== 'win32') return;
    try {
        await icacls([dir, '/grant', `${account}:(OI)(CI)(M)`, '/L', '/Q']);
    } catch (e) {
        throw Object.assign(
            new Error(`could not give ${account} write access to ${dir}: ${e.message}`),
            { code: 'runtime_acl_failed' });
    }
}

/**
 * The runtime account's writable profile for one slot: TEMP, APPDATA, package
 * caches and the process's log.
 *
 * A sibling of `current/`, which the account may only read, and one per port
 * because the outgoing and incoming versions of a push run side by side for a
 * few seconds and must not share a log file.
 */
function homeDirFor(dir, port) {
    return path.join(projectDirOf(dir), 'run-home', String(port));
}

/**
 * A process runs from `releases/<sha>` (see cloner.stageRelease), whose parent
 * is `releases/` and not the project. Its home and its log stay beside
 * `current/` either way, so a release folder holds only the release.
 */
function projectDirOf(dir) {
    const parent = path.dirname(dir);
    return path.basename(parent) === 'releases' ? path.dirname(parent) : parent;
}

const RUN_LOG_RE = /^\d+\.log$/;

/**
 * The log pwsh writes for a site on `port`: `<project>\run-logs\<port>.log`.
 *
 * pwsh runs as SYSTEM and opens that file itself, so the folder is one only
 * SYSTEM and Administrators open (makeSystemDir), never the home the site
 * account writes, where a link sent SYSTEM's write anywhere. What was there
 * under this port's name goes first, a link without what it points to, and
 * so do the logs of ports no version runs on any more. `keepPorts` are the
 * ports of versions still serving.
 */
async function prepareRunLog(projectDir, port, { keepPorts = [] } = {}) {
    const dir = makeSystemDir(path.join(projectDir, 'run-logs'));
    const keep = new Set(keepPorts.map((p) => `${p}.log`));
    for (const name of fs.readdirSync(dir)) {
        if (!RUN_LOG_RE.test(name) || keep.has(name)) continue;
        await removeTree(path.join(dir, name), { why: 'system-only' });
    }
    return path.join(dir, `${port}.log`);
}

/**
 * A home made here, before the account has any right on it, gets the
 * profile folders the sandbox points TEMP and APPDATA at. Made by SYSTEM in a
 * folder no account writes yet; an existing home is the account's, and is
 * not walked: the start command makes what is missing itself, as the account
 * (Format-SandboxCommandLine).
 */
function makeHome(homeDir) {
    if (fs.existsSync(homeDir)) return;
    fs.mkdirSync(path.dirname(homeDir), { recursive: true });
    fs.mkdirSync(homeDir);
    for (const sub of ['Temp', 'AppData', path.join('AppData', 'Roaming'), path.join('AppData', 'Local')]) {
        fs.mkdirSync(path.join(homeDir, sub));
    }
}

/**
 * Where `dir` really is, refused unless it stays in its own project.
 *
 * `current` is a junction onto `releases\<sha>`, so following it is normal.
 * A folder a build or a branch could have turned into a link may point
 * anywhere under the data root, another tenant's sites included, and the
 * entries granted next would land there. So the real folder must be `dir`
 * itself or sit under this project's `releases\`; anything else stops the
 * start before a single entry is written. A folder that cannot be resolved is
 * granted as given, as before.
 *
 * The folder is returned spelled from `dir`'s project, not as the real path:
 * resolving also expands a short (8.3) name or a data root that is a
 * junction, and the real spelling would no longer read as under the data
 * root, so the parents of the release would get no traverse entry. Both name
 * the same folders once the containment above holds.
 */
function servedFolder(dir) {
    const parent = path.dirname(dir);
    const projectDir = path.basename(parent) === 'releases' ? path.dirname(parent) : parent;
    let real;
    let realProject;
    try {
        real = fs.realpathSync.native(dir);
        realProject = fs.realpathSync.native(projectDir);
    } catch (_) {
        return dir;
    }
    const fold = (p) => p.toLowerCase();
    const itself = path.join(realProject, path.relative(projectDir, dir));
    const releases = path.join(realProject, 'releases') + path.sep;
    if (fold(real) === fold(itself)) return dir;
    if (fold(real).startsWith(fold(releases))) return path.join(projectDir, path.relative(realProject, real));
    console.warn(`[Deploy] ${dir} leads to ${real}, outside its project's releases: not started, no right granted`);
    throw Object.assign(new Error(`${dir} leads outside its project (${real})`), { code: 'runtime_acl_failed' });
}

/**
 * A `data` made before the keep file is pinned at a cold start only: during
 * a push the outgoing version still writes it, and the account could not
 * move what that version holds open. Pinned at the next cold start, which
 * every update of Aegis is (the service restarts).
 */
async function pinBeforeStart({ dataDir, account, keepPorts }, {
    pin = require('./projectStore').pinLegacyData,
    move = require('./build/launcher').moveAsAccount
} = {}) {
    if ((keepPorts || []).length) return 'running';
    const logDir = path.join(path.dirname(dataDir), 'pin-logs');
    try {
        return await pin({ dataDir, account, grant: grantData, move: (o) => move(Object.assign({ logDir }, o)) });
    } catch (e) {
        // A refusal keepRunning retries, like any other right it could not set.
        if (!e.code || !/_failed$|_unavailable$/.test(e.code)) {
            throw Object.assign(new Error(`could not pin ${dataDir}: ${e.message}`), { code: 'runtime_acl_failed' });
        }
        throw e;
    }
}

async function spawnSandboxed({ dir, account, startCmd, port, env, dataDir, proxyKey, keepPorts }) {
    require('./build/hostChecks').assertSafeHost('runtime_acl_failed');
    const secret = machineStore.getBuildAccountSecret(account);
    if (!secret) {
        throw Object.assign(
            new Error(`no stored password for runtime account ${account} -- run Create-BuildAccounts.ps1 for it`),
            { code: 'build_account_unconfigured' });
    }
    // Before anything of the project is touched, its data folder included.
    await require('./build/endAccount').settleAccounts(account,
        accounts().filter((a) => machineStore.getBuildAccountSecret(a)));
    // With a version still running, this was done when that one started.
    if (!(keepPorts || []).length) await siteAccounts.claim(account, projectDirOf(dir), accounts());

    const childEnv = {
        AEGIS_BUILD_ACCOUNT_SECRET: secret,
        AEGIS_BUILD_ENV_JSON: JSON.stringify(Object.assign({}, env, {
            // The convention every node framework reads. The application listens
            // on this and the proxy in siteServer.js sends to it.
            PORT: String(port),
            HOST: '127.0.0.1',
            NODE_ENV: (env && env.NODE_ENV) || 'production',
            AEGIS_PROXY_KEY: proxyKey,
            // Added here and not in `projectEnv.forBuild`, which is the
            // environment a build also reads. A build is untrusted code from a
            // branch; the path to the live data is not its business. Putting the
            // variable where only this spawn can reach it makes that structural
            // rather than a rule somebody has to remember.
            AEGIS_DATA_DIR: dataDir || '',
            // The Python install Deploy proposes is `pip install --target .`,
            // which puts packages at the site root. `python sub/app.py` puts
            // only `sub/` on sys.path, so the first third-party import failed
            // with ModuleNotFoundError although pip had installed it. The
            // project's own PYTHONPATH, if any, is kept after the root.
            PYTHONPATH: [dir, env && env.PYTHONPATH].filter(Boolean).join(path.delimiter)
        }))
    };
    for (const name of ['SystemRoot', 'windir', 'PATH', 'Path', 'TEMP', 'TMP', 'ComSpec', 'ProgramData', 'PSModulePath']) {
        if (process.env[name] !== undefined) childEnv[name] = process.env[name];
    }

    const homeDir = homeDirFor(dir, port);
    makeHome(homeDir);
    const logFile = await prepareRunLog(projectDirOf(dir), port, { keepPorts: keepPorts || [] });
    // The data root grants local accounts nothing, so the account also needs
    // to cross each folder above these: traverse, read attributes and
    // synchronize, on that folder only, never list (ancestorAcl.js). It lists
    // neither the root, nor `tenants\`, nor its own tenant. Asked on every
    // start, like the grants below: an update of Aegis rewrites the root and
    // drops the entry there. `current` is a junction onto a release, and Node
    // walks the folders above where it points, so those count too, but only
    // inside this project's own `releases\` (servedFolder).
    const real = servedFolder(dir);
    try {
        await ancestorAcl.grantTraverse([dir, real, homeDir, dataDir].filter(Boolean), account);
    } catch (e) {
        throw Object.assign(new Error(e.message), { code: 'runtime_acl_failed' });
    }
    // On the release it serves: a grant on the folder alone does not reach
    // through `current`. Then on `dir` itself when it is that junction.
    await grantAccess(real, account);
    if (real !== dir) await grantAccess(dir, account);
    await grantData(homeDir, account);
    if (dataDir) {
        await pinBeforeStart({ dataDir, account, keepPorts });
        await grantData(dataDir, account);
    }

    // `spawn` and not `execFile`: execFile buffers stdout for a callback and
    // kills the child once maxBuffer fills, and a server logs for as long as it
    // runs, so a chatty one was killed after its first megabyte of output.
    return spawn('pwsh', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', SCRIPT_PATH,
        '-WorkspaceDir', dir,
        '-AccountName', account,
        '-StartCmd', startCmd,
        '-HomeDir', homeDir,
        '-LogFile', logFile
    ], { windowsHide: true, env: hostTools.withToolPath(childEnv, hostTools.toolDirs()) });
}

module.exports = {
    isEnabled, accounts, portFor, targetFor, targetForRequest, isRunning, startedAt, restart, stop, waitStopped, health, waitHealthy,
    versions, isDraining, onSlotFree, reap, DRAIN_IDLE_MS, DRAIN_MAX_MS,
    accountFor, startProcess, spawnSandboxed, grantAccess, grantData, homeDirFor, prepareRunLog, pinBeforeStart,
    HEALTH_TIMEOUT_MS, DRAIN_MS, DEFAULT_RUNTIME_BASE, runtimeBase,
    // Test seam: the flip is about which process the proxy points at, and a
    // test cannot reach that state without starting two of them.
    _running: running,
    _draining: draining,
    _stopping: stopping
};
