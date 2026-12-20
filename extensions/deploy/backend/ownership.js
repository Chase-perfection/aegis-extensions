/**
 * Who may see and use the source side of a project.
 *
 * A project has two halves. Running the site (environment, sign-in, settings,
 * TLS, tokens, data, redeploy, promote) is shared work: any administrator of
 * the tenant does it. The source (which repository, which branches, what the
 * clone printed) belongs to the person who connected it, and no one else sees
 * it, administrators included. This module draws that line and nothing else;
 * the routes ask it, and the page reads `sourceVisible` from the answer.
 *
 * A preview belongs to its parent's creator, not to whoever opened it: the
 * branch it serves is the parent's repository.
 *
 * A record with no `createdBy` predates the field. It keeps the behaviour it
 * had, open to the tenant's administrators, and says so in the log, because
 * locking it would lock out the person who made it too.
 */

'use strict';

const warned = new Set();

function norm(email) {
    return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

/** The record whose `createdBy` decides: the parent for a preview. */
function ownerRecord(project, parentOf) {
    if (project && project.parentId && typeof parentOf === 'function') {
        const parent = parentOf(project.parentId);
        if (parent) return parent;
    }
    return project;
}

/**
 * Whether `user` may see and act on the source of `project`.
 *
 * `parentOf(id)` returns a project record, so a preview resolves to its
 * parent. Without it a preview is judged on its own record.
 */
function canSeePrivate(user, project, parentOf) {
    const record = ownerRecord(project, parentOf);
    if (!record) return false;
    const me = norm(user && user.email);
    if (!me) return false;
    const owner = norm(record.createdBy);
    if (owner) return owner === me;

    if (!warned.has(record.id)) {
        warned.add(record.id);
        console.warn(`[Deploy] project ${record.id} has no creator on record; its source stays open to administrators`);
    }
    return !!(user && user.role === 'admin');
}

/** The refusal every private-zone route answers with. */
function refuse(res) {
    return res.status(403).json({ success: false, error: 'private_to_owner' });
}

module.exports = { canSeePrivate, refuse, _norm: norm };
