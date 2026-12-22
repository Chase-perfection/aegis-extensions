'use strict';

const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const machineStore = require('../machineStore');
const hostTools = require('./hostTools');

const SCRIPT_PATH = path.join(__dirname, 'run-sandboxed-build.ps1');

/**
 * run-sandboxed-build.ps1's exit code when a Job still held a process of the
 * account 30 s after it was ended: the account is not quiet, so the slot is
 * taken out of service like a slot Windows refused, and nothing it wrote is read.
 */
const ACCOUNT_NOT_QUIET_EXIT = 4;

/**
 * How long pwsh has, once asked to stop, before it is killed: its own wait for
 * the Job to empty is 30 s. Killing it is the last resort: a pwsh killed while
 * Windows starts the build's process leaves that process suspended, outside
 * any Job.
 */
const STOP_GRACE_MS = 45000;

/** run-sandboxed-build.ps1's exit code when Windows refuses to start the process as the account. */
const SANDBOX_START_EXIT = 3;

/** Windows/pwsh baseline env vars a subprocess needs to start at all -- not Aegis secrets. */
const SAFE_ENV_KEYS = ['SystemRoot', 'windir', 'PATH', 'Path', 'TEMP', 'TMP', 'ComSpec', 'ProgramData', 'PSModulePath'];

/**
 * `buildEnv` is the project's own variables (projectEnv.forBuild). They travel
 * as one JSON blob in this process's environment, the same route the account
 * password takes and for the same reasons: a command-line argument shows up in
 * a process listing, and a file in the workspace outlives the build that needed
 * it. run-sandboxed-build.ps1 reads the blob, puts it on the child's
 * environment block and drops its own copy before starting anything.
 */
function buildSafeEnv(secret, buildEnv, toolDirs) {
    const env = {};
    for (const key of SAFE_ENV_KEYS) {
        if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    env.AEGIS_BUILD_ACCOUNT_SECRET = secret;
    if (buildEnv && Object.keys(buildEnv).length) {
        env.AEGIS_BUILD_ENV_JSON = JSON.stringify(buildEnv);
    }
    return toolDirs ? hostTools.withToolPath(env, toolDirs) : env;
}

/**
 * Runs one sandboxed build via run-sandboxed-build.ps1. Never a shell: args
 * go through execFile's argv array, and the account password goes through
 * an env var, never a command-line argument where it would land in
 * a process listing.
 *
 * Settles, either way, only once pwsh has exited. pwsh holds the Job Object
 * the build runs in, and the Job kills what is left of the build when pwsh's
 * handle on it closes; until then the account still has processes. What the
 * caller does next (empty the account's folders, lend it to another build) is
 * safe only without them, so a cancel or a failure that execFile reports
 * first waits for the `exit` too. A pwsh that never started (no pid) settles
 * on the callback.
 *
 * `installLog` and `buildLog` are where the two commands write, in a folder
 * the account cannot open. `deps` is for the tests: the execFile and the
 * stored password.
 */
function runLauncher({ workspace, homeDir, account, installCmd, buildCmd, timeoutMs, signal, buildEnv, installLog, buildLog },
    { execFile = childProcess.execFile, secretFor = machineStore.getBuildAccountSecret,
        graceMs = STOP_GRACE_MS, stopAfterMs = timeoutMs + 15000 } = {}) {
    return new Promise((resolve, reject) => {
        for (const [name, value] of [['installLog', installLog], ['buildLog', buildLog]]) {
            if (!value) return reject(new Error(`runLauncher needs ${name}: pwsh opens the logs as SYSTEM, never in a folder the account writes`));
        }
        const secret = secretFor(account);
        if (!secret) {
            return reject(Object.assign(
                new Error(`no stored password for build account ${account} -- run Create-BuildAccounts.ps1`),
                { code: 'build_account_unconfigured' }));
        }

        let result = null;
        let exited = false;
        let stopped = null;
        let boundTimer = null;
        let killTimer = null;
        let onAbort = null;
        const settle = () => {
            if (!result || !exited) return;
            clearTimeout(boundTimer);
            clearTimeout(killTimer);
            if (signal && onAbort) signal.removeEventListener('abort', onAbort);
            if (result.err) reject(result.err);
            else resolve(result.out);
        };
        const child = execFile('pwsh', [
            '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
            '-File', SCRIPT_PATH,
            '-WorkspaceDir', workspace,
            '-AccountName', account,
            '-InstallCmd', installCmd || '',
            '-BuildCmd', buildCmd,
            '-TimeoutMs', String(timeoutMs),
            ...(homeDir ? ['-HomeDir', homeDir] : []),
            '-InstallLog', installLog,
            '-BuildLog', buildLog
        ], {
            windowsHide: true,
            // No `signal` and no `timeout` here: either would have execFile kill
            // pwsh. A stop ends pwsh's stdin instead (stop() below), and the
            // script ends the Job and waits for it to empty before it exits.
            // Only what pwsh.exe itself needs to start and run on Windows, plus
            // the one secret this script needs -- never a blanket pass-through of
            // process.env, so a future Aegis secret added elsewhere in the
            // backend cannot leak into a build without someone having to add it
            // here deliberately.
            env: buildSafeEnv(secret, buildEnv, hostTools.toolDirs())
        }, (err, stdout, stderr) => {
            if (err && stopped === 'cancel') {
                err = Object.assign(err, { name: 'AbortError', code: 'ABORT_ERR' });
            } else if (err && stopped === 'bound') {
                err.timedOut = true;
            }
            if (err) {
                // The script asks pwsh for plain text; a pwsh older than 7.2
                // ignores that and colours its errors anyway.
                err.output = String(stderr || stdout || err.message).replace(/\x1b\[[0-9;]*m/g, '');
                // Exit 3 is the script saying Windows refused to start the
                // process as this account: the slot is broken, the project is
                // not at fault, and nothing of it ran.
                if (err.code === SANDBOX_START_EXIT) err.sandboxStart = true;
                // Not quiet after its Job was ended: a slot fault as well, so
                // the builder reads nothing the account wrote and the probe
                // decides when the slot comes back.
                if (err.code === ACCOUNT_NOT_QUIET_EXIT) Object.assign(err, { sandboxStart: true, accountNotQuiet: true });
                result = { err };
            } else {
                result = { out: String(stdout || '') };
            }
            settle();
        });
        if (child.pid === undefined || typeof child.exitCode === 'number' || child.signalCode) {
            exited = true;
        } else {
            child.once('exit', () => { exited = true; settle(); });
            const stop = (why) => {
                if (stopped || exited) return;
                stopped = why;
                if (child.stdin) child.stdin.end();
                killTimer = setTimeout(() => { if (!exited && child.kill) child.kill(); }, graceMs);
            };
            boundTimer = setTimeout(() => stop('bound'), stopAfterMs);
            if (signal) {
                onAbort = () => stop('cancel');
                if (signal.aborted) onAbort();
                else signal.addEventListener('abort', onAbort, { once: true });
            }
        }
        settle();
    });
}

/** The fixed command a site account runs to remove a folder of its own. */
const PURGE_CMD = 'rd /s /q "%AEGIS_PURGE_TARGET%"';

/**
 * Removes `target` as `account` (a site account), under the account's own
 * token: the removal reaches nothing the account could not already delete,
 * which is what makes it safe in a folder the account writes. `rd /s`
 * removes a junction it meets without entering it.
 *
 * The command is fixed and takes nothing from a user; the path travels in the
 * account's environment (AEGIS_BUILD_ENV_JSON), never on a command line. The
 * account starts in System32, outside the tree it removes, with no profile.
 * The two logs go to `logDir`, a folder only SYSTEM opens, and are deleted
 * once read; a failure carries what the command printed.
 *
 * Whether the folder is gone is not read from the exit code of `rd`: the
 * caller checks the folder itself afterwards.
 */
function runAsAccount({ account, target, logDir, timeoutMs = 120000 }, deps = {}) {
    return runFixed({ account, buildCmd: PURGE_CMD, buildEnv: { AEGIS_PURGE_TARGET: target }, logDir, timeoutMs }, deps);
}

/**
 * The fixed commands a site account runs to move the entries of one folder
 * into another, both paths from the environment. Forward drops a
 * `.aegis-keep` of its own; back leaves the real one where it is, which it
 * could not move anyway. A move on one volume is a rename: nothing is copied,
 * and a link is moved as a link. Errors do not stop the rest; the caller
 * lists what is left.
 */
const MOVE_PS = '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -Command ';
const MOVE_CMD = MOVE_PS + '"Remove-Item -LiteralPath (Join-Path $env:AEGIS_MOVE_FROM \'.aegis-keep\') -Force -ErrorAction SilentlyContinue; '
    + 'Get-ChildItem -LiteralPath $env:AEGIS_MOVE_FROM -Force | Move-Item -Destination $env:AEGIS_MOVE_TO -ErrorAction Continue"';
const MOVE_BACK_CMD = MOVE_PS + '"Get-ChildItem -LiteralPath $env:AEGIS_MOVE_FROM -Force | Where-Object Name -ne \'.aegis-keep\' '
    + '| Move-Item -Destination $env:AEGIS_MOVE_TO -ErrorAction Continue"';

function moveAsAccount({ account, from, to, dropKeep, logDir, timeoutMs = 300000 }, deps = {}) {
    for (const p of [from, to]) {
        if (typeof p !== 'string' || !path.isAbsolute(p) || path.dirname(p) === p || /["%]/.test(p)) {
            throw new TypeError(`moveAsAccount takes a full path below a parent, not ${JSON.stringify(p)}`);
        }
    }
    return runFixed({
        account, buildCmd: dropKeep ? MOVE_CMD : MOVE_BACK_CMD,
        buildEnv: { AEGIS_MOVE_FROM: from, AEGIS_MOVE_TO: to }, logDir, timeoutMs
    }, deps);
}

/**
 * The fixed command a build account runs to empty folders of its own and keep
 * each folder: from inside it, `rd /s /q .` removes everything it holds and
 * fails on the folder itself, which is the command's current folder. So the
 * folder keeps the access list it was given. `rd` removes a junction or a
 * mount point it meets without entering it. `&&`: a folder that is not there
 * leaves the command where it started, and nothing is removed there.
 */
function emptyCommand(count) {
    return Array.from({ length: count }, (_, i) => `(cd /d "%AEGIS_EMPTY_${i + 1}%" && rd /s /q .)`).join(' & ');
}

/**
 * Empties `dirs` as `account` (a build account), in one logon, under the
 * account's own token: what it wrote is removed with its rights alone, and
 * the backend never walks a tree the account could change under it. Each path
 * travels in the environment, never on the command line, and must be a full
 * path below a parent: run from anywhere else, the command would empty that.
 *
 * Whether each folder is empty is not read from the exit code (`rd` on the
 * current folder always fails): the caller lists each folder afterwards.
 */
async function emptyFolders({ account, dirs, logDir, timeoutMs = 120000 }, deps = {}) {
    if (!Array.isArray(dirs) || !dirs.length) throw new TypeError('emptyFolders needs at least one folder');
    const buildEnv = {};
    dirs.forEach((dir, i) => {
        if (typeof dir !== 'string' || !path.isAbsolute(dir) || path.dirname(dir) === dir || /["%]/.test(dir)) {
            throw new TypeError(`emptyFolders takes a full path below a parent, not ${JSON.stringify(dir)}`);
        }
        buildEnv[`AEGIS_EMPTY_${i + 1}`] = dir;
    });
    return runFixed({ account, buildCmd: emptyCommand(dirs.length), buildEnv, logDir, timeoutMs }, deps);
}

/**
 * Runs a fixed command as `account`, from System32, with no profile: what
 * runAsAccount and emptyFolders share. The command takes nothing from a user;
 * what it acts on comes in `buildEnv`.
 */
async function runFixed({ account, buildCmd, buildEnv, logDir, timeoutMs },
    { launch = runLauncher, makeDir = (dir) => require('./symlinkGuard').makeSystemDir(dir) } = {}) {
    makeDir(logDir);
    const id = crypto.randomBytes(16).toString('hex');
    const installLog = path.join(logDir, `${id}-install.log`);
    const buildLog = path.join(logDir, `${id}-build.log`);
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    try {
        await launch({
            workspace: path.join(root, 'System32'), account, installCmd: '', buildCmd, timeoutMs,
            buildEnv, installLog, buildLog
        });
    } catch (e) {
        let printed = '';
        try { printed = fs.readFileSync(buildLog, 'utf8').trim(); } catch (_) { /* nothing written */ }
        if (printed) e.output = `${e.output || e.message}\n${printed}`;
        throw e;
    } finally {
        for (const f of [installLog, buildLog]) {
            try { fs.unlinkSync(f); } catch (_) { /* not written */ }
        }
    }
}

module.exports = {
    runLauncher, runAsAccount, emptyFolders, moveAsAccount, buildSafeEnv, SANDBOX_START_EXIT, ACCOUNT_NOT_QUIET_EXIT, PURGE_CMD,
    MOVE_CMD, MOVE_BACK_CMD
};
