'use strict';

/**
 * A fixed-size pool of borrowable slot names (the pre-provisioned build
 * account names), with FIFO queueing when the pool is exhausted.
 *
 * Deliberately fixed and pre-provisioned, not created-and-deleted per build:
 * see docs/superpowers/specs/2026-08-18-deploy-build-sandbox-design.md,
 * "Sandbox identity". A crash mid-build leaves a slot un-released, not an
 * orphaned Windows account -- the process restarting rebuilds the pool from
 * AEGIS_BUILD_ACCOUNTS and every slot starts free again.
 *
 * A slot Windows refuses to start a process as is quarantined, not handed out
 * again: one broken account used to fail every build that landed on it, and
 * blame the project for it. sandboxProbe.js is what brings it back.
 */
function createPool(slots, { shared = [] } = {}) {
    /**
     * Slots also listed as site accounts. Out of service for good: a build
     * walks and empties its account's folders once that account has no
     * process left, and a site running as the same account is a process that
     * never goes. No check brings them back; the lists have to change.
     */
    const sharedNames = new Set(shared.map(sameAccount));
    const excluded = new Set(slots.filter((a) => sharedNames.has(sameAccount(a))));
    const free = slots.filter((a) => !excluded.has(a));
    const waiters = [];
    /** account -> { reason, at }: slots Windows refused to start a process as. */
    const quarantined = new Map();
    /** account -> { ok, error, at }: the last thing known about each slot. */
    const checked = new Map();
    for (const account of excluded) {
        quarantined.set(account, { reason: SHARED_REASON, at: Date.now() });
        checked.set(account, { ok: false, error: SHARED_REASON, at: Date.now() });
    }

    function unavailable() {
        const why = [...quarantined].map(([a, q]) => `${a}: ${q.reason}`).join('; ');
        return Object.assign(
            new Error(`every build account on this server is out of service (${why}). Run the Deploy host setup again.`),
            { code: 'sandbox_unavailable' });
    }

    /**
     * Any free slot, or with `want` that one slot (the probe checks each in
     * turn, and must not run in a workspace a build is using).
     */
    function borrow(want) {
        if (want) {
            const i = free.indexOf(want);
            if (i !== -1) return Promise.resolve(free.splice(i, 1)[0]);
        } else if (free.length) {
            return Promise.resolve(free.shift());
        }
        // Waiting is only worth it while some slot can still come back.
        if (quarantined.size >= slots.length) return Promise.reject(unavailable());
        return new Promise((resolve, reject) => waiters.push({ want, resolve, reject }));
    }

    /**
     * Hands the slot straight to the oldest waiter that takes it rather than the
     * free list, so a queue drains in the order it formed. A quarantined slot
     * goes to neither: it is held aside until `restore`.
     */
    function release(account) {
        if (quarantined.has(account)) return;
        const i = waiters.findIndex((w) => !w.want || w.want === account);
        if (i !== -1) waiters.splice(i, 1)[0].resolve(account);
        else free.push(account);
    }

    /**
     * Takes a borrowed slot out of service. The caller still calls `release`,
     * which then keeps it aside. When this was the last slot in service, nobody
     * waiting will ever be served, so they are refused now rather than hung.
     */
    function quarantine(account, reason) {
        if (excluded.has(account)) return;
        const i = free.indexOf(account);
        if (i !== -1) free.splice(i, 1);
        quarantined.set(account, { reason, at: Date.now() });
        checked.set(account, { ok: false, error: reason, at: Date.now() });
        if (quarantined.size >= slots.length) {
            const err = unavailable();
            waiters.splice(0).forEach((w) => w.reject(err));
        }
    }

    /** Puts a slot back in service, once a check proves it starts. */
    function restore(account) {
        if (excluded.has(account)) return;
        checked.set(account, { ok: true, error: null, at: Date.now() });
        if (!quarantined.delete(account)) return;
        release(account);
    }

    /** One row per slot, for the status route. `at` null means never checked. */
    function health() {
        return slots.map((account) => {
            const c = checked.get(account);
            return { account, ok: c ? c.ok : null, error: c ? c.error : null, at: c ? c.at : null };
        });
    }

    function freeCount() { return free.length; }
    function waitingCount() { return waiters.length; }
    function isExcluded(account) { return excluded.has(account); }

    return { borrow, release, quarantine, restore, health, freeCount, waitingCount, isExcluded, size: slots.length, slots: slots.slice() };
}

const SHARED_REASON = 'listed as both a site account and a build account: its builds are refused';

/**
 * One Windows account however it is written: without case, and without a
 * `.\` or `<host>\` in front, both of which name the local account.
 */
function sameAccount(name) {
    return String(name).trim().replace(/^[^\\]*\\/, '').toLowerCase();
}

function names(value) {
    return String(value || '').split(',').map((s) => s.trim()).filter(Boolean);
}

/** The process-wide pool, sized from AEGIS_BUILD_ACCOUNTS (comma-separated account names, set up by Create-BuildAccounts.ps1). */
const DEFAULT_SLOTS = names(process.env.AEGIS_BUILD_ACCOUNTS || 'aegis-build-01,aegis-build-02,aegis-build-03');

/**
 * Read here and not from runtime.js, which requires far more than a list: the
 * same variable, split the same way (runtime.accounts).
 */
const RUNTIME = new Set(names(process.env.AEGIS_RUNTIME_ACCOUNTS).map(sameAccount));
const SHARED = DEFAULT_SLOTS.filter((a) => RUNTIME.has(sameAccount(a)));
for (const account of SHARED) console.warn(`[Deploy] build account ${account} is ${SHARED_REASON}`);

const defaultPool = createPool(DEFAULT_SLOTS, { shared: SHARED });

module.exports = { createPool, defaultPool, SHARED_REASON };
