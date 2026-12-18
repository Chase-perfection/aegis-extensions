/**
 * Files in a project's data folder, put there by a tenant administrator.
 *
 * A site sometimes needs a file in `AEGIS_DATA_DIR` that is not in its
 * repository and that it does not create itself: a large executable it offers
 * for download, a seed file, a certificate it reads. Without this the only way
 * was the host's file system, which needs Windows administrator rights and
 * leaves no trace in Aegis.
 *
 * `projectData.js` reads the databases at the top of the folder; this file
 * browses, uploads, downloads and deletes any file, in subfolders too. The
 * rules that keep it inside the folder:
 *
 * - A path is relative, `/`-separated, at most `MAX_DEPTH` segments, and every
 *   segment matches `SEGMENT_RE`: no `..`, no leading dot, no separator, no
 *   drive letter, no colon (so no alternate data stream). A path is refused,
 *   never cleaned up into something else.
 * - Every existing component is `lstat`ed and a link of any kind (symlink,
 *   junction) is refused, never followed. Aegis runs as SYSTEM and the folder
 *   is one a deployed application writes to, so a link planted there could
 *   otherwise point anywhere.
 * - The joined path is resolved and compared with the folder as a directory
 *   prefix plus separator, so `<data>-other` is not inside `<data>`.
 * - An upload is streamed to a temporary file beside its target and renamed
 *   over it at the end, so a cut connection leaves the old file whole. The
 *   size is checked against the tenant limit from `Content-Length` before the
 *   first byte is written, and counted again while streaming.
 * - The project's database file, and its journal files, cannot be replaced or
 *   deleted while its process runs: SQLite holds it open, and swapping it
 *   underneath corrupts it.
 *
 * Uploaded files inherit the ACL Aegis puts on `data/` before each start
 * (`runtime.grantData`, inheritable), so the running site reads them at once.
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const projectStore = require('./projectStore');
const migrations = require('./migrations');

const SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9._ ()+-]{0,119}$/;
const MAX_DEPTH = 8;
const MAX_LIST = 1000;
const TMP_PREFIX = '.aegis-upload-';

const DEFAULT_LIMIT_MB = 200;
const MAX_LIMIT_MB = 4096;

function fail(code, message, status) {
    return Object.assign(new Error(message || code), { code, status: status || 400 });
}

/* ------------------------------------------------------------------ */
/* tenant setting: the upload limit                                    */
/* ------------------------------------------------------------------ */

function settingsFile(tenantPaths) {
    return path.join(projectStore.deployRoot(tenantPaths), 'files-settings.json');
}

/** `{ uploadLimitMb }`, the default when nothing was saved or the file is unreadable. */
function readSettings(tenantPaths) {
    try {
        const raw = JSON.parse(fs.readFileSync(settingsFile(tenantPaths), 'utf8'));
        const mb = raw && raw.uploadLimitMb;
        if (Number.isInteger(mb) && mb >= 1 && mb <= MAX_LIMIT_MB) return { uploadLimitMb: mb };
    } catch (_) { /* the default below */ }
    return { uploadLimitMb: DEFAULT_LIMIT_MB };
}

function writeSettings(tenantPaths, { uploadLimitMb } = {}) {
    if (!Number.isInteger(uploadLimitMb) || uploadLimitMb < 1 || uploadLimitMb > MAX_LIMIT_MB) {
        throw fail('bad_upload_limit', `the limit is a whole number of MB from 1 to ${MAX_LIMIT_MB}`);
    }
    const file = settingsFile(tenantPaths);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ uploadLimitMb }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return { uploadLimitMb };
}

/* ------------------------------------------------------------------ */
/* paths                                                               */
/* ------------------------------------------------------------------ */

/** The segments of a relative path, or a throw. '' is the folder itself. */
function segmentsOf(rel) {
    if (rel === undefined || rel === null || rel === '') return [];
    if (typeof rel !== 'string' || rel.length > 1000) throw fail('bad_path', 'not a path');
    const parts = rel.split('/');
    if (parts.length > MAX_DEPTH) throw fail('bad_path', `deeper than ${MAX_DEPTH} folders`);
    for (const part of parts) {
        if (!SEGMENT_RE.test(part) || part.endsWith('.') || part.endsWith(' ')) {
            throw fail('bad_path', `not an allowed name: ${part}`);
        }
    }
    return parts;
}

/**
 * Resolves a relative path inside the project's data folder.
 *
 * `{ root, full, segments, exists, stat }`. Every component that exists is
 * `lstat`ed: a link anywhere on the way is refused. `exists` is false when the
 * last component (or one before it) is not there yet, which an upload accepts
 * and every other operation refuses.
 */
function resolve(tenantPaths, projectId, rel) {
    const segments = segmentsOf(rel);
    const root = path.resolve(projectStore.ensureDataDir(tenantPaths, projectId));
    const rootStat = fs.lstatSync(root);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw fail('bad_path', 'the data folder is not a folder');
    let current = root;
    let stat = rootStat;
    let exists = true;
    for (const part of segments) {
        current = path.join(current, part);
        if (!exists) continue;
        try {
            stat = fs.lstatSync(current);
        } catch (_) {
            exists = false;
            stat = null;
            continue;
        }
        if (stat.isSymbolicLink()) throw fail('bad_path', `${part} is a link, which Aegis will not follow`);
    }
    const full = path.resolve(current);
    if (full !== root && !full.startsWith(root + path.sep)) throw fail('bad_path', 'outside the data folder');
    return { root, full, segments, exists, stat };
}

/** The database file of the project and its journal files, as names at the top of `data/`. */
function protectedNames(project) {
    const db = (project && project.dbFile) || migrations.DEFAULT_DB;
    return [db, `${db}-wal`, `${db}-shm`, `${db}-journal`].map((n) => n.toLowerCase());
}

function guardDatabase(project, segments, running) {
    if (running && segments.length === 1 && protectedNames(project).includes(segments[0].toLowerCase())) {
        throw fail('db_in_use', 'the database file is open by the running site', 409);
    }
}

/* ------------------------------------------------------------------ */
/* operations                                                          */
/* ------------------------------------------------------------------ */

/** One folder: `{ path, entries: [{ name, type, bytes, modified }] }`, folders first. */
function list(tenantPaths, projectId, rel) {
    const at = resolve(tenantPaths, projectId, rel);
    if (!at.exists) throw fail('unknown_path', 'no such folder', 404);
    if (!at.stat.isDirectory()) throw fail('not_a_folder', 'not a folder');
    const entries = [];
    for (const e of fs.readdirSync(at.full, { withFileTypes: true })) {
        if (entries.length >= MAX_LIST) break;
        if (e.name.startsWith(TMP_PREFIX)) continue;
        let st;
        try { st = fs.lstatSync(path.join(at.full, e.name)); } catch (_) { continue; }
        const type = st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'folder' : st.isFile() ? 'file' : 'other';
        entries.push({ name: e.name, type, bytes: type === 'file' ? st.size : null, modified: st.mtimeMs });
    }
    entries.sort((a, b) => (a.type === 'folder') !== (b.type === 'folder')
        ? (a.type === 'folder' ? -1 : 1) : a.name.localeCompare(b.name));
    return { path: at.segments.join('/'), entries };
}

/** A file to send back: `{ full, name, bytes }`. */
function fileFor(tenantPaths, projectId, rel) {
    const at = resolve(tenantPaths, projectId, rel);
    if (!at.segments.length || !at.exists) throw fail('unknown_path', 'no such file', 404);
    if (!at.stat.isFile()) throw fail('not_a_file', 'not a file');
    return { full: at.full, name: at.segments[at.segments.length - 1], bytes: at.stat.size };
}

function sha256File(full) {
    return new Promise((done, reject) => {
        const hash = crypto.createHash('sha256');
        fs.createReadStream(full).on('error', reject).on('data', (c) => hash.update(c)).on('end', () => done(hash.digest('hex')));
    });
}

/**
 * Checks an upload before any byte is read. Throws with the refusal code;
 * returns `{ at, replacing, limitBytes }` otherwise.
 */
function prepareUpload(tenantPaths, project, rel, { declaredBytes, replace, running }) {
    const at = resolve(tenantPaths, project.id, rel);
    if (!at.segments.length) throw fail('bad_path', 'name the file to write');
    guardDatabase(project, at.segments, running);
    const limitBytes = readSettings(tenantPaths).uploadLimitMb * 1024 * 1024;
    if (Number.isFinite(declaredBytes) && declaredBytes > limitBytes) throw fail('too_large', 'over the tenant limit', 413);
    const replacing = at.exists;
    if (replacing && !at.stat.isFile()) throw fail('not_a_file', 'a folder has this name', 409);
    if (replacing && !replace) throw fail('file_exists', 'a file has this name', 409);
    // A parent that exists as a file, or as a link, was refused by `resolve`
    // or is caught here, before the stream starts.
    let parent = at.root;
    for (const part of at.segments.slice(0, -1)) {
        parent = path.join(parent, part);
        let st = null;
        try { st = fs.lstatSync(parent); } catch (_) { break; }
        if (!st.isDirectory()) throw fail('bad_path', `${part} is not a folder`);
    }
    return { at, replacing, limitBytes };
}

/**
 * Streams `source` into the file `prepareUpload` checked. Resolves
 * `{ path, bytes, sha256, replaced }`. The temporary file is removed on any
 * failure, so a refused or cut upload leaves nothing behind.
 */
function writeUpload(prepared, source) {
    const { at, replacing, limitBytes } = prepared;
    fs.mkdirSync(path.dirname(at.full), { recursive: true });
    // Walked again after mkdir: a link the site planted in the chain since
    // `prepareUpload` looked is refused rather than written through.
    let parent = at.root;
    for (const part of at.segments.slice(0, -1)) {
        parent = path.join(parent, part);
        const st = fs.lstatSync(parent);
        if (st.isSymbolicLink() || !st.isDirectory()) {
            return Promise.reject(fail('bad_path', `${part} is a link or not a folder`));
        }
    }
    const tmp = path.join(path.dirname(at.full), `${TMP_PREFIX}${crypto.randomBytes(8).toString('hex')}`);
    return new Promise((done, reject) => {
        const hash = crypto.createHash('sha256');
        let bytes = 0;
        let finished = false;
        const out = fs.createWriteStream(tmp, { flags: 'wx' });
        const abort = (err) => {
            if (finished) return;
            finished = true;
            source.unpipe(out);
            out.destroy();
            fs.rm(tmp, { force: true }, () => reject(err));
        };
        source.on('data', (chunk) => {
            bytes += chunk.length;
            if (bytes > limitBytes) {
                abort(fail('too_large', 'over the tenant limit', 413));
                if (typeof source.destroy === 'function') source.destroy();
                return;
            }
            hash.update(chunk);
        });
        source.on('aborted', () => abort(fail('upload_aborted', 'the connection closed before the end')));
        source.on('error', (e) => abort(fail('upload_aborted', e.message)));
        out.on('error', (e) => abort(fail('write_failed', e.message, 500)));
        out.on('finish', () => {
            if (finished) return;
            finished = true;
            try {
                fs.renameSync(tmp, at.full);
            } catch (e) {
                fs.rmSync(tmp, { force: true });
                return reject(fail('write_failed', e.message, 500));
            }
            done({ path: at.segments.join('/'), bytes, sha256: hash.digest('hex'), replaced: replacing });
        });
        source.pipe(out);
    });
}

/** Deletes one file. Resolves `{ path, bytes, sha256 }` of what was removed. */
async function remove(tenantPaths, project, rel, { running }) {
    const at = resolve(tenantPaths, project.id, rel);
    if (!at.segments.length) throw fail('bad_path', 'name the file to delete');
    if (!at.exists) throw fail('unknown_path', 'no such file', 404);
    if (!at.stat.isFile()) throw fail('not_a_file', 'only files are deleted here');
    guardDatabase(project, at.segments, running);
    const sha256 = await sha256File(at.full);
    fs.rmSync(at.full);
    return { path: at.segments.join('/'), bytes: at.stat.size, sha256 };
}

module.exports = {
    SEGMENT_RE, MAX_DEPTH, DEFAULT_LIMIT_MB, MAX_LIMIT_MB,
    segmentsOf, resolve, list, fileFor, prepareUpload, writeUpload, remove,
    readSettings, writeSettings
};
