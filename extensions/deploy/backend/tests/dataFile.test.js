'use strict';

/**
 * Files put into, copied out of and deleted from a folder a site account
 * writes: what build/dataFile.js does with a link in the way, wherever and
 * whenever it was put there. Windows only; the links are real ones.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const TOP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-data-file-')));
process.env.AEGIS_DATA_ROOT = TOP;

const test = require('node:test');
const assert = require('node:assert');
const { Readable } = require('stream');

const dataFile = require('../build/dataFile');
const projectFiles = require('../projectFiles');
const projectStore = require('../projectStore');
const reparse = require('./helpers/reparse');
const { requireRealFs } = require('./helpers/realFs');

test.after(() => reparse.removeNoFollow(TOP));

let n = 0;
/** `root` is the data folder, `outside` what no link may lead to. */
function place() {
    const base = path.join(TOP, `case-${n++}`);
    const at = { root: path.join(base, 'data'), outside: path.join(base, 'outside'), work: path.join(base, 'work') };
    for (const d of Object.values(at)) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(at.outside, 'secret.txt'), 'secret');
    at.body = path.join(at.work, 'body');
    fs.writeFileSync(at.body, 'new bytes');
    return at;
}
const outsideIsUntouched = (at) => assert.deepStrictEqual(
    [fs.readdirSync(at.outside), fs.readFileSync(path.join(at.outside, 'secret.txt'), 'utf8')], [['secret.txt'], 'secret']);

async function allRefused(at, names) {
    const work = { work: at.work };
    await assert.rejects(dataFile.put(at.root, [...names, 'planted.txt'], at.body, work), { code: 'bad_path' });
    await assert.rejects(dataFile.put(at.root, [...names, 'secret.txt'], at.body, { work: at.work, replace: true }), { code: 'bad_path' });
    await assert.rejects(dataFile.take(at.root, [...names, 'secret.txt'], path.join(at.work, 'out'), work), { code: 'bad_path' });
    await assert.rejects(dataFile.remove(at.root, [...names, 'secret.txt'], work), { code: 'bad_path' });
    await assert.rejects(dataFile.list(at.root, names, { work: at.work, max: 10 }), { code: 'bad_path' });
    assert.ok(!fs.existsSync(path.join(at.work, 'out')));
    outsideIsUntouched(at);
}

test('a junction in place of a folder leads nowhere, at the top, deeper, or as data itself', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const at = place();
    reparse.junction(path.join(at.root, 'agent'), at.outside);
    fs.mkdirSync(path.join(at.root, 'a'));
    reparse.junction(path.join(at.root, 'a', 'b'), at.outside);
    await allRefused(at, ['agent']);
    await allRefused(at, ['a', 'b']);

    const whole = place();
    fs.rmdirSync(whole.root);
    reparse.junction(whole.root, whole.outside);
    await allRefused(whole, []);
});

test('a mount point lstat reads as a folder leads nowhere either', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const at = place();
    const made = reparse.mountPoints(['volume', 'globalroot'].map((kind) => ({ kind, link: path.join(at.root, kind), target: at.outside })));
    const set = made.filter((m) => m.ok).map((m) => path.basename(m.link));
    if (!set.length) return requireRealFs(t, `no mount point could be made: ${made[0].error}`);
    for (const name of set) await allRefused(at, [name]);
});

test('a folder swapped for a junction between the check and the write leads nowhere', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const at = place();
    const tp = { root: path.join(TOP, 'tenant') };
    projectStore.saveProject(tp, { id: 'web', port: 3091, name: 'web' });
    const agent = path.join(projectStore.ensureDataDir(tp, 'web'), 'agent');
    fs.mkdirSync(agent);
    const prepared = projectFiles.prepareUpload(tp, { id: 'web' }, 'agent/planted.txt', { declaredBytes: 3 });
    fs.rmdirSync(agent);
    reparse.junction(agent, at.outside);
    await assert.rejects(projectFiles.writeUpload(prepared, Readable.from([Buffer.from('abc')])), { code: 'bad_path' });
    outsideIsUntouched(at);
    assert.deepStrictEqual(fs.readdirSync(path.join(projectStore.projectDir(tp, 'web'), 'transfers')), []);
});

test('a second name of another file is neither read nor deleted, and a replace leaves the other file alone', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const at = place();
    fs.linkSync(path.join(at.outside, 'secret.txt'), path.join(at.root, 'mine.txt'));
    await assert.rejects(dataFile.take(at.root, ['mine.txt'], path.join(at.work, 'out'), { work: at.work }), { code: 'bad_path' });
    await assert.rejects(dataFile.remove(at.root, ['mine.txt'], { work: at.work }), { code: 'bad_path' });
    await dataFile.put(at.root, ['mine.txt'], at.body, { work: at.work, replace: true });
    assert.strictEqual(fs.readFileSync(path.join(at.root, 'mine.txt'), 'utf8'), 'new bytes');
    outsideIsUntouched(at);
});

test('a file that appeared since is not overwritten, a folder is not a file, and nothing partial stays', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const at = place();
    fs.writeFileSync(path.join(at.root, 'there.txt'), 'old');
    await assert.rejects(dataFile.put(at.root, ['there.txt'], at.body, { work: at.work }), { code: 'file_exists' });
    fs.mkdirSync(path.join(at.root, 'folder'));
    await assert.rejects(dataFile.put(at.root, ['folder'], at.body, { work: at.work, replace: true }));
    await assert.rejects(dataFile.take(at.root, ['folder'], path.join(at.work, 'out'), { work: at.work }), { code: 'not_a_file' });
    await assert.rejects(dataFile.remove(at.root, ['gone.txt'], { work: at.work }), { code: 'unknown_path' });
    assert.deepStrictEqual(fs.readdirSync(at.root).sort(), ['folder', 'there.txt']);
    assert.strictEqual(fs.readFileSync(path.join(at.root, 'there.txt'), 'utf8'), 'old');
});

test('a file put there takes the rights of its folder, not those of where it waited', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const at = place();
    const GUESTS = 'S-1-5-32-546';
    reparse.icacls([at.root, '/grant', `*${GUESTS}:(OI)(CI)M`]);
    await dataFile.put(at.root, ['sub', 'app.exe'], at.body, { work: at.work });
    const entries = reparse.daclLines(reparse.saveDacl(path.join(at.root, 'sub', 'app.exe'))).flatMap(reparse.aces);
    assert.ok(entries.some((e) => e.sid === GUESTS && e.flags.includes('ID')), JSON.stringify(entries));
});

test('a listing names what is there, stops at its limit, and clears what a cut upload left', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const at = place();
    fs.mkdirSync(path.join(at.root, 'dossier'));
    fs.writeFileSync(path.join(at.root, 'été 1.txt'), 'four');
    fs.writeFileSync(path.join(at.root, '.keep'), '');
    fs.writeFileSync(path.join(at.root, `${dataFile.TMP_PREFIX}0011`), 'partial');
    reparse.junction(path.join(at.root, 'lien'), at.outside);
    const entries = await dataFile.list(at.root, [], { work: at.work, hidden: '.keep', max: 10 });
    assert.deepStrictEqual(entries.map((e) => [e.name, e.type, e.bytes]).sort(),
        [['dossier', 'folder', null], ['lien', 'link', null], ['été 1.txt', 'file', 4]].sort());
    assert.ok(Math.abs(entries.find((e) => e.type === 'file').modified - Date.now()) < 120000);
    assert.ok(!fs.existsSync(path.join(at.root, `${dataFile.TMP_PREFIX}0011`)));
    outsideIsUntouched(at);

    // More than one buffer of entries.
    for (let i = 0; i < 1200; i++) fs.writeFileSync(path.join(at.root, 'dossier', `a-rather-long-file-name-${i}.txt`), '');
    assert.strictEqual((await dataFile.list(at.root, ['dossier'], { work: at.work, max: 5000 })).length, 1200);
    assert.strictEqual((await dataFile.list(at.root, ['dossier'], { work: at.work, max: 1000 })).length, 1000);
});

test('a file the site made read-only is deleted like another', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const at = place();
    fs.writeFileSync(path.join(at.root, 'fixed.txt'), 'x');
    fs.chmodSync(path.join(at.root, 'fixed.txt'), 0o444);
    assert.strictEqual((await dataFile.remove(at.root, ['fixed.txt'], { work: at.work })).bytes, 1);
    assert.deepStrictEqual(fs.readdirSync(at.root), []);
});
