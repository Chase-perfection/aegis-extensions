/**
 * Host state for the deploy extension: the GitHub App registrations, the public
 * webhook URL, and the opt-in flag that lets this extension do anything at all.
 *
 * Two different scopes live in one file, and the difference matters.
 *
 * The opt-in and the public URL are per machine, as ADR 0001 decision 7 splits
 * installation from visibility. **A GitHub App registration is per tenant.** It
 * used to be one per machine, on the reasoning that an App's callback URL is
 * fixed to one hostname and every tenant on a host shares that hostname. True,
 * and irrelevant: the callback is a URL, the App is a credential. One App shared
 * across tenants means tenant B's admin calls `GET /app/installations` and is
 * handed tenant A's GitHub organisation, its repository list, and a token that
 * clones its private code. The callback stays one URL per host because
 * `/t/<slug>/api/deploy/...` already carries the slug in its path.
 *
 * What stays machine-level is the *file*, not the scope. `tenants/<slug>/` is
 * tenant data, and it is inside the project tree on a dev install and inside a
 * backup on every install; the workspace rule is that no secret sits there. So
 * the registrations are keyed by slug inside a store that lives outside the
 * tree, under the same key as everything else here.
 *
 * The App private key can clone any repository the App is installed on, so it
 * is encrypted at rest with AES-256-GCM under a key file that never leaves the
 * data root. That is not protection against someone who already owns the
 * machine; it is protection against the file ending up in a backup, a support
 * bundle or a screenshot, which is how credentials actually leak.
 *
 * The opt-in flag defaults to OFF and there is no route that turns it on.
 * ADR 0001 decision 5 says entitlement fails closed, and "may fetch code from
 * the internet and run it on a domain-joined server" is entitlement. It is
 * granted by the installer, which writes AEGIS_DEPLOY_ENABLED into the service
 * environment; see `isEnabled` for why not by hand.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const keyAcl = require('./keyAcl');

/**
 * Key files whose ACL this process has already restricted. Keyed by path: a key
 * deleted and recreated in-process would not be restricted again (nothing does
 * that today).
 */
const aclApplied = new Set();
/** Failed attempts by key file, so calls fail fast instead of respawning icacls. */
const aclFailed = new Map();
const ACL_RETRY_MS = 60000;

const ALGO = 'aes-256-gcm';

/**
 * Where the GitHub App key lives. Never inside the repository.
 *
 * No secret sits in the project tree, even gitignored: a folder that is
 * synchronised, shared or backed up copies it, and a `.gitignore` does not
 * stop that. The encryption key would
 * travel next to the ciphertext, so encryption buys nothing against that.
 *
 * Order: an explicit data root wins, then the platform's machine-wide app data
 * (`C:\ProgramData\Aegis` on Windows, `/var/lib/aegis` elsewhere), which is
 * where an installed service should keep this. The in-repo path is a last
 * resort for a dev tree with neither, and it warns.
 */
function storeDir() {
    if (process.env.AEGIS_DATA_ROOT) {
        return path.join(path.resolve(process.env.AEGIS_DATA_ROOT), 'deploy');
    }
    const machineRoot = process.platform === 'win32'
        ? (process.env.ProgramData && path.join(process.env.ProgramData, 'Aegis'))
        : '/var/lib/aegis';
    if (machineRoot) return path.join(machineRoot, 'deploy');

    const fallback = path.resolve(__dirname, '../../../data/deploy');
    console.warn(`[Deploy] storing machine secrets inside the repository at ${fallback}. ` +
        'Set AEGIS_DATA_ROOT to a path outside the tree before connecting GitHub.');
    return fallback;
}
function storeFile() { return path.join(storeDir(), 'machine.json'); }
function keyFile() { return path.join(storeDir(), 'machine.key'); }

/**
 * The encryption key, created on first use and restricted before anyone could
 * read it.
 *
 * A new key never exists under a wider ACL than its final one. Windows checks
 * access when a handle is opened, so a key written first and restricted after
 * could be read by a local user who had opened the file in between. Instead it
 * is built in a staging directory beside it: the directory is restricted before
 * any file exists, the 32 bytes are written into a file that inherits that ACL,
 * the file gets its own explicit ACL (no inheritance, so it keeps it after the
 * move), and it is then hard-linked to `machine.key`. `linkSync` fails with
 * EEXIST when the target exists, which is the no-clobber step that works on
 * NTFS (`renameSync` would replace it). So the final name only ever appears
 * complete; an error removes the staging directory in `finally`, a crash can
 * leave one behind (restricted, under a name nothing reads); and of two
 * processes racing on first boot the loser discards its key and reads the
 * winner's.
 *
 * A key left by an earlier release is restricted in place, once per process,
 * before the first read.
 *
 * A failure to restrict throws `key_acl_failed` and is remembered for a minute
 * (see `aclFailed`); a final key of the wrong size throws `key_invalid`.
 */
function machineKey() {
    // A boot that could not restrict the folder leaves a key there that anyone
    // may have planted: no key is read until the folder is restricted.
    if (dirFailed.has(storeDir())) protectStoreDir();
    fs.mkdirSync(storeDir(), { recursive: true });
    const file = keyFile();
    if (aclApplied.has(file)) return readKey(file);

    const failed = aclFailed.get(file);
    if (failed && Date.now() - failed.at < ACL_RETRY_MS) throw failed.error;

    let raced = false;
    try {
        if (!fs.existsSync(file)) {
            if (stageNewKey(file)) {
                aclFailed.delete(file);
                aclApplied.add(file);
                return readKey(file);
            }
            raced = true;
        }
        keyAcl.protect(file);
    } catch (e) {
        if (e.code === 'key_acl_failed') {
            aclFailed.set(file, { at: Date.now(), error: e });
            console.error(`[Deploy] cannot restrict ${file} to SYSTEM and the service account, so no secret can be `
                + `encrypted or read until this is fixed: ${e.stderr ? String(e.stderr).trim() : e.message}`);
        }
        throw e;
    }
    aclFailed.delete(file);
    aclApplied.add(file);
    // Bounded retry only right after losing the race, when the winner may
    // still be settling; a key already in place is read once.
    return readKey(file, raced);
}

/**
 * Builds a restricted key and links it to `file`. True when this call put it
 * there, false when `file` appeared first (another process won).
 */
function stageNewKey(file) {
    const stage = fs.mkdtempSync(path.join(path.dirname(file), '.machine.key.'));
    try {
        keyAcl.protectDir(stage);
        const staged = path.join(stage, 'key');
        fs.writeFileSync(staged, crypto.randomBytes(KEY_BYTES), { flag: 'wx', mode: 0o600 });
        keyAcl.protect(staged);
        try {
            fs.linkSync(staged, file);
        } catch (e) {
            if (e.code === 'EEXIST') return false;
            throw e;
        }
        return true;
    } finally {
        try { fs.rmSync(stage, { recursive: true, force: true }); } catch (_) { /* best effort */ }
    }
}

const KEY_BYTES = 32;

/**
 * Reads the key; anything but exactly 32 bytes throws `key_invalid` at once.
 * With `settle`, a short bounded retry (20 x 25 ms) covers the moment after
 * losing a first-boot race.
 */
function readKey(file, settle = false) {
    const tries = settle ? 20 : 1;
    for (let i = 0; i < tries; i += 1) {
        const key = fs.readFileSync(file);
        if (key.length === KEY_BYTES) return key;
        if (i < tries - 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
    const e = new Error(`${file} is not a ${KEY_BYTES}-byte key`);
    e.code = 'key_invalid';
    throw e;
}

/**
 * Restricts the store folder, then creates and restricts the key, so a host
 * that cannot apply the ACL is reported at boot and not at the first secret.
 * Throws `key_acl_failed`. Called by the service at boot only (`routes.js`).
 */
function ensureKeyProtected() {
    protectStoreDir();
    machineKey();
}

/** Written once the store folder has been restricted, so a later boot knows. */
const DIR_MARK = '.store-restricted';
const dirApplied = new Set();
/** Store folders this process failed to restrict, retried at most once a minute. */
const dirFailed = new Map();

/**
 * Restricts the store folder to SYSTEM, the service account and
 * Administrators, before any key is made in it.
 *
 * The data root is created by the installer with the ACL it inherits from
 * `%ProgramData%`, which lets every local user (BUILTIN\Users) create files
 * and folders under it. So before this, a local user could create `deploy\`
 * or `deploy\machine.key` ahead of the service's first boot, and the service
 * would adopt a key that user had chosen. Restricted, the folder admits no
 * new file from anyone else. Administrators keep access because the elevated
 * build-account setup script writes `machine.json` here; the key itself keeps
 * its own ACL without them.
 *
 * Boot only, from the service: another process (that script) running it would
 * re-grant the folder to its own account and could cut the service out.
 *
 * Ownership comes first. Whoever created `deploy\` (or a file in it) owns it,
 * and an owner can rewrite the ACL whatever it says, so restricting alone left
 * a user who got there first in control. The service account takes ownership
 * of the folder and everything in it, then restricts it; an entry it cannot
 * take stops the boot with `key_acl_failed` (see `keyAcl.takeOwnership`).
 * The folder must not be, or contain, a link: as SYSTEM, taking a junction a
 * user planted would rewrite the ACL of whatever it points at. After the
 * folder is restricted, every entry in it is reset to inherit that ACL, which
 * drops explicit entries a previous owner put on them; the key gets its own ACL
 * back on the next read. A failure is remembered and `machineKey` retries it
 * (once a minute) before it reads any key, so secrets fail closed.
 *
 * A key found here before the folder was ever restricted may have been planted
 * or read: one warning recommends rotating it. The mark that says "restricted
 * before" is written inside the restricted folder, so only an account that
 * could already write there can forge it. That leaves one case open: a user
 * who created `deploy\`, a key and the mark before the service's first boot.
 * Windows offers no native tool, short of PowerShell, that reads a file's
 * owner, so the store cannot tell that mark from its own. The installer closes
 * the window instead: it takes the right to create files in the data root away
 * from local users, so nobody but SYSTEM and Administrators can make `deploy\`.
 */
function protectStoreDir() {
    const dir = storeDir();
    if (dirApplied.has(dir)) return;
    const failed = dirFailed.get(dir);
    if (failed && Date.now() - failed.at < ACL_RETRY_MS) throw failed.error;
    fs.mkdirSync(dir, { recursive: true });
    const mark = path.join(dir, DIR_MARK);
    const restrictedBefore = fs.existsSync(mark);
    const keyWasThere = fs.existsSync(keyFile());
    try {
        keyAcl.assertNoLinks(dir);
        keyAcl.takeOwnership(dir);
        keyAcl.protectDir(dir, { admins: true });
        keyAcl.resetChildren(dir);
    } catch (e) {
        // Callers of machineKey are told to expect key_acl_failed; an fs error
        // from the link check gets that code too.
        const error = e.code === 'key_acl_failed'
            ? e
            : Object.assign(new Error(`cannot restrict ${dir}: ${e.message}`, { cause: e }), { code: 'key_acl_failed' });
        dirFailed.set(dir, { at: Date.now(), error });
        throw error;
    }
    dirFailed.delete(dir);
    aclApplied.delete(keyFile());
    dirApplied.add(dir);
    if (restrictedBefore) return;
    try { fs.writeFileSync(mark, 'restricted by Deploy at boot\n', { flag: 'w' }); } catch (_) { /* warn again next boot */ }
    if (keyWasThere) {
        console.warn(`[Deploy] ${keyFile()} existed before its folder was restricted to SYSTEM, the service account and `
            + 'Administrators, so another local account could have created or read it. Rotating it is recommended: '
            + 'stop the service, delete machine.key, start it, then enter again every secret Deploy keeps (GitHub App, '
            + 'directory password, project environment values, build accounts): the old ones no longer decrypt.');
    }
}

/**
 * Six hex characters that name this install in its GitHub App names.
 *
 * Derived from the machine key so it needs no file of its own and stays put for
 * as long as the key does. A one-way hash cut to 24 bits says nothing about the
 * key. See `github.appNameFor` for why an App name needs it.
 */
function installTag() {
    return crypto.createHash('sha256').update(machineKey()).update('github-app-name').digest('hex').slice(0, 6);
}

/** `iv.tag.ciphertext`, base64, one line. */
function encrypt(plaintext) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv(ALGO, machineKey(), iv);
    const enc = Buffer.concat([c.update(String(plaintext), 'utf8'), c.final()]);
    return [iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}

/**
 * Returns null on a value that will not decrypt (malformed, or sealed under a
 * different key). A rotated key file makes every stored secret unreadable, and
 * the useful behaviour then is "not set" (GitHub not connected, no directory
 * password) rather than a boot loop.
 *
 * Throws when the key itself is unusable: `key_acl_failed` when it cannot be
 * restricted (for a minute after a failure, without trying again), and
 * `key_invalid` when the file is not 32 bytes. Those are host faults, not bad
 * input, and answering null would hide them as "not set".
 */
function decrypt(packed) {
    // The key is fetched before, and outside, the try: its errors must reach the
    // caller and not be turned into null by the catch below.
    const key = machineKey();
    try {
        const [ivB64, tagB64, dataB64] = String(packed).split('.');
        const d = crypto.createDecipheriv(ALGO, key, Buffer.from(ivB64, 'base64'));
        d.setAuthTag(Buffer.from(tagB64, 'base64'));
        return Buffer.concat([d.update(Buffer.from(dataB64, 'base64')), d.final()]).toString('utf8');
    } catch (_) {
        return null;
    }
}

function readRaw() {
    try {
        const parsed = JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
        return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (_) {
        return {};
    }
}

function writeRaw(obj) {
    fs.mkdirSync(storeDir(), { recursive: true });
    // Write-then-rename, so a crash mid-write cannot leave a truncated file
    // that reads back as "no GitHub App" and prompts a second registration.
    const tmp = storeFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, storeFile());
}

/**
 * Is this install allowed to use the deploy extension?
 *
 * Deliberately an environment variable and not a settings route. Turning this
 * on is a decision about the host, made by whoever administers the host, and it
 * should survive no round trip through a web session. Enabling the extension
 * from the store is a tenant-admin action and is a different question: it
 * decides whether the tenant sees Deploy, never whether this machine will run a
 * stranger's build script.
 *
 * Set by the installer, into the service's own environment
 * (`RegisterServiceStep`), and read back from there on an upgrade so the answer
 * is not lost. Setting it by hand with `setx /M` does NOT work on an installed
 * host: that writes the machine environment, which the service control manager
 * caches at boot, so a service restart still sees the old value and only a
 * reboot would pick it up. On the dev path (`scripts/start-dashboard.ps1`) the
 * process is an ordinary child of the shell, so the script sets the variable in
 * its own window and Deploy is on by default there. That script refuses to run
 * unelevated, so reaching it already means holding the rights this switch
 * guards; exporting `AEGIS_DEPLOY_ENABLED=0` before it keeps Deploy off, which
 * is why the test below is for exactly "1" rather than for truthiness.
 */
function isEnabled() {
    return process.env.AEGIS_DEPLOY_ENABLED === '1';
}

/** The public base URL GitHub delivers webhooks to, or null when unreachable. */
function publicBaseUrl() {
    const raw = process.env.AEGIS_PUBLIC_URL || readRaw().publicBaseUrl || null;
    if (!raw) return null;
    try {
        const u = new URL(raw);
        // GitHub will not deliver to plain HTTP without the operator disabling
        // SSL verification on the App, which we will not document as a path.
        return u.protocol === 'https:' ? u.origin : null;
    } catch (_) {
        return null;
    }
}

/**
 * The networks allowed to reach a deployed site.
 *
 * Stored rather than left in the environment, and read on every call, because
 * this is the one host setting an operator changes after the fact: a new VLAN,
 * a site move, a domain that turns out to span subnets. The SCM caches a
 * service's environment at boot, so an environment variable would mean a
 * service restart to answer a question the Domains pane can answer in a click.
 *
 * `AEGIS_DEPLOY_FIREWALL_SCOPE` still wins when it is set, on the same pattern
 * as `publicBaseUrl` above: the environment is the escape hatch for a host
 * built by a script, the store is what the interface writes.
 *
 * `LocalSubnet` is the default and the Windows primitive for "the networks this
 * machine is on", so an install that never opens this pane is already scoped to
 * the operator's own network rather than to everything.
 */
function siteNetwork() {
    const raw = process.env.AEGIS_DEPLOY_FIREWALL_SCOPE || readRaw().siteNetwork || '';
    return String(raw).trim() || 'LocalSubnet';
}

/** True when the environment holds it, in which case the pane cannot change it. */
function siteNetworkIsPinned() {
    return !!String(process.env.AEGIS_DEPLOY_FIREWALL_SCOPE || '').trim();
}

function saveSiteNetwork(value) {
    const all = readRaw();
    const v = String(value === undefined || value === null ? '' : value).trim();
    if (v) all.siteNetwork = v; else delete all.siteNetwork;
    writeRaw(all);
    return siteNetwork();
}

/** `webhook` when GitHub can reach us, `poll` otherwise. See the plan. */
function detectionPath() {
    return publicBaseUrl() ? 'webhook' : 'poll';
}

/**
 * A tenant slug, validated before it is used as a key in the store.
 *
 * Core resolves and asserts the slug long before a route calls in here, so this
 * is defence in depth rather than the only check. It is worth having anyway:
 * this module is a library, an unvalidated key in a JSON object is how
 * `__proto__` becomes a registration, and the cost is one regex.
 */
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

function appKey(slug) {
    const s = String(slug || '');
    return SLUG_RE.test(s) ? s : null;
}

/**
 * The App registration for one tenant, secrets decrypted, or null.
 *
 * Null for an unknown slug as well as for an unregistered one. Every caller
 * already treats null as "GitHub is not connected", which is the truthful
 * answer for a slug that cannot own a registration.
 */
function openApp(raw) {
    if (!raw || !raw.appId) return null;
    return {
        appId: raw.appId,
        slug: raw.slug || null,
        clientId: raw.clientId || null,
        htmlUrl: raw.htmlUrl || null,
        registeredAt: raw.registeredAt || null,
        clientSecret: raw.clientSecretEnc ? decrypt(raw.clientSecretEnc) : null,
        privateKey: raw.privateKeyEnc ? decrypt(raw.privateKeyEnc) : null,
        webhookSecret: raw.webhookSecretEnc ? decrypt(raw.webhookSecretEnc) : null
    };
}

/** The sealed record as stored, from the payload of a manifest exchange or a manual entry. */
function sealApp({ appId, slug, clientId, clientSecret, privateKey, webhookSecret, htmlUrl, owner }) {
    return {
        appId,
        slug: slug || null,
        clientId: clientId || null,
        htmlUrl: htmlUrl || null,
        owner: owner || null,
        registeredAt: Date.now(),
        clientSecretEnc: clientSecret ? encrypt(clientSecret) : null,
        privateKeyEnc: privateKey ? encrypt(privateKey) : null,
        webhookSecretEnc: webhookSecret ? encrypt(webhookSecret) : null
    };
}

function getGitHubApp(slug) {
    const key = appKey(slug);
    if (!key) return null;
    return openApp((readRaw().githubApps || {})[key]);
}

/**
 * Stores the result of the App manifest exchange. Secrets in, ciphertext out.
 *
 * `tenantSlug` says whose registration this is; `slug` inside the payload is
 * GitHub's own slug for the App and is a different thing entirely. They are
 * separate arguments rather than one object for exactly that reason: two fields
 * named `slug` in one bag is a bug waiting for a tired reader.
 *
 * Throws on a slug the store will not key. A registration silently dropped here
 * would read back as "GitHub is not connected" one screen later, with a private
 * key already spent and no way to tell why.
 */
function saveGitHubApp(tenantSlug, { appId, slug, clientId, clientSecret, privateKey, webhookSecret, htmlUrl, owner }) {
    const key = appKey(tenantSlug);
    if (!key) throw new Error(`refusing to store a GitHub App under ${JSON.stringify(String(tenantSlug))}`);

    const all = readRaw();
    if (!all.githubApps) all.githubApps = {};
    if (all.forgottenGitHubApps) delete all.forgottenGitHubApps[key];
    all.githubApps[key] = sealApp({ appId, slug, clientId, clientSecret, privateKey, webhookSecret, htmlUrl, owner });
    writeRaw(all);
    return getGitHubApp(key);
}

/**
 * A user id, validated before it keys anything, for the same reason `appKey`
 * validates slugs: an id taken from a session is still a JSON key, and
 * `__proto__` must never become one.
 */
const USER_ID_RE = /^[0-9]{1,20}$/;

function userKey(userId) {
    const s = String(userId == null ? '' : userId);
    return USER_ID_RE.test(s) ? s : null;
}

/**
 * The App one user of a tenant registered, secrets decrypted, or null.
 *
 * Per (tenant, user) because a manifest-created App is private to the GitHub
 * account that created it: it can only be installed there. Sharing one App
 * across a tenant therefore meant every admin read the first admin's
 * repositories. A key that can only mint tokens for this user's installations
 * makes the isolation structural instead of a filter somebody can forget.
 */
function getUserGitHubApp(tenantSlug, userId) {
    const key = appKey(tenantSlug);
    const uid = userKey(userId);
    if (!key || !uid) return null;
    const app = openApp(((readRaw().githubUserApps || {})[key] || {})[uid]);
    return app ? { ...app, userId: uid } : null;
}

function saveUserGitHubApp(tenantSlug, userId, payload) {
    const key = appKey(tenantSlug);
    const uid = userKey(userId);
    if (!key || !uid) {
        throw new Error(`refusing to store a GitHub App under ${JSON.stringify(String(tenantSlug))}/${JSON.stringify(String(userId))}`);
    }
    const all = readRaw();
    if (!all.githubUserApps) all.githubUserApps = {};
    if (!all.githubUserApps[key]) all.githubUserApps[key] = {};
    if (all.forgottenUserGitHubApps && all.forgottenUserGitHubApps[key]) delete all.forgottenUserGitHubApps[key][uid];
    all.githubUserApps[key][uid] = sealApp(payload || {});
    writeRaw(all);
    return getUserGitHubApp(key, uid);
}

/** Forgets one user's registration, keeping where it lives (see `clearGitHubApp`). */
function clearUserGitHubApp(tenantSlug, userId) {
    const key = appKey(tenantSlug);
    const uid = userKey(userId);
    if (!key || !uid) return false;
    const all = readRaw();
    const raw = ((all.githubUserApps || {})[key] || {})[uid];
    if (!raw) return false;
    if (!all.forgottenUserGitHubApps) all.forgottenUserGitHubApps = {};
    if (!all.forgottenUserGitHubApps[key]) all.forgottenUserGitHubApps[key] = {};
    all.forgottenUserGitHubApps[key][uid] = {
        appId: raw.appId, slug: raw.slug || null, htmlUrl: raw.htmlUrl || null, owner: raw.owner || null, forgottenAt: Date.now()
    };
    delete all.githubUserApps[key][uid];
    writeRaw(all);
    return true;
}

function forgottenUserGitHubApp(tenantSlug, userId) {
    const key = appKey(tenantSlug);
    const uid = userKey(userId);
    if (!key || !uid) return null;
    return ((readRaw().forgottenUserGitHubApps || {})[key] || {})[uid] || null;
}

/** Every App of a tenant, users' first and the legacy tenant App last. The webhook tries each. */
function listTenantGitHubApps(tenantSlug) {
    const key = appKey(tenantSlug);
    if (!key) return [];
    const users = (readRaw().githubUserApps || {})[key] || {};
    const apps = [];
    for (const uid of Object.keys(users)) {
        const app = getUserGitHubApp(key, uid);
        if (app) apps.push(app);
    }
    const legacy = getGitHubApp(key);
    if (legacy) apps.push(legacy);
    return apps;
}

/**
 * Hands the tenant-level App registered before per-user connections to the
 * user who proves they own it (the caller verified the key). Moved as
 * ciphertext, like `migrateLegacyGitHubApp`. False when there is nothing to
 * move or the user already has an App of their own.
 */
function adoptLegacyGitHubApp(tenantSlug, userId) {
    const key = appKey(tenantSlug);
    const uid = userKey(userId);
    if (!key || !uid) return false;
    const all = readRaw();
    const legacy = (all.githubApps || {})[key];
    if (!legacy || !legacy.appId) return false;
    if (((all.githubUserApps || {})[key] || {})[uid]) return false;
    if (!all.githubUserApps) all.githubUserApps = {};
    if (!all.githubUserApps[key]) all.githubUserApps[key] = {};
    all.githubUserApps[key][uid] = legacy;
    delete all.githubApps[key];
    writeRaw(all);
    return true;
}

/**
 * The App that serves one project: its creator's, or the legacy tenant App for
 * a project created before per-user connections. A project never falls back
 * from one to the other, so a signed-in user's identity cannot change what a
 * project clones with.
 */
function appForProject(tenantSlug, project) {
    return project && project.githubUserId
        ? getUserGitHubApp(tenantSlug, project.githubUserId)
        : getGitHubApp(tenantSlug);
}

/**
 * Forgets one tenant's registration. The App itself stays on GitHub, where the
 * operator deletes it; this only stops Aegis holding a key it will not use.
 */
function clearGitHubApp(tenantSlug) {
    const key = appKey(tenantSlug);
    if (!key) return false;
    const all = readRaw();
    if (!all.githubApps || !all.githubApps[key]) return false;
    const { appId, slug, htmlUrl, owner } = all.githubApps[key];
    // Where the App lives outlasts the key. Forgetting it here does not free
    // its name on GitHub, so the next setup of this tenant is refused unless
    // the operator deletes it there or reuses it, and both start from knowing
    // which account holds it. No secret is kept.
    if (!all.forgottenGitHubApps) all.forgottenGitHubApps = {};
    all.forgottenGitHubApps[key] = { appId, slug: slug || null, htmlUrl: htmlUrl || null, owner: owner || null, forgottenAt: Date.now() };
    delete all.githubApps[key];
    writeRaw(all);
    return true;
}

/** The App a tenant registered and then forgot, without any secret, or null. */
function forgottenGitHubApp(tenantSlug) {
    const key = appKey(tenantSlug);
    if (!key) return null;
    return (readRaw().forgottenGitHubApps || {})[key] || null;
}

/**
 * Moves a pre-per-tenant registration to the tenant that owns it.
 *
 * The old store held one `githubApp` at the top level with nothing recording
 * who registered it. On the single-tenant host, which is what an Aegis install
 * normally is, there is exactly one candidate and the answer is not a guess. On
 * a host with several, there is no way to tell, and handing it to the wrong one
 * is the leak this whole change exists to close.
 *
 * So the ambiguous case is parked rather than deleted: the key stays in the
 * file under `githubAppUnattributed`, unreadable by any route, and the operator
 * is told to register again. Losing a key they can regenerate on GitHub beats
 * giving tenant B a token for tenant A's repositories.
 *
 * Idempotent: it runs at every boot and does nothing once the legacy key is gone.
 */
function migrateLegacyGitHubApp(slugs) {
    const all = readRaw();
    const legacy = all.githubApp;
    if (!legacy || !legacy.appId) return null;

    const candidates = (Array.isArray(slugs) ? slugs : []).filter((s) => appKey(s));
    delete all.githubApp;

    if (candidates.length === 1) {
        const only = candidates[0];
        if (!all.githubApps) all.githubApps = {};
        // Moved as ciphertext. Re-encrypting would decrypt a key into a variable
        // for no reason: the record is already sealed under this machine's key.
        if (!all.githubApps[only]) all.githubApps[only] = legacy;
        writeRaw(all);
        console.log(`[Deploy] GitHub App registration moved to tenant "${only}" (it is now per tenant, not per machine)`);
        return only;
    }

    all.githubAppUnattributed = legacy;
    writeRaw(all);
    console.warn('[Deploy] a GitHub App was registered before registrations became per tenant, and this host has '
        + `${candidates.length} tenants, so there is no way to tell whose it is. It has been set aside in `
        + `${storeFile()} under "githubAppUnattributed" and no tenant can use it. Each tenant registers its own App `
        + 'from the Deploy page; delete the old App on github.com once they have.');
    return null;
}

/**
 * Safe to send to a browser: no secret, only whether one exists.
 *
 * Per tenant, because the row it renders says "GitHub App registered" and the
 * question that answers is whether *this* tenant may deploy a private
 * repository, not whether somebody on this host once did.
 */
function publicStatus(slug, userId) {
    const app = getUserGitHubApp(slug, userId);
    const legacy = getGitHubApp(slug);
    return {
        enabled: isEnabled(),
        detection: detectionPath(),
        publicBaseUrl: publicBaseUrl(),
        github: app
            ? { connected: true, appId: app.appId, slug: app.slug, htmlUrl: app.htmlUrl, registeredAt: app.registeredAt }
            : { connected: false },
        // The tenant App from before per-user connections: it still serves the
        // projects made with it, but nobody can use it for a new one.
        legacyGitHub: legacy ? { appId: legacy.appId, slug: legacy.slug } : null
    };
}

/**
 * A build account's logon password, set once by Create-BuildAccounts.ps1 and
 * read by the launcher on every sandboxed build. Encrypted at rest for the
 * same reason the GitHub App key is: not protection from someone who already
 * owns the machine, but from the value ending up in a backup or a screenshot.
 */
function saveBuildAccountSecret(accountName, password) {
    const all = readRaw();
    all.buildAccounts = all.buildAccounts || {};
    all.buildAccounts[accountName] = encrypt(password);
    writeRaw(all);
}

function getBuildAccountSecret(accountName) {
    const enc = (readRaw().buildAccounts || {})[accountName];
    return enc ? decrypt(enc) : null;
}

module.exports = {
    isEnabled, publicBaseUrl, detectionPath,
    siteNetwork, siteNetworkIsPinned, saveSiteNetwork,
    getGitHubApp, saveGitHubApp, clearGitHubApp, forgottenGitHubApp, migrateLegacyGitHubApp, publicStatus,
    getUserGitHubApp, saveUserGitHubApp, clearUserGitHubApp, forgottenUserGitHubApp,
    listTenantGitHubApps, adoptLegacyGitHubApp, appForProject,
    installTag,
    saveBuildAccountSecret, getBuildAccountSecret,
    encrypt, decrypt, ensureKeyProtected,
    storeDir, storeFile, SLUG_RE
};
