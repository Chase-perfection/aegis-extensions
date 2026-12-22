'use strict';

/**
 * Makes sure nothing runs as a restricted account before the backend acts on
 * what the account wrote, or lends it to another project.
 *
 * Ending a build's Job is not enough: a process started through WMI is
 * outside the Job, a scheduled task or a BITS transfer starts one later, and
 * a site can outlive a backend that was killed. end-account.ps1 ends all
 * three and counts what is left.
 */

const path = require('path');
const childProcess = require('child_process');

const SCRIPT = path.join(__dirname, 'end-account.ps1');
const TIMEOUT_MS = 90000;
/** end-account.ps1: the account does not exist. */
const NO_ACCOUNT_EXIT = 3;

function runScript(account) {
    const root = process.env.SystemRoot || 'C:\\Windows';
    const system = path.join(root, 'System32');
    const home = path.join(system, 'WindowsPowerShell', 'v1.0');
    // Built here, not inherited: a PSModulePath from pwsh 7 hides the task and
    // BITS modules from Windows PowerShell.
    const env = {
        SystemRoot: root, windir: root, PATH: `${system};${root}`, TEMP: path.join(root, 'Temp'), TMP: path.join(root, 'Temp'),
        PSModulePath: path.join(home, 'Modules'), AEGIS_END_ACCOUNT: account
    };
    return new Promise((resolve, reject) => {
        childProcess.execFile(path.join(home, 'powershell.exe'),
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT],
            { env, windowsHide: true, timeout: TIMEOUT_MS, encoding: 'utf8' },
            (err, stdout, stderr) => (err ? reject(Object.assign(err, { output: String(stderr || err.message).trim() })) : resolve(stdout)));
    });
}

let runner = runScript;

/**
 * Ends every process, scheduled task and BITS transfer of `account` and
 * resolves to how many there were. Rejects with `sandbox_unavailable`:
 * `sandboxStart` when the account is at fault (it does not exist, or something
 * of it is still there after three rounds), `hostFault` when the check itself
 * could not run, which says nothing about the account.
 */
async function endAccount(account, { platform = process.platform, log = console.warn } = {}) {
    if (platform !== 'win32') return 0;
    let out;
    try {
        out = await runner(account);
    } catch (e) {
        const why = String(e.output || e.message).split(/\r?\n/)[0];
        throw Object.assign(new Error(`could not check what still runs as ${account}: ${why}`),
            { code: 'sandbox_unavailable' }, e.code === NO_ACCOUNT_EXIT ? { sandboxStart: true, missing: true } : { hostFault: true });
    }
    const m = /^left (\d+) (\d+) (\d+) ended (\d+)\s*$/m.exec(String(out));
    if (!m) {
        throw Object.assign(new Error(`could not check what still runs as ${account}: unexpected answer`),
            { code: 'sandbox_unavailable', hostFault: true });
    }
    const [processes, tasks, transfers, ended] = m.slice(1).map(Number);
    if (processes + tasks + transfers) {
        throw Object.assign(new Error(`${account} still has ${processes} process(es), ${tasks} scheduled task(s) and `
            + `${transfers} transfer(s) that could not be ended`), { code: 'sandbox_unavailable', sandboxStart: true });
    }
    if (ended) log(`[Deploy] ${account}: ended ${ended} process(es), task(s) or transfer(s) left running`);
    return ended;
}

/** Accounts a site may start as: checked once in the life of this backend. */
const settled = new Map();

/**
 * Before the first site of this backend starts: nothing an earlier backend
 * started, nor anything that left its Job, still runs as any site account.
 * All of them, since a leftover of one may write the data of a project that
 * another account now serves. Once per account and never again: later on its
 * processes are the sites. A failure is not kept, so the next start tries
 * again, and only the starting account's own failure refuses the start.
 */
async function settleAccounts(account, all, { end = endAccount } = {}) {
    const names = [...new Set([account, ...all])];
    const results = await Promise.all(names.map((name) => {
        const key = name.toLowerCase();
        if (!settled.has(key)) {
            const p = end(name).then(() => null, (e) => {
                settled.delete(key);
                console.warn(`[Deploy] ${name}: ${e.message}`);
                return e;
            });
            settled.set(key, p);
        }
        return settled.get(key);
    }));
    if (results[0]) throw Object.assign(new Error(results[0].message), { code: 'runtime_acl_failed' });
}

/** For the tests: what runs the script, and every account to check again. */
function setRunner(fn) {
    runner = fn || runScript;
    settled.clear();
}

module.exports = { endAccount, settleAccounts, setRunner };
