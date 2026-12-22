'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { assertNoSymlinks, removeTree, makeSystemDir, entryIsLink, removeLink, isPlainDir } = require('./symlinkGuard');
const keyAcl = require('../keyAcl');
const { applyAutofixes } = require('./autofix');
const hostTools = require('./hostTools');
const ancestorAcl = require('../ancestorAcl');

/** How often the console catches up with what the sandbox has written. */
const TAIL_INTERVAL_MS = 400;

const SILENT = { stage() { }, log() { } };

/**
 * Streams the sandbox's two log files to the console while the build runs.
 *
 * The sandbox sends each command's output to its own file (the process's own
 * handle, opened by run-sandboxed-build.ps1) rather than to stdout, and it does that on
 * purpose: the launcher passes no shell and the redirect is what keeps the
 * command's output away from the pwsh process's own. So there is no stream to
 * attach to, and the honest way to watch a build is to read the files as they
 * grow.
 *
 * Which file exists is also what tells install and build apart. The pwsh script
 * runs them in order and never announces the switch, so `build.log` appearing
 * is the only signal that install finished.
 *
 * ponytail: polling the two files, not a file watcher. fs.watch on Windows
 * reports a growing file inconsistently across volumes and network shares, and
 * a 400 ms read of a local log costs nothing next to the build it is watching.
 */
function tailLogs({ installLog, buildLog, installCmd, buildCmd, report }) {
    const files = [
        { stage: 'install', cmd: installCmd, path: installLog },
        { stage: 'build', cmd: buildCmd, path: buildLog }
    ].filter((f) => f.cmd);

    const offsets = new Map();
    let announced = null;

    function drain(file, final) {
        let size;
        try {
            size = fs.statSync(file.path).size;
        } catch {
            return;                       // not created yet, or already cleaned up
        }
        if (announced !== file.stage) {
            // Marking the earlier stage done here rather than on a timer: the
            // sandbox only opens build.log once install has exited.
            if (announced) report.stage(announced, 'done');
            report.stage(file.stage, 'running', file.cmd);
            announced = file.stage;
        }
        const from = offsets.get(file.path) || 0;
        if (size <= from) return;
        let text = '';
        try {
            const fd = fs.openSync(file.path, 'r');
            try {
                const buf = Buffer.alloc(size - from);
                fs.readSync(fd, buf, 0, buf.length, from);
                text = buf.toString('utf8');
            } finally {
                fs.closeSync(fd);
            }
        } catch {
            return;
        }
        offsets.set(file.path, size);
        // A partial last line is held back unless this is the final read, so a
        // chunk boundary in the middle of a word does not become two log lines.
        if (!final) {
            const cut = text.lastIndexOf('\n');
            if (cut === -1) {
                offsets.set(file.path, from);
                return;
            }
            offsets.set(file.path, from + Buffer.byteLength(text.slice(0, cut + 1), 'utf8'));
            text = text.slice(0, cut + 1);
        }
        report.log(text);
    }

    const timer = setInterval(() => files.forEach((f) => drain(f, false)), TAIL_INTERVAL_MS);
    if (timer.unref) timer.unref();

    return function stop() {
        clearInterval(timer);
        files.forEach((f) => drain(f, true));
        if (announced) report.stage(announced, 'done');
    };
}

/**
 * Where a build put its output, when the project did not say.
 *
 * The names every bundler writes into, most specific first. `public/` is last
 * and is the one that needs the second test: it is as often a source folder
 * committed beside the build as it is the build's own output.
 */
const OUTPUT_CANDIDATES = ['dist', 'build', 'out', '_site', 'public'];

/**
 * The directory this build produced, or null to serve the workspace as before.
 *
 * Two conditions, and the second is what keeps this from being a guess. A
 * candidate has to hold an `index.html`, and that file has to have been written
 * by the build that just ran. A repository that commits `public/index.html` and
 * builds into `dist/` would otherwise be served from its source, which looks
 * like a stale deployment rather than a misread.
 *
 * Nothing found means nothing changes: the workspace is served exactly as it was
 * before this existed, and the acceptance test says what it thinks of it.
 */
/**
 * Each candidate's `index.html` modification time before the build, null where
 * there is none. Compared against after the build rather than against the
 * clock: `Date.now()` and a file time come from two clocks of different
 * precision, and a file written a millisecond after the build started could
 * read as older than it, which failed a test at random and could have served a
 * real build from its source.
 */
function snapshotOutputs(workspace) {
    const before = {};
    for (const name of OUTPUT_CANDIDATES) {
        try {
            before[name] = fs.statSync(path.join(workspace, name, 'index.html')).mtimeMs;
        } catch {
            before[name] = null;
        }
    }
    return before;
}

function discoverOutput(workspace, buildCmd, before, say) {
    if (!buildCmd) return null;
    for (const name of OUTPUT_CANDIDATES) {
        const index = path.join(workspace, name, 'index.html');
        let stat;
        try {
            stat = fs.statSync(index);
        } catch {
            continue;
        }
        if (!stat.isFile() || stat.mtimeMs === before[name]) continue;
        say.log(`output directory: ${name}/, which this build wrote. `
            + 'Set it on the project to pin it.\n');
        return name;
    }
    return null;
}

/** A fault of the slot, not of the project: the build account is taken out. */
function slotFault(message) {
    return Object.assign(new Error(message), { code: 'sandbox_unavailable', sandboxStart: true });
}

/**
 * Makes `dir`, a folder of a build account in `deploy-build`, exist as a
 * plain folder, and returns it. The account writes what is inside, and can
 * turn the folder itself into a junction once it is empty: every listing,
 * copy or access list through it would then reach whatever it names. A link
 * there is removed as an entry, never entered, and the folder made again. The
 * parent is written by no account, but a folder whose list is not exact yet
 * may still be written by another: the caller checks it again once the list
 * is set, before writing in it.
 */
function plainRoot(dir) {
    if (entryIsLink(dir)) {
        try {
            removeLink(dir);
        } catch (e) {
            throw slotFault(`${dir} is a link that cannot be removed (${e.code || e.message}): left as it is for an administrator`);
        }
    }
    try {
        fs.mkdirSync(dir);
    } catch (e) {
        if (e.code !== 'EEXIST') throw e;
    }
    if (!isPlainDir(dir)) throw slotFault(`${dir} is not a plain folder: left as it is for an administrator`);
    return dir;
}

/**
 * The package caches of a build account, beside its profile: npm's and pip's
 * downloads, which survive from one build to the next. Emptying them too made
 * every deployment download every package again: `npm ci` took three and a
 * half minutes on a host where it takes twenty seconds with a warm cache.
 *
 * A folder of their own, so the profile can be emptied whole by the account
 * and the backend never has to pick what to keep inside it. A project that
 * names its own cache keeps it: its value wins, whatever its case.
 *
 * Kept per build account, never shared between accounts: each folder is
 * scoped to its own account. Two projects built by the same account share the
 * cache, which npm and pip both verify by content hash on every read, so an
 * entry one build altered is refused by the next rather than installed.
 */
function withCaches(buildEnv, cacheDir) {
    const own = new Set(Object.keys(buildEnv || {}).map((k) => k.toLowerCase()));
    const env = {};
    if (!own.has('npm_config_cache')) env.npm_config_cache = path.join(cacheDir, 'npm');
    if (!own.has('pip_cache_dir')) env.PIP_CACHE_DIR = path.join(cacheDir, 'pip');
    return Object.assign(env, buildEnv);
}

/** What a profile holds at the start of a build, made by the backend in an empty profile. */
const PROFILE_FOLDERS = ['Temp', 'AppData', path.join('AppData', 'Roaming'), path.join('AppData', 'Local')];

/** OWNER RIGHTS: what the owner of an entry may do, in place of everything. */
const OWNER_RIGHTS_SID = 'S-1-3-4';

/**
 * Gives a build account's workspace or profile exactly the list
 * Create-BuildAccounts.ps1 sets: SYSTEM and Administrators full control, the
 * account Modify, OWNER RIGHTS Modify, nothing inherited, nothing else.
 *
 * Modify and not full control: with full control the account could add an
 * entry of its own (Everyone, say) that the next build, of another tenant,
 * inherits, and a `/grant:r` never removes. OWNER RIGHTS takes away the
 * access-list right an owner has on what it creates, so a cache file the
 * account made cannot be opened to anyone either. The whole list is read and
 * replaced by SID (keyAcl.exactDacl); the hosts are localised.
 *
 * Only when the list is not already that. `beforeReplace` runs first, then:
 * the caller empties the folder there, so the list is set on an empty folder
 * and reaches nothing a link in it points at. The account is borrowed and no
 * process of it runs (the launcher settles after pwsh exits). A list that is
 * exact means the account could not have changed it, and the folder is kept.
 *
 * Then the account gets to cross the folders above the workspace, up to the
 * data root, which grants local accounts nothing (ancestorAcl.js). Here and
 * not in Create-BuildAccounts.ps1, so a host set up before needs no new run of
 * the script, and an update of Aegis that rewrites the root is repaired by the
 * next build or probe.
 *
 * `deps` is for the tests: the ACL functions, the SID lookup, the traverse,
 * the platform, and principals added to the list (the user running a test).
 */
/**
 * Puts a new, empty `dir` in place of the old one, which is renamed
 * `.residue-<hex>` beside it and removed only if empty. Until its list was
 * exact, another account could write the old one, even after it was emptied:
 * a link left there would carry the new list's inheritance anywhere. The new
 * one is made by the backend in a parent no account writes, so nothing is in
 * it when the list is set. The old one is never walked: what it still holds
 * is left for an administrator, like a site's residue.
 */
function replaceWithNew(dir) {
    const aside = path.join(path.dirname(dir), `.residue-${crypto.randomBytes(16).toString('hex')}`);
    fs.renameSync(dir, aside);
    fs.mkdirSync(dir);
    try {
        fs.rmdirSync(aside);
    } catch (e) {
        if (e.code !== 'ENOTEMPTY' && e.code !== 'EEXIST') throw e;
    }
}

async function scopeWorkspace(dir, account, {
    beforeReplace,
    replace = replaceWithNew,
    acl = keyAcl,
    sidOf = ancestorAcl.accountSid,
    traverse = ancestorAcl.grantTraverse,
    principals = [],
    platform = process.platform
} = {}) {
    if (platform !== 'win32') return;
    try {
        const entries = [
            { sid: keyAcl.SYSTEM_SID, rights: 'F' },
            { sid: keyAcl.ADMINISTRATORS_SID, rights: 'F' },
            ...principals,
            { sid: await sidOf(account), rights: 'M' },
            { sid: OWNER_RIGHTS_SID, rights: 'M' }
        ];
        if (!acl.daclMatches(dir, entries)) {
            if (beforeReplace) await beforeReplace();
            replace(dir);
            acl.exactDacl(dir, entries);
        }
        await traverse([dir], account);
    } catch (e) {
        // A linked parent is the host's fault: no account is taken out, and
        // no other slot is tried.
        if (e.linked) {
            throw Object.assign(new Error(`${e.message}: a folder above the build workspaces is a link. Fix the data folder of this server.`),
                { code: 'sandbox_unavailable', hostFault: true });
        }
        throw Object.assign(
            new Error(`could not give build account ${account} its workspace ${dir}: `
                + `${String(e.stderr || e.message).trim()}. Run the Deploy host setup again.`),
            // A slot fault: icacls refuses an account that no longer exists.
            { code: 'sandbox_unavailable', sandboxStart: true });
    }
}

/**
 * Runs install/build for `staging` inside a borrowed sandbox slot, and
 * resolves to the absolute path of the built output (inside that slot's
 * workspace).
 *
 * `pool` is an accountPool (accountPool.js). `runLauncher` is injected --
 * production passes launcher.js's runLauncher; tests pass a stub, so this
 * module is exercised with no real OS process and no real Windows account.
 *
 * `report` and `signal` are the build console's: one receives stages and log
 * lines, the other kills the sandbox when the operator cancels. Both are
 * optional, and a deployment the poller triggered passes neither.
 *
 * `buildEnv` is the project's own variables, already decrypted by
 * projectEnv.forBuild. This module never touches their values: it hands the
 * object to the launcher, which is where the decision about how to get them
 * across a process boundary without leaving a copy behind lives.
 */
async function buildInSandbox(opts) {
    const { pool } = opts;
    const say = opts.report || SILENT;
    // Before any account is taken: a project whose install says `python` on a
    // host with no all-users Python would otherwise fail minutes later with
    // "'python' n'est pas reconnu" inside the sandbox, which reads as the
    // project's fault. The drawer's "Install what is missing" is the fix.
    // Windows only, like the sandbox: elsewhere no folder holds a python.exe.
    // A host fault, before any account is taken: none is to blame.
    require('./hostChecks').assertSafeHost('sandbox_unavailable');
    const tool = process.platform === 'win32'
        ? hostTools.missingTool([opts.installCmd, opts.buildCmd], (opts.toolDirs || hostTools.toolDirs)())
        : null;
    if (tool) {
        throw Object.assign(new Error(`${tool} is not installed for all users on this server`), { code: 'runtime_missing', tool });
    }
    let last = null;
    // Two attempts: the second exists for one reason, a slot Windows would not
    // start a process as. Nothing of the project ran on that slot, so running
    // it again elsewhere is safe. A command that failed is never retried.
    for (let attempt = 0; attempt < 2; attempt++) {
        const account = await pool.borrow();
        try {
            return await buildOnce(account, opts, say);
        } catch (e) {
            if (!isSandboxFault(e)) throw e;
            const reason = firstLine(e.output || e.message);
            pool.quarantine(account, reason);
            say.log(`build account ${account} could not start a process, and is out of service until it passes a check: ${reason}\n`);
            last = e;
        } finally {
            pool.release(account);
        }
    }
    // A missing password already has a code, and a page sentence that says
    // which click creates it. Everything else is the sandbox, named as such.
    if (last.code !== 'build_account_unconfigured') last.code = 'sandbox_unavailable';
    throw last;
}

/** A failure of the slot rather than of the project: nothing of the project ran. */
function isSandboxFault(e) {
    return !!(e && (e.sandboxStart || e.code === 'build_account_unconfigured'));
}

function firstLine(text) {
    return String(text || '').replace(/^[^:\n]*\.ps1:\s*/, '').split(/\r?\n/).find((l) => l.trim()) || 'unknown error';
}

/**
 * Empties `dirs`, folders of a build account, under that account's token and
 * never as SYSTEM: the account wrote them, other accounts may write one that
 * was opened to them, and the backend does not walk a tree someone else can
 * change under it. One logon for all of them (launcher.emptyFolders, `rd`,
 * which removes a junction without entering it); each folder itself stays,
 * with its list. A folder the account removed all the same is made again,
 * empty, by the backend, in a parent no account writes. Anything still in one
 * is refused: no list is set over it, since inheritance would carry the
 * account's right to what it holds, and nothing is copied into it.
 *
 * Each folder must already be a plain folder (plainRoot): its listing is the
 * one read the backend makes of it.
 */
async function emptyAsAccount(dirs, account, { launch, logDir }) {
    // Already empty (a folder just made, a fresh host): no logon, and nothing
    // for an account that holds no entry on it yet to fail on.
    const full = [].concat(dirs).filter((dir) => fs.readdirSync(dir).length);
    if (!full.length) return;
    let failure = null;
    try {
        await require('./launcher').emptyFolders({ account, dirs: full, logDir }, launch ? { launch } : {});
    } catch (e) {
        // `rd` on its own folder always exits non-zero: what is left decides.
        failure = e;
    }
    for (const dir of full) {
        let left;
        try {
            left = fs.readdirSync(dir);
        } catch (e) {
            if (e.code !== 'ENOENT') throw e;
            fs.mkdirSync(dir);
            continue;
        }
        if (left.length) {
            // The account never ran (no password, a logon Windows refused):
            // that is the fault to name, with its own code.
            if (isSandboxFault(failure)) throw failure;
            const why = failure ? ` (${firstLine(failure.output || failure.message)})` : '';
            throw slotFault(`${dir} still holds ${left.slice(0, 5).join(', ')} after build account ${account} `
                + `emptied it${why}: left as it is for an administrator`);
        }
    }
}

/**
 * Clears what `account` left in `formerRoot`, the build folder of a server
 * whose builds moved to its data root (buildRoot.js). No build empties that
 * folder any more, and the account still reads it: the next build, of another
 * organisation maybe, would find the sources of the last one. Emptied by the
 * account like its other folders, then removed. What cannot be emptied is a
 * fault of the slot. A link, or a folder above that is one, is not followed.
 * `<account>.logs` stays: no account opens it.
 */
async function clearFormerRoot(formerRoot, account, { launch, logDir }) {
    if (!formerRoot || !isPlainDir(formerRoot)) return;
    const dirs = ['', '.home', '.cache'].map((s) => path.join(formerRoot, account + s)).filter((d) => isPlainDir(d));
    if (!dirs.length) return;
    await emptyAsAccount(dirs, account, { launch, logDir });
    for (const dir of dirs) {
        try {
            fs.rmdirSync(dir);
        } catch (e) {
            // Empty is what matters: the folder itself is tried again next time.
            console.warn(`[Deploy] ${dir} is empty and could not be removed: ${e.code || e.message}`);
        }
    }
}

/**
 * The logs of one build: a pair of fresh names in `<account>.logs` beside the
 * workspace, a folder only SYSTEM and Administrators open. Never in the
 * workspace, which the account writes (a link there would send SYSTEM's log
 * reader anywhere) and which a site served from `.` publishes. Whatever an
 * earlier build left there (a crash) is removed first, so the console never
 * shows a line of another build, of another tenant maybe.
 */
async function openLogs(workspaceRoot, account) {
    const dir = makeSystemDir(path.join(workspaceRoot, `${account}.logs`));
    for (const entry of fs.readdirSync(dir)) await removeTree(path.join(dir, entry), { why: 'system-only' });
    const id = crypto.randomBytes(16).toString('hex');
    return { installLog: path.join(dir, `${id}-install.log`), buildLog: path.join(dir, `${id}-build.log`) };
}

async function buildOnce(account, { workspaceRoot, formerRoot, staging, installCmd, buildCmd, outputDir, timeoutMs, runLauncher, signal, buildEnv, scopeWorkspace, endAccount }, say) {
    let stopTail = null;
    let logs = null;
    try {
        // Before anything of the account is read, emptied or filled: a process
        // of an earlier build may have left its Job (endAccount.js).
        if (endAccount) await endAccount(account);
        // The account's three folders, siblings in a parent no account
        // writes: the workspace, its profile for this build (temp files), and
        // its package caches (withCaches). Not subfolders of the workspace: a
        // site served from `.` would publish them.
        fs.mkdirSync(workspaceRoot, { recursive: true });
        const workspace = plainRoot(path.join(workspaceRoot, account));
        const homeDir = plainRoot(`${workspace}.home`);
        const cacheDir = plainRoot(`${workspace}.cache`);
        logs = await openLogs(workspaceRoot, account);
        const logDir = path.dirname(logs.installLog);
        await clearFormerRoot(formerRoot, account, { launch: runLauncher, logDir });

        // Wiped first, not after: a crash mid-build leaves a dirty folder
        // rather than an orphaned account, and the NEXT use is what cleans it.
        // By the account itself, both in one logon: it wrote them, and can
        // have left a link anywhere in them (emptyAsAccount).
        //
        // Emptied, never removed. The folder carries the ACL that lets this
        // account in, and a folder deleted and made again inherits
        // its parent's instead, so Windows refused to start the build there
        // ("Access is denied") on every build after the first.
        await emptyAsAccount([workspace, homeDir], account, { launch: runLauncher, logDir });
        // Each list on an empty folder, so it reaches nothing a link points
        // at. The caches are kept, unless their list is not the one they were
        // given: then the account may have opened them to another, and they
        // are emptied first, by the account. Once, on the first build after
        // an update, since the account cannot change that list any more.
        if (scopeWorkspace) {
            await scopeWorkspace(workspace, account);
            await scopeWorkspace(homeDir, account);
            await scopeWorkspace(cacheDir, account, {
                beforeReplace: async () => {
                    if (fs.readdirSync(cacheDir).length) say.log(`the package caches of build account ${account} are emptied once\n`);
                    await emptyAsAccount([cacheDir], account, { launch: runLauncher, logDir });
                }
            });
        }
        // Checked again now that the lists are set, before the backend writes
        // in them: until a list was exact, another account could still write
        // the folder, and turn it into a junction once empty.
        for (const dir of [workspace, homeDir]) {
            if (!isPlainDir(dir) || fs.readdirSync(dir).length) {
                throw slotFault(`${dir} changed while its access list was set: left as it is for an administrator`);
            }
        }
        // The profile's folders after its list: made before it, they were the
        // backend's own, with no entry for the account, which then could not
        // remove them, and a host's first build refused its slot.
        for (const sub of PROFILE_FOLDERS) fs.mkdirSync(path.join(homeDir, sub));
        // Asynchronous: a repository that commits its dependencies is as many
        // files as a build, and a synchronous copy holds the backend for it.
        await fs.promises.cp(staging, workspace, { recursive: true });

        // On the copy, never on the clone: a dependency this build has no use
        // for is dropped here rather than downloaded again on every deployment.
        // Runs before the tail starts so the operator reads why before they
        // read the install output that no longer mentions it.
        applyAutofixes({ workspace, installCmd, buildCmd, report: say });

        // Taken before the launcher, so `discoverOutput` can tell a directory
        // this build produced from one that was committed beside it.
        const before = snapshotOutputs(workspace);

        stopTail = tailLogs({ installLog: logs.installLog, buildLog: logs.buildLog, installCmd, buildCmd, report: say });
        try {
            await runLauncher({
                workspace, homeDir, account, installCmd: installCmd || '', buildCmd, timeoutMs, signal,
                buildEnv: withCaches(buildEnv, cacheDir),
                installLog: logs.installLog, buildLog: logs.buildLog
            });
        } catch (e) {
            // The install or build command exited non-zero, or pwsh could not
            // start. Named here because nothing further up can tell that apart
            // from a clone that failed, and "the clone failed" is what the
            // operator was being told about their own build script.
            if (!e.sandboxStart && (!e.code || typeof e.code === 'number')) e.code = 'build_failed';
            throw e;
        }
        stopTail();
        stopTail = null;
        // And before its output is checked and copied: what left the Job could
        // change it in between. A build that failed is not read, and the next
        // use of the account starts with the same check.
        if (endAccount) await endAccount(account);

        // Nothing to declare when the build says where it put things. An empty
        // outputDir used to mean "serve the whole workspace", which for a build
        // that writes into dist/ serves the source next to it.
        const resolved = outputDir || discoverOutput(workspace, buildCmd, before, say);
        const built = path.resolve(workspace, resolved || '.');
        const inside = path.relative(workspace, built);
        if (inside.startsWith('..') || path.isAbsolute(inside)) {
            throw Object.assign(new Error('output directory escapes the workspace'), { code: 'bad_root_dir' });
        }
        if (!fs.existsSync(built)) {
            throw Object.assign(new Error(`build did not produce ${outputDir}`), { code: 'needs_build' });
        }
        assertNoSymlinks(built);
        return built;
    } finally {
        // A build that threw still wrote whatever explains why, and that tail is
        // the only place the operator will ever see it. Then the logs go: the
        // console holds what they said.
        if (stopTail) stopTail();
        if (logs) {
            for (const f of [logs.installLog, logs.buildLog]) {
                try { fs.unlinkSync(f); } catch (_) { /* not written */ }
            }
        }
    }
}

module.exports = { buildInSandbox, scopeWorkspace, openLogs, emptyAsAccount, clearFormerRoot, plainRoot };
