/**
 * Asks a site's own listener for `/` and reports whether it answered.
 *
 * Up means a status below 500 within the delay: a protected site answers its
 * sign-in redirect or a 401, which proves the server is alive. A Node site
 * whose process died answers 502 through the proxy, so it reads as down.
 *
 * The request carries a per-boot secret header so `siteServer.handle()` can
 * tell it from a visitor and never count it. The certificate is not checked:
 * it is Deploy's own, signed by the tenant CA, and the target is loopback.
 * Never rejects.
 */
'use strict';

const http = require('http');
const https = require('https');

const PROBE_HEADER = 'x-aegis-deploy-probe';

function probe({ port, secure, secret, timeoutMs = 5000 }) {
    const started = Date.now();
    return new Promise((resolve) => {
        let done = false;
        const finish = (ok, status) => {
            if (done) return;
            done = true;
            resolve({ ok, status, ms: Date.now() - started });
        };
        const req = (secure ? https : http).get({
            host: '127.0.0.1',
            port,
            path: '/',
            headers: { [PROBE_HEADER]: secret },
            rejectUnauthorized: false,
            agent: false
        }, (res) => {
            res.resume();
            finish(res.statusCode < 500, res.statusCode);
        });
        req.setTimeout(timeoutMs, () => { req.destroy(); finish(false, null); });
        req.on('error', () => finish(false, null));
    });
}

module.exports = { probe, PROBE_HEADER };
