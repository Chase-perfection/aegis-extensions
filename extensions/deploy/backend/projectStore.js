/**
 * Per-tenant project records and the folders their sites live in.
 *
 * A JSON file rather than the `deployDb.js` the plan describes. The plan's
 * schema earns SQLite with deployments, logs and environment variables, none of
 * which exist yet; one static project per row does not. `machineStore.js`
 * already persists this way, so this is the pattern next door rather than a new
 * one. Deployment history is what should force the move to SQL.
 *
 * ponytail: single-process JSON store, no locking. Two simultaneous project
 * creations on one tenant could lose one record. Move to deployDb.js when
 * phase 3 adds deployments, and the concurrency comes free with it.
 *
 * Every path here is derived from `req.tenantPaths`, which core built with
 * `pathsFor(slug)`. Nothing in this file joins a tenant slug into a path
 * itself, which is the rule in the root CLAUDE.md.
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/**
 * A project id becomes a directory name and a URL segment, so it gets the same
 * shape as a tenant slug. `SLUG_RE` itself lives in core `paths.js` and is about
 * tenants; this is a deliberate copy, matching `EXT_ID_RE` in the loader.
 */
const PROJECT_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

/** `<tenant>/deploy/` holds the record file and every project's files. */
function deployRoot(tenantPaths) {
    return path.join(tenantPaths.root, 'deploy');
}

function storeFile(tenantPaths) {
    return path.join(deployRoot(tenantPaths), 'projects.json');
}

/** Where a project's served files live. `current` is what the site server reads. */
function projectDir(tenantPaths, id) {
    if (!PROJECT_ID_RE.test(id)) throw new Error(`invalid project id: ${id}`);
    return path.join(deployRoot(tenantPaths), 'sites', id);
}

function currentDir(tenantPaths, id) {
    return path.join(projectDir(tenantPaths, id), 'current');
}

/**
 * The one folder of a project that a deployment does not touch.
 *
 * Every other folder under `projectDir` is rebuilt or replaced: `current` is
 * renamed over by each clone, `staging` and `build-output` are cleared before
 * each one, `releases` holds copies of past clones. So an application with
 * anything to remember had nowhere to put it, and this is that place.
 *
 * A sibling and not a subfolder of `current`, which is the whole point: the
 * rename that makes a failed deployment harmless is also what would take a
 * database with it.
 *
 * A preview gets its own, because its id is its own. That is the answer we
 * want and not an accident: a branch nobody reviewed reads the `preview` and
 * `all` environment targets and never `production`, and the same sentence
 * applies to its data.
 */
function dataDir(tenantPaths, id) {
    return path.join(projectDir(tenantPaths, id), 'data');
}

/**
 * The file that keeps `data` from ever being empty. The site account has
 * Modify on `data` and could, once it is empty, turn it into a junction to
 * another organisation's folder while SYSTEM reads or writes there; NTFS
 * refuses a mount point on a folder that holds anything. Owned by SYSTEM, its
 * own protected list names no account, and Modify on `data` carries no
 * FILE_DELETE_CHILD: the account can neither remove, rename nor rewrite it.
 */
const KEEP_FILE = '.aegis-keep';

/**
 * Says `data` was pinned, beside it in the project folder, which no account
 * writes. Never read from `data` itself: before the update the account could
 * put a `.aegis-keep` of its own there, one it can remove. Holds the folder's
 * file id at pinning, so a `data` put back by hand is pinned again, and the
 * count of cancelled pinnings of a legacy folder.
 */
function pinFileOf(data) {
    return path.join(path.dirname(data), 'data.pin.json');
}

function readPinOf(data) {
    try {
        const pin = JSON.parse(fs.readFileSync(pinFileOf(data), 'utf8'));
        return pin && typeof pin === 'object' ? pin : null;
    } catch (_) {
        return null;
    }
}

function writePinOf(data, pin) {
    const file = pinFileOf(data);
    const tmp = `${file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(pin), { flag: 'wx' });
    fs.renameSync(tmp, file);
}

function readPin(tenantPaths, id) {
    return readPinOf(dataDir(tenantPaths, id));
}

function writePin(tenantPaths, id, pin) {
    writePinOf(dataDir(tenantPaths, id), pin);
}

function isPinned(tenantPaths, id) {
    return isPinnedDir(dataDir(tenantPaths, id));
}

/**
 * Whether `data` is pinned: the pin file names this very folder, and the keep
 * file is a plain file in it, by the folder's own listing.
 */
function isPinnedDir(dir) {
    const pin = readPinOf(dir);
    if (!pin || typeof pin.ino !== 'string') return false;
    try {
        if (String(fs.lstatSync(dir, { bigint: true }).ino) !== pin.ino) return false;
        const keep = fs.readdirSync(dir, { withFileTypes: true }).find((e) => e.name === KEEP_FILE);
        return !!(keep && keep.isFile() && !keep.isSymbolicLink());
    } catch (_) {
        return false;
    }
}

/**
 * The keep file in a `data` no account has a right on yet: made, given to
 * SYSTEM, its list cut to SYSTEM and Administrators (and the account the
 * backend runs as, when that is neither), then the pin written.
 */
function pinNewData(tenantPaths, id, deps) {
    pinNewDir(dataDir(tenantPaths, id), deps);
}

/** Closes the keep file of `dir` to every account but SYSTEM, Administrators and the service. */
function protectKeepFile(dir, { acl = require('./keyAcl') } = {}) {
    const keep = path.join(dir, KEEP_FILE);
    const me = acl.serviceSid();
    const entries = [
        { sid: acl.SYSTEM_SID, rights: 'F', inherit: false },
        { sid: acl.ADMINISTRATORS_SID, rights: 'F', inherit: false }
    ];
    if (me !== acl.SYSTEM_SID && me !== acl.ADMINISTRATORS_SID) entries.push({ sid: me, rights: 'F', inherit: false });
    if (me === acl.SYSTEM_SID) acl.setOwner(keep, acl.SYSTEM_SID);
    acl.exactDacl(keep, entries);
}

function pinNewDir(dir, { platform = process.platform, acl = require('./keyAcl'), attempts = 0 } = {}) {
    fs.writeFileSync(path.join(dir, KEEP_FILE), '', { flag: 'wx' });
    if (platform === 'win32') protectKeepFile(dir, { acl });
    writePinOf(dir, { ino: String(fs.lstatSync(dir, { bigint: true }).ino), attempts });
}

/** Pinnings of a legacy `data` cancelled before one is kept with what would not move. */
const PIN_CANCELS = 2;

/**
 * Pins a `data` made before the keep file, at a cold start: no process of the
 * project runs. SYSTEM writes nothing in the old folder; the site account
 * moves its own entries out of it.
 *
 * 1. `data` is renamed `data.legacy-<hex>` in the project folder, which no
 *    account writes; a rename does not follow the last component. Found to be
 *    a link once renamed, it is removed as one and nothing of it is moved.
 * 2. A new `data`, pinned from birth, given to the account (`grant`).
 * 3. `move` has the account move every entry across, dropping a
 *    `.aegis-keep` of its own; on one volume a move is a rename.
 * 4. Nothing left: the old folder goes (not recursively). Something left (a
 *    file the account made unmovable, or held open): the account moves it all
 *    back and the old folder is put back, unpinned, twice at most, then the
 *    pinned folder is kept and what stayed behind is left in
 *    `data.legacy-*`, never walked.
 *
 * Returns 'pinned', 'cancelled', 'pinned-with-residue', 'busy' (in use: the
 * next cold start tries) or 'left' (a folder aside from an earlier attempt
 * waits for an administrator).
 */
async function pinLegacyData({ dataDir: dir, account, move, grant, log = console.warn, beforeRename = async () => { }, rename = fs.renameSync, deps } = {}) {
    if (isPinnedDir(dir)) return 'pinned';
    const guard = require('./build/symlinkGuard');
    const attempts = (readPinOf(dir) || {}).attempts || 0;
    const fresh = async () => {
        fs.mkdirSync(dir);
        pinNewDir(dir, Object.assign({}, deps, { attempts }));
        if (grant) await grant(dir, account);
    };
    if (!fs.existsSync(dir) && !guard.entryIsLink(dir)) {
        await fresh();
        return 'pinned';
    }
    // A folder aside from an earlier attempt is an administrator's: moving
    // again would leave it behind unnamed.
    const aside = fs.readdirSync(path.dirname(dir)).filter((n) => n.startsWith('data.legacy-'));
    if (aside.length && attempts < PIN_CANCELS) {
        log(`[Deploy] ${dir} not pinned: ${aside.join(', ')} is still beside it, for an administrator`);
        return 'left';
    }
    const legacy = path.join(path.dirname(dir), `data.legacy-${crypto.randomBytes(16).toString('hex')}`);
    await beforeRename();
    try {
        rename(dir, legacy);
    } catch (e) {
        // A file in it still open (a version being stopped): not now. The
        // site starts unpinned, as during a push; the next cold start tries.
        if (['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) {
            log(`[Deploy] ${dir} not pinned now, it is in use (${e.code}): next cold start`);
            return 'busy';
        }
        throw e;
    }
    if (!guard.isPlainDir(legacy)) {
        // The account emptied it to make it a link: what it removed is gone.
        guard.removeLink(legacy);
        log(`[Deploy] ${dir} was a link: removed as one, the new data folder starts empty`);
        await fresh();
        return 'pinned';
    }
    await fresh();
    if (grant) await grant(legacy, account);
    const left = () => fs.readdirSync(legacy);
    try {
        await move({ account, from: legacy, to: dir, dropKeep: true });
    } catch (e) {
        log(`[Deploy] moving ${legacy} into ${dir} as ${account}: ${e.message}`);
    }
    if (!left().length) {
        fs.rmdirSync(legacy);
        return 'pinned';
    }
    const names = left().slice(0, 5).join(', ');
    if (attempts >= PIN_CANCELS) {
        log(`[Deploy] ${dir} pinned; ${names} could not be moved and stay in ${legacy}, for an administrator`);
        return 'pinned-with-residue';
    }
    try {
        try {
            await move({ account, from: dir, to: legacy, dropKeep: false });
        } catch (_) { /* what is left says */ }
        fs.unlinkSync(path.join(dir, KEEP_FILE));
        fs.rmdirSync(dir);
        fs.renameSync(legacy, dir);
        writePinOf(dir, { ino: null, attempts: attempts + 1 });
    } catch (e) {
        throw Object.assign(new Error(`pinning ${dir} failed and could not be undone (${e.code || e.message}): `
            + `its entries are in ${dir} and ${legacy}, for an administrator`), { code: 'runtime_acl_failed' });
    }
    log(`[Deploy] ${dir} not pinned (${attempts + 1} of ${PIN_CANCELS}): ${names} could not be moved by ${account}`);
    return 'cancelled';
}

/**
 * Creates it if it is not there, pinned from birth (pinNewData): nobody has
 * a right on it yet. Idempotent, so every caller may just call. A `data`
 * already there is returned as it is: one made before the keep file is
 * pinned at the site's next cold start (runtime), by the site account.
 */
function ensureDataDir(tenantPaths, id, deps) {
    const dir = dataDir(tenantPaths, id);
    fs.mkdirSync(projectDir(tenantPaths, id), { recursive: true });
    try {
        fs.mkdirSync(dir);
    } catch (e) {
        if (e.code === 'EEXIST') return dir;
        throw e;
    }
    pinNewData(tenantPaths, id, deps);
    return dir;
}

function readAll(tenantPaths) {
    try {
        const parsed = JSON.parse(fs.readFileSync(storeFile(tenantPaths), 'utf8'));
        return Array.isArray(parsed && parsed.projects) ? parsed.projects : [];
    } catch (_) {
        return [];   // no file yet is the normal first-run state
    }
}

function writeAll(tenantPaths, projects) {
    fs.mkdirSync(deployRoot(tenantPaths), { recursive: true });
    // Write-then-rename, same reason as machineStore: a crash mid-write must not
    // leave a truncated file that reads back as "no projects".
    const tmp = storeFile(tenantPaths) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ projects }, null, 2), 'utf8');
    fs.renameSync(tmp, storeFile(tenantPaths));
}

/**
 * Derives a project id from a name, or from the repository when the name gives
 * nothing usable. Collisions get a numeric suffix rather than an error, because
 * "my site" and "My Site!" both reducing to `my-site` is a reasonable thing for
 * an operator to do and not worth a refusal.
 */
function idFor(tenantPaths, name, repoFullName) {
    const base = String(name || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24)
        || String(repoFullName || '').split('/').pop().toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)
        || 'site';
    const taken = new Set(readAll(tenantPaths).map((p) => p.id));
    if (!taken.has(base) && PROJECT_ID_RE.test(base)) return base;
    for (let n = 2; n < 100; n++) {
        const candidate = `${base}-${n}`.slice(0, 31);
        if (!taken.has(candidate) && PROJECT_ID_RE.test(candidate)) return candidate;
    }
    throw new Error('could not derive a free project id');
}

/**
 * How many attempts a project remembers.
 *
 * Enough to answer "why did my site stop updating" without letting a project
 * that fails every 20 seconds grow the file without bound. The plan's SQL
 * schema is where a real history belongs; this is the smallest thing that makes
 * a failing poll visible on the page.
 */
const HISTORY_LIMIT = 10;

/** The project's history with `entry` on top, capped. Pure: stores nothing. */
function addHistory(project, entry) {
    return [entry].concat(Array.isArray(project.history) ? project.history : []).slice(0, HISTORY_LIMIT);
}

/**
 * Ticks to skip before retrying a project that keeps failing.
 *
 * A deleted branch or a repository that lost access fails identically every
 * tick, and at 20 seconds that is 180 log lines an hour saying the same thing.
 * Backoff grows with consecutive failures and stops at 15 ticks, so a project
 * fixed on GitHub still recovers within a few minutes without anyone clicking.
 */
function skipTicks(failureCount) {
    if (!failureCount || failureCount < 2) return 0;
    return Math.min(15, failureCount - 1);
}

function getProject(tenantPaths, id) {
    return readAll(tenantPaths).find((p) => p.id === id) || null;
}

/**
 * Inserts or replaces by id, and returns what was stored.
 *
 * One field is not the caller's to replace: `storage`, which says whether the
 * project's rows are in its file or in a database (`projectStorage.js`). This
 * function replaces the whole row, and most of its callers hold a record they
 * read a while ago: the poller's sweep reads every project once and may reach
 * this one minutes later. A switch that completed in between would be written
 * back to "local files" by a save that only meant to record a commit, and the
 * site would restart on a file that stopped being the truth.
 *
 * So the row on disk keeps its `storage` unless the caller says it owns it,
 * with `{ storage: true }`. Only the storage routes and the switch do.
 *
 * `egress`, the one internal address the process may reach
 * (`projectEgress.js`), is held the same way and for a stronger reason: a
 * record built from a request or a manifest must not open the network. Only
 * the egress routes pass `{ egress: true }`. A new record never carries one.
 */
const OWNED_FIELDS = ['storage', 'egress'];

function saveProject(tenantPaths, project, options) {
    if (!PROJECT_ID_RE.test(project.id || '')) throw new Error(`invalid project id: ${project.id}`);
    const all = readAll(tenantPaths);
    const before = all.find((p) => p.id === project.id);
    let row = project;
    for (const field of OWNED_FIELDS) {
        if (options && options[field]) continue;
        const kept = before ? before[field] : (field === 'egress' ? undefined : project[field]);
        if (kept === row[field]) continue;
        if (row === project) row = Object.assign({}, project);
        if (kept === undefined) delete row[field];
        else row[field] = kept;
    }
    const projects = all.filter((p) => p.id !== project.id);
    projects.push(row);
    writeAll(tenantPaths, projects);
    return row;
}

/** A deleted project's folder, moved aside until its purge ends. */
const PARKED_PREFIX = '.deleted-';
/** A parked folder the purge would not remove: left for an administrator. */
const RESIDUE_PREFIX = '.residue-';

function sitesDir(tenantPaths) {
    return path.join(deployRoot(tenantPaths), 'sites');
}

const hex = () => crypto.randomBytes(16).toString('hex');

/**
 * Forgets a project and deletes the files it was serving.
 *
 * The folder is moved aside first, in one call, then the record goes: a
 * project made again under the same id starts from an empty folder, and a
 * crash after the move leaves a parked folder the next sweep takes up
 * (`resumePurges`). Windows refuses to move a folder with a file open in it,
 * a request being served or a process not yet gone: the project is then kept
 * whole and the error says `project_busy` (409), to try again. No wait here:
 * the request answers at once.
 *
 * What was parked is removed off the request, by `purge` (`purgeParked`),
 * after `stopped` settles: the promise of the project's processes exiting.
 */
function deleteProject(tenantPaths, id, { purge = purgeParked, stopped, waitAgain } = {}) {
    const projects = readAll(tenantPaths);
    const project = projects.find((p) => p.id === id);
    if (!project) return null;

    // projectDir asserts the id, so a value that is not a plain slug never
    // reaches the rename.
    const dir = projectDir(tenantPaths, id);
    let parked = path.join(sitesDir(tenantPaths), PARKED_PREFIX + hex());
    try {
        fs.renameSync(dir, parked);
    } catch (e) {
        if (e.code !== 'ENOENT') {
            throw Object.assign(new Error(`${id}: a file of the project is in use (${e.code}), try again in a moment`),
                { code: 'project_busy', status: 409 });
        }
        parked = null;
    }
    writeAll(tenantPaths, projects.filter((p) => p.id !== id));
    if (parked) {
        // purgeParked yields before its first file call: the request is not held.
        const warn = (e) => console.warn(`[Deploy] ${parked}: purge failed, taken up again later: ${e.message}`);
        try {
            Promise.resolve(purge(parked, { stopped, waitAgain })).catch(warn);
        } catch (e) {
            warn(e);
        }
    }
    return project;
}

/**
 * Parked folders whose processes outlived the wait, with the wait to run
 * again before a sweep purges them. In memory: after a restart of the
 * backend the first sweep purges without a wait, and what a process still
 * holds open then ends as a residue.
 */
const stillRunning = new Map();

/** Purges in progress, so a sweep does not start a second one on the same folder. */
const purging = new Set();

/**
 * Removes a parked project folder. Resolves `{ removed: true }`, `{ residue }`
 * with the folder it was renamed to at the first failure, or `{ busy: true }`
 * when the project's processes outlived the wait (left parked, untouched).
 *
 * Nothing is touched before `stopped` settles. Then the folders a site
 * account wrote, `data`, `data.legacy-*` and each `run-home\<port>`, are removed as each
 * account holding an explicit entry on them (`runAsAccount`): the backend
 * never walks a tree an account writes, since another project may run as that
 * account by now. One granted to a SID that is not a known account cannot be
 * removed that way and is not walked either: the whole folder is renamed
 * `.residue-<hex>` and left for an administrator. The rest only SYSTEM wrote,
 * and goes as SYSTEM.
 *
 * `deps` is for the tests: the accounts, the SID lookup, the runner, the
 * access-list reader and the platform.
 */
async function purgeParked(parked, deps = {}) {
    const {
        stopped,
        waitAgain,
        accounts = () => require('./runtime').accounts(),
        sidOf = (a) => require('./ancestorAcl').accountSid(a),
        runAs = (o) => require('./siteAccounts').exclusive(o.account, () => require('./build/launcher').runAsAccount(o)),
        settle = (a) => require('./build/endAccount').settleAccounts(a, [a]),
        acl = require('./keyAcl'),
        platform = process.platform
    } = deps;
    if (purging.has(parked)) return { removed: false };
    purging.add(parked);
    try {
        // Always awaited, even when there is nothing to wait for: the caller
        // is a request, and what follows reads the disk.
        const stop = await stopped;
        // Still running after the wait: nothing is touched while a writer
        // lives. The next sweep waits again (`waitAgain`) before it purges.
        if (stop && stop.timedOut) {
            if (waitAgain) stillRunning.set(parked, waitAgain);
            console.warn(`[Deploy] ${parked}: project_busy, its processes have not exited; purged by a later sweep`);
            return { busy: true };
        }
        stillRunning.delete(parked);
        const guard = require('./build/symlinkGuard');
        if (platform === 'win32') {
            const written = [];
            const data = path.join(parked, 'data');
            if (fs.existsSync(data)) written.push(data);
            // What a pinning could not move: the account still writes there.
            for (const n of fs.readdirSync(parked)) if (n.startsWith('data.legacy-')) written.push(path.join(parked, n));
            const homes = path.join(parked, 'run-home');
            if (guard.isPlainDir(homes)) for (const n of fs.readdirSync(homes)) written.push(path.join(homes, n));

            const bySid = new Map();
            for (const account of accounts()) bySid.set(await sidOf(account), account);
            const ours = new Set([acl.SYSTEM_SID, acl.ADMINISTRATORS_SID, 'S-1-3-4', acl.serviceSid()]);
            const plan = [];
            for (const dir of written) {
                if (guard.entryIsLink(dir)) {
                    guard.removeLink(dir);
                    continue;
                }
                const explicit = acl.daclEntries(dir).filter((e) => e.type === 'A' && !e.flags.includes('ID')).map((e) => e.sid);
                const unknown = explicit.filter((sid) => !ours.has(sid) && !bySid.has(sid));
                if (unknown.length) return leaveResidue(parked, `${dir} is granted to ${unknown.join(', ')}`);
                plan.push({ dir, accounts: [...new Set(explicit.filter((sid) => bySid.has(sid)).map((sid) => bySid.get(sid)))] });
            }
            if (plan.some((p) => p.accounts.length)) {
                // Before the accounts remove anything: the check made once
                // per account ends all its processes, a removal included.
                for (const account of new Set(plan.flatMap((p) => p.accounts))) {
                    try {
                        await settle(account);
                    } catch (e) {
                        console.warn(`[Deploy] ${parked}: ${e.message}; purged by a later sweep`);
                        return { busy: true };
                    }
                }
                const logDir = guard.makeSystemDir(path.join(parked, 'purge-logs'), { platform, acl });
                for (const { dir, accounts: who } of plan) {
                    for (const account of who) {
                        // Its exit says little (`rd` exits 0 on some refusals):
                        // whether the folder is gone is read just below.
                        try {
                            if (fs.existsSync(dir)) await runAs({ account, target: dir, logDir });
                        } catch (e) {
                            console.warn(`[Deploy] ${dir}: removal as ${account} failed: ${String(e.output || e.message).split(/\r?\n/)[0]}`);
                        }
                    }
                }
            }
            // One no account was ever granted, only SYSTEM wrote: it goes with the rest.
            for (const { dir } of plan.filter((p) => p.accounts.length)) {
                try {
                    // The keep file is the one entry its account cannot
                    // remove. Only in a folder the pin names: while it is
                    // there the folder cannot be a link, whereas a keep file
                    // of the account's own proves nothing.
                    if (isPinnedDir(dir) && fs.readdirSync(dir).length === 1) fs.unlinkSync(path.join(dir, KEEP_FILE));
                    if (fs.existsSync(dir)) fs.rmdirSync(dir);
                } catch (e) {
                    return leaveResidue(parked, `${dir} is not empty after its accounts removed it (${e.code})`);
                }
            }
        }
        const { left } = await guard.removeTree(parked, { why: 'system-only' });
        if (left && left.length) return leaveResidue(parked, `${left.length} entries could not be removed`);
        return { removed: true };
    } catch (e) {
        // One try. A SID that cannot be looked up, a list that cannot be read,
        // a tree that cannot be removed: left for an administrator, never a
        // rejection the next sweep would replay, a logon each time.
        return leaveResidue(parked, e.message);
    } finally {
        purging.delete(parked);
    }
}

function leaveResidue(parked, why) {
    const residue = path.join(path.dirname(parked), RESIDUE_PREFIX + hex());
    fs.renameSync(parked, residue);
    console.warn(`[Deploy] ${residue}: left for an administrator: ${why}`);
    return { residue };
}

/** Takes up the purges a restart cut short. Never a residue. */
async function resumePurges(tenantPaths, deps) {
    let names;
    try { names = fs.readdirSync(sitesDir(tenantPaths)); } catch (_) { return; }
    for (const name of names) {
        if (!name.startsWith(PARKED_PREFIX)) continue;
        try {
            const parked = path.join(sitesDir(tenantPaths), name);
            const again = stillRunning.get(parked);
            await purgeParked(parked, again ? Object.assign({}, deps, { stopped: again(), waitAgain: again }) : deps);
        } catch (e) {
            console.warn(`[Deploy] ${name}: purge failed, taken up again later: ${e.message}`);
        }
    }
}

/** The residues of a tenant, by folder name, for an administrator to look at. */
function listResidues(tenantPaths) {
    try {
        return fs.readdirSync(sitesDir(tenantPaths)).filter((n) => n.startsWith(RESIDUE_PREFIX));
    } catch (_) {
        return [];
    }
}

/**
 * Every tenant that has a deploy folder, by slug.
 *
 * Read from disk rather than from a registry, because the tenants that matter
 * to the poller are exactly the ones that have created a project, and that is
 * what the folder's existence records. `tenantsRoot` comes from core.
 */
function tenantsWithProjects(tenantsRootDir, pathsFor) {
    return allTenants(tenantsRootDir, pathsFor)
        .filter(({ tenantPaths }) => fs.existsSync(storeFile(tenantPaths)));
}

/**
 * Every tenant on this host, whether or not it has ever used Deploy.
 *
 * `tenantsWithProjects` answers "who is the poller working for"; this answers
 * "how many tenants share this machine", which is a different question and the
 * one the GitHub App migration turns on. A tenant that never opened Deploy still
 * counts there: it is a tenant that could open it tomorrow and must not inherit
 * somebody else's credential when it does.
 */
function allTenants(tenantsRootDir, pathsFor) {
    let slugs;
    try {
        slugs = fs.readdirSync(tenantsRootDir, { withFileTypes: true })
            .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
            .map((d) => d.name);
    } catch (_) {
        return [];
    }
    const out = [];
    for (const slug of slugs) {
        let tenantPaths;
        try {
            tenantPaths = pathsFor(slug);   // asserts the slug; skips anything odd
        } catch (_) {
            continue;
        }
        out.push({ slug, tenantPaths });
    }
    return out;
}

module.exports = {
    PROJECT_ID_RE, HISTORY_LIMIT,
    deployRoot, projectDir, currentDir, dataDir, ensureDataDir, isPinned, readPin, writePin, pinNewData, KEEP_FILE,
    isPinnedDir, protectKeepFile, pinLegacyData, PIN_CANCELS,
    listProjects: readAll, getProject, saveProject, deleteProject, purgeParked, resumePurges, listResidues, idFor,
    addHistory, skipTicks, tenantsWithProjects, allTenants
};
