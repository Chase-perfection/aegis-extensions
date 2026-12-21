'use strict';

const path = require('path');
const { assertNoSymlinks } = require('./symlinkGuard');

/** Long enough for a cold logon on a loaded host, short enough to hold no slot for long. */
const PROBE_TIMEOUT_MS = 30000;

/**
 * Starts `cmd /c exit 0` as every build account, and puts each slot in or out
 * of service on the answer.
 *
 * The point is to learn that an account is broken before a deployment does. A
 * wrong stored password, a disabled account or a folder Windows will not open
 * used to surface as a failed build, at the moment someone was waiting on it,
 * in words that blamed the project.
 *
 * Each slot is borrowed like a build borrows it, so a probe never runs in a
 * workspace a build is using, and waits its turn behind one that is. The
 * workspace is not emptied: the next build does that.
 *
 * `runLauncher` and `scopeWorkspace` are the builder's own, injected the same
 * way, so tests run this with no Windows account.
 */
async function probeAll({ pool, workspaceRoot, runLauncher, scopeWorkspace, fs = require('fs') }) {
    const results = [];
    for (const account of pool.slots) {
        results.push(await probeOne({ pool, workspaceRoot, runLauncher, scopeWorkspace, fs, account }));
    }
    return results;
}

async function probeOne({ pool, workspaceRoot, runLauncher, scopeWorkspace, fs, account }) {
    // Listed for sites too: never run, never walked (accountPool.js).
    if (pool.isExcluded && pool.isExcluded(account)) {
        const row = pool.health().find((h) => h.account === account);
        return { account, ok: false, error: row ? row.error : 'excluded' };
    }
    // A quarantined slot is not in the free list, so it cannot be borrowed:
    // it is probed where it stands, and only `restore` brings it back. No
    // build holds it and no process of it runs either way.
    const held = pool.health().find((h) => h.account === account);
    const inService = !(held && held.ok === false);
    if (inService) await pool.borrow(account);
    let logs = null;
    try {
        const workspace = path.join(workspaceRoot, account);
        fs.mkdirSync(workspace, { recursive: true });
        // Required here and not at load: builder.js is the larger module, and
        // the logs are the one thing the probe shares with a build.
        const builder = require('./builder');
        logs = await builder.openLogs(workspaceRoot, account);
        // Only when the list is not already exact, and then never through a
        // link the last build left: the workspace is not emptied here, so one
        // with a link in it is emptied by the account itself, never walked by
        // the backend, and the list is set on the empty folder; what the
        // account could not remove fails the probe (builder.emptyAsAccount).
        if (scopeWorkspace) {
            await scopeWorkspace(workspace, account, {
                beforeReplace: async () => {
                    try {
                        assertNoSymlinks(workspace);
                    } catch (e) {
                        if (e.code !== 'unsafe_symlink') throw e;
                        await builder.emptyAsAccount(workspace, account, { launch: runLauncher, logDir: path.dirname(logs.installLog) });
                    }
                }
            });
        }
        await runLauncher({
            workspace, account, installCmd: '', buildCmd: 'exit 0', timeoutMs: PROBE_TIMEOUT_MS,
            installLog: logs.installLog, buildLog: logs.buildLog
        });
        pool.restore(account);
        return { account, ok: true };
    } catch (e) {
        const reason = String(e.output || e.message || 'unknown error').split(/\r?\n/).find((l) => l.trim()) || 'unknown error';
        // Only a slot fault takes the account out. A probe that timed out on a
        // busy host says nothing about the account.
        if (e.sandboxStart || e.code === 'build_account_unconfigured') pool.quarantine(account, reason);
        return { account, ok: false, error: reason };
    } finally {
        if (logs) {
            for (const f of [logs.installLog, logs.buildLog]) {
                try { fs.unlinkSync(f); } catch (_) { /* not written */ }
            }
        }
        if (inService) pool.release(account);
    }
}

module.exports = { probeAll, PROBE_TIMEOUT_MS };
