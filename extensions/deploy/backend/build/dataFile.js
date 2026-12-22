'use strict';

/**
 * Lists a folder of a project's data folder, and puts, copies out and deletes
 * one file in it.
 *
 * The site account writes that folder, so between a check of a path and its
 * use it can turn a subfolder into a junction, and the service would then
 * write or read wherever that leads, as SYSTEM. Node opens files by path only.
 * On Windows DataFile.cs does it instead, each folder opened from the handle
 * of its parent.
 *
 * `work` is a folder only the service opens: the bytes wait there, and
 * Add-Type compiles there rather than in the shared temp folder.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');

const SCRIPT = path.join(__dirname, 'data-file.ps1');
// The largest upload allowed, 4 GB, on a slow disk.
const TIMEOUT_MS = 15 * 60 * 1000;
const TMP_PREFIX = '.aegis-upload-';
/** What the helper refuses with, and the HTTP status of each. */
const STATUS = { bad_path: 400, not_a_file: 400, unknown_path: 404, file_exists: 409, file_busy: 409, disk_full: 507 };

function fail(code) {
    return Object.assign(new Error(code), { code, status: STATUS[code] });
}

function runHelper(op, work) {
    const root = process.env.SystemRoot || 'C:\\Windows';
    const system = path.join(root, 'System32');
    const home = path.join(system, 'WindowsPowerShell', 'v1.0');
    const env = {
        SystemRoot: root, windir: root, PATH: `${system};${root}`, TEMP: work, TMP: work,
        PSModulePath: path.join(home, 'Modules'), AEGIS_DATA_FILE: JSON.stringify(op)
    };
    return new Promise((resolve, reject) => {
        childProcess.execFile(path.join(home, 'powershell.exe'),
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT],
            { env, windowsHide: true, timeout: TIMEOUT_MS, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
            (err, stdout, stderr) => {
                if (!err) return resolve(stdout.trim());
                const refused = /^refused:([a-z_]+)\s*$/m.exec(stdout);
                if (refused && STATUS[refused[1]]) return reject(fail(refused[1]));
                return reject(new Error(String(stderr || stdout || err.message).trim().split(/\r?\n/)[0]));
            });
    });
}

/* Off Windows, where no site account exists: the same answers, by path. */

function plainPath(root, names, make) {
    let at = root;
    for (const name of names.slice(0, -1)) {
        at = path.join(at, name);
        if (make) { try { fs.mkdirSync(at); } catch (e) { if (e.code !== 'EEXIST') throw e; } }
        let st;
        try { st = fs.lstatSync(at); } catch (_) { throw fail('unknown_path'); }
        if (!st.isDirectory()) throw fail('bad_path');
    }
    return path.join(at, names[names.length - 1]);
}

function existing(root, names) {
    const full = plainPath(root, names, false);
    let st;
    try { st = fs.lstatSync(full); } catch (_) { throw fail('unknown_path'); }
    if (st.isSymbolicLink() || st.nlink > 1) throw fail('bad_path');
    if (!st.isFile()) throw fail('not_a_file');
    return { full, bytes: st.size };
}

function byPath(op) {
    if (op.verb === 'list') {
        const dir = plainPath(op.root, [...op.names, '.'], false);
        return fs.readdirSync(dir, { withFileTypes: true })
            .filter((e) => e.name !== op.hidden && !e.name.startsWith(op.temporary)).slice(0, op.max).map((e) => {
                const st = fs.lstatSync(path.join(dir, e.name));
                const type = st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'folder' : 'file';
                return `${type} ${st.size} ${Math.round(st.mtimeMs)} ${Buffer.from(e.name).toString('base64')}`;
            }).join('\n');
    }
    if (op.verb === 'put') {
        const full = plainPath(op.root, op.names, true);
        const tmp = path.join(path.dirname(full), op.temporary);
        try {
            fs.copyFileSync(op.file, tmp, fs.constants.COPYFILE_EXCL);
            if (op.replace) fs.renameSync(tmp, full);
            else fs.linkSync(tmp, full);
        } catch (e) {
            throw e.code === 'EEXIST' ? fail('file_exists') : e;
        } finally {
            fs.rmSync(tmp, { force: true });
        }
        return 'ok';
    }
    const { full, bytes } = existing(op.root, op.names);
    if (op.verb === 'take') {
        fs.copyFileSync(full, op.file, fs.constants.COPYFILE_EXCL);
        return String(bytes);
    }
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    fs.rmSync(full);
    return `${bytes} ${sha256}`;
}

async function run(op, work) {
    return process.platform === 'win32' ? runHelper(op, work) : byPath(op);
}

/** The first `max` entries of a folder, `{ name, type, bytes, modified }`, without `hidden`. `names` empty: `root`. */
async function list(root, names, { work, hidden, max }) {
    const out = await run({ verb: 'list', root, names, hidden, max, temporary: TMP_PREFIX }, work);
    return out.split('\n').filter(Boolean).map((line) => {
        const [type, bytes, modified, name] = line.trim().split(' ');
        return { name: Buffer.from(name, 'base64').toString(), type, bytes: type === 'file' ? Number(bytes) : null, modified: Number(modified) };
    });
}

/** Copies `file` to `names` under `root`, folders made on the way. An existing file only with `replace`. */
async function put(root, names, file, { work, replace = false }) {
    await run({ verb: 'put', root, names, file, replace, temporary: TMP_PREFIX + crypto.randomBytes(8).toString('hex') }, work);
}

/** Copies the file out to `file`, which must not exist. Resolves its size. */
async function take(root, names, file, { work }) {
    return Number(await run({ verb: 'take', root, names, file }, work));
}

/** Deletes the file. Resolves `{ bytes, sha256 }` of what it held. */
async function remove(root, names, { work }) {
    const [bytes, sha256] = (await run({ verb: 'remove', root, names }, work)).split(' ');
    return { bytes: Number(bytes), sha256 };
}

module.exports = { list, put, take, remove, TMP_PREFIX };
