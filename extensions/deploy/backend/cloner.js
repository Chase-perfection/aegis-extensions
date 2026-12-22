/**
 * Fetches a repository's files and puts them where the site server reads.
 *
 * `git clone` transfers files and runs nothing from the repository: no
 * install script, no build command, no `postinstall`. That part is safe to
 * run as the backend's own user, which on an installed Aegis is SYSTEM on
 * the domain's audit server.
 *
 * `npm ci` and a build command execute code the repository author wrote, so
 * they never run here either. When a project has a `buildCmd` configured,
 * `cloneToCurrent` hands the clone off to `build/builder.js`, which runs
 * install/build inside a restricted account and a Job Object (see
 * docs/superpowers/specs/2026-08-18-deploy-build-sandbox-design.md) and
 * hands back a built output directory. `assertServableAsIs` still runs
 * against whatever directory is about to be served -- unbuilt or built --
 * so a build that produced no usable site is refused the same way an
 * unbuilt repository always was.
 */

'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { discard } = require('./discard');

/** A shallow clone of one branch still transfers the whole tree at that commit. */
const CLONE_TIMEOUT_MS = 120000;

/**
 * Where git is, for a backend that does not share the operator's PATH.
 *
 * Git for Windows installed without admin puts its directory in one user's
 * PATH and in no other. The backend runs as SYSTEM on an installed Aegis, and
 * as whichever elevated account started the launcher on a dev host, so neither
 * sees that entry: `execFile` fails with ENOENT and the deployment is refused
 * for a tool that is sitting on the disk. Probing the install locations costs
 * one `existsSync` per candidate and removes a support call that reads as a
 * broken branch.
 *
 * PATH is tried first, so an operator who put a specific git there keeps it,
 * and `AEGIS_GIT_EXE` overrides everything for a host that keeps git elsewhere.
 */
let resolvedGit = null;
function gitExe() {
    if (resolvedGit) return resolvedGit;
    if (process.env.AEGIS_GIT_EXE) return (resolvedGit = process.env.AEGIS_GIT_EXE);

    try {
        require('child_process').execFileSync('git', ['--version'], { windowsHide: true, stdio: 'ignore' });
        return (resolvedGit = 'git');
    } catch (_) { /* not on this account's PATH; fall through to the disk */ }

    const roots = [
        process.env['ProgramFiles'],
        process.env['ProgramFiles(x86)'],
        process.env['LOCALAPPDATA'] && path.join(process.env['LOCALAPPDATA'], 'Programs')
    ];
    for (const root of roots) {
        if (!root) continue;
        const candidate = path.join(root, 'Git', 'cmd', 'git.exe');
        if (fs.existsSync(candidate)) return (resolvedGit = candidate);
    }
    // Nothing found: keep the bare name so the ENOENT names git, which
    // deployService turns into `tool_missing`.
    return (resolvedGit = 'git');
}

function run(file, args, opts) {
    const { onOutput, ...spawnOpts } = opts || {};
    return new Promise((resolve, reject) => {
        // execFile, never exec: no shell means a branch name cannot become a
        // command, and the token below never reaches a shell history.
        const child = execFile(file, args, Object.assign({ timeout: CLONE_TIMEOUT_MS, windowsHide: true }, spawnOpts),
            (err, stdout, stderr) => {
                if (err) {
                    // Git puts the remote URL in its errors, and that URL carries
                    // the access token. Redacted before this string goes anywhere.
                    err.output = redact(String(stderr || stdout || err.message));
                    return reject(err);
                }
                resolve(String(stdout || ''));
            });

        // execFile hands the whole output over at exit, which is fine for a
        // return value and useless for a console someone is watching. The
        // streams are still there underneath, so the build log gets them as
        // they arrive and the callback above keeps doing its job. Redacted the
        // same way, because git writes the tokenised URL to stderr on progress.
        if (onOutput) {
            const feed = (chunk) => onOutput(redact(String(chunk)));
            if (child.stdout) child.stdout.on('data', feed);
            if (child.stderr) child.stderr.on('data', feed);
        }
    });
}

/** Removes an access token from anything about to be logged or returned. */
function redact(text) {
    return text.replace(/x-access-token:[^@\s]+@/g, 'x-access-token:***@');
}

/**
 * Whether Windows refuses to store this repository path.
 *
 * The same rules Git for Windows applies before a checkout, per path segment:
 * a forbidden character, a name ending in a dot or a space, or a device name
 * (`CON`, `NUL`, `COM1`...) with or without an extension. A repository written
 * on Linux or macOS can hold any of these, and one such file used to stop the
 * whole deployment.
 */
const WIN_BAD_CHAR_RE = /[<>:"\\|?*\x00-\x1f]/;
const WIN_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)$/i;

function windowsRefuses(repoPath) {
    return String(repoPath).split('/').some((part) =>
        WIN_BAD_CHAR_RE.test(part) ||
        /[. ]$/.test(part) ||
        WIN_DEVICE_RE.test(part.split('.')[0].replace(/ +$/, '')));
}

/** How many skipped paths the console names before it summarises the rest. */
const SKIPPED_SHOWN = 10;

/**
 * Clones `branch` into `staging`, leaving out the paths Windows cannot store.
 *
 * A plain `git clone` checks the tree out in one go, and a single file named
 * `notes.` or `CON.txt` fails that checkout for every file. So the clone runs
 * with `--no-checkout`, the tree is listed, and the checkout excludes the paths
 * `windowsRefuses` names. Those files could not exist on this disk anyway, so
 * no site can need them here; the console says which ones were left out.
 *
 * The exclusions go through a pathspec file rather than the command line: the
 * list has no upper bound and the Windows command line does.
 */
async function fetchBranch({ url, branch, staging, signal, say }) {
    const streamed = { signal, onOutput: (text) => say.log(text) };
    await run(gitExe(), ['clone', '--no-checkout', '--depth', '1', '--single-branch', '--branch', branch, url, staging],
        streamed);

    // A large tree lists past execFile's 1 MB default.
    const listed = (await run(gitExe(), ['-C', staging, 'ls-tree', '-r', '-z', '--name-only', 'HEAD'],
        { signal, maxBuffer: 64 * 1024 * 1024 })).split('\0').filter(Boolean);
    const skipped = process.platform === 'win32' ? listed.filter(windowsRefuses) : [];

    if (skipped.length) {
        const shown = skipped.slice(0, SKIPPED_SHOWN).join(', ');
        const more = skipped.length > SKIPPED_SHOWN ? ` and ${skipped.length - SKIPPED_SHOWN} more` : '';
        say.log(`left out ${skipped.length} path(s) Windows cannot store `
            + `(a name ending in a dot or a space, a device name, or a forbidden character): ${shown}${more}\n`);
    }

    // An empty branch has nothing to check out, and `.` matching nothing is an error.
    if (listed.length > skipped.length) {
        // Beside `staging` and not inside it: nothing written here may end up served.
        const specs = path.join(path.dirname(staging), 'checkout.pathspec');
        fs.writeFileSync(specs, ['.', ...skipped.map((p) => `:(exclude,literal)${p}`)].join('\0') + '\0');
        try {
            await run(gitExe(), ['-C', staging, 'checkout', 'HEAD', `--pathspec-from-file=${specs}`, '--pathspec-file-nul'],
                streamed);
        } finally {
            fs.rmSync(specs, { force: true });
        }
    }

    const head = (await run(gitExe(), ['-C', staging, 'rev-parse', 'HEAD'], { signal })).trim();
    return { head, skipped };
}

/**
 * Refuses a tree this slice cannot honestly serve.
 *
 * Two refusals, and telling them apart is the whole point. `needs_build` means
 * the branch holds source that some build step turns into a site. `no_index`
 * means this looks like a static site that is missing its entry point, where
 * naming a subdirectory is the fix.
 *
 * The hard case is a folder that has an `index.html` and is still source. A Vite
 * or React tree keeps one at its root that loads `/src/main.tsx`: the file
 * exists, so "is there an index.html" answers yes, and serving it publishes a
 * blank page that reports no error anywhere. `isBuildTemplate` is what tells
 * those apart, by looking at what the page actually loads.
 */
const BUILD_FILES = ['package.json', 'Dockerfile', 'dockerfile'];

/** Entry points a browser will not execute, whatever the server sends. */
const SOURCE_ENTRY_RE = /<script[^>]*\ssrc=["'][^"']*\.(?:tsx?|jsx|vue|svelte)["']/i;

/** Only the head of the file is read: a build entry point is small and the tag is in it. */
const INDEX_PEEK_BYTES = 16384;

function hasBuildFile(dir) {
    return BUILD_FILES.some((f) => fs.existsSync(path.join(dir, f)));
}

/**
 * Whether this index.html is a build entry point rather than a page.
 *
 * Reads the file instead of guessing from a neighbouring `package.json`,
 * because a static site is allowed to carry one for its linter and refusing it
 * on that basis would be wrong. What cannot be argued with is a `<script src>`
 * pointing at a module the browser has no way to run.
 */
function isBuildTemplate(indexPath) {
    let head;
    try {
        const fd = fs.openSync(indexPath, 'r');
        try {
            const buf = Buffer.alloc(INDEX_PEEK_BYTES);
            head = buf.slice(0, fs.readSync(fd, buf, 0, INDEX_PEEK_BYTES, 0)).toString('utf8');
        } finally {
            fs.closeSync(fd);
        }
    } catch (_) {
        return false;   // unreadable: let the rest of the checks decide
    }
    return SOURCE_ENTRY_RE.test(head);
}

/** Immediate subdirectories, hidden ones excluded. Empty when `dir` is unreadable. */
function childDirs(dir) {
    try {
        return fs.readdirSync(dir, { withFileTypes: true })
            .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
            .map((e) => e.name);
    } catch (_) {
        return [];
    }
}

/**
 * The first subdirectory that holds a site, or null. The `rootDir` to suggest.
 *
 * Stricter than the test applied to the folder the operator chose, and
 * deliberately so: naming a folder is a guess made on their behalf, so it takes
 * both signals to be wrong at once before this points at something. A folder
 * with a `package.json` beside its `index.html` is left alone even when the page
 * looks servable, because the odds are it is a `vite build` away from being one.
 */
function siteSubdir(dir) {
    return childDirs(dir).find((name) => {
        const child = path.join(dir, name);
        return fs.existsSync(path.join(child, 'index.html')) &&
            !hasBuildFile(child) &&
            !isBuildTemplate(path.join(child, 'index.html'));
    }) || null;
}

/**
 * Whether this tree is source waiting on a build step.
 *
 * One level only. A deeper walk would start reporting `needs_build` for a static
 * site that happens to vendor a package.json somewhere.
 */
function looksLikeSource(dir) {
    if (hasBuildFile(dir)) return true;
    return childDirs(dir).some((name) => hasBuildFile(path.join(dir, name)));
}

function needsBuild(message) {
    return Object.assign(new Error(message), { code: 'needs_build' });
}

function assertServableAsIs(dir) {
    const index = path.join(dir, 'index.html');

    if (fs.existsSync(index)) {
        // The operator picked this folder, so a `package.json` sitting in it is
        // not enough to overrule them. An entry point the browser cannot run is.
        if (!isBuildTemplate(index)) return;
        throw needsBuild('the index.html here loads a source module, so it is a build entry point and not a page');
    }

    if (hasBuildFile(dir)) {
        throw needsBuild('this branch holds source that has to be built before it can be served');
    }

    const sub = siteSubdir(dir);
    if (sub) {
        throw Object.assign(
            new Error(`no index.html at the root of this branch, but ${sub}/ has one`),
            { code: 'no_index', rootDir: sub });
    }

    if (looksLikeSource(dir)) {
        throw needsBuild('this branch holds source that has to be built before it can be served');
    }
    // Its own code, not `no_index` again. The two are different problems and
    // only one of them has a subfolder to name: telling an operator whose branch
    // holds no page anywhere to point the subfolder field at the folder holding
    // it sends them looking for something that is not there. This branch is
    // usually an application, which is served by a start command rather than by
    // files, and that is the sentence worth showing.
    throw Object.assign(
        new Error('no index.html anywhere in this branch, and nothing here looks like a site to build'),
        { code: 'not_a_site' });
}

const accountPool = require('./build/accountPool');
const { buildInSandbox, scopeWorkspace } = require('./build/builder');
const { runLauncher } = require('./build/launcher');
const { probeAll } = require('./build/sandboxProbe');
const { endAccount } = require('./build/endAccount');
const { assertNoSymlinks } = require('./build/symlinkGuard');
const siteConfig = require('./siteConfig');
const accessPolicy = require('./accessPolicy');
const manifestLive = require('./manifestLive');
const deployManifest = require('./deployManifest');
const siteNeeds = require('./siteNeeds');

/** Where sandboxed builds happen -- fixed, machine-level, not tenant-scoped. See the design doc's "Sandbox identity" section for why. */
function buildWorkspaceRoot() {
    return process.env.AEGIS_BUILD_WORKSPACE_ROOT ||
        (process.env.ProgramData ? require('path').join(process.env.ProgramData, 'Aegis', 'deploy-build') : '/var/lib/aegis/deploy-build');
}

let probing = null;

/**
 * Checks every build account can start a process, and takes the ones that
 * cannot out of service (sandboxProbe.js). One at a time: a second caller gets
 * the run already going instead of starting processes beside it.
 */
function probeSandbox() {
    if (process.platform !== 'win32') return Promise.resolve([]);
    if (!probing) {
        probing = probeAll({
            pool: accountPool.defaultPool,
            workspaceRoot: buildWorkspaceRoot(),
            runLauncher,
            scopeWorkspace,
            endAccount
        }).finally(() => { probing = null; });
    }
    return probing;
}

async function defaultBuild({ staging, installCmd, buildCmd, outputDir, buildEnv, report, signal }) {
    return buildInSandbox({
        pool: accountPool.defaultPool,
        workspaceRoot: buildWorkspaceRoot(),
        staging, installCmd, buildCmd, outputDir, buildEnv,
        timeoutMs: Number(process.env.AEGIS_BUILD_TIMEOUT_MS) || 10 * 60 * 1000,
        runLauncher,
        scopeWorkspace,
        endAccount,
        report,
        signal
    });
}

/**
 * A no-op reporter, so every call site below can write `report.stage(...)`
 * without asking first whether anyone is listening. The poller deploys with no
 * console attached, and that is the common case.
 */
const SILENT = { stage() { }, log() { } };

/**
 * Clones `branch` into the project's `current` folder, atomically, running a
 * sandboxed build first when the project has one configured.
 *
 * The clone lands in a sibling temporary folder and is renamed into place, so
 * a failure part-way through leaves the previous version serving. That is the
 * plan's "failure never takes the site down", at the size this slice needs it:
 * one rename rather than a release directory and a junction.
 */
async function cloneToCurrent(args) {
    const { token, repoFullName, branch, projectDir, currentDir, buildEnvFor,
        currentSha, previousSha, runtime, startCmd, build, report, signal } = args;
    // These four are `let` because the manifest in the clone may replace them
    // below, before the served directory is chosen and before the build runs.
    let { rootDir, installCmd, buildCmd, outputDir } = args;
    const say = report || SILENT;
    // `cloneUrl` is for tests, which clone a local bare repository. Nothing in
    // the product passes it: a project's origin is always github.com.
    const url = args.cloneUrl || (token
        ? `https://x-access-token:${token}@github.com/${repoFullName}.git`
        : `https://github.com/${repoFullName}.git`);
    const staging = path.join(projectDir, 'staging');
    const buildOutput = path.join(projectDir, 'build-output');

    fs.mkdirSync(projectDir, { recursive: true });
    discard(staging);
    discard(buildOutput);

    try {
        // The command without the URL: the URL is where the token lives, and a
        // console the operator can screenshot is exactly where it must not be.
        say.stage('clone', 'running', `git clone --depth 1 --single-branch --branch ${branch}`);
        const { head } = await fetchBranch({ url, branch, staging, signal, say });
        say.log(`HEAD ${head}`);
        say.stage('clone', 'done');

        // Gone before anything else reads the clone. `.git/config` holds the
        // clone URL, and for a private repository that URL carries the App's
        // access token. Removed only after the build, it was copied into the
        // build account's workspace, where the repository's own install
        // scripts run, and published with the site whenever the build served
        // its whole folder. It is also 90% of a shallow clone's weight. The
        // build gets the commit as AEGIS_GIT_COMMIT_SHA instead. Parked in
        // projectDir, not beside it: beside it is inside `staging`.
        discard(path.join(staging, '.git'), projectDir);

        // Read here, before the served directory is chosen and before the
        // build: the keys it can change are the ones those two steps consume.
        // `siteConfig` and `accessPolicy` are read further down for the same
        // reason in reverse, they describe serving and not building.
        const declared = manifestLive.read(staging);
        if (!declared.ok) {
            throw Object.assign(
                new Error(`${deployManifest.FILE}: ${declared.error}`),
                { code: 'bad_deploy_manifest' });
        }
        // The project's own runtime values, so the console reports a real
        // difference only. Passing null here made every deployment of a branch
        // that declares a start command say it differed, even when the
        // Settings tab showed the very same command.
        const live = manifestLive.apply(
            { installCmd, buildCmd, outputDir, rootDir,
                startCmd: startCmd || null, dbFile: args.dbFile || null, migrationsDir: args.migrationsDir || null },
            declared.config);
        if (live.say) say.log(`${live.say}\n`);
        if (live.changed.installCmd) installCmd = live.changed.installCmd;
        if (live.changed.buildCmd) buildCmd = live.changed.buildCmd;
        if (live.changed.outputDir) outputDir = live.changed.outputDir;
        if (live.changed.rootDir) rootDir = live.changed.rootDir;

        let served = staging;
        if (rootDir) {
            served = path.resolve(staging, rootDir);
            const inside = path.relative(staging, served);
            if (inside.startsWith('..') || path.isAbsolute(inside)) {
                throw Object.assign(new Error('root directory escapes the repository'), { code: 'bad_root_dir' });
            }
            if (!fs.existsSync(served)) {
                throw Object.assign(new Error(`no ${rootDir} in this branch`), { code: 'no_root_dir' });
            }
        }

        // A process with no install command, in a branch that declares what
        // it imports: refused here, before the build and before the publish,
        // so the version on the port keeps serving while the operator answers.
        // Starting it anyway is what produced a ModuleNotFoundError after every
        // stage had passed. `siteNeeds.js` says why this is asked, not assumed.
        if (runtime === 'node') {
            const needs = siteNeeds.find({ root: served, startCmd, installCmd });
            if (needs) {
                say.log(siteNeeds.sentence(needs));
                throw Object.assign(
                    new Error(`${needs.file} declares what this site needs and nothing installs it`),
                    { code: 'needs_dependencies', needs });
            }
        }

        // The commit on the port deployed again, as "Deploy now" does to pick
        // up a variable or an opened address: its folder under `releases/` is
        // reused (see `stageRelease`), so anything built here would be thrown
        // away. Building it anyway cost the install, a copy of node_modules and
        // its deletion, minutes during which the backend froze twice.
        const byProcess = runtime === 'node';
        const reusing = byProcess && !!currentSha && head === currentSha
            && fs.existsSync(releasePath(projectDir, head));
        if (reusing && (buildCmd || installCmd)) {
            say.log(`${head.slice(0, 8)} is the version serving: its installed folder is reused, nothing to install or build\n`);
        }

        // An install command with no build command is not a mistake for a
        // project served by a process: `npm ci` then `node server.js` is a
        // whole deployment. The sandbox runs for either.
        if ((buildCmd || installCmd) && !reusing) {
            const builtDir = await (build || defaultBuild)({
                staging: served, installCmd, buildCmd, outputDir,
                // A function of the head commit, not a ready-made object: the
                // sha is only known here, and a build whose
                // AEGIS_GIT_COMMIT_SHA names the previously live commit is
                // worse than one that has no sha at all.
                buildEnv: buildEnvFor ? buildEnvFor(head) : undefined,
                report: say, signal
            });
            // Copied rather than renamed: the sandbox workspace lives under
            // ProgramData, not necessarily the same volume as the tenant's
            // data root, and a cross-volume rename throws EXDEV. Copying into
            // a scratch folder on currentDir's own volume keeps the final
            // swap below an atomic same-volume rename, same as the no-build
            // path already relies on. Asynchronous: with node_modules this is
            // thousands of files, and `cpSync` held the backend for the whole
            // copy.
            await fs.promises.cp(builtDir, buildOutput, { recursive: true });
            served = buildOutput;
        }

        // Refuse a symlink/junction anywhere in what's about to be served --
        // covers both a plain repository that committed one and (redundantly,
        // intentionally -- defense in depth) a sandboxed build's output, which
        // build/builder.js already checked once before returning it.
        say.stage('check', 'running', byProcess
            ? 'the start command answering on its port'
            : 'index.html in the served directory');
        // The boundary is the folder `served` was cut from: the clone for a
        // `rootDir` (a committed link on the way to it), the copy for a build.
        assertNoSymlinks(served, { within: served === buildOutput ? buildOutput : staging });

        if (byProcess) {
            // No index.html to look for: this project is served by a process,
            // and its acceptance test is that process answering. That happens
            // after the publish below, in `deployService`, because the process
            // runs against the folder this is about to put on the port.
            say.log('acceptance test: deferred to the start command, this project is served by a process');
        } else {
            assertServableAsIs(served);
            say.log('acceptance test: index.html found, accepted');

            // Read here rather than at the first request, so a `vercel.json`
            // nobody can parse refuses the deployment. A site whose config was
            // ignored looks exactly like a site whose config was wrong, and the
            // operator cannot tell from the outside which one they have. Nothing
            // reads it for a project served by a process: its own routing is the
            // application's job.
            const config = siteConfig.read(served);
            if (config.unsupported.length) {
                say.log(`vercel.json: Aegis does not honour ${config.unsupported.join(', ')}`);
            }
        }

        // Outside the branch above, unlike `vercel.json`: the access manifest is
        // enforced by this server and not by the application's own routing, so a
        // project served by a process needs it read exactly as much as a static
        // one. Refused for the same reason the other file is: a site whose access
        // rules were ignored looks exactly like a site whose access rules were
        // wrong, and the one that was ignored is serving its private paths to
        // everybody.
        const access = accessPolicy.read(served);
        if (!access.ok) throw new Error(access.error);
        if (access.rules.length) {
            say.log(`aegis.access.json: ${access.rules.length} rule(s), `
                + `resources ${access.resources.join(', ')}`);
        }
        say.stage('check', 'done');

        if (byProcess) {
            // Nothing on the port moves here: the version goes to its own
            // folder, and `deployService` starts it there and repoints
            // `current` once it answers. See `stageRelease`.
            adoptPrevious({ projectDir, previousSha });
            const staged = stageRelease({ served, projectDir, sha: head, servingSha: currentSha });
            say.log(staged.reused
                ? `${head.slice(0, 8)} is already the version serving, its folder is reused`
                : `${head.slice(0, 8)} ready in releases/`);
            return { sha: head, manifestChanged: live.changed, dir: staged.dir };
        }

        say.stage('publish', 'running');
        publish({ served, currentDir, projectDir, currentSha, previousSha });
        say.log(currentSha
            ? `${currentSha.slice(0, 8)} filed as a release, current/ replaced`
            : 'current/ published');
        say.stage('publish', 'done');

        return { sha: head, manifestChanged: live.changed, dir: currentDir };
    } finally {
        // A refused clone used to leave its whole tree on disk, one copy per
        // failing project. Cleared here so the only surviving copy is the one
        // that was renamed into `current`, and a rejected repository costs
        // nothing after the attempt.
        discard(staging);
        discard(buildOutput);
    }
}

/**
 * The versions this project has published, newest first.
 *
 * A folder per commit under `releases/`, five of them, and the one on the port
 * is not among them: `current/` is the site and a release is a version waiting
 * to be put back. Before this, a project kept exactly one (`previous/`), which
 * made rollback a switch rather than a choice -- the operator who wanted the
 * version from two deployments ago had to redeploy a commit by hand.
 *
 * Five and not fifty. Each one is a full copy of a built site on the audit
 * server's disk, and a version nobody promoted in five deployments is a version
 * they will reach for through GitHub instead.
 */
const RELEASES_KEPT = 5;

/**
 * What may become a folder name under `releases/`.
 *
 * A release is named after the commit it holds and that name reaches
 * `path.join`, so it is checked before it gets there rather than sanitised
 * after. Seven characters is the short sha the page shows; `unknown` is the one
 * exception, for a version published before Aegis recorded which commit it was.
 */
const RELEASE_RE = /^(?:[0-9a-f]{7,64}|unknown)$/;

function releasesDir(projectDir) {
    return path.join(projectDir, 'releases');
}

/**
 * No default for a missing sha: `promote('')` has to be a refusal and not a
 * lookup of the `unknown` folder. A caller that genuinely means "the version
 * whose commit was never recorded" passes `unknown` itself, which is what the
 * two `keepAs` call sites below do.
 */
function releasePath(projectDir, sha) {
    const name = String(sha == null ? '' : sha);
    if (!RELEASE_RE.test(name)) {
        throw Object.assign(new Error(`${name} is not a commit`), { code: 'bad_release' });
    }
    return path.join(releasesDir(projectDir), name);
}

/**
 * Every kept version, newest first, by the time its folder was filed.
 *
 * Read from disk and not from the project record. The two can disagree -- a
 * crash between the rename and the write, a folder deleted by hand -- and the
 * one that decides whether a promote will work is the disk.
 */
function listReleases(projectDir) {
    let entries;
    try {
        entries = fs.readdirSync(releasesDir(projectDir), { withFileTypes: true });
    } catch (_) {
        return [];
    }
    return entries
        .filter((e) => e.isDirectory() && RELEASE_RE.test(e.name))
        .map((e) => {
            let at = 0;
            try { at = fs.statSync(path.join(releasesDir(projectDir), e.name)).mtimeMs; } catch (_) { }
            return { sha: e.name, at: Math.round(at) };
        })
        .sort((a, b) => b.at - a.at);
}

/**
 * Drops the oldest releases past the cap. Called after a publish, not before.
 *
 * `keep` names the versions a process may still be running from: the one just
 * started and the one it replaced, which drains for a while. They are never
 * counted against the cap and never deleted. And a deletion that fails is left
 * for the next publish: a recursive delete that hits a locked file has already
 * removed the others, and a deployment that succeeded must not fail over the
 * tidying after it.
 */
function pruneReleases(projectDir, keep) {
    const spared = new Set((keep || []).filter(Boolean));
    listReleases(projectDir)
        .filter((release) => !spared.has(release.sha))
        .slice(Math.max(0, RELEASES_KEPT - spared.size))
        .forEach((release) => {
            try {
                discard(path.join(releasesDir(projectDir), release.sha));
            } catch (_) { /* retried at the next publish */ }
        });
}

/** True for a junction or a symbolic link, false for a folder or nothing. */
function isLink(p) {
    try { return fs.lstatSync(p).isSymbolicLink(); } catch (_) { return false; }
}

/**
 * Removes a junction, never what it points at.
 *
 * `unlink` is what Windows takes for a directory junction; `rmdir` is the
 * fallback for a symbolic link to a directory, which some Node versions refuse
 * to unlink. Neither follows the link.
 */
function removeLink(p) {
    try { fs.unlinkSync(p); } catch (_) { fs.rmdirSync(p); }
}

/**
 * Files a `previous/` folder left by an install that predates `releases/`.
 *
 * An upgrade must not cost an operator the one version they could go back to,
 * and the folder is the same shape as a release, so it becomes one. Called from
 * both paths below rather than at boot: a project nobody deploys or promotes
 * does not need to be touched at all.
 */
function adoptPrevious({ projectDir, previousSha }) {
    const previous = path.join(projectDir, 'previous');
    if (!fs.existsSync(previous)) return false;

    const target = releasePath(projectDir, previousSha || 'unknown');
    fs.mkdirSync(releasesDir(projectDir), { recursive: true });
    discard(target);
    fs.renameSync(previous, target);
    return true;
}

/**
 * Puts `served` on the port, keeping what was there as `keepAs`.
 *
 * Three renames on one volume, and the middle of them is the moment the site
 * has no folder at all. If the last one fails there -- a file an antivirus scan
 * is holding open, a full disk -- the version that was serving goes straight
 * back, because "a failure never takes the site down" is the promise this whole
 * sequence exists to keep. Without that restore the project served nothing
 * until somebody thought to click Rollback.
 *
 * `keepAs` null throws the outgoing version away, which is what a project with
 * nowhere to file it does.
 *
 * Exported so that restore is testable without a clone: it is the one path here
 * that can leave a site down, and it only ever runs when something else has
 * already gone wrong.
 */
function swapOnto({ served, currentDir, keepAs }) {
    // A project that was served by a process has `current` as a junction onto
    // a folder already filed under `releases/`. Filing the link itself would put
    // a link where a release belongs, so it is only removed.
    if (isLink(currentDir)) removeLink(currentDir);
    const hadCurrent = fs.existsSync(currentDir);
    if (hadCurrent) {
        if (keepAs) {
            fs.mkdirSync(path.dirname(keepAs), { recursive: true });
            discard(keepAs);
            fs.renameSync(currentDir, keepAs);
        } else {
            discard(currentDir);
        }
    }
    fs.mkdirSync(path.dirname(currentDir), { recursive: true });
    try {
        fs.renameSync(served, currentDir);
    } catch (e) {
        if (hadCurrent && keepAs && !fs.existsSync(currentDir)) fs.renameSync(keepAs, currentDir);
        throw e;
    }
}

/**
 * Publishes a new version, filing the one it replaces as a release.
 *
 * `currentSha` is the commit the site is serving now, which is the name its
 * folder takes under `releases/`. A project that never recorded one files it as
 * `unknown`, and there is only ever one of those: a nameless version is not
 * worth two folders.
 */
function publish({ served, currentDir, projectDir, currentSha, previousSha }) {
    adoptPrevious({ projectDir, previousSha });
    swapOnto({ served, currentDir, keepAs: releasePath(projectDir, currentSha || 'unknown') });
    pruneReleases(projectDir);
}

/**
 * Puts one kept release back on the port.
 *
 * No clone, no build, no acceptance test: this content already passed all three
 * when it was published. That is what makes it the one action here that is
 * instant and cannot be refused for a reason on GitHub's side.
 *
 * A swap and not a restore: the version being replaced becomes a release, so the
 * same button undoes the undo, and the disk holds the same set either way.
 */
function promote({ projectDir, currentDir, sha, currentSha, previousSha }) {
    adoptPrevious({ projectDir, previousSha });

    const target = releasePath(projectDir, sha);      // throws bad_release first
    if (!fs.existsSync(target)) {
        throw Object.assign(new Error(`no release ${sha} on disk`), { code: 'unknown_release' });
    }
    swapOnto({ served: target, currentDir, keepAs: releasePath(projectDir, currentSha || 'unknown') });
}

/**
 * Puts the most recent release back, which is what the Rollback button asks
 * for.
 *
 * Kept as its own function because the button's promise is "one click, no
 * choice to make", and reading the newest release off the disk is how that
 * promise stays true when the record and the disk disagree.
 */
function rollback({ projectDir, currentDir, currentSha, previousSha }) {
    adoptPrevious({ projectDir, previousSha });

    // The version on the port is not a version to go back to. A static site
    // never has it under `releases/`; a project served by a process always does.
    const newest = listReleases(projectDir).filter((r) => r.sha !== currentSha)[0];
    if (!newest) {
        throw Object.assign(new Error('no previous version on disk'), { code: 'no_previous' });
    }
    promote({ projectDir, currentDir, sha: newest.sha, currentSha, previousSha });
    return newest.sha;
}

/*
 * A project served by a process never has a folder renamed under it.
 *
 * Windows refuses to rename a folder that is a running process's working
 * directory or holds a file it has open (EBUSY), and the old process is still
 * running when the new version lands: it is the one serving while the new one
 * boots. The rename `swapOnto` does for a static site therefore failed every
 * deployment after the first, with the site still up and nothing new reaching it.
 *
 * So each version of such a project lives in its own `releases/<sha>` for its
 * whole life, its process starts there, and `current` is a junction onto the one
 * on the port. Repointing a junction does not touch the folder behind it, which
 * is the property this rests on: removing or renaming the link works while its
 * target is in use. Everything that reads `current` -- the access manifest, the
 * site server -- reads through the link without knowing.
 */

/**
 * Files a built version under `releases/<sha>`, where its process will run.
 *
 * The same commit deployed again finds its folder there already. When that
 * folder is the one serving, it cannot be replaced -- that is the rename this
 * whole layout exists to avoid -- and it holds the same commit, so it is reused
 * and the new copy dropped. Otherwise the new copy wins: an install command may
 * have changed since.
 */
function stageRelease({ served, projectDir, sha, servingSha }) {
    const target = releasePath(projectDir, sha);
    fs.mkdirSync(releasesDir(projectDir), { recursive: true });
    if (fs.existsSync(target)) {
        if (sha === servingSha) return { dir: target, reused: true };
        discard(target);
    }
    fs.renameSync(served, target);
    // Its mtime is when it was built, not when it was cloned: `listReleases`
    // orders by it, and a release must read as the newest once filed.
    const now = new Date();
    try { fs.utimesSync(target, now, now); } catch (_) { }
    return { dir: target, reused: false };
}

/**
 * Points `current` at `releases/<sha>`.
 *
 * Built beside it as `current.next` and renamed into place, so the moment with
 * no `current` at all is the gap between removing one link and renaming the
 * other, not the length of a copy.
 *
 * `current` may still be a real folder, left by a version of Deploy that renamed
 * folders: it is filed as `releases/<oldSha>` first. That rename is the one that
 * fails while the process started from it is alive, and the error is thrown as is
 * so the caller can try again once that process has been stopped.
 */
function pointCurrent({ projectDir, currentDir, sha, oldSha }) {
    const target = releasePath(projectDir, sha);
    if (!fs.existsSync(target)) {
        throw Object.assign(new Error(`no release ${sha} on disk`), { code: 'unknown_release' });
    }
    if (fs.existsSync(currentDir) && !isLink(currentDir)) {
        const keep = releasePath(projectDir, oldSha || 'unknown');
        if (keep === target) {
            throw Object.assign(new Error(`current/ and release ${sha} are both on disk`), { code: 'bad_release' });
        }
        discard(keep);
        fs.renameSync(currentDir, keep);
    }
    const next = `${currentDir}.next`;
    if (isLink(next)) removeLink(next);
    fs.symlinkSync(target, next, 'junction');
    if (isLink(currentDir)) removeLink(currentDir);
    fs.renameSync(next, currentDir);
}

/**
 * The real folder `current` stands for, so a process never starts through the
 * link. A `current` that cannot be resolved is returned as is: the start that
 * follows fails with its own message, which says more than this one would.
 */
function resolveCurrent(currentDir) {
    try { return fs.realpathSync(currentDir); } catch (_) { return currentDir; }
}

/**
 * The kept version a promote (`sha`) or a rollback (`sha` empty) would start,
 * for a project served by a process. Nothing is moved: that project's versions
 * stay where they are and only the process and `current` change.
 */
function findRelease({ projectDir, sha, currentSha, previousSha }) {
    adoptPrevious({ projectDir, previousSha });
    if (sha) {
        const dir = releasePath(projectDir, sha);       // throws bad_release first
        if (!fs.existsSync(dir)) {
            throw Object.assign(new Error(`no release ${sha} on disk`), { code: 'unknown_release' });
        }
        return { sha, dir };
    }
    const newest = listReleases(projectDir).filter((r) => r.sha !== currentSha)[0];
    if (!newest) {
        throw Object.assign(new Error('no previous version on disk'), { code: 'no_previous' });
    }
    return { sha: newest.sha, dir: releasePath(projectDir, newest.sha) };
}

module.exports = {
    stageRelease, pointCurrent, resolveCurrent, findRelease, pruneReleases, isLink,
    cloneToCurrent, publish, promote, rollback, swapOnto,
    listReleases, adoptPrevious, releasesDir, RELEASES_KEPT,
    assertServableAsIs, looksLikeSource, redact, gitExe, windowsRefuses, fetchBranch,
    probeSandbox, sandboxHealth: () => require('./build/hostChecks').withHostFault(accountPool.defaultPool.health())
};
