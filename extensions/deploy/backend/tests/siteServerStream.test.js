/**
 * A file the static path was sending is closed when the visitor goes.
 *
 * A client that hangs up mid-file closes the response, and a read stream only
 * piped to it stays paused with its file open, for as long as the process
 * lives. Windows will not move a folder with a file open in it: the project
 * could then never be deleted (`project_busy`), and a deployment could not
 * replace its `current`.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-site-stream-'));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;
process.env.AEGIS_DEPLOY_ENABLED = '1';
process.env.AEGIS_DEPLOY_POLL_MS = '0';
process.env.AEGIS_DEPLOY_STATS_MS = '0';

const test = require('node:test');
const assert = require('node:assert');

const projectStore = require('../projectStore');
const siteServer = require('../siteServer');

console.log = () => { };

const pathsFor = (slug) => {
    const root = path.join(DATA_ROOT, 'tenants', slug);
    return { root, deploy: path.join(root, 'deploy') };
};

function freePort() {
    return new Promise((resolve) => {
        const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
}

test.after(() => fs.rmSync(DATA_ROOT, { recursive: true, force: true, maxRetries: 3 }));

test('a visitor who hangs up mid-file leaves no file of the site open', { skip: process.platform !== 'win32' && 'an open file blocks a rename on Windows only' }, async (t) => {
    const tenantPaths = pathsFor('t1');
    const port = await freePort();
    const project = { id: 'big', name: 'big', port, lastSha: 'a'.repeat(40), notices: { inject: false } };
    projectStore.saveProject(tenantPaths, project);
    const current = projectStore.currentDir(tenantPaths, 'big');
    fs.mkdirSync(current, { recursive: true });
    // Far more than a socket buffers: the stream is still reading when the
    // visitor goes.
    fs.writeFileSync(path.join(current, 'big.bin'), Buffer.alloc(32 * 1024 * 1024, 1));
    siteServer.startSiteFor({ slug: 't1', tenantPaths, project });
    t.after(() => siteServer.stopSiteFor('t1', 'big'));

    await new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port, path: '/big.bin', agent: false }, (res) => {
            res.once('data', () => { req.destroy(); resolve(); });
        });
        req.on('error', (e) => (e.code === 'ECONNRESET' ? resolve() : reject(e)));
    });

    const dir = projectStore.projectDir(tenantPaths, 'big');
    const deadline = Date.now() + 3000;
    let last = null;
    while (Date.now() < deadline) {
        try {
            fs.renameSync(dir, `${dir}-moved`);
            fs.renameSync(`${dir}-moved`, dir);
            last = null;
            break;
        } catch (e) {
            last = e.code;
            await new Promise((r) => setTimeout(r, 50));
        }
    }
    assert.strictEqual(last, null, `the site folder is still held (${last}) three seconds after the visitor left`);
});
