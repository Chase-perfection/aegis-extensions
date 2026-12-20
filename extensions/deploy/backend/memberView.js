/**
 * What a member who is not an administrator reads of a project and of a run.
 *
 * A member sees a site and its state: its address, whether it serves, whether
 * it is locked, its health, its usage and its deployments. The configuration
 * of a site belongs to the tenant's administrators: who may sign in to it, its
 * TLS files, the names of its variables, its build and start commands, its
 * output folder, its notices, its fallback routing, its storage, its outbound
 * network access, its usage goal and what its builds printed.
 *
 * Both views are allow lists. A field added later to the full view stays
 * closed to members until it is added here, on purpose. `tls` is rebuilt
 * rather than copied for the same reason: a field added to the TLS view
 * reaches a member only once it is added to `memberTls` below. Do not move the
 * reduction into `tlsView` in routes.js, which serves administrators too.
 *
 * Whether a request is an administrator's is asked of the `requireRole` core
 * hands to the extension, so the rule stays core's and is never copied here.
 */

'use strict';

const MEMBER_PROJECT_KEYS = Object.freeze([
    'id', 'name', 'sourceVisible', 'repoFullName', 'branch', 'rootDir', 'configVisible',
    'lastSha', 'previousSha', 'deployedAt', 'lastError', 'failureCount', 'pollGaveUp',
    'history', 'port', 'url', 'hostname', 'hostUrl', 'routerPort', 'serving', 'protected',
    'tls', 'health', 'usage', 'envCount', 'releases', 'runtime', 'running',
    'relaunch', 'draining', 'pendingSha', 'pendingAt', 'parentId', 'hasPreview', 'previews'
]);

const MEMBER_RUN_KEYS = Object.freeze([
    'id', 'projectId', 'sha', 'trigger', 'actor', 'status', 'error',
    'startedAt', 'endedAt', 'resync', 'cursor'
]);

const MEMBER_STAGE_KEYS = Object.freeze(['key', 'status', 'startedAt', 'endedAt']);

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function pick(source, keys) {
    const out = {};
    for (const key of keys) {
        if (has(source, key)) out[key] = source[key];
    }
    return out;
}

/**
 * `(requireRole) => (req) => boolean`: whether the role check core runs would
 * let this request through as an administrator.
 *
 * The check is run against a response that goes nowhere, and only a `next()`
 * with no argument, called before the check returns, counts as a yes. A
 * refusal, an exception, a `next(err)` or `next('route')`, and a check that
 * answers later all read as a member: closed by default, so a change in core
 * shows members less, never more.
 */
function adminCheck(requireRole) {
    if (typeof requireRole !== 'function') return () => false;
    const gate = requireRole('admin');
    if (typeof gate !== 'function') return () => false;
    return (req) => {
        let ok = false;
        let done = false;
        const sink = {
            statusCode: 200,
            status() { return sink; },
            json() { return sink; },
            send() { return sink; },
            end() { return sink; },
            set() { return sink; },
            setHeader() {},
            type() { return sink; },
            redirect() {}
        };
        try {
            const out = gate(req, sink, (arg) => {
                if (!done) ok = arg === undefined;
            });
            if (out && typeof out.then === 'function') out.then(() => {}, () => {});
        } catch (_) {
            ok = false;
        }
        done = true;
        return ok;
    };
}

function memberTls(tls) {
    return { enabled: !!tls && tls.enabled === true };
}

/** The full project view, cut down to what a member reads. */
function memberProjectView(view) {
    const out = pick(view || {}, MEMBER_PROJECT_KEYS);
    out.configVisible = false;
    if (has(out, 'tls')) out.tls = memberTls(view.tls);
    return out;
}

/**
 * A run as a member reads it: its state, never its console. The branch, the
 * log lines, each stage's detail and what the build asked to install stay
 * with the administrators. `projectName` comes from the project record, or is
 * null when the project is gone.
 */
function memberRunView(view, projectName) {
    const v = view || {};
    const out = pick(v, MEMBER_RUN_KEYS);
    out.projectName = projectName == null ? null : projectName;
    out.branch = null;
    out.needs = null;
    out.stages = Array.isArray(v.stages)
        ? v.stages.map((st) => Object.assign(pick(st || {}, MEMBER_STAGE_KEYS), { detail: null }))
        : [];
    out.lines = [];
    return out;
}

module.exports = { MEMBER_PROJECT_KEYS, MEMBER_RUN_KEYS, adminCheck, memberProjectView, memberRunView };
