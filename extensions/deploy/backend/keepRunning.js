/**
 * Puts back the process of every project that should have one and does not.
 *
 * A process can be missing for two reasons: it did not start with the backend
 * (its database was not up yet, GitHub or the disk was slow), or it stopped
 * later. Both used to leave the port answering 503 until somebody clicked Deploy.
 *
 * One sweep answers both. It compares what is published with what runs, so
 * nothing has to report a failure to it, and a restart of the backend is only
 * the sweep that finds every project missing.
 *
 * It never gives up. A site whose database is down for an hour comes back when
 * the database does, and a site that cannot start costs one try every quarter
 * of an hour. `statusOf` is what lets the page say which of the two it is.
 */

'use strict';

const runtime = require('./runtime');
const projectStore = require('./projectStore');
const deployService = require('./deployService');

const SWEEP_MS = 15 * 1000;

/** Waits between tries, in ms. The last one repeats. */
const RETRY_MS = [15, 30, 60, 120, 300, 900].map((s) => s * 1000);

/** Up for this long, a process is considered well and its next stop starts from zero. */
const STABLE_MS = 10 * 60 * 1000;

/** `<slug>/<projectId>` -> { attempts, nextAt, busy, error }. */
const tries = new Map();

/** Whether this project is published and served by a process. */
function wanted(project) {
    return project.runtime === 'node' && !!project.lastSha && !!project.port;
}

async function relaunch({ slug, tenantPaths, project, rec, start, now }) {
    rec.busy = true;
    rec.attempts += 1;
    try {
        const { port } = await start({ slug, tenantPaths, project });
        rec.error = null;
        console.log(`[Deploy] ${slug}: ${project.id} application answering on 127.0.0.1:${port}`);
    } catch (e) {
        rec.error = e.code || 'error';
        console.error(`[Deploy] ${slug}: ${project.id} did not start (${rec.error}): ${e.message}`);
    } finally {
        const wait = RETRY_MS[Math.min(rec.attempts, RETRY_MS.length) - 1];
        rec.nextAt = now() + wait;
        rec.busy = false;
    }
}

/**
 * One pass. Returns the promises of the starts it made, which the timer ignores
 * and a test awaits: an application takes seconds to boot and nothing waits on it.
 */
function sweep({ pathsFor, tenantsRoot, start = deployService.startCurrent, now = Date.now }) {
    if (!runtime.isEnabled()) return [];
    const seen = new Set();
    const started = [];
    for (const { slug, tenantPaths } of projectStore.tenantsWithProjects(tenantsRoot(), pathsFor)) {
        for (const project of projectStore.listProjects(tenantPaths)) {
            if (!wanted(project)) continue;
            const k = `${slug}/${project.id}`;
            seen.add(k);
            const rec = tries.get(k);

            const upSince = runtime.startedAt(slug, project.id);
            if (upSince !== null) {
                if (rec && !rec.busy && now() - upSince >= STABLE_MS) tries.delete(k);
                continue;
            }
            // A deployment or a storage switch stops and starts the process itself.
            if (deployService.isDeploying(slug, project.id)) continue;
            if (rec && (rec.busy || now() < rec.nextAt)) continue;

            const fresh = rec || { attempts: 0, nextAt: 0, busy: false, error: null };
            tries.set(k, fresh);
            started.push(relaunch({ slug, tenantPaths, project, rec: fresh, start, now }));
        }
    }
    // An id is handed to the next project of the same name, which must not
    // inherit the wait of the one that was deleted.
    for (const k of tries.keys()) if (!seen.has(k)) tries.delete(k);
    return started;
}

/** For the page, when the process is not running. Null on a host that runs none. */
function statusOf(slug, projectId) {
    if (!runtime.isEnabled()) return null;
    const rec = tries.get(`${slug}/${projectId}`);
    return { attempts: rec ? rec.attempts : 0, nextAt: rec && !rec.busy ? rec.nextAt : null };
}

let timer = null;

/** Starts every process, then keeps watching. Called once, at boot. */
function keepRunning({ pathsFor, tenantsRoot }) {
    if (timer || !runtime.isEnabled()) return;
    const pass = () => {
        try {
            sweep({ pathsFor, tenantsRoot });
        } catch (e) {
            console.error(`[Deploy] could not check the running sites: ${e.message}`);
        }
    };
    pass();
    timer = setInterval(pass, SWEEP_MS);
    timer.unref();
}

module.exports = { keepRunning, sweep, statusOf, RETRY_MS, STABLE_MS, _tries: tries };
