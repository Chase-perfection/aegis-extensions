'use strict';

const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const machineStore = require('../machineStore');
const hostTools = require('./hostTools');

const SCRIPT_PATH = path.join(__dirname, 'run-sandboxed-build.ps1');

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
    { execFile = childProcess.execFile, secretFor = machineStore.getBuildAccountSecret } = {}) {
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
        const settle = () => {
            if (!result || !exited) return;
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
            timeout: timeoutMs + 15000,
            // Cancelling from the build console kills pwsh, and the Job Object
            // the script created is set to KILL_ON_JOB_CLOSE, so the install or
            // build process inside it dies with its parent rather than being
            // orphaned under a restricted account nobody can see.
            signal,
            // Only what pwsh.exe itself needs to start and run on Windows, plus
            // the one secret this script needs -- never a blanket pass-through of
            // process.env, so a future Aegis secret added elsewhere in the
            // backend cannot leak into a build without someone having to add it
            // here deliberately.
            env: buildSafeEnv(secret, buildEnv, hostTools.toolDirs())
        }, (err, stdout, stderr) => {
            if (err) {
                // The script asks pwsh for plain text; a pwsh older than 7.2
                // ignores that and colours its errors anyway.
                err.output = String(stderr || stdout || err.message).replace(/\x1b\[[0-9;]*m/g, '');
                // Exit 3 is the script saying Windows refused to start the
                // process as this account: the slot is broken, the project is
                // not at fault, and nothing of it ran.
                if (err.code === SANDBOX_START_EXIT) err.sandboxStart = true;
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
async function runAsAccount({ account, target, logDir, timeoutMs = 120000 },
    { launch = runLauncher, makeDir = (dir) => require('./symlinkGuard').makeSystemDir(dir) } = {}) {
    makeDir(logDir);
    const id = crypto.randomBytes(16).toString('hex');
    const installLog = path.join(logDir, `${id}-install.log`);
    const buildLog = path.join(logDir, `${id}-build.log`);
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    try {
        await launch({
            workspace: path.join(root, 'System32'), account, installCmd: '', buildCmd: PURGE_CMD, timeoutMs,
            buildEnv: { AEGIS_PURGE_TARGET: target }, installLog, buildLog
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

module.exports = { runLauncher, runAsAccount, buildSafeEnv, SANDBOX_START_EXIT, PURGE_CMD };
