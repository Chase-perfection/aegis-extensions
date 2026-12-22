# What Aegis Deploy serves, and what a repository must contain

For the short version, and an honest account of what Deploy is good at and where
it stops, read [ADDING-A-SITE.md](ADDING-A-SITE.md) first. This file is the
reference behind it.

Aegis clones one branch and serves it. What that means depends on the project:
files by default, or a process it starts and proxies to when the project has a
start command and the host allows one.

The default is still the strict one. A project with no install and no build
command has nothing executed from its repository, and the branch it points at has
to hold a finished site already.

That single sentence is the contract. Everything below is the detail behind it,
including the exact acceptance test, every refusal code, and what to change in a
repository that builds its front end.

The reason for the restriction is not laziness. Aegis runs on a domain's audit
server, as SYSTEM on an installed Windows host. `npm ci` executes lifecycle
scripts from the whole dependency tree, so running a build as that user would
hand SYSTEM to whoever compromises any transitive package.

As of the build sandbox pool (`docs/superpowers/specs/2026-08-18-deploy-build-sandbox-design.md`),
a project can declare an install and build command: they run in a restricted,
low-privilege local Windows account, capped by a Job Object and firewalled off
the domain, never as the backend's own SYSTEM user. No Docker, no WSL2 -- both
are unavailable on this host. A project that declares no build command is
still only cloned and served, exactly as before.

## Preconditions on the Aegis host

| Requirement | How to satisfy it |
|---|---|
| `AEGIS_DEPLOY_ENABLED=1` | Written for you, by the install. `lib/hostOptIn.grant` writes it into the Aegis service's own environment when you install Deploy from the store, and it applies from the next service restart. There is no option to tick and no flag to pass: choosing to install the extension is the permission. `Aegis-Setup.exe` grants nothing here, and re-running it changes nothing: it stages `backend`, `frontend`, `scripts` and `shield`, and no extensions at all. Not `setx` either: the SCM caches a service's environment at boot, so `setx /M` plus a service restart does not reach the backend. `start-dashboard.ps1` sets it to `1` for its own window and needs nothing from you, because that script already refuses to run unelevated: export `AEGIS_DEPLOY_ENABLED=0` in the shell first to keep Deploy off there |
| Aegis 1.0.5 or later | `minAppVersion` in `store.json`. The GPO that distributes the tenant's authority also needs the release that brings `trustedRoot`; without it the HTTPS block says so and rotation still runs, unpublished |
| Deploy module enabled for the tenant | Extension store, Deploy card. Until the service has the flag above, every route answers `deploy_not_enabled` |
| Caller is a tenant admin | `requireRole('admin')` guards every mutating route |
| `git` installed for all users | The store drawer on the Deploy card installs it from a pinned installer when it is missing. A copy in one user's profile is invisible to the service |
| `pwsh` on the service's PATH | Builds and the host setup run through it; `tool_missing` names it when it cannot start |
| For an install or build command: the build sandbox accounts | **Finish setup on this host** on the Deploy card creates them, then restart the Aegis service. Without them the project is refused with `build_account_unconfigured` |
| For a start command: application processes allowed, and Python or Node for all users | The same **Finish setup on this host** creates the runtime accounts; the store drawer installs Python or Node. See **Projects served by a process** |
| For a protected site: HTTPS | Nothing to provide since 0.2.18. Protecting a site makes Aegis generate a certificate signed by the tenant's own authority. See **Certificates, and what expires when** |
| Outbound HTTPS to github.com | No inbound access is needed |
| A free port from 3081 up | `AEGIS_SITES_PORT_BASE` moves the range, 100 ports wide |
| Reachable from other machines | `AEGIS_DEPLOY_FIREWALL=1`, written for you by **Finish setup on this host** on the Deploy card, and the service running elevated. Without it a site binds `0.0.0.0` and answers on the machine itself, while the packets from anywhere else are dropped before they reach it, which a browser reports as a timeout rather than as a refusal. See **Reaching a site from another machine** |

### The secrets key

`machine.key`, beside `machine.json` in the Deploy data folder, decrypts every secret this extension stores. At start it is restricted by SID to SYSTEM and the account the service runs as; if that cannot be done, secret operations fail closed (the backend keeps running) and the log says why. A key created by an earlier release may have been readable by other local users before this. Rotating it (delete the key, restart) means entering again every secret it protects: the directory bind password, project environment values, the storage password, the build accounts and the GitHub App key.

The installer creates the data root (`%ProgramData%\Aegis`) with the ACL it inherits from `%ProgramData%`, which lets every local user (BUILTIN\Users, `S-1-5-32-545`) create files and folders under it. Deploy does not rely on that ACL. At boot, before any key is created, the service restricts the Deploy data folder itself (`deploy\`) by SID to SYSTEM, the service account and Administrators (`S-1-5-32-544`, for the elevated build-account setup script, which writes `machine.json` there), with inheritance cut, so no other account can plant a `machine.key` for the service to adopt. It is done again at every boot. When a key is found in a folder that had never been restricted, the log carries one warning recommending rotation, because another account may have created or read it.

### Reaching a site from another machine

A site listens on `0.0.0.0`, which is what makes it reachable, and on Windows
that is only half of it: the host firewall drops the packets first. The failure
that produces is the most expensive one in the product, because it looks like
the wrong thing. A closed port answers with a reset and the browser says the
connection was refused; a firewall says nothing at all and the browser says the
site timed out, which reads as the site being down. The application is fine and
nothing points at the network.

So Deploy opens one inbound TCP rule per project, on the port that project was
actually given, named `Aegis Deploy site: <slug>/<id>` and grouped under
`Aegis Deploy`. It is created when the site starts, removed when the project is
deleted or a preview expires, and the whole set is reconciled against the
records at every boot, which is the only thing that catches a project deleted
while the service was stopped.

**Nothing to type.** `AEGIS_DEPLOY_FIREWALL=1` is written by the same
**Finish setup on this host** button that turns the application runtime on, in
the extension store, on the Deploy card. That button already runs Deploy's setup
step as the service, and this rides along with it rather than asking for a
second decision: a site binds `0.0.0.0` whatever the answer is, so the rule
grants no reach that creating the project did not already ask for. It only stops
the packets from being dropped on the way to a listener that is already there.

**Which networks is a separate question, and it has a screen.** The Domains pane
says whether sites are reachable and from where, and changes it. The value is
stored rather than kept in the environment, so it takes effect at once: the SCM
caches a service's environment at boot, which would have meant a service restart
to answer a question about a VLAN.

| Value | Means |
|---|---|
| `LocalSubnet` (the default) | The networks this machine is on. The pane prints them next to the field, so widening the scope is a decision made against the real numbers rather than a guess |
| `192.168.0.0/16` | A domain that spans subnets. Takes an address, a CIDR block, a range, or a comma-separated list of those |
| `Any` | Every network the machine is attached to. Accepted, never a default, and worth saying out loud on a server that holds directory audit data |

A value the firewall would not take is refused by the form rather than stored,
and a value that reaches the rule writer unusable falls back to `LocalSubnet`.
Both fall towards less reach, never more: a typo must not be the reason a site
becomes visible from somewhere nobody intended.

`AEGIS_DEPLOY_FIREWALL_SCOPE` in the service environment still wins when it is
set, on the same pattern as `AEGIS_PUBLIC_URL`: the environment is the escape
hatch for a host built by a script, and the pane is what a person uses. When it
is set the pane shows the value and disables the field, rather than offering one
whose contents would be ignored.

Profiles are Domain and Private, and `AEGIS_DEPLOY_FIREWALL_PROFILE` changes
them. `Public` is the profile a machine uses on a network it does not trust, so
reaching it takes naming it.

A rule that cannot be created never fails a deployment. The site comes up, the
refusal is logged with the reason and with the command to run by hand, and an
operator gets a site that is up and unreachable rather than a deployment rolled
back by a firewall call. On anything that is not Windows this does nothing at
all, which is the right answer behind a reverse proxy or a load balancer: the
local firewall is not the door there, and the Domains pane says so instead of
offering a setting that would do nothing.

## What a member sees

A member of the tenant who is not an administrator sees each site and its
state, and none of its configuration. Whether a request is an administrator's
is asked of the same `requireRole('admin')` check every admin route runs.

For a member, every project and preview in `GET /api/deploy/projects` carries
these keys and no others: `id`, `name`, `sourceVisible`, `repoFullName`,
`branch`, `rootDir`, `configVisible`, `lastSha`, `previousSha`, `deployedAt`,
`lastError`, `failureCount`, `pollGaveUp`, `history`, `port`, `url`,
`hostname`, `hostUrl`, `routerPort`, `serving`, `protected`, `tls`, `health`,
`usage`, `envCount`, `releases`, `runtime`, `running`, `relaunch`, `draining`,
`pendingSha`, `pendingAt`, `parentId`, `hasPreview`, and `previews` on a
project. `configVisible` is `false` for a member and `true` for an
administrator, so the page can tell a hidden field from an empty one. `tls` is
`{ enabled }` alone. `repoFullName`, `branch` and `rootDir` still follow the
source owner rule. The list is an allow list: a field added to the project
view later stays closed to members until it is added to `backend/memberView.js`.

For administrators only:

- the people and groups let in, the sign-in method and the audience;
- the TLS certificate and key paths;
- the names of the variables (`GET /api/deploy/projects/:id/env`);
- the directory settings and every site's sign-in (`GET /api/deploy/auth`);
- the install, build and start commands and the output folder;
- the notices, the fallback routing, the storage mode, the outbound network
  access and the usage goal;
- what a build printed: a member reads a run's status, stages, dates, commit
  and error code, never its log lines, its stage details, its branch or what
  it asked to install. The role comes before the creator here: the person who
  connected a project reads its console only while they are an administrator.

A member asking an admin-only route gets `403 forbidden`. One exception
remains: a preview of a source the member cannot see answers `404`, because
the preview guard runs before the role check, so its id can be confirmed.

## Access to the repository

A public repository needs nothing. Aegis clones it anonymously and polls it
without credentials.

A private repository needs the GitHub App installed on it, with `contents: read`
and `metadata: read`. Aegis resolves which installation can see the repository
through `GET /repos/{owner}/{repo}/installation`, so nobody has to pick an
account.

The GitHub App is per user, not per tenant. Each administrator connects their
own App from the Deploy page, and the repository list, the branch list and a
pasted URL only ever read through the App of the person signed in: a private
repository that only another administrator's App can read is refused with
`repo_not_accessible`, never read through their App or through a shared one. A
project records the user whose App created it and keeps cloning, polling,
redeploying and receiving webhooks with that App, so every administrator can
still manage and redeploy it. A project created before this change has no
owner and keeps using the tenant-level App registered then; that App is never
offered for a new project, and its owner takes it over by connecting it by
hand again (same App id, a new private key).

## What you give Aegis

| Field | Required | Notes |
|---|---|---|
| Repository URL | yes | Address bar, clone URL, SSH remote, or `owner/repo` |
| Branch | no | Defaults to the repository's default branch |
| Subfolder | no | Path inside the branch that holds the site |
| Name | no | Defaults to the repository name |

## What Aegis does with it

1. Parses the URL to `owner/repo`, refusing anything that is not github.com.
2. Finds the installation that can see the repository, or falls back to
   anonymous access.
3. Reads the default branch when you gave no branch.
4. `git clone --no-checkout --depth 1 --single-branch --branch <branch>` into a
   staging folder, then checks out every path except the ones Windows cannot
   store: a name ending in a dot or a space, a device name such as `CON.txt`, a
   forbidden character. The console names the first ten skipped paths and
   counts the rest. A repository
   written on Linux or macOS no longer fails on a file no site here could use.
5. Picks the served directory: the clone root, or the subfolder you named.
6. Runs the acceptance test below. A refusal stops here, and the previous version
   of the site keeps serving.
7. Deletes `.git`, then renames staging over `current` in one operation. A
   project served by a process is different: its version goes to
   `releases/<sha>` and stays there, its process starts in that folder, and
   `current` becomes a junction onto it once the process answers. See
   **Releases and rollback**.
8. Serves `current` at `/` on the project's own port.
9. Photographs the site's first screen for the project card, from `127.0.0.1`
   on its own port. See **The card thumbnail** below.
10. Polls the branch every 20 seconds. A new head commit repeats steps 4 to 9.

## The card thumbnail

After every deployment, promote and rollback, Aegis loads the site once in a
headless Chromium and writes a PNG to the project's `shots` folder. The project
card shows it; a project with no capture keeps a plain grey plate.

What it photographs is whatever the site answers with, and that includes a
sign-in form. A protected site shows its guard to a visitor, so the guard is
the honest first screen — Aegis does not hold a key that walks past its own
`siteAuth` to photograph the page behind it.

Facts worth knowing before you go looking for a missing thumbnail:

- It uses the browser already on the host — the one core resolves for PDF
  reports, Edge included. No browser is downloaded. On a host with none, every
  card keeps the plate and the backend log says so once.
- The resolver is core's, and arrives through the loader next to `requireRole` and
  `readOnlyDb`. `register` hands it to `backend/shots.js`; nothing here imports it.
  An installed extension sits under `C:\ProgramData\Aegis\extensions\deploy\`,
  from where no relative path reaches the Aegis tree, so an import would be a path
  that works in a checkout and nowhere else.
- puppeteer has to arrive the same way and does not yet. It lives in
  `backend/node_modules`, which a bare specifier does not reach from ProgramData
  either, so a store install finds no driver: every card keeps the plate, with one
  line in the log saying so. The junction used for development does not help,
  because Node resolves through it to the real folder in the extension repository.
  Only a copy still sitting inside an Aegis tree, from before the source moved out
  of it, resolves the module. Closing this is one more key in the object
  `server.js` passes to `register`; `shots.js` already reads it.
- It runs sandboxed, and it renders your build. That is the same code the port
  already serves; it is not given a wider seat than that.
- One capture runs at a time for the whole install, so six projects redeploying
  together do not mean six browsers on a machine that audits AD.
- It photographs the listener that is actually open, not the port on the
  record. Holding a port is not the same as answering on it — a bind that lost
  the port to something else reports on an event rather than by throwing — so
  the capture waits up to five seconds for the site to really be serving and
  gives up with a log line if it never is.
- It never fails a deployment. A browser that will not start, a page that will
  not load inside 15 seconds, a site that never starts listening — each leaves
  the previous picture (or no picture) and is logged.
- It is not on a schedule. A site that changes without a deployment — content
  pulled from an API, a page behind a clock — keeps the thumbnail from its last
  deployment, because that is the last moment Aegis knows something changed.

## The acceptance test

This is the condition. It runs against the served directory, which is the clone
root unless you named a subfolder.

```
index.html present            -> accept
no index.html, source found   -> refuse, needs_build
no index.html, subfolder has  -> refuse, no_index (names the subfolder)
no index.html anywhere        -> refuse, not_a_site
```

"Source found" means a `package.json`, `Dockerfile`, or `dockerfile` at the root
of the served directory or one level below it. One level, not deeper, so a static
site that vendors a `package.json` somewhere is not misread as a project needing
a build.

The three refusals differ in what you can do about them. `needs_build` means no
folder in that branch holds a finished site, so naming a subfolder will not help.
`no_index` means a subfolder does hold the site, and the refusal names it:
naming that folder is the fix. `not_a_site` means there is no page anywhere and
nothing that looks like source to build, which is what an application
repository looks like: give it a start command and Aegis runs it instead of
serving files.

They were one code until an operator deploying a Python application was told to
point the subfolder field at the folder holding the index, for a branch that had
no index in any folder.

## Every refusal, and its fix

| Code | Meaning | Fix |
|---|---|---|
| `bad_repo_url` | Not a github.com repository URL | Paste `https://github.com/owner/repo` |
| `needs_install` | Aegis cannot see the repository | Install the App on it, or check the URL |
| `repo_not_accessible` | Your GitHub connection cannot see the repository | Install your App on it, or check the URL |
| `repo_not_found` | GitHub has no such repository | Check the spelling |
| `bad_branch` | Branch name Aegis will not pass to git | Avoid a leading dash and `..` |
| `needs_build` | The branch holds source, not a site | Publish build output, see below |
| `no_index` | The site is in a subfolder, not at the root | Name the subfolder, which the refusal prints |
| `not_a_site` | The branch holds no site and no source to build | Give a start command if it is an application |
| `no_root_dir` | That subfolder is not in this branch | Check the path, case included |
| `bad_root_dir` | The subfolder path leaves the repository | Use a path inside the repository |
| `unsafe_symlink` | A symlink or junction in what would be served | Remove it from the branch or the build output |
| `bad_hostname` | The host name given is not one Aegis will serve | Give a DNS name, letters, digits and dashes |
| `bad_db_file` | The database file is not a plain file name with a database extension | Use a name such as `app.db`, no folder |
| `bad_migrations_dir` | The migrations folder leaves the repository or starts with a dot | Use a relative path inside the repository |
| `deploy_not_enabled` | The service runs without `AEGIS_DEPLOY_ENABLED=1` | Restart the Aegis service once after installing Deploy |
| `no_free_port` | All 100 site ports are taken | Delete a project or move the range |
| `id_unavailable` | Ninety-nine projects already share the name this one derives | Give the project a different name |
| `unknown_project` | The project was removed while the page was open | Reload the page |
| `bad_site_config` | The `vercel.json` in that branch will not parse | Fix the JSON, or remove the file |
| `deploy_failed` | The clone itself failed, meaning git exited non-zero | Check the branch exists and github.com is reachable |
| `build_failed` | The install or build command exited non-zero | Read its output in the build console |
| `needs_dependencies` | The site has a start command, declares packages (`requirements.txt` near the script, `package.json` dependencies) and has no install command | Answer Yes to the question on the project page, or set an install command in Settings or `aegis.deploy.json` |
| `build_account_unconfigured` | The sandbox accounts were never created on this host | **Finish setup on this host** on the Deploy card, then restart the Aegis service; or drop the install and build commands |
| `sandbox_unavailable` | Every build account is out of service, or one could not be given its workspace | Run the Deploy host setup again; the console names the account and the reason |
| `tool_missing` | git or pwsh could not be started | Put both on the PATH of the account Aegis runs as, SYSTEM on an installed host |
| `runtime_missing` | The install or build command needs Python or Node and it is not installed for all users | The store drawer on the Deploy card, **Install what is missing** |
| `migration_failed` | A migration in that branch was refused, or a Postgres project lost its Postgres migrations | Read the console; the version that was serving has been put back |
| `migrations_unsupported` | The branch carries Postgres migrations and this Aegis cannot reach a Postgres database | Update Aegis on this host, or take the migrations out of the branch |
| `github_auth_failed` | GitHub refused the App credentials | Reconnect the App, or check it is still installed on the repository |
| `busy` | A deployment of this project is already running | Wait for it, or cancel it from its console |
| `project_busy` | Removing the project: a file of it is in use, so its folder cannot be moved aside. The project is kept | Try again in a moment |
| `github_unreachable` | Aegis could not reach github.com | Check outbound HTTPS from the host |
| `branch_gone` | The branch or repository disappeared | Recreate it or point the project elsewhere |
| `bad_deploy_manifest` | The `aegis.deploy.json` in that branch will not parse | Fix the JSON, or remove the file |
| `bad_auth_method` | The `auth` sent in the create request is not a method this build serves | Send `none` or `ldap`, or leave it out and choose in the Authentication tab |
| `preview_settings_fixed` | A preview's build settings are its parent's | Change them on the project it branches from |

## What the served directory must contain

An `index.html` at its root. Beyond that:

**Assets referenced from `/`.** Each project gets its own port and serves from
the root, so `/assets/app.js` resolves. If your build sets a base path such as
`/internal-portal/`, remove it. Vite calls this `base`, Next calls it `basePath`,
and both must be `/`.

**No server, in a static project.** A static export works as files. Server-side
rendering, API routes, middleware, a Python API: those need a process running
the application, and that is a project with a start command. Nothing in this
section applies to it; read **Projects served by a process** below instead.

**No runtime environment variables, in a static project.** A build that bakes
values in at build time is fine. Anything reading `process.env` when a visitor
loads the page needs a start command, which receives every project variable.

**No secrets.** Everything in the served directory is public to anyone who can
reach the port. That includes a `.env` you committed by accident.

**Deep links resolve to files, unless you say otherwise.** Aegis answers 404 for
a path with no matching file, and serves `index.html` only for a directory that
contains one. A single page application using history routing would 404 on a
refresh of `/dashboard`, so there are two ways to ask for the fallback: tick
"Answer with index.html rather than 404" on the project page, or put a rewrite
in `vercel.json`. Either way the fallback answers only for a path that could be
a route: a missing `/assets/app.js` still answers 404, because HTML returned for
a script is a page that fails with a syntax error instead of a missing file.

## What `vercel.json` can say

A repository can carry the file it would carry on Vercel, and five of its keys
are honoured:

| Key | What Aegis does |
|---|---|
| `cleanUrls` | `/about` serves `about.html`. The `.html` URL is not redirected away |
| `trailingSlash` | `false` redirects `/docs/` to `/docs`, `true` redirects the other way |
| `redirects` | 308 by default, 307 with `permanent: false`, or whatever `statusCode` says |
| `rewrites` | Tried only for a path no file answered, which is where the single-page fallback belongs |
| `headers` | Added to the response for a matching path |

Everything else in the file is a service this server does not run, and it is
reported by name on the deployment (`vercel.json: Aegis does not honour
functions, crons`) rather than dropped in silence. A file that will not parse
refuses the deployment with `bad_site_config`, because a site whose config was
ignored looks exactly like a site whose config was wrong.

A source pattern is an exact path or a path with a trailing wildcard, spelled
`/(.*)`, `/:path*` or `/*`. What the wildcard captured is available in the
destination as `$1`, `:path*` or `:splat`. Named segments (`/blog/:slug`) are
reported as unsupported rather than half-implemented.

Two things a config file cannot do. It cannot reach a file outside the site: a
rewrite destination goes through the same resolver a URL does, and that one
refuses anything outside the served directory. And it cannot set
`X-Content-Type-Options`, `Content-Length`, `Transfer-Encoding` or `Connection`:
the first is the protection that stops a mistyped extension in a repository from
becoming an executable response, and the other three belong to the transport.
Those four are dropped from the rule, and the rest of the rule still applies.

The order for one request: redirects, then the trailing-slash rule, then the
filesystem, then rewrites, then the fallback.

## What `aegis.deploy.json` can say

Third file of the family, after `vercel.json` and `aegis.access.json`, and it
answers the form instead of the file server. A branch that carries it can be
deployed by pasting a repository URL and nothing else.

| Key | Fills |
|---|---|
| `installCmd` | The install command |
| `buildCmd` | The build command |
| `outputDir` | The directory the build writes |
| `rootDir` | The subfolder that holds the site |
| `startCmd` | The start command, which is also what makes the project a process |
| `dbFile` | The database file under `AEGIS_DATA_DIR` |
| `migrationsDir` | The folder of SQL files played before the process starts |
| `auth` | The method a site asks for, `none` or `ldap`, and nothing about who may enter |

```json
{
  "installCmd": "pip install --no-cache-dir -r packaging/api/requirements.txt --target .",
  "startCmd": "python packaging/api/reports_api.py",
  "dbFile": "reports.db",
  "migrationsDir": "migrations"
}
```

**The form wins.** A field the operator filled is a field they are looking at,
and a file overruling it from inside the repository would be a setting invisible
from the screen it contradicts. The manifest answers what was left empty, and
the deployment says which keys it took.

**Read twice, and the second time is the one that keeps working.** At creation,
through the API rather than from the clone, because the runtime and the port are
decided before any clone exists. Then out of the clone itself, on every
deployment after that: until 0.2.4 the file was read once and never again, so
correcting a branch corrected nothing and the operator was left deleting the
project.

What the second read may change is deliberately not everything:

| Keys | On a project that already exists |
|---|---|
| `installCmd`, `buildCmd`, `outputDir`, `rootDir` | Applied. They describe how this deployment is built and served, and the new value costs nothing to honour |
| `startCmd`, `dbFile`, `migrationsDir` | Reported on the console, never applied. They decide whether there is a process at all and which database holds the data |
| `auth` | Read at creation only. An existing project's method is the Authentication tab's |

The split is where it is because a file in a branch must not turn a static site
into a process, or move a database, under an operator who is not looking. The
console names the keys that differ and says to set them on the project's
Settings tab, which is the screen where the consequence is visible.

Keys Aegis does not read are named on the deployment rather than dropped, and a
file that will not parse refuses with `bad_deploy_manifest` rather than creating
-- or deploying -- a project whose declared settings were ignored.

Nothing is guessed. A start command has no reliable convention outside
`package.json`, and guessing one wrong starts the wrong process on a server that
holds directory audit data. A repository that declares nothing is asked, exactly
as before.

**A branch may name the method, never the people.** `auth` says `none` or
`ldap`, and it is honoured at creation only, for a project that has no
authentication record yet. Who is allowed in -- the groups, the named people,
the resource grants -- stays in the Authentication tab: a repository naming the
colleagues who may read the site it produces would be a grant written by
whoever can push to it. `aegis.access.json` already draws that line, and this
follows it. A method this build does not implement refuses the file rather than
serving the site open. At creation that refusal is `bad_deploy_manifest` with
`code: "bad_auth_method"` beside it, for an unknown method and for an `auth`
that is not a string alike; the run closes on `bad_deploy_manifest` and no
project is written.

**A start command still needs the host to allow processes.** The manifest is the
tenant's half; `AEGIS_DEPLOY_RUNTIME` and a provisioned runtime account are the
host's, and a file in a repository cannot grant them. A branch asking for a
process on a host that runs none is refused with `runtime_disabled`.

## What Aegis works out on its own

Under the form and under the manifest, and read from the root of the branch. It
exists so that a repository which declares nothing still deploys without eight
fields being typed at it.

| Signal at the root | What it settles |
|---|---|
| `pnpm-lock.yaml` | `pnpm install --frozen-lockfile`, build `pnpm run build` |
| `yarn.lock` | `yarn install --frozen-lockfile`, build `yarn build` |
| `bun.lockb` | `bun install --frozen-lockfile`, build `bun run build` |
| `package-lock.json` | `npm ci`, build `npm run build` |
| `package.json` with no lockfile | `npm install`, because `npm ci` needs a lockfile |
| `requirements.txt` | `python -m pip install --no-cache-dir -r requirements.txt --target .` |

The build command appears only when `package.json` declares a `build` script,
and it is that script that is run. Nothing here is inferred from a framework: a
lockfile names its package manager and can name nothing else, and a build script
is read rather than guessed at. The deployment prints what was read and why.

**No output directory is proposed.** That is the one a wrong answer uses to
serve a site's source instead of the site, and no signal at the root of a branch
settles it. It is found after the build instead, in `build/builder.js`: the
first of `dist`, `build`, `out`, `_site`, `public` that holds an `index.html`
**written by the build that just ran**. A `public/index.html` committed beside
the source has the timestamp of the clone and is passed over, which is the case
that makes the timestamp part of the rule rather than a detail. Nothing found
serves the workspace, exactly as before this existed.

**No start command, ever.** Outside `package.json` there is no convention for
one, and starting the wrong process on a server holding directory audit data is
worse than asking. A branch that needs one declares it in `aegis.deploy.json`.

The three layers, in the order they are consulted: what the operator typed,
then `aegis.deploy.json`, then this. Each fills only what the one before it left
empty, so nothing ever overwrites a decision somebody made.

**What a process needs is asked, not filled in.** The table above reads the root
of the branch, once, at creation. A project served by a process can keep its
dependencies elsewhere (the reports app: `packaging/api/requirements.txt`, beside
`reports_api.py`), and installing packages is a decision about the site, not a
guess Deploy should make silently. So on every deployment of a project with a
start command and an empty install command, `backend/siteNeeds.js` looks for
the nearest `requirements.txt` from the start script's folder up to the root,
or the nearest `package.json` with `dependencies` and no `node_modules`. If one
declares a package that runs at run time (packaging-only ones, see
**Dependencies the build skips**, are not counted), the deployment stops before
the build with `needs_dependencies`, nothing is published, and the page asks
"<site> needs <packages> to run. Do you want to install it?" with the command it
would run. Yes saves that command as the project's install command and
redeploys; No leaves everything as it is. Any install command, typed or
declared, counts as the answer and is never second-guessed.

## Example: `example-org/internal-portal`

The root of `main` holds `frontend/`, `infra/`, `deploy/`, `docs/`, `scripts/`,
and the blueprint files. No `index.html`, and no `package.json` at the top
either, because it lives in `frontend/`.

So the branch has no finished site anywhere in it. `infra/Dockerfile` builds
`frontend/dist` and nginx serves the result, which is what makes the Coolify
Dockerfile build pack work and what `deploy/README.md` is warning about when it
tells you to avoid the Static pack. Aegis today is that Static pack. The same
warning applies, for the same reason.

Three ways to give Aegis something it can serve.

### Option A: build in GitHub Actions, publish to a branch

Recommended. GitHub already builds in a sandbox, for free, and nothing new
executes on the audit server. Aegis polls the published branch and republishes
within 20 seconds of each build.

Add `.github/workflows/aegis-static.yml`:

```yaml
name: Build static for Aegis

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: write

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
          cache-dependency-path: frontend/package-lock.json

      - run: npm ci
        working-directory: frontend

      - run: npm run build
        working-directory: frontend

      # The branch holds only the build output, so its root is the site root and
      # Aegis needs no subfolder.
      - uses: peaceiris/actions-gh-pages@v4
        with:
          github_token: ${{ secrets.GITHUB_TOKEN }}
          publish_dir: frontend/dist
          publish_branch: aegis-static
          force_orphan: true
```

Then in Aegis: repository URL `https://github.com/example-org/internal-portal`,
branch `aegis-static`, subfolder empty.

Check `frontend/vite.config.*` for a `base` other than `/` before the first
build, and check that `frontend/dist` is what the build actually writes.

### Option B: commit the build output

Build locally, commit `frontend/dist`, and set the subfolder to `frontend/dist`.
It works today with no CI. The cost is a build artifact in the history of a
source branch, and a deploy that shows whatever you last remembered to commit.

### Option C: builds on the Aegis host

WSL2 and Docker Engine on the server, builds in a container, which is the plan's
design. This is a change-management decision about a production server holding
Active Directory audit data, so it belongs in a change request rather than in a
deploy form.

## The build console

Every deployment is recorded while it runs: five stages (clone, install, build,
acceptance test, publish), the output each command printed, and a cursor the
browser polls with. While it runs the record is in memory (`backend/runs.js`),
capped at 500 lines and eight runs per project, because that is where the abort
controller behind Cancel lives.

When it ends it is written to `<tenant>/deploy/runs/<runId>.json`
(`backend/runStore.js`), sixty per tenant, oldest dropped. So a restart no
longer takes the history with it, and opening an old deployment shows the same
page a running one does. A file per run and not a SQLite table because an
extension cannot resolve `backend/node_modules`, where `sqlite3` lives -- the
same constraint that makes the site server `node:http` rather than express.

A deployment the backend process died during leaves no stored record. The
project record still says it never succeeded, which is the part that mattered.

Install and build write to two log files rather than to stdout, so
`build/builder.js` tails them while the sandbox runs. Which file exists is also
how the two stages are told apart. They live in
`deploy-build\<account>.logs\`, beside the workspace and not in it: a folder
only SYSTEM and Administrators open, so the build account cannot plant a link
there, and a site served from `.` never publishes them. Each build gets a pair
of fresh names, whatever an earlier build left there is removed first, and the
pair is removed when the build ends.

A build account gets Modify on its workspace, its profile and its package
caches (`<account>.cache`), with OWNER RIGHTS limited to Modify, and SYSTEM and Administrators full control. Nothing
else, nothing inherited. With full control the account could add an entry of
its own that the next build, maybe of another tenant, inherits. A build tool
that changes the access list of its own files fails. The account empties its
workspace and its profile itself at the start of each build, one logon for
both; the service never walks them. When the list on the caches is not that
one, the account empties them before the list is set again: the first build
after an update does this once, and its console says so.

An account listed in both `AEGIS_RUNTIME_ACCOUNTS` and `AEGIS_BUILD_ACCOUNTS`
is never lent to a build: a build empties its account's folders once no
process of that account runs, and a site is a process that does not stop. The
sandbox health shows that account as an error until the lists are disjoint.

Cancelling, and the launcher's own time bound, end the stdin of the pwsh that
runs the sandbox script; pwsh is not killed. The script ends the install or
build command's Job Object and waits until the Job holds no process before it
exits, so when the launcher settles nothing of the account is still running.
A Job that still holds a process 30 s after it was ended makes the script exit
4: the build account is taken out of service like one Windows refused to start,
and nothing it wrote is read. pwsh is killed only if it has not exited 45 s
after it was asked to stop; the Job is set to `KILL_ON_JOB_CLOSE` for that
case.

| Route | Answers |
|---|---|
A run is recorded from the first line of the create route, before the
repository URL has been parsed. It has to be: the browser mints the id, opens
the console on it and starts polling before it sends the request, so a run that
came into existence only after the installation lookup and the port allocation
left that console with nothing to show, and with nothing at all when one of
those steps refused. Every refusal is written to the run it belongs to, which is
why `bad_repo_url` reads on the console rather than only in the response.

| `GET /api/deploy/runs` | Every run this tenant has in memory, newest first. `?projectId=` narrows it |
| `GET /api/deploy/runs/:id?after=<n>` | Stages, status, and the log lines after `n`. `resync: true` means the ring dropped lines the caller never saw. For a member, `lines` is empty and every stage `detail`, `branch` and `needs` are `null` |
| `POST /api/deploy/runs/:id/cancel` | Aborts a running deployment. Admin only |

`POST /api/deploy/projects` and `.../redeploy` accept a `runId` in the body. The
browser mints it before it sends the request, because those routes answer only
when the deployment is over and the console has to open before that.

The create answer and the `POST .../branch` answer carry the project as
`GET /api/deploy/projects` shows it, never the stored record: no environment
values, no GitHub user or installation, no authentication record.

## Dependencies the build skips

A Python project that ships as an executable keeps its packaging tool in the
same requirements file as everything else. Deploy serves that project as a
process instead, so it never runs the packaging step, and installing the tool
downloads tens of megabytes on every deployment for nothing.

Before install starts, `build/autofix.js` reads the requirements file your
install command names, and comments out the lines that name a tool whose only
job is to produce an executable: `pyinstaller`, `cx-freeze`, `py2exe`,
`py2app`, `nuitka`, `auto-py-to-exe`, `pyoxidizer`. The build console says which
lines it skipped and why, before the install output that no longer mentions
them.

Two rules keep this from breaking a project that means it:

- A dependency stays if your build command invokes it. `buildCmd` of
  `pyinstaller --onefile app.py` needs PyInstaller installed, so the line is
  left alone. Both the distribution name and the command it installs are
  checked, since the two often differ.
- Only the file your install command reads with `-r` or `--requirement` is
  touched. A repository may carry several requirements files, and one nobody
  installs is left as it is. A path that points outside the workspace is
  ignored rather than followed.

The rewrite happens in the throwaway copy the sandbox builds from, never in
your repository, never in the staging clone, and never in the directory being
served. That copy is wiped before the next build of any project, so the
decision is recomputed from your real files every time. Add the tool to your
build command and the next deployment installs it again, with nothing to undo.

The list holds packaging tools only. Test runners, linters and type checkers
stay installed: a project is allowed to run its own tests as its build step,
and guessing wrong there breaks the build instead of saving a download.

## Removing a project

The bin on a project's card, and the Remove button on its page, both run the
same deletion. It asks first, and the question names what goes, because Remove
on its own does not say it: the files on this server, the port, and every
session open on the site.

`DELETE /api/deploy/projects/:id` stops the listener, moves the whole project
folder aside in one rename, as `sites\.deleted-<hex>`, then deletes the
record. The answer does not wait for the files: they are removed in the
background once the project's processes have exited. `data/` and each
`run-home\<port>\` are removed as the site account that wrote them, never
walked by the service, since another project may run as that account by now.
The rest only the service wrote, and it goes as SYSTEM. A removal the service
did not finish, a restart in the middle say, is taken up by the next sweep.
It also
drops the tenant's cached auth rule for the site, its cached serving config and
fallback switch, every session anyone holds on it, its build consoles, and the
per-address login lockouts recorded against its tenant and id. That
last one matters because `idFor` hands a freed id straight to the next project
of the same name, and an inherited lockout would refuse a visitor who never
typed a password there. The per-account counts stay: they are kept per tenant,
and AD keeps counting those bad passwords whatever happens to the site.

Nothing is kept for a restore. A residue, below, waits for an administrator
and is never served again. There is no bin to restore from, and no soft delete: the
project is a clone of a repository that still exists on GitHub plus a port
number, so recreating one is a click. The repository is never touched.

A project with a deployment in flight refuses with `busy` rather than being
deleted underneath it, because a deployment ends by renaming folders onto
`current/` and deleting them mid-rename is how a site ends up half published.
Stop the deployment from its console first.

A project with a file still in use, a request being served or a process not
gone yet, cannot be moved aside. The route answers `409 project_busy` and keeps
the project whole and listed; the service log names the file error. Its
listener opens again at once, and a process it had is started again by the
keep-running pass described under "When the process stops later". The page
says a file of that project is in use: try again in a moment. A site whose
process is still stopping often gives this once, and the second try goes
through.

A folder granted to an account Deploy does not know cannot be removed as that
account, and the service will not walk it. The whole parked folder is renamed
`sites\.residue-<hex>`, and a line of the service log names it and why. It
stays until an administrator removes it by hand, with the Aegis service
stopped. Deploy never reads a `.deleted-*` or `.residue-*` folder as a
project.

## Releases and rollback

A project keeps the five versions it published before the one on the port, a
folder per commit under `releases/`. `current/` is the site; a release is a
version waiting to be put back.

### Two versions side by side

A push does not cut the people using a site served by a process. The version
that was serving keeps the visitors already on it, and the new one gets everyone
who arrives:

- the proxy sets `aegis_release=<sha>` (`HttpOnly; SameSite=Lax`, session) on
  each visitor, naming the commit that served them, and routes them back to it
  while it runs;
- the outgoing version stops after `AEGIS_DRAIN_IDLE_MS` (30 minutes) without a
  request from its visitors, or `AEGIS_DRAIN_MAX_MS` (8 hours) after the push.
  A request with `X-Aegis-Background: 1` does not count as activity;
- every proxied response carries `X-Aegis-Release: <sha>`, set by the proxy and
  never by the application;
- `GET /__aegis/release` answers `{ "served": "<sha>", "latest": "<sha>" }`, and
  `GET /__aegis/release/switch?next=/path` moves the visitor to the newest
  version and redirects to `next` on the same site. Both require a signed-in
  visitor on a protected site, and answer 404 for a static one;
- two versions at most. A commit pushed while one drains waits (`pendingSha`
  on the project, shown on the card), a newer one replaces it, and the head of
  the branch deploys once the old version stops. `POST
  /api/deploy/projects/:id/redeploy` with `{ "force": true }` stops the draining
  version and deploys now; without it, it answers 409 `queued`. A rollback or a
  promote never waits.

Both versions read the same `AEGIS_DATA_DIR` for up to the idle and hard limits
above, so an application that changes its schema must keep it readable by the
version before: add tables and columns, never drop or rename one in the same
release. And anything it runs on a timer runs in both, unless it elects one.

### Notices to visitors

A site tells its visitors about a new version without any code of its own. The
proxy adds one tag to every HTML page a browser navigates to, static or served
by a process:

```html
<script src="/__aegis/notices.js" data-release="<sha>" defer></script>
```

before `</head>` (else before `</body>`, else at the end). Only a `GET` with
`Sec-Fetch-Dest: document` or `iframe`, or an `Accept` naming `text/html`, and
only a `200` whose `Content-Type` is HTML and which is not an attachment. To
read the page, the proxy asks the application for it uncompressed and without
`If-None-Match` / `If-Modified-Since`, decodes `gzip`, `deflate` or `br` when
the application compresses anyway, and drops `ETag` and `Last-Modified` from the
answer. A page over 4 MB, or in another encoding, is passed on as it is. A page
that already references `/__aegis/notices.js` is left alone, so a site may load
the script itself and untick the injection.

The script asks `GET /__aegis/notices` every two minutes while the tab is
visible, with `X-Aegis-Background: 1`. The answer is never the application's
and never counts as activity:

```json
{ "served": "<sha>", "latest": "<sha>",
  "notices": [{ "id": "older-version", "trigger": "older-version", "tone": "warning",
                "title": "...", "body": "...", "action": "..." }] }
```

`served` is the version this visitor reaches and `latest` the one new visitors
get; a static site answers its last published commit for both. The script then
shows, in a shadow root and with `textContent` only:

| Trigger | When | Button |
|---|---|---|
| `older-version` | `served` differs from `latest`: the visitor is on an outgoing version | moves to `/__aegis/release/switch` |
| `page-outdated` | the page's `data-release` differs from `served`: its version no longer answers | reloads |
| `always` | always, until the visitor closes it | none |

The list is the project's (`notices` on the record, Settings tab, `POST
/api/deploy/projects/:id/settings` with `{ "notices": { "inject": true,
"items": [...] } }`). The two built-in notices are always in it, on by default,
and can be switched off or reworded, never removed. An empty title, text or
button uses the built-in sentence in the visitor's `Accept-Language` (English
or French). In a text, `{idle}` is `AEGIS_DRAIN_IDLE_MS` in minutes and
`{remaining}` the minutes before the outgoing version stops if nobody uses it.
At most 12 notices; 120 characters for a title, 600 for a text, 40 for a
button. On a protected site `/__aegis/notices` needs a signed-in visitor; the
script itself is public, it holds no text.

A site whose `Content-Security-Policy` does not allow `script-src 'self'` will
block the script, and its visitors see no notice.

A project served by a process keeps every version under `releases/`, the one on
the port included, and `current/` is a junction onto that one. Windows refuses
to rename a folder a running process works in (`EBUSY`), and the old process is
still serving while the new one boots, so these folders never move: a new
version, a promote and a rollback each start a process in its own folder and
then repoint the junction, which does not touch the folder behind it. Pruning
never deletes a version a process may still run from. A project deployed by
Deploy 0.2.8 or older still has a real `current/` folder; the first deployment
after the upgrade files it under its commit as soon as its process has stopped.

`POST /api/deploy/projects/:id/promote` with `{ "sha": "..." }` renames one of
them onto the port. `POST /api/deploy/projects/:id/rollback` does the same to
the most recent one, which is the one-click version of the same action. No
clone, no build, no acceptance test: the content being restored already passed
all three when it was published, and the site keeps its port and its listener.

It is a swap rather than a restore. The version coming off the port becomes a
release, so running it twice returns the project to where it started, and the
disk holds the same set either way.

The branch is left alone. `lastSha` follows the port and `lastSeenSha` records
where the branch was last seen, and the poller compares against the second one:
promoting an older version is not read as a new commit on the next tick, and the
next real push still deploys forward. Before that split, a rollback survived
only because GitHub was answering 304.

Refusals: `bad_release` for a name that is not a commit, `unknown_release` for a
version no longer on disk, `no_previous` for a project that has published one
version at most, `busy` while a deployment of that project is running.

Five and not fifty, because each one is a full copy of a built site on the audit
server's disk. A version nobody promoted in five deployments is one they will
reach for through GitHub instead.

An install upgrading from before this existed keeps its rollback: the `previous/`
folder is filed as a release the first time the project publishes or promotes.

## Environment variables

A project holds up to 50 variables, each value up to 4096 characters. They are
read by the install and build commands and by nothing else, because nothing else
runs: a served site is files on disk, so a variable cannot reach a visitor's
page unless the build baked it in.

Values are write-only. Each one is encrypted with the machine key that already
protects the GitHub App private key, and no route decrypts one back to a
browser. The page shows the name, where it applies and when it changed. A value
nobody remembers gets replaced, not revealed.

A name takes letters, digits and underscore and does not start with a digit.
Four groups of names are refused. `PATH`, `ComSpec`, `SystemRoot`, `windir`,
`TEMP`, `TMP`, `PSModulePath`, `ProgramData` and the user-profile variables,
because a project that sets those chooses which binary its build command
actually runs, which is the restriction the sandbox exists to impose. And
anything starting with `AEGIS_`, which is Aegis's own prefix.

Five are set for every build, and a project can override the first one:

| Name | Value |
|---|---|
| `CI` | `1`. Create React App turns warnings into errors when it is set, and `CI=false` is the documented way out |
| `AEGIS_DEPLOY` | `1` |
| `AEGIS_ENV` | `production` |
| `AEGIS_GIT_COMMIT_SHA` | The commit being built |
| `AEGIS_GIT_BRANCH` | The tracked branch |

`target` is `all`, `production`, `preview` or `runtime`.

| Target | Install and build | Live site's process | Preview's process |
|---|---|---|---|
| `all` | yes | yes | yes |
| `production` | live site's build | yes | no |
| `preview` | preview's build | no | yes |
| `runtime` | **never** | yes | no |

`runtime` is for a credential to a server outside the sandbox: a business
database, an API key. The install and the build run code the branch chose,
`pip install` and `npm install` included, so a package compromised upstream
reads every variable they are handed. A `runtime` value is handed to the live
site's process only. The page calls it "Live site only, never the build".

They reach the build the way the sandbox account password does: one JSON blob in
the launcher's own environment, read by `run-sandboxed-build.ps1`, put on the
child's environment block, and removed from the launcher's before any child
starts. Never a command-line argument, which would show in a process listing,
and never a file in the workspace, which would outlive the build.

A saved variable changes nothing until the next build reads it. Redeploy to
apply one now.

| Route | Answers |
|---|---|
| `GET /api/deploy/projects/:id/env` | Names, targets and timestamps. No values, ever. Admin only |
| `PUT /api/deploy/projects/:id/env` | Upserts a batch of `{ key, value, target }`. Admin only |
| `DELETE /api/deploy/projects/:id/env/:key` | Forgets one. Admin only |

Refusals: `bad_env_key`, `reserved_env_key`, `bad_env_target`,
`env_value_too_long`, `env_too_many`, `unknown_env_key`.

One thing to know before putting a real secret in: a build script that prints
its environment prints it into the build console, and the console is on the
dashboard for anyone with tenant access. That is true of every build system and
it is worth saying once.

## How a site asks who is knocking

Each site in the Authentication pane picks one method. The choice is the site's
own: two sites cloned from the same account can differ, and one of them being
open says nothing about the other.

| Method | What the visitor gets |
|---|---|
| `none` | The files. No gate, which is what a deployed site does by default |
| `ldap` | The login form at `/__aegis/login`, checked against the tenant's directory |

The value is stored on the project record as `auth.method`. `auth.enabled` is
still written next to it, as a mirror of the method rather than as a second
opinion: the project cards, the poller and the preview branches all ask that
field whether a site shows a lock, and a mirror keeps them right without a sweep
through code that has nothing to do with authentication. Nothing reads
`enabled` to decide whether to serve.

Three rules the guard holds, and the reason for each.

**A record with no `method` is read by its boolean.** Every site protected
before the selector existed carries `{ enabled: true }` and no method, and it
reads as `ldap`, because that is what `true` meant. Nothing migrates
`projects.json`; the first save through the pane rewrites it in the new shape
and until then it is read in the old one.

**A method this build cannot serve is refused, never served.** A record naming
something a newer Aegis wrote, or a word typed into `projects.json` by hand,
answers 503 on every path. The tempting reading, "a method I do not recognise
is no method", would publish the very site somebody asked to protect. The
backend log names the value it could not run; the visitor is told only that
sign-in is unavailable.

**An empty method is `none`.** That is what a record carries when it has never
been protected, and reading it as a gate would take down a site that was
working.

`POST /api/deploy/projects/:id/auth` takes `{ method, allowedGroups }` and
whitelists the method against the vocabulary, refusing anything else with
`bad_auth_method`. The pre-selector body, `{ enabled: <boolean> }`, still works
and means what it always did, so a script written against it survives the
upgrade. The page sends **both**, and for the same reason in the other
direction: dashboard assets are files on disk and are new the moment they are
copied, while the backend only picks up a new `routes.js` when its process
restarts. A page ahead of its backend sending `method` alone got
`bad_enabled` on every save; sending the mirror too means the worst case is an
older backend reading a method it does not know as the directory, which asks
for a login rather than publishing the site. `GET /api/deploy/auth`, admin only, returns the vocabulary in `methods`, which is
what the page builds its selector from rather than a list hardcoded in the
frontend.

Allowed groups belong to the directory. They are stored only under `ldap`, and
the pane hides the field under any other method rather than collecting a list
that nothing would read.

## What a refused sign-in says

A login that fails gets one of three answers, and the status code says which.

| Answer | Status | When |
|---|---|---|
| Incorrect username or password | 401 | The password is wrong, or there is no such account. The same sentence for both |
| The account's own state, named | 401 | The directory refused this account and said why: password expired, must be changed, account disabled, locked out, expired, or not allowed to sign in at this hour or from this machine |
| The directory could not be reached | 502 | Anything else: unreachable, refused the service account, a certificate this server does not trust, a configuration that cannot be run |

The middle row is the one worth explaining. Active Directory answers ten
different situations with the same result code, `invalidCredentials`, and tells
them apart only inside its diagnostic message, as `data <hex>`. Reading all of
them as "wrong password" sent a user whose password had expired to type the same
password again, and their administrator to look for a fault in Aegis. The
directory had answered precisely and immediately; the form threw the answer
away.

Two of those sub-codes stay behind the credentials sentence on purpose. A wrong
password is what that sentence already says. And "there is no such account" is
never passed on: a form that answers differently to a name that exists is an
account enumerator, which is the one sub-code worth losing.

Everything still named confirms the account exists, and that disclosure is made
deliberately. This gate stands in front of a site deployed for the people of one
directory, and telling them their password expired is the reason they came to
the form.

A refusal this build does not recognise falls to the 502, not to the 401. An
unknown code is a fault on Aegis's side of the form, and answering it with
"incorrect username or password" would blame the visitor for it.

The backend log keeps the directory's own sentence whatever it says, so a
sub-code Microsoft adds later is readable there before it is readable here.

### Too many attempts

Two counters stand in front of the directory, and the longer wait of the two
wins. While either holds, the form answers 429 with `Retry-After` and "Too many
attempts. Try again in N seconds.", and no bind is sent.

| Counter | Key | Rule |
|---|---|---|
| Per address | tenant, project, client address | 5 failures, then 60 seconds; the count starts over |
| Per account | tenant, account name | at most `cap` refused binds per observation window (below) |

Both are keyed on the tenant: two tenants with a project or a user of the same
name never lock or clear each other. The account counter is not per project,
because AD counts bad passwords per account whichever site sent them: every
protected project of a tenant, and every preview, draws on one count, so
together they never send more binds than one site would. A successful sign-in
on any of them clears it. Two tenants pointed at the same directory still keep
two counts, and together can send it twice the cap: that remains a limit.

The account name is compared the way the allow list compares it: lower case,
without a `DOMAIN\` prefix or an `@suffix`, so `CORP\Alice`, `alice@corp.local`
and `ALICE` are one counter. A name that is empty once normalised is refused as
an empty form and counts nowhere.

#### The guarantee, and where it stops

Active Directory counts bad passwords per account in `badPwdCount`, locks the
account at `lockoutThreshold`, and starts the count over once
`lockOutObservationWindow` has passed since the previous bad password. Deploy
reads both attributes from the domain object (the rootDSE's
`defaultNamingContext`, base scope, as the service account) and keeps the same
books per account:

| Domain policy | Cap per window | Window |
|---|---|---|
| `lockoutThreshold` > 0 | threshold minus 2, at least 1 | `lockOutObservationWindow` |
| `lockoutThreshold` = 0 (AD never locks) | 5 | 15 minutes |
| unreadable (anonymous bind, refusal, error, a window over 99,999 minutes or AD's "never") | 2 | 30 minutes |

The first refused bind is free. Each further one under the cap waits 60
seconds, doubled per failure, at most 30 minutes. Once the cap is reached, no
bind is sent for that account until a whole window (plus 5 seconds) has passed
since the last counted failure, and only then does the count start over. So
within any observation window this site never sends AD as many bad passwords as
its threshold, and no attacker, from any number of addresses, can lock an
account out through this form alone. After the window the right password opens
the site again.

The guarantee is about the binds Deploy sends, and it has limits:

- AD counts every bad password, not only these. Windows logons, other
  applications, a phone with an old password: each raises `badPwdCount` too,
  and together with this site's binds they can still reach the threshold.
- Fine-grained password policies are not read. An account under a
  `msDS-ResultantPSO` with a stricter threshold or a longer window than the
  domain default may still be locked by AD.
- With a threshold of 1 or 2 the cap is 1, and a threshold of 1 cannot be
  protected at all: the first bad password locks the account.
- When the policy is unreadable, the guarantee holds only if the real threshold
  is 3 or more and the real window is 30 minutes or less.
- The counters live in memory, per backend process. A restart forgets them.

Only a refusal that is a bad password on the DC counts against the account: a
wrong password, an unknown name, an account that is disabled, expired, locked
or not allowed to sign in now. An expired password or one that must be changed
was the right password and does not count. An unknown name counts exactly like
a real one, so the lock reveals nothing about which accounts exist. A directory
that cannot be reached counts against the address only. A request refused
because the account is locked changes no counter, so hammering a locked account
does not lengthen its lock. A successful sign-in clears the address counter on
that project and the account counter of the tenant.

One bind per account is in flight at a time. A second post for the same account
while the first is with the directory gets the 429 with a one-second wait, so a
burst of parallel posts cannot all pass the check before the first failure is
counted.

The policy is cached for 24 hours, an unreadable answer for 10 minutes, and a
save of the directory settings reads it again. Concurrent first failures share
one read.

The counters hold at most 10,000 records. When full, records nothing depends on
go first, then address records. An account record still inside its window is
never evicted, because dropping it would hand an attacker a fresh count on an
account AD is still counting. If the map is full of such records, a sign-in for
an account not yet tracked is refused with the 429 and no bind: the guard fails
closed rather than send a bind it cannot count.

## What Deploy journals

A protected site's sign-in activity is written to the tenant's journal and to
the Windows Application log through the host's `recordSiteEvent` (on a host
that lacks it, only the console lines remain). One event per occurrence, never
a password, a token or a directory message:

| Event type | When | `reason` |
|---|---|---|
| `login` | A visitor signed in | none |
| `login_refused` | A sign-in was refused | `bad_credentials`, `account_locked`, `account_disabled`, `account_expired`, `password_expired`, `logon_denied`, `directory_unreachable`, `not_in_group`, `directory_config` (TLS or configuration fault on the directory), `identity_unreadable`, `locked`, `bad_session` |
| `logout` | A visitor ended their own session (`POST /__aegis/logout` with the form's CSRF token) | none |
| `session_closed` | A session ended without a logout, one event per session: closed by an administrator from the dashboard, after 30 minutes without a request, or at the eight hour cap | `admin`, `idle`, `expired` |
| `revalidation_refused` | The directory said the signed-in person is no longer entitled or no longer exists, on the periodic check or before a write | `not_in_group`, `account_not_found` |

A plain-HTTP request to a protected site is a configuration fault and is not
journalled: it fires on every request, assets included, before any credential.
It leaves one console line per site per hour.

Every event carries the project id, the account and the client address: no port, an IPv4-mapped IPv6 address reduced to IPv4,
`unknown` when the socket gave none. The tenant is the one that owns the served
project, taken from Deploy's own record of it and never from the Host header,
the URL, a form or a cookie. Sessions past their idle timeout or their cap are
swept once a minute, so an `idle` or `expired` event lands up to a minute after
the session ended, with or without a request. A sign-out takes the same double
submit as the sign-in: `GET /__aegis/logout`, from a link in the application or
from another site, only shows a confirmation whose button posts the token. The
console lines keep their text and carry the client
address; any visitor-supplied value in them has control characters replaced by
a space and is cut at 256 characters.

Core keeps these journal rows 365 days, then purges them; the other journal
rows are not touched. In the Windows Application log (source `Aegis`) they are
event IDs 201 to 205 in the order of the table above, and the username is
there too, cut at 64 characters. Repeated `login_refused` from one address on
one project within 60 seconds collapse into one row with a count, naming up to
5 of the accounts tried. Session closes by an administrator name the acting
administrator in the console line only: the journal event carries no field for
it.

## Filling the directory form

The Authentication page protects a deployed site with the same Active Directory
this product audits, which means the domain name has already been typed once,
into the audit. Typing it again is where the typo comes from, and a typo in the
search base is a refusal with no visible cause.

So the page asks first. `GET /api/deploy/auth/suggest`, admin only, answers with
the domain named by the newest readable audit of this tenant, or failing that
the domain this server is joined to (`USERDNSDOMAIN`), or `null` when it knows
neither. From that one name follow four fields: `ldaps://<host>:636`, the
search base as `DC=`-separated labels, `{username}@<domain>` as the direct bind
template, and the Active Directory user filter and group attribute.

`<host>` is a domain controller, not the domain. The route asks DNS for
`_ldap._tcp.dc._msdcs.<domain>` and takes the record the domain says to prefer,
because the certificate that controller presents names the host and not the
domain: suggesting `ldaps://corp.local:636` produced a valid chain rejected on
the name, which is a TLS failure with no useful reading. Port 636 whatever the
record says, since the SRV record advertises plain LDAP on 389 and LDAPS has no
record of its own. A resolver that is slow or silent costs the query and
nothing else; the domain name stands.

The button fills the fields left **empty** and nothing else, so a value you
typed survives it. A first visit to an unconfigured page runs the same thing on
load, which is why the form opens with a proposal rather than blank. Nothing is
saved until you save.

Three things it never guesses: the service account, its password, and the
checkboxes. `ldaps://` is the suggestion rather than `ldap://` because a bind
password crosses that connection. And nested group resolution decides who gets
in, so a scan that quietly widened an access rule would be the wrong kind of
helpful.

The connection is always encrypted and its certificate is always validated.
Saving refuses an `ldap://` address without StartTLS (`ldap_requires_tls`) and
a body that sets `rejectUnauthorized` to false (`ldap_requires_validation`),
both with a 400. The same two codes come back at use, from the LDAP client
itself, so a configuration stored by an earlier release fails closed: no
connection is opened and no bind is sent. A controller with a self-signed
certificate is reached by trusting that certificate (see below), never by
turning the check off.

Only three fields stay on screen: the address, the service account and its
password. The other five sit under Advanced, folded. They follow from the domain name and the scan fills them, so
showing eight fields at once asked an operator to audit a form instead of
reading three answers. The page unfolds the block by itself when the search
base is empty, and when a refusal names a field inside it, because a refusal
that points at something invisible is worse than no refusal.

The service account field takes `CORP\svc-aegis`, `svc-aegis@corp.local` or a
full distinguished name. Active Directory accepts all three in a simple bind,
and requiring the DN made the one field nobody remembers the syntax of into the
first one they had to get right.

Saving runs the check. It used to end on "Directory settings saved", which says
nothing about whether the directory answers, and the operator found out at the
next login on a deployed site.

## When the certificate is refused

Aegis validates the controller against this server's own Windows certificate
store, not just the public web's roots: a domain controller presents a
certificate from the organisation's CA, which every domain member already
trusts and which Node consults in no default list.

When that is not enough, the page does not hand out instructions. Three
distinct refusals replace the single `ldap_tls_failed` that used to carry all
of them, because the same advice was right for one and useless for the other
two.

| Code | What happened | What the page offers |
|---|---|---|
| `ldap_tls_untrusted` | The chain reaches no authority this server holds | The certificate, its issuer and its SHA-256 fingerprint, and a button that trusts that authority |
| `ldap_tls_name_mismatch` | The chain is good, the certificate names another host | The name it carries, and a button that corrects the address to it |
| `ldap_tls_expired` | Expired, or not valid yet | The dates. Nothing on this page renews a certificate |
| `ldap_tls_failed` | Anything else | The address and the port, to check by hand |
| `ldap_requires_tls` | `ldap://` without StartTLS, at save or at use | Use `ldaps://`, or keep `ldap://` and tick StartTLS |
| `ldap_requires_validation` | `rejectUnauthorized` false, at save or at use | Trust the certificate shown after the test, then save again |

Two mechanisms sit behind the first row. The trust store is re-read on an
untrusted handshake and the connection retried once, rate-limited to one read
every 30 seconds, which deletes the old instruction to restart Aegis after
installing a CA. And `POST /api/deploy/auth/certificate` connects with
validation off, reads the chain, and closes: it sends no BindRequest, so
looking at a certificate never spends the service account password on the host
presenting it. The anchor's PEM stays on the server.

`POST /api/deploy/auth/trust` takes a fingerprint, never a certificate. It
re-opens the connection, reads the chain again, and pins only if the anchor
still carries the fingerprint that was confirmed; a controller swapped in
between looking and deciding answers `certificate_changed`. Pinned authorities
are stored per tenant next to the directory, capped at 8, and every field shown
about one is derived from its bytes on each read rather than stored beside it.

This is a narrowing, not a widening: `rejectUnauthorized` stays true and one
named authority is added for one tenant's one directory. There is no switch to
turn validation off: the old last resort is gone from the form and refused by
the route and the client. The certificate probe is the one exception, and only
on its own socket: it never binds. `DELETE /api/deploy/auth/trust` removes the pins without touching the address,
the base DN or the service account.

## Host names

A project can declare one, and it is an addition to its port rather than a
replacement. The port is bound on this machine so it always works; a name only
works once somebody adds a DNS record or a hosts entry, and Aegis cannot know
whether they have. The project page shows both addresses for that reason.

One shared listener answers by `Host` header, and it is off unless
`AEGIS_SITES_ROUTER_PORT` names a port. A listener nobody asked for is a
listener on an audit server. `AEGIS_SITES_ROUTER_CERT` and
`AEGIS_SITES_ROUTER_KEY` put it on HTTPS with one certificate, which is what a
wildcard certificate for an internal domain is for; a certificate per name
through SNI is the answer the day one host needs its own.

| Requirement | Why |
|---|---|
| Letters, digits, hyphens and dots | The value is compared against a header a client controls |
| No scheme, no port, no path | `https://site.local:3080/x` is a URL, not a host name |
| Free across every tenant on the install | The router holds one map of names for the whole machine, so two tenants declaring the same name would mean one answering under the other's. Refused with `hostname_taken` |

A request whose `Host` nobody claimed gets 404 from the router and never the
first site in the list. A project with no port is not routed either: it has
nothing published, and a 404 from the site reads as a deployment problem rather
than a configuration one.

`Strict-Transport-Security: max-age=31536000` is sent only on a secure request
that reached the site through this listener under the project's host name, never
on `host:port`: the header is scoped to a host name and ignores the port, so on
the shared machine name it would force HTTPS onto every plain HTTP site too.

**A protected site is served over TLS only.** `POST /api/deploy/projects/:id/auth`
refuses any method but `none` with `400 auth_requires_tls` unless the project has
`tls.enabled`, or has a host name while this listener serves TLS. `POST .../tls` with
`enabled: false`, and `POST .../settings` clearing the host name that carries the
TLS, answer `409 tls_required_by_auth` while the site is protected. On every
request, `siteAuth.gate` answers `503 site_not_tls` on a clear socket for a
protected site, before any form, cookie or directory lookup, so a project
protected before this rule fails closed until TLS is turned on. Only a
plain-HTTP router (the host-name router when it listens in clear, in front of a
site served over TLS on its own port) redirects: asked for a protected site that has its own HTTPS port, it
answers `308` to `https://<host>:<port><url>`. A visitor who types `http://`
on the port of a site that serves TLS gets no redirect and no page: that port
speaks TLS only, so the browser reports a failed handshake (on some browsers,
an empty or reset response).

Cookie names are per project: `aegis_site_<slug>_<projectId>` (session) and
`aegis_csrf_<slug>_<projectId>` (login form), from `siteAuth.cookieNames`.
A value outside `[A-Za-z0-9_-]` is replaced by the first 16 hex characters of
its SHA-256. Every site on a machine shares one host name and cookies ignore
the port, so a shared name let one login replace another's session. The
earlier shared names `aegis_site` and `aegis_site_csrf` are never read for
authentication and are cleared (`Max-Age=0`, `Path=/`, `Secure`) on the first
response a protected site gives to a browser that still sends them.

Because the host is shared, the browser sends every one of those cookies, and
the dashboard's `aegis.sid`, to every site on it. `proxyTo` therefore removes
from the forwarded `Cookie` header every name `siteServer.isAegisCookie`
matches (`aegis_*`, `aegis.*`, with or without `__Host-`/`__Secure-`), and
drops every application `Set-Cookie` under such a name before adding its own
`aegis_release`. Sign-in and sign-out are accepted only from the site's own
origin (`siteAuth.fromOwnOrigin`): `Origin` must equal the scheme, host and
port of the request; without it, `Sec-Fetch-Site` must be `same-origin` or
`none`; with neither, the client is not a browser and passes. A sign-in
refused there is journalled `login_refused` with reason `cross_origin`.

A project created with an `auth` method, for instance from the repository's
manifest, is stored as sent and stays closed (`503 site_not_tls`) until TLS is on.
A preview of a parent that is protected only through the router host name has no
host name of its own (previews cannot hold one) and no certificate of its own, so
it stays `503` until the operator turns TLS on for it.

`POST /api/deploy/projects/:id/settings` takes `hostname` and `spaFallback`,
either or both. An empty `hostname` clears it, which frees the name.

`PATCH` on the same path carries the other half, the build: `rootDir`,
`installCmd`, `buildCmd`, `outputDir`, `startCmd`, `dbFile`, `migrationsDir`. A
key absent from the body is left alone, an empty one is cleared, and nothing is
restarted -- the next deployment reads the record, which keeps one path into the
runtime instead of two. Setting a start command on a host that runs no process
is `runtime_disabled`; clearing one is always allowed and turns the project back
into a static site.

## Certificates, and what expires when

A site served over TLS uses either a certificate the operator named or one Aegis
generated. Only the generated ones are maintained.

| What | Valid for | Renewed |
|---|---|---|
| Site certificate Aegis generated | 825 days (`VALID_DAYS`, the longest Apple platforms accept) | 30 days before the end, or as soon as its signer is replaced |
| Tenant authority Aegis generated | 3650 days (`CA_DAYS`) | Successor made 2 years before the end, promoted 1 year before |
| Certificate the operator named | Whatever it says | Never |

**A certificate the operator named is never touched.** `ensureFor` returns on
`named && t.generated !== true`, and `certMaintenance.usesGenerated` requires
`generated === true`, so the sweep skips the project entirely. When such a
certificate expires the site keeps serving it, the browser refuses the page, and
nothing in Aegis reports it. Renewing it is the operator's job, on whatever
schedule the issuer set.

### Where a certificate and a key may live

A certificate or key path named on `POST /api/deploy/projects/:id/tls` must lie
inside the tenant's folder, and never under `deploy\sites\`, the folders a site
writes to. The path is checked when it is saved and again every time the service
starts the site. The service reads each file once, through the handle it checked,
and nothing else opens that path afterwards. A file of more than 1 MiB is not
read.

Refused, whether or not the file exists: a relative path, a drive-relative path
(`C:x.pem`), a `\\?\` or `\\.\` path, an alternate data stream, a device name,
a folder or file name that ends with a dot or a space (Windows drops them in
one form of a path and keeps them in the other), a path that reaches another
tenant or the sites folders through a junction or a symbolic link, a path that
is itself a link leading nowhere, and a file with more than one hard link. Copy
a file that has several names. A second name for a file of the same tenant is
refused as well.

Once the key named has passed every check, its size included, and its bytes
read as a PEM private key, the service restricts it as it restricts a key it
generates: inheritance cut, only SYSTEM and the service account left. That
happens on `POST .../tls` with `enabled: true`, on `enabled: false` when the
key file is there (the one sent, or else the one already stored), and when the
protection route switches a stored pair of the operator's on. A file refused
for its place, or that is not a private key, is never touched. After this an administrator
who is not the file's owner has to grant themselves access again, or take
ownership, to read or rewrite it. The key of the operator's is restricted
again every time its site starts, so a renewal that writes a new file, or a
pair saved before keys were restricted, is restricted at the next start. A site
whose key of the operator's cannot be restricted at start stays stopped, in
clear as in TLS, whether it is protected or not.

A key Aegis generates, the authority's included, is never created where it
ends up. It is written in a work folder beside it, made for that one write and
restricted to SYSTEM and the service account before anything is created in it,
then renamed into place, which keeps that restriction. The work folder is
removed afterwards. A pair Aegis generates is written under fresh names and put in place
certificate first, each old file moved aside before the new one takes its
name; when any step fails the old pair is put back, so the files on disk always
match. A hard link someone made to the old files keeps the old files only. A
protected site whose certificate cannot be made stays stopped, in clear as in
TLS.
A generated pair that has gained a second name is made again, under the same
names, when its site starts and when HTTPS is saved with both fields empty.
That holds only while the record names the place Aegis writes the pair
(`deploy\certs\<id>.crt` and `.key`), inside the tenant folder; anywhere
else the pair is refused and the site stays stopped.

| Code | Status | Meaning | What the administrator does |
|---|---|---|---|
| `bad_cert_path`, `bad_key_path` | 400 | The path is empty, relative, or not an acceptable path | Give an absolute path to a `.pem` file |
| `cert_path_outside_tenant`, `key_path_outside_tenant` | 400 | The file is outside the tenant folder, under `deploy\sites\`, or has several hard links | Copy the file into the tenant folder, outside `deploy\sites\`, and name the copy |
| `tls_cert_unreadable` | 400 | The file is missing, is not a file, is too large, or the key is not a PEM private key | Check that both files exist at the paths given, then save again. When the site was running, it is stopped until a readable pair is named |
| `tls_path_outside_tenant` | 400 | The pair Aegis generated for the site is no longer inside the tenant folder, or has several hard links | Save HTTPS again with both fields empty to have a new pair made, or name a pair that is inside the folder |
| `tls_key_protect_failed` | 400 | The key named could not be restricted to the service. Nothing is saved. Also answered by `POST .../auth` when it switches a stored pair on | Check that the service account can change the permissions of the key file (owner, or an ACL that lets it), then save again |

With `enabled: false`, a path that is refused for its place is refused the same
way, and a file that is only missing is accepted: no site uses it while TLS is
off, and turning TLS on checks it again. A key that is there is opened, checked
and restricted as with `enabled: true`, so a key with several hard links is
refused here too.

A site whose recorded pair is outside the tenant folder does not start. The
other sites of the tenant start as usual, and the log carries one line with the
project and no path. A generated pair found outside the folder is not
regenerated at start: the site stays stopped until the administrator saves HTTPS
again.

Check: save the pair, read the response (`success: true`, the paths in `tls`),
and open the site over HTTPS. Back out: save HTTPS again with the previous paths,
or with both fields empty for a generated pair.

### The sweep

`certMaintenance.startCertMaintenance` runs one pass 60 seconds after boot and
every 12 hours after that. For each tenant that has a generated certificate, or
has distribution on, it:

1. lets the authority rotate (`selfSignedCert.maintainCa`);
2. restarts every site whose certificate `needsRenewal` rejects, which makes a
   new one on the way up;
3. publishes the trust bundle, when distribution is on.

A second timer every 5 minutes (`checkPending`) records the outcome of a group
policy task still queued. Both timers are `unref`ed, so neither holds the
process open.

`needsRenewal` answers yes on four counts: the file is missing, it is
unreadable, it has under 30 days left (`RENEW_BEFORE_MS`), or it was not signed
by the current authority. The last one is what carries a rotation down to the
sites: the leaf is still valid by date and is still made again.

Two things defeat this. A backend stopped for more than 30 days before an expiry
date lets the certificate lapse, and the first sweep after the next boot repairs
it 60 seconds in. A wrong clock on the host moves every comparison above, in
either direction.

### Rotating the authority

Three steps, timed so that no machine meets a certificate it does not trust:

1. Two years before the end (`CA_PREPARE_BEFORE_MS`), a successor is made
   (`next.crt`) and published beside the current one.
2. One year before the end (`CA_RENEW_BEFORE_MS`), once that successor has been
   in the published bundle for `MIN_OVERLAP_MS` (30 days), it becomes the
   authority. The old one is kept as `previous.crt` and stays in the bundle for
   `PREVIOUS_KEEP_MS` (30 days). With under 30 days left the promotion happens
   whether or not the successor was ever confirmed, because an expired authority
   is worse than an untrusted one.
3. An authority that is missing, unreadable or expired is replaced on the spot,
   and the bundle carries the replacement.

The page's two buttons force the first step and the second through
`action: 'prepare'` and `action: 'switch'`. `'switch'` with no successor answers
`error: 'no_next'`.

### What reaches the group policy, and what does not

The GPO `SEC-TrustedRoot-DeployCA` holds authorities. It never holds a site
certificate. A site certificate made again is signed by the same authority, so
the bundle is unchanged, `sameSet` matches what was last published, and
`caDistribution.publish` sends nothing.

A publish happens when:

- the authority was created, a successor was prepared, or one was promoted,
  which `certMaintenance` passes as `force`;
- `REPUBLISH_MS` (7 days) has passed since the last confirmed publish, which
  repairs a GPO somebody edited by hand;
- a thumbprint left the bundle. It goes into `forget`, and the task removes it
  from the machines.

One task at a time: `publish` returns without sending while `lastStatus` is
`queued`.

The record `certs/ca/distribution.json` remembers when each authority was first
confirmed in the GPO, and `overlapSince` reads it back for the rotation. While
distribution is off the overlap counts from when the successor was made instead.
Turning distribution off leaves the GPO as it is.

## Preview deployments

Another branch of the same repository, deployed alongside the live one. A
preview is a project record with a `parentId`, which is what lets it reuse the
port allocation, the listener, the release folders, the build console, the
branch polling and the directory guard rather than growing a second
implementation of each.

What it inherits from its parent: the repository, the installation, the
subfolder, the install and build commands, the single-page fallback, and the
protection rule. Protection is copied into the preview's own record because the
guard reads one record per request, and the parent's protection route writes
through to every preview so a later change is not left behind.

What it does not inherit. A host name, because names are claimed across the
whole install and a branch that lives for a week should not hold one
(`preview_no_hostname`). And production environment variables: a preview build
reads the parent's `preview` and `all` targets, never `production`, so a branch
nobody reviewed is not handed the values the live site runs on.

| Route | Answers |
|---|---|
| `POST /api/deploy/projects/:id/previews` | `{ branch, runId }`. Creates one and deploys it. Admin only |
| `DELETE /api/deploy/projects/:id` | Works on a preview like any project. On a parent, its previews go first |

Refusals: `bad_branch`, `branch_is_production` for the branch the project
already serves, `preview_exists`, `already_preview` for a preview of a preview,
`no_free_port`.

They expire. Seven days with no new commit and no visitor and the preview is
removed: its files, its port, its sessions, its lockouts, its build consoles and
its stored history. The port range is a hundred wide and previews take one per
branch, so a busy repository would fill it in a month otherwise. Visits are
counted in memory, so a backend restart resets that clock -- which errs towards
keeping a preview rather than deleting one somebody is reading. The sweep runs
inside the poll sweep, which already walks every tenant every twenty seconds.

`GET /api/deploy/projects` returns previews nested under their parent rather
than as projects of their own. A repository with six open branches would
otherwise bury the site itself under six cards that are all the same site.

## Choosing a branch

A project tracks one branch. Which one is a choice the operator makes twice: at
creation, and afterwards when the branch that holds the site changes name or the
site moves to another one.

| Route | Answers |
|---|---|
| `GET /api/deploy/github/branches?repo=<owner/name>` | `{ branches: [{ name, sha, protected }], defaultBranch }`. `installation_id` is optional and resolved when absent; a public repository is read with no credential |
| `POST /api/deploy/projects/:id/branch` | `{ branch, runId }`. Writes the branch, then deploys it like a redeploy. Admin only |

The list is a suggestion and never a constraint. Every branch field stays a text
field with a datalist behind it, because the repository whose branches GitHub
will not list is exactly the one whose branch name the operator has to type.
Five pages of a hundred is the cap, same as the repository list.

`POST .../branch` checks the branch against GitHub before it writes. Saving
first and finding out at the clone would leave a record pointing at a branch
that does not exist, and the poller would then report `branch_gone` every twenty
seconds about a name somebody only mistyped. Once written, the poll state goes:
`pollEtag` would answer 304 for a head this record has never seen, and
`lastSeenSha` would be compared against a commit from another branch.

A deployment that fails after the write keeps the new branch. The branch is
real, the build is what broke, and reverting the record would hide which branch
the console is talking about.

Refusals: `bad_branch`, `branch_unchanged`, `branch_is_preview` for a branch one
of the project's own previews already deploys, `preview_branch_fixed` on a
preview, `branch_gone` for a name GitHub does not have, `github_not_connected`
when the record names an installation and no App is registered any more, plus
every refusal a deployment can produce.

Why a preview refuses. Its branch is its identity: the id was derived from it,
the parent lists it by it, and a folder named after a branch it no longer tracks
is a project nobody can reason about. Remove it and deploy the other branch.

## Projects served by a process

The whole document above is about serving files. A project that needs server
rendering, API routes or middleware needs a process running its code on this
machine, and this machine is a domain's audit server. That is why it is behind
two host-level locks and not a form field:

| Lock | Meaning |
|---|---|
| `AEGIS_DEPLOY_RUNTIME=1` | The host allows application processes at all. Set in the service's environment, like `AEGIS_DEPLOY_ENABLED` |
| `AEGIS_RUNTIME_ACCOUNTS` | The restricted local accounts a process may run as, comma separated. Empty means the runtime is off whatever the flag says |

Both are written for you, and neither is written without you asking.

Installing Deploy runs its own setup step as the Aegis service: it creates the
sandbox accounts, scopes each to its own folder, writes their outbound firewall
rules, and works out which subnets to deny by looking at the interfaces that
carry the domain. It does not touch either lock. Nothing about a deployed
project changes until the next paragraph happens.

The lock is the button. **Finish setup on this host**, on the Deploy card in the
extension store, is what writes `AEGIS_DEPLOY_RUNTIME=1` and
`AEGIS_RUNTIME_ACCOUNTS` into the service's own environment, and it applies from
the next service restart. An administrator clicks it once. There is no
PowerShell to open, no subnet to look up, and no environment variable to set by
hand -- that used to be the instruction, and it was one no customer was ever
going to follow.

What has not changed is what the click means. Allowing application processes on
a server that holds directory audit data is a change-management decision, and it
is still taken deliberately, by a named administrator, in a step of its own. The
procedure was automated; the decision was not.

The accounts are separate names from the build pool. A build borrows a slot for
two minutes; a running application holds one until its project is deleted, so
sharing the pool would mean one project starving every build on the install. The
count of accounts is the count of projects that can run a process, and the
refusal (`no_runtime_account`) says so. Two are created by default; running
`backend/build/setup/Provision.ps1 -Phase prepare -RuntimeAccounts a,b,c` by hand
makes more.

A project asks for one by having a start command. There is no separate switch:
the command is the reason, and a radio button beside it would be a second way to
say the same thing and a third state when the two disagree.

### What happens on a deployment

Clone, install and build exactly as before; with no install command, first
check that the site declares nothing it needs installed (`needs_dependencies`,
see **What Aegis works out on its own**). Then, instead of looking for an
`index.html`, Aegis publishes the folder and starts the command in it. The
acceptance test is the application answering: a version that crashes on boot, or
that never listens, is refused, the folder is swapped back, and the version that
was running keeps serving.

Each project gets two internal ports on 127.0.0.1, derived from its site port
(`AEGIS_RUNTIME_PORT_BASE`, 3200 by default). A new version starts on the one the
running version is not using, answers a health check there, becomes the proxy's
target, and only then is the old process killed, five seconds later. So a push
does not take the site down for as long as the application takes to boot.

The process runs under a restricted account inside a Job Object capped at 16
processes and 1 GiB, with `KILL_ON_JOB_CLOSE`: Aegis stops an application by
killing the pwsh that owns the job, and nothing survives it.

It is started the way a build is, by `backend/build/SandboxProcess.cs`: a batch
logon, a suspended start, the Job Object, then resume, on a window station of
its own. Both launchers take their environment and their error messages from
`backend/build/sandbox-common.ps1`, so a fix to one is a fix to the other. The
runtime used to call `Process.Start` with a password, which Windows refuses from
LocalSystem and which asks for the interactive logon setup denies these
accounts: every process project failed with "Accès refusé" (error 5) while
static sites deployed fine.

### Where a process project lives, and what it may touch

Under the tenant's deploy folder, one folder per project:

| Path under `tenants/<slug>/deploy/sites/<project>/` | What it is | The runtime account may |
|---|---|---|
| `current/` | The published version: the repository after install and build. For a process, a junction onto `releases/<sha>`, the start command's working directory | Read and execute, never write: a process that can rewrite what it serves can serve something nobody deployed |
| `data/` | `AEGIS_DATA_DIR`. Kept across deployments, rollbacks and promotes. `dbFile` lives here. It holds `.aegis-keep`, which only SYSTEM and Administrators open: the folder is never empty, so the account cannot make it a link. Aegis checks the folder, the database and its `-journal`, `-wal` and `-shm` files are plain before it opens them | Modify, except `.aegis-keep` |
| `data.pin.json` | Which `data` folder holds the keep file, by file id | Nothing |
| `data.legacy-<hex>/` | Only after an update: what the account could not move out of a `data` made before the keep file. Never walked by Aegis; an administrator empties it | What it had |
| `shots/` | The card thumbnail | Nothing |
| `transfers/` | Files on their way into or out of `data/`, for the time of one upload or download | Nothing |
| `pin-logs/` | The logs of the account moving a legacy `data`, removed after each move | Nothing |
| `run-home/<port>/` | The process's own profile: `TEMP`, `APPDATA`, `LOCALAPPDATA`, `USERPROFILE`. One per internal port, because the outgoing and incoming versions of a push run side by side. Aegis makes `Temp` and `AppData` in a new home before the account has a right on it; when they are missing, the start command makes them again, as the account | Modify |
| `run-logs/<port>.log` | The application's output, one file per internal port. The logs of ports no version runs on any more are removed at the next start | Nothing |
| `releases/<sha>/` | The versions kept for a rollback. For a project served by a process, also the folder its process runs in | Read and execute on the one it runs from |
| `staging/`, `build-output/` | Aegis's own working folders | Nothing |

Aegis grants these rights itself, with `icacls`, before every start, on the
folder alone and never by walking its tree: inheritance carries the entry to
what is inside, and a junction inside is never followed. None of
them is for an operator to set by hand, and a folder replaced by a publish gets
its grant back on the next start.

Processes. Before the first site starts after the service does, Aegis ends
every process, scheduled task and BITS transfer of the site accounts; before
and after each build, those of the build account. These accounts are Aegis's
own: nothing else on the host may run as them. A build cannot leave anything
running behind it.

Accounts. A site account holds rights on one project at a time, and a project
keeps its account across restarts. When a project changes account, the files in
`data/` and `run-home/` are given to the service and inherit the folder's
access list again, so an access list an application set on its own files is
dropped. The next account can read and change them all.

Links. A folder above these, under the data root, that is a junction, a mount
point or a symbolic link stops the start and the build: the host is at fault,
not the project. The data root itself may be a junction. A host with Windows
Developer Mode on runs no site and no build, since any account there may make
a symbolic link.

On each folder above these, up to the data root, the account gets one more
entry: traverse, read attributes and synchronize (`(X,RA,S)`), on that folder
only, never inherited, by SID. It lets the account reach its own folders and
resolve their paths, which Node does by reading the attributes of every parent,
and it lists none of them. A build account gets the same on the folders above
its workspace. Deploy asks for the entry on every start and every build and
writes it once per folder and account while the service runs; a service restart
writes it again, which is what repairs it after an update of Aegis rewrites the
data root's ACL. `AEGIS_RUNTIME_ACCOUNTS`
takes bare local account names (`aegis-run-01`, not `HOST\aegis-run-01`): the SID
is looked up in the local account database only.

So an application must:

- listen on `PORT` and `HOST` (`127.0.0.1`); the proxy is the only way in;
- write its database and uploads under `AEGIS_DATA_DIR`, never beside its code;
- write temporary files to `TEMP`, which already points into its own home;
- expect its version folder as its working directory, so a relative path such
  as `packaging/api/reports_api.py` resolves. That folder is `releases/<sha>`, not
  `current/`: never build an absolute path through `current/`, which may point at
  a newer version than the one running.

The application reads `PORT` and `HOST` from its environment, plus `NODE_ENV`,
`AEGIS_DATA_DIR`, `AEGIS_PROXY_KEY` and every variable the project declared.
`PYTHONUNBUFFERED=1` and `PYTHONIOENCODING=utf-8` are set unless the project
sets them: Python buffers output written to a file, so a traceback on boot used
to arrive after the health check had given up. The output is written to
`run-logs/<port>.log` and copied to the deployment console as it
arrives, which is where a crash on boot explains itself. The service opens
that file itself, in a folder the account cannot write: in the profile, where
it used to be, a link the application placed could send the service's writes
anywhere.

### When the process does not start

The console prints one line naming the Windows error and its fix, the
deployment fails with `start_failed`, and the previous version keeps serving.

| Printed | Cause | Fix |
|---|---|---|
| `could not start the application as <account> (Windows error 1385, ...)` | The account lacks "Log on as a batch job" | Run the host setup again from the Deploy card; if a domain GPO owns that right, add the account there |
| `... (Windows error 1326, ...)` | The stored password no longer matches the account | Run the host setup again: it resets both |
| `... (Windows error 1314, ...)` | The Aegis backend runs as neither LocalSystem nor an administrator | Run the Aegis service as LocalSystem |
| `... (Windows error 5, ...)` | The account cannot open `current/` or `cmd.exe` | Run the host setup again |
| `the application exited with code N` | The command started, then stopped | Read the lines above it: they are the application's own output |
| `ModuleNotFoundError: No module named '...'` / `Cannot find module '...'` above that line | A package the code imports was never installed into `current/`, or (Deploy 0.2.7 and older, Python script in a subfolder) was installed at the root where Python did not look | Add it to the requirements or `package.json` the install command reads, or fix the install command. If the install log shows it installed, update Deploy to 0.2.8, which puts the site root on `PYTHONPATH`. Installing it by hand on the server does not reach the runtime account |
| `nothing answered on port ... within 60s` | The application runs but listens somewhere else | Listen on `PORT` and `HOST` from the environment |

### When the process stops later, or does not start with Aegis

Every 15 seconds Aegis compares the published process projects with the ones
running, and starts what is missing. After a failed start, or a stop, it waits
15 s, 30 s, 1 min, 2 min, 5 min, then 15 min between tries, and never gives up.
Ten minutes up starts that count again. It leaves a project alone while a
deployment or a storage switch holds it.

The card reads "Restarting", then "Error" after three tries. The reason is in
the application's own log, `sites/<id>/run-logs/<port>.log`.

At each start Aegis also checks the build accounts, which Windows logs as
"explicit credentials used" (4648). From Aegis 1.0.18 Guardian ignores that
event when all of it is Aegis: this server, the service's own account,
PowerShell, and a build or runtime account. Any other use still raises it.

Tests, run with `node --test` from the repository root:

| File | What it checks |
|---|---|
| `backend/tests/keepRunning.test.js` | A site that failed at boot, or stopped, comes back; the wait grows and starts over; static, unpublished and held projects are left alone; a stop reaches a start in progress; two starts take turns |
| `backend/tests/deployRuntime.test.js` | Two projects starting together never share an account; no synchronous `icacls /T` on a site tree, which froze Aegis at boot |
| `backend/tests/ancestorAcl.test.js` | On NTFS, a parent with the traverse entry lets Node, npm and Python reach the folder below and still refuses a listing, and a parent without it stops Node; one entry per parent, by SID, never inherited; one icacls at a time |
| `frontend/tests/deploy-card-layout.test.js` | A site whose process is down never reads as live |

### Native Python pattern

For a Python reports application, the Deploy project is the `aegis` branch of the
reports repository, not `main`. `main` serves the production install under IIS, and
merging the native code into it would move the hosting under the users on a day
nobody chose. The two run side by side until the switch. Use these values:

```json
{
  "branch": "aegis",
  "installCmd": "pip install --no-cache-dir -r packaging/api/requirements.txt --target .",
  "buildCmd": "",
  "outputDir": "",
  "startCmd": "python packaging/api/reports_api.py",
  "dbFile": "reports.db",
  "migrationsDir": "migrations"
}
```

Only `aegis` declares these in `aegis.deploy.json`. A project on `main` or
`deploy-aegis` has no install command from the branch; its first deployment
stops on `needs_dependencies` and asks to install openpyxl, which is the answer
to give. `python -m pip install` is the spelling Deploy proposes and the safer
one: plain `pip` needs Python's `Scripts\` folder on the PATH.

`reports.db` is created under the per-project `AEGIS_DATA_DIR`. Deploy keeps that
directory across code deployments, and plays the SQL files from `migrations`
before it starts the new process. Configure the project's access method as
LDAP to use the Aegis directory connection. The runtime forces the application
to listen on `127.0.0.1`; the public site is reached through the Deploy proxy.

The runtime contract has two separate parts:

- At every process start, Deploy generates a new random value for
  `X-Aegis-Proxy-Key`. It keeps that value in memory, injects it only into the
  proxy request and the application process as `AEGIS_PROXY_KEY`, and replaces
  it at every restart, redeploy, promote, rollback or backend restart. Deploy
  never persists or logs the value. Project variables and build processes never
  receive it, and a project must not define `AEGIS_PROXY_KEY` itself.
- The proxy strips client-supplied identity and proxy-key headers before
  forwarding. `X-Aegis-User`, `X-Aegis-Name` and `X-Aegis-Groups` are added only
  when the project's Aegis authentication has produced an identity. The user
  value is the canonical `sAMAccountName`, which may differ in case or form from
  the username typed at the login form. Consumers must key authorization on the
  SID exposed by Aegis, not on the typed string. The other two values are
  conditional directory attributes. A project with `auth` set to `none` still receives
  `X-Aegis-Proxy-Key`, but receives none of the identity headers.

### Who the request is from

A site behind the directory (`## How a site asks who is knocking`) already knows
who is reading it. The proxy passes that on, so an application with roles of its
own does not have to put a second login in front of one that has already run.

| Header | Holds |
|---|---|
| `X-Aegis-User` | the account name that was typed at the form, and that the directory answered for |
| `X-Aegis-Name` | the display name the directory returned, or the account name when it returned none |
| `X-Aegis-Groups` | the groups of that account, comma separated, in the order the directory answered |
| `X-Aegis-Admin` | `1` when the person is ticked Administrator of the site, else `0` (0.2.19) |
| `X-Aegis-Resources` | the `aegis.access.json` resources the person holds, comma separated and encoded like the groups; every declared resource for the site administrator (0.2.19) |

The last two exist because the proxy does not forward Aegis's own cookies to
the application (0.2.15), so an application cannot ask `/__aegis/whoami` or
probe a path with the visitor's session from its server side. They are worked
out by the guard's own rule at each request, so they agree with what the guard
lets through.

Four properties, each of which an application is entitled to rely on.

**They arrive only on a protected site.** A project whose access method is
`none` receives none of the three. Not an empty one: absent. A site with no gate
authenticated nobody, and a header an application could read as an anonymous
user would be worse than no header at all.

**They cannot be forged.** Whatever a client sends under these names is removed
before the request is forwarded, on every site, protected or not. So an
application may treat `X-Aegis-User` as the answer of the gate and nothing else.

**They are percent-encoded UTF-8.** Decode before use --
`decodeURIComponent` in Node, `urllib.parse.unquote` in Python. A plain account
name contains nothing to encode and arrives unchanged, which is the common case;
a display name with an accent, or one written in an alphabet a header cannot
carry raw, arrives whole instead of failing the request. It also means no value
out of the directory can inject a header of its own.

**A comma inside a group name is encoded, the separators are not.** So splitting
`X-Aegis-Groups` on `,` and decoding each piece gives back exactly the groups the
directory answered, including a group called `Direction, Finance`.

```js
const user = req.headers['x-aegis-user'];           // absent on an open site
const groups = (req.headers['x-aegis-groups'] || '')
    .split(',').filter(Boolean).map(decodeURIComponent);
```

For a read (GET, HEAD, OPTIONS), group membership is re-checked on a timer and
not on every request, so these values can lag a directory change by up to the
revalidation interval. Every other method is a write, and a write waits for the
directory first: a user no longer allowed gets 403 and loses the session, and a
directory that cannot answer gets the write a 503. Neither reaches the
application, and neither sets a cookie. So the headers on a write are current;
on a read they can be one interval old. `revalidateMinutes` at 0 turns off the
read timer only: writes are still checked.

What the re-check of a write can conclude, and what follows:

| The directory says | The write gets | The session |
|---|---|---|
| still allowed | proxied | kept, group list refreshed |
| out of every allowed group | 403 | dropped |
| the account is not found | 403 | dropped |
| the search is refused (operationsError, insufficientAccess) | 503 | kept |
| nothing, or an error | 503 | kept |

"Not found" means: with a service account and no template, the subtree search
succeeded and found nobody; with a DN template (`CN={username},OU=Users,...`),
the templated DN was read with a base-scope search and the controller answered
noSuchObject. A refused search is read before the empty result it arrives with,
so a refusal is never taken for a missing account. With a non-DN template
(`{username}@corp.local`), a filter search that finds nobody proves nothing
about the account, and the write gets 503.

An account the bind cannot read looks the same as a deleted one. On Active
Directory, a service account without read rights on user entries gets the same
empty answer as for an account that no longer exists. Every write is then
refused with 403 and the session dropped; the person can sign in again, and the
next write is refused again, until the service account can read user entries.
The log line says "account not found or not readable by the directory bind".

The write check is skipped only for settings the directory client refuses
before it opens a socket, the same preconditions `ldap.lookup` checks: a bind
DN saved without its password; or a logon template that is not a DN naming
`{username}` together with a missing base DN or user filter. A DN template
(`CN={username},OU=Users,...`) is read by a base search and needs neither. A
service account with its password and an anonymous search (no bind DN) both
count as searchable. If the controller refuses the anonymous search, that is no
answer, and the write gets 503; the panel's Test button says so. Where the check
is skipped, writes are let through on the login's verdict, and the site's
Authentication panel says so: "Writes are not rechecked against the group: the
directory settings cannot be searched. Either the service account has no saved
password, or the base DN or user filter is missing and the logon template is
not a DN with {username}. Fix the directory settings."

A session ends eight hours after login, or after thirty minutes with no
request, whichever comes first. A tenant administrator can also close the
sessions of a site, or of one person on it, from the Authentication tab
(`GET` and `DELETE /api/deploy/projects/:id/sessions`).

These five names are the proxy's public interface. Changing one breaks every
deployed application reading it, so they are fixed here rather than in the code
that writes them. `X-Aegis-Client`, below, is the sixth.

### A program on a protected site

A program with no person in front of it (an agent on a workstation, a script)
cannot use the sign-in form. A tenant administrator gives it a **program access
token** instead, in the project's Settings, Program access section.

| Route | Does |
|---|---|
| `GET /api/deploy/projects/:id/access-tokens` | The tokens: name, prefixes, created (when, by whom), expiry, revoked, last use (time, address). Never the value |
| `POST /api/deploy/projects/:id/access-tokens` | `{ name, prefixes: ["/api/agent/"], expiresAt? }`. Answers 201 with the record and `secret`, the only time the value is shown |
| `DELETE /api/deploy/projects/:id/access-tokens/:tokenId` | Revokes it. The next request with it is refused |

Tenant administrator only, all three. Create and revoke go to the tenant's
activity ledger (`deploy.token.create`, `deploy.token.revoke`) with the name and
prefixes, never the value. Refusals: `bad_token_name`, `bad_token_prefixes`,
`bad_token_expiry`, `token_name_taken`, `too_many_tokens` (100 active per
site), `unknown_token`.

The program sends `Authorization: Bearer <token>`. At the gate:

- Over TLS only. A clear request is refused `site_not_tls` before the token is
  read, the same answer a browser gets. No `X-Forwarded-Proto` is trusted.
- A prefix is matched on a path boundary: `/api/agent` covers `/api/agent` and
  `/api/agent/x`, never `/api/agents`. A request path containing a dot segment,
  `//`, a backslash or an encoded `.`, `/` or `\` matches nothing. `/__aegis` can
  never be granted, so a token cannot reach the sign-in form or open a session.
- Allowed: the request goes to the site with `X-Aegis-Client: <token name>`
  (percent-encoded like the other identity headers) and none of the person
  headers, even when a session cookie rides along. No CSRF check: no cookie is
  involved, so a browser cannot send one on someone's behalf. The
  `Authorization` header is removed: the site never holds the value.
- Refused: `401 {"error":"unauthorized"}` with `WWW-Authenticate: Bearer`, never
  a redirect, nothing proxied. An unknown value counts
  against the address like a bad password; five in a row lock it for a minute
  (`429 too_many_attempts`, `Retry-After`). That count is for tokens alone:
  the sign-in form has its own. A known token that is revoked, expired or on a
  path it was not given is refused without counting.
- The prefixes are the whole of what limits a token: the rules of
  `aegis.access.json` name people and groups, and do not apply to it. Give a
  prefix that leaves out the paths those rules keep private.
- A bearer value without the shape of a token belongs to the site's own
  application. With an open session it goes through to it, as before tokens
  existed; without one the answer is the same 401, and does not count.
- `X-Aegis-Client` sent by a client is removed on every site, like the other
  identity headers, so an application may trust it.

The value is 32 random bytes (`aeg_` and 43 base64url characters), stored as a
SHA-256 verifier in `sites/<id>/site-access-tokens.json`. It appears in no log
line, error or page after creation. Records are read on each request, so a
revocation or an expiry applies at once. The last-use stamp is written at most
once a minute per token, or when the address changes.

### Which paths are private

The gate above answers whether somebody may open the site. A site that wants
parts of itself closed to some of the people it lets in declares them in
`aegis.access.json`, at the root of the directory it serves:

```json
{
  "version": 1,
  "rules": [
    { "path": "/admin/*",       "require": "admin" },
    { "path": "/api/finance/*", "require": "finance" },
    { "path": "/reports",       "require": "finance" }
  ]
}
```

The repository names the resources. Aegis binds them, in the project's
Authentication tab, to directory groups and to people picked out of the
directory. So an application that adds a permission changes the application,
and the day it renames one, nothing in Aegis has to be edited for the rename to
take effect.

There is no list of declared resources in the file. The vocabulary is the set of
`require` values. A typo in one names a resource nobody is bound to, and that
closes the path rather than opening it, so a declaration list would only catch a
mistake that already fails towards a locked door.

Six rules the guard holds.

**The site administrator holds every resource.** A person ticked Administrator
in the Authentication tab passes every rule without being named under it. The
tick is carried by a named person and never by a group, so this is a decision
taken about one person. A demotion lands with the revalidation that clears it.
An application that sees `X-Aegis-Admin: 1` (or `admin` from a browser call to
`/__aegis/whoami`) should open its own resources to that person too, or the two
guards disagree.

**Aegis refuses, and the application is never asked.** A request matching a rule
whose resource the visitor does not hold gets 403 from the guard. The
application does not receive it, so it cannot serve the page by forgetting to
check. That is the whole reason the rules live here rather than in a header the
application reads.

**A resource nobody is bound to is closed.** Not open, and not an error at
deployment: a site may ship a rule before anybody has been named under it, and
until somebody is, that path answers 403 for everybody.

**Deny wins.** Every rule whose path matches has to be satisfied, so two rules
over one path mean both resources are needed. There is no way to write an
exception to a rule; a narrower path does not reopen what a wider one closed.

**A manifest that will not parse refuses the deployment.** The same rule
`vercel.json` gets and for a sharper reason: a site whose access rules were
ignored looks exactly like a site whose access rules were wrong, and the one
that was ignored is serving its private paths to everybody. The build console
names the file and the fault.

**The rule is matched against the path the file server will resolve, not the one
the browser sent.** The resolver percent-decodes each segment and resolves `.`
and `..` on a filesystem that ignores case, so `/ADMIN/x`, `/%61dmin/x`,
`/public/../admin/x` and `//admin/x` all reach the folder that `/admin/*`
names, and all four are refused. `backend/tests/accessPolicy.test.js` pins that
in both directions: every spelling that must be caught, and every near miss
(`/administration`, `/admins`, `/reports/2026`) that must stay public.

A site with no manifest has no rules, which is every site deployed before this
existed. Group membership reaches a live session on the revalidation timer like
everything else here, except on a write, which re-checks first, and after a
save: changing a binding drops that site's sessions, so a revoked access is gone
on the next request rather than within `revalidateMinutes`.

### What it does not do

No WebSocket upgrade: the proxy forwards requests, not socket upgrades. No
autoscaling and one process per project. No `vercel.json` handling for these
projects, because routing is the application's own job. A request arriving while
no process is running answers 503 and never falls through to the files, since
`current/` for a server-rendered application is its source.

Refusals: `runtime_disabled`, `no_start_cmd`, `no_runtime_account`,
`needs_dependencies` (packages declared, nothing installs them),
`start_failed` (the command exited before answering), `unhealthy` (nothing
answered within 60 seconds), `runtime_acl_failed`, `bad_site_port`.

Restarting the backend restarts every project's process. A promote or a rollback
restarts the one it moved, because the folder under the application changed.

## What the page looks like

The shape follows Vercel's, because the operator asked for it and because it is
the shape of the thing: an install has projects and a few install-wide concerns,
a project has an overview somebody opens twenty times a day and settings they
touch once.

The rail: Projects, Deployments, Environment variables, Domains, Usage,
Performance, GitHub integration, Authentication, Refusal states. Performance is
described in "Is the site still used". The three after Deployments are
install-wide views of per-project state and not a second store: the variables
pane draws the same panel the project page does, the domains pane lists where
every site answers by port and by name, and the usage pane counts what runs out
(ports, runtime accounts, releases on disk).

A project page is tabbed, and the tab is in the address: `#project/<id>/env` can
be sent to a colleague. Overview, Deployments, Previews, Variables, Domains,
Settings. A preview gets neither Previews nor Domains, because it can have
neither.

Overview is the production deployment card: address, host name, state, when,
branch and commit, with Visit, Instant rollback and Deploy latest commit beside
it, then the active branches. The thumbnail is a gradient seeded from the project
name and not a screenshot: taking one means running a headless browser against a
repository's page on the audit server, which is a lot of machinery for a picture.

Settings is where a project is corrected and where Remove lives. The branch it
tracks, the subfolder, the install, build and start commands, the output
directory, the database file and the migrations folder are all fields, saved
through `PATCH /api/deploy/projects/:id/settings` and read by the next
deployment. Emptying the start command turns a process back into a static site,
and filling one needs the host to allow processes -- the same refusal creation
gives. Two things are still not fields: the repository, which is what the
project is, and a preview's build, which is its parent's.

## Is the site still used

A published site that nobody opens, or that people leave at once, holds a port,
a process and disk for nothing. Deploy measures, for every published project
that is not a preview, what tells a used site from dead weight. It measures it
where every request already passes, in the site listener, so a site changes
nothing and no script is added to its pages.

**What is counted.** A page view is a `GET` the browser sends for a page
(`Sec-Fetch-Dest: document`, or an `Accept` naming HTML) answered `200` with
HTML: a single-page fallback that answers `/favicon.ico` with `index.html` is
not one. A visit is a run of page views from one visitor with no gap of
30 minutes or more. A bounce is a visit of one page view. A visitor is a salted
hash of the address and the user agent: the salt is random, kept in
`<deploy>/stats-salt.json`, changes every 35 days and the previous one is kept 28
days, so a returning visitor is recognised across the change and nobody can be
followed beyond it. The address and the user agent are never written. Past 50,000 distinct
visitors in a day on one site, page views still count but new visitors are no
longer told apart, so a flood of invented user agents cannot fill memory. A user
agent that names a robot (`bot`, `crawl`, `spider`, `curl`, `wget`,
`headless`, ...) or is empty is not counted.

**Finished journeys.** In the project settings, the client declares the step that
ends a journey: a method (`GET` or `POST`) and a path, `/done` for example. A
trailing `*` matches every path starting with what precedes it. A `GET` counts
when it answers under 300, a `POST` under 400. A visit that reaches the step is a
finished journey. With no step declared, the figure is not shown.

**Is it up.** Every minute Deploy asks the site for `/` itself, on its own port,
and records whether it answered under 500 and how fast. That probe carries a
header with a secret drawn at each boot, so it is never counted as a visit and
never keeps a sleeping site awake. The header is removed before a request reaches
a process site, so no application ever sees the secret. A protected site answers the probe with its
sign-in page and counts as up. During a deployment or a drain the probe is
skipped.

**What the card shows.** The state reads Responding or In error from the last
probe. Under it: visitors over the last 7 days with an arrow up or down against
the 7 days before (flat within 5 %), the share of returning visitors, finished
journeys and availability. A verdict sits beside the date:

| Verdict | When |
|---|---|
| New | fewer than 7 days measured; no verdict shown |
| Unused | no visitor in 30 days, and the last deployment is more than 30 days old |
| Declining | at least 10 visitors the week before, and fewer than half of that this week |
| Active | otherwise |

The weekly visitor count is the sum of each day's distinct visitors, so one
person who comes on three days counts three times.

**The Performance pane** lists every site, Unused first, then Declining, Active,
New, and sites with no figures last. A row opens that site over 30, 90 or 365
days: visitors (returning and new), bounce rate, finished journeys,
availability, response time (p50 and p95 of the probe) and server errors. A day
with no record is a gap, not a zero. A table under the charts gives every figure
as text.
The same charts are in the **Performance** tab of each project.

**Where it is kept.** One file per day per project in
`sites/<id>/stats/days/<date>.json`, kept 396 days, and the day's visitor hashes
in `sites/<id>/stats/visitors/<date>.json`, kept 35 days to tell returning
visitors from new ones. `GET /api/deploy/projects/:id/stats?days=30|90|365`
returns the day files only, never the hashes. Removing a project removes them
with it. Counters live in memory and are written every minute: a backend stop
loses at most the last minute.

**Limits.** Behind a reverse proxy every visitor arrives from the proxy's
address, and the visitor count falls to one per user agent: Deploy does not trust
`X-Forwarded-For`, because any client can write it. The day rolls over at the
host's local midnight, on the minute tick, so up to a minute of traffic can land
on the previous day. Memory used by a process site is not measured: its process
is a sandbox wrapper and reading the child's figure means launching PowerShell
from the backend.

Setting `AEGIS_DEPLOY_STATS_MS=0` in the backend environment turns all of it off.

**Tests**, run with `node --test` from the repository root:

| File | What it checks |
|---|---|
| `backend/tests/usageStats.test.js` | What counts as a page view, a visit, a bounce, a journey |
| `backend/tests/usageSummary.test.js` | The weekly trend and the verdict |
| `backend/tests/usageStore.test.js`, `usageSalt.test.js` | The day files, how long they are kept, the visitor salt |
| `backend/tests/usageService.test.js`, `healthProbe.test.js` | The minute tick, the midnight rollover, the probe |
| `backend/tests/deployUsageRoutes.test.js` | What the API returns, and to whom |
| `frontend/tests/deploy-card-usage.test.js` | The figures on the card |
| `frontend/tests/deploy-performance.test.js` | The pane, the periods, the project's own tab |
| `frontend/tests/deploy-goal-setting.test.js` | Declaring the step that ends a journey |

## Not built yet

Webhook delivery, which needs a public HTTPS address and a webhook secret that
manual App registration does not produce. WebSocket upgrades through the runtime
proxy. More than one process per project.

The order the rest arrives in, and what each one costs, is
`docs/plans/0002-deploy-vercel-parity.md`.

## Where this lives in the code

| Piece | File |
|---|---|
| Acceptance test, clone, atomic publish | `backend/cloner.js` |
| URL parsing, installation lookup, branch head | `backend/github.js` |
| Project records, ports, history | `backend/projectStore.js` |
| One deployment, whatever triggered it | `backend/deployService.js` |
| Branch polling, preview expiry | `backend/poller.js` |
| Previews: expiry, the shared deletion | `backend/previews.js` |
| The site listeners, the host-name router, the runtime proxy | `backend/siteServer.js` |
| Application processes: ports, accounts, the flip | `backend/runtime.js` |
| Putting back a process that is missing | `backend/keepRunning.js` |
| What a process site declares and nothing installs | `backend/siteNeeds.js` |
| The sandbox a process runs in | `backend/runtime/run-sandboxed-server.ps1` |
| Routes and refusal codes | `backend/routes.js` |
| Build console: stages, log ring, cancel | `backend/runs.js` |
| Deployment history on disk | `backend/runStore.js` |
| Releases, promote, rollback | `backend/cloner.js` (`swapOnto`, `promote`, `listReleases`) |
| Environment variables | `backend/projectEnv.js` |
| `vercel.json`, redirects, rewrites, headers, the fallback | `backend/siteConfig.js` |
| Getting them into the sandbox | `backend/build/launcher.js`, `backend/build/run-sandboxed-build.ps1` |
| Where a project keeps its data, the approved addresses | `backend/projectStorage.js` |
| The checks of the storage setup | `backend/storageChecks.js` |
| The firewall path from a sandbox account to a database | `backend/storageNetwork.js` |
| Postgres migrations | `backend/pgMigrations.js` |
| The copy from SQLite to Postgres | `backend/storageCopy.js` |
| The switch, the way back, the rehearsal | `backend/storageSwitch.js` |
| The storage routes | `backend/storageRoutes.js` |
| The storage page, its steps, its sentences | `frontend/src/js/deploy-storage.js`, `deploy-storage-steps.js`, `deploy-storage-text.js` |
| Visits, bounces, journeys counted per request | `backend/usageStats.js` |
| Day files on disk, retention | `backend/usageStore.js` |
| The visitor salt | `backend/usageSalt.js` |
| The probe | `backend/healthProbe.js` |
| 7- and 30-day figures, the verdict | `backend/usageSummary.js` |
| The minute tick that ties them together | `backend/usageService.js` |
| The Performance pane | `frontend/src/js/deploy-performance.js` |

## The project's own data

Every folder a project owns is rebuilt by a deployment except one. `current/` is
renamed over by each clone, `staging/` and `build-output/` are cleared before
each one, `releases/` holds copies of past clones. So an application had nowhere
to keep anything, and `data/` is that place.

```
<tenant>/deploy/sites/<project-id>/data/
```

Created when the project's process starts, deleted with the project, and named
in the deletion prompt: a database is a different kind of loss from a copy of a
git branch. A preview gets its own, because its id is its own, which is the
answer we want rather than an accident: a branch nobody reviewed reads the
`preview` and `all` environment targets and never `production`, and the same
sentence applies to its data.

The application is given the path as `AEGIS_DATA_DIR`, injected in
`runtime.spawnSandboxed` beside `PORT`, `HOST` and `NODE_ENV`. **The build never
sees it.** `projectEnv.forBuild` is unchanged and the variable is added in the
runtime spawn instead, because a build runs `npm install` and executes arbitrary
scripts from a branch's whole dependency tree. Putting the variable where only
the runtime spawn reaches it makes that structural rather than a rule somebody
has to remember.

Two ACL grants, not one widened grant. `grantAccess` gives the runtime account
`(OI)(CI)(RX)` on `current/` (the folder itself, no `/T`): it serves that folder and has no business changing
it, because a process that can rewrite what it serves can serve something nobody
deployed. `grantData` gives `(OI)(CI)(M)` on `data/` and nothing else. Modify and
not full control, so the account writes its files and does not rewrite the ACL
that constrains it. The build accounts get neither.

A static project has no process, so nothing on the server writes there. The page
says that rather than showing an empty folder.

### Reading it back

| Route | Answers |
|---|---|
| `GET /api/deploy/projects/:id/data` | The files in the folder: name, bytes, modified, whether it is a database. Plus `writable`, which is whether this project runs a process at all |
| `GET /api/deploy/projects/:id/data/:file` | Tables and views, each with its columns and its row count |
| `GET /api/deploy/projects/:id/data/:file/rows` | `?table=&limit=&offset=&order=&dir=`. One page, 100 rows at most |

Admin only, all three, and each row read is logged with the actor. The
environment routes set the precedent: a project's shape is readable by any
member, its contents are not, and a database is contents.

`sqlite3` does not resolve from an extension, which is the same constraint that
makes the run store a file per run. It is not worked around: the reader lives in
core at `backend/src/lib/readOnlyDb.js` and arrives through the loader, next to
`requireRole`, `pathsFor` and `tenantsRoot`. Traffic stays one way, so ADR 0001
decision 2 holds. (`node:sqlite` would have avoided the question and needs Node
22.5; the installer pins v20.19.1.)

Three locks make it read-only, and they fail independently:

1. The handle is opened `OPEN_READONLY`, so SQLite answers `SQLITE_READONLY` to
   any write whatever the layers above got wrong.
2. **No SQL crosses the wire.** The routes take a table name, a column name and
   a direction. Each identifier is checked against what `sqlite_master` and
   `PRAGMA table_info` return for that file, and one that is not on the list is
   refused before any SQL is built. `LIMIT` and `OFFSET` are bound.
3. The file name is matched against `^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$`,
   resolved, and required to have the project's own `data/` as its parent
   directory. Compared as directories and not by prefix, because a prefix test
   says `<dir>-other/x` is inside `<dir>`. `lstat` refuses a symlink rather than
   following it: Aegis runs as SYSTEM, and the folder is one a deployed
   application writes to.

A BLOB comes back as its size and text past 500 characters as its start, both
tagged rather than turned into a sentence, because a column of real text could
otherwise hold something indistinguishable from the sentence. `null` stays
distinct from the empty string: in a table of data the difference between them is
usually the thing being looked for.

Refusals: `bad_file`, `unknown_file`, `not_a_database`, `unknown_table`,
`bad_order`, `db_busy` when the application holds the file past two seconds, and
`reader_unavailable` on an install whose core predates the capability.

Nothing here writes. An editable grid needs a primary-key story for tables that
have none, and that is a decision worth making on its own rather than smuggling
in behind a read path.

### Putting a file there

A site sometimes needs a file in `data/` that is not in its repository and that
it does not create itself: an executable it offers for download, a seed file, a
certificate it reads. The Files section of the Data tab puts it there, for a
tenant administrator, without access to the host's file system.

| Route | Does |
|---|---|
| `GET /api/deploy/projects/:id/files?path=` | One folder: `entries` (name, `type` file, folder or link, bytes, modified), folders first, at most 1000. `running` says whether the site's process runs |
| `PUT /api/deploy/projects/:id/files?path=&replace=1` | The request body is the file (`application/octet-stream`). Missing folders are created. A file that exists is refused `file_exists` (409) unless `replace=1`. Answers `{ path, bytes, sha256, replaced }` |
| `GET /api/deploy/projects/:id/files/download?path=` | The file, as an attachment |
| `DELETE /api/deploy/projects/:id/files?path=` | Deletes one file, never a folder |
| `GET`, `PUT /api/deploy/files/settings` | The tenant's upload limit, `{ uploadLimitMb }`, 1 to 4096, 200 by default |

Tenant administrator only, all of them. Upload, replace and delete go to the
activity ledger (`deploy.file.upload`, `deploy.file.replace`,
`deploy.file.delete`) and to the console, with the user, the path, the size and
the SHA-256 of the file (of the removed file, for a delete).

What keeps a path inside `data/` (`projectFiles.js`):

- `path` is relative and `/`-separated, 8 segments at most. Each segment is
  letters, digits, space and `. _ - ( ) +`, starts with a letter, a digit or
  `_`, and does not end with a dot or a space. So no `..`, no leading dot, no
  drive, no colon (no alternate data stream), no backslash. A path is refused
  (`bad_path`), never cleaned into another one.
- A symlink, a junction or a mount point anywhere on the way is refused, never
  followed. Links are listed as `link` and cannot be opened.
- The site account writes this folder and may swap a subfolder for a junction
  after that check. So `build/dataFile.js` lists, writes, reads and deletes by handle:
  each folder is opened from the handle of its parent, and a link is refused
  when it is opened.
- A file with a second name (a hard link) is neither downloaded nor deleted.

An upload over the limit is refused `too_large` (413) from its
`Content-Length` before a byte is written, and again while streaming if the
body is longer than declared. It is received in the project's `transfers`
folder, which the site cannot open, then copied beside its target and renamed
over it, so a cut upload leaves the old file whole. What the service left when
it was stopped during that copy is removed at the next listing of the folder.
One upload has five minutes, the limit Aegis puts on any request: 4 GB needs
about 115 Mbit/s all along.
A download is copied there first too. Either needs free space for one more copy
of the file (`disk_full`, 507). A file the site holds open may refuse a replace
or a delete (`file_busy`, 409).

The project's database file (`dbFile`, `app.db` by default) and its `-wal`,
`-shm` and `-journal` files cannot be replaced or deleted while the process
runs (`db_in_use`, 409).

A file lands in `data/`, so the running site sees it at once, with no
redeployment, and it survives a deployment, a rollback and a promotion like
everything else there. It inherits the `(OI)(CI)(M)` grant Aegis puts on
`data/` before each start.

## A database of the project's own

A project served by a process keeps its rows in a SQLite file under `data/` by
default. It can instead keep them in a Postgres database you run: a Supabase
stack, or any Postgres 13 or newer. Deploy runs no database. It stores the
address, checks it, opens the network path for the project's process, prepares
the schema, copies the rows across and gives the process one variable.

The gear at the right of the project header opens the page. It is drawn for a
tenant administrator, on a project served by a process, and not on a preview.

### What your repository has to carry

Postgres migrations, in `<migrationsDir>/postgres/`, which is `migrations/postgres/`
unless the project says otherwise. Numbered `.sql` files, played once each in
the order of their names, exactly like the SQLite ones one folder up, and
recorded in the same ledger table, `_aegis_migrations`. The SQLite runner does
not descend into that folder, so a repository carries both dialects while it
moves.

That folder is also how Deploy knows your code can speak Postgres. A version
with no file there expects a SQLite file, and the switch is refused at the
check named `code`, before anything stops.

Each file runs in a transaction with its ledger row, so do not write `BEGIN` or
`COMMIT` in it.

Your application reads `DATABASE_URL`:

```
postgresql://<user>:<password>@<host>:<port>/<database>
```

with `?sslmode=require` appended when SSL is on. It is set at runtime only,
after the project's own variables, so a variable of the same name in the
Variables tab does not override it. `AEGIS_DATA_DIR` is still set: files an
application keeps stay in `data/`.

Connect when the process boots and exit when the connection fails. Deploy's
proof that a version works is that it answers on its port, and a process that
connects on the first request would answer, be put on the port, and fail under
the first visitor.

A preview deployment never receives `DATABASE_URL`. It keeps a SQLite file of
its own, so a branch under review needs the SQLite path of your code to work,
or a start command that needs no data.

### Approving an address, on the host

A deployed site is denied the networks the directory lives on. A database on one
of them is reachable only at an address an administrator approved on the Aegis
server itself. No page and no route can add a database address. The one
exception is the single server a project opens under "Internal network access"
(below): the tenant administrator who opens it approves it from the page.

The list is a text file beside the machine key, one `host:port` per line, `#`
for a comment:

```powershell
Add-Content -Path 'C:\ProgramData\Aegis\deploy\database-targets.txt' -Value '<host>:<port>'
```

Run it in PowerShell as administrator. The file is read at each request, so no
restart is needed. Step 1 of the setup shows this command with your address in
it when the address is not on the list.

### The five steps

| Step | What it asks | What Aegis does |
|---|---|---|
| Address | Type, host, port, database, SSL, console address | Saves the target and checks it is approved |
| Credentials | User and password | Nothing yet |
| Checks | Nothing | Runs ten checks in order and stops at the first failure |
| Data | Nothing | Rehearses: plays the migrations and copies every row in a transaction, then rolls it back |
| Switch | Your Aegis password | Stops the site, does the same for real, restarts on the database |

The checks, in order: `runtime`, `capability`, `approved`, `ssl`, `reachable`,
`login`, `version`, `create`, `code`, `path`. Nothing connects to an address
before `approved` has passed. A check never writes: the right to create a table
is proved by creating one in a transaction that is rolled back.

The password is kept, encrypted with the machine key, once the database has
accepted it. No route returns it.

### What the copy does

Source: every table of the project's SQLite file except SQLite's own and the
migration ledger. Target: the tables your Postgres migrations created, in the
schema the connection writes to.

- A table of the file must exist in the database with every one of its columns.
  Names match without regard to case, since SQLite ignores it and Postgres
  folds an unquoted name to lower case.
- A table that held rows before the migrations ran is refused. Rows a migration
  inserted as reference data are replaced by the file's.
- Tables are filled parents first, by foreign key. A cycle is refused.
- Serial and identity sequences are moved past the highest copied value.
- Row counts are compared before the transaction commits.

The SQLite file is opened read-only and is not modified, then or later. Once a
project is on Postgres, a deployment plays its Postgres migrations on the
database and leaves the SQLite ones unplayed. A version pushed later with no
file in `<migrationsDir>/postgres/` is refused as `migration_failed`, and the
version on the port keeps serving: its code would expect the local file again.

The approved list is read again before every connection the service makes and
at every process start. Take an address off it and the next deployment of that
project is refused, the Data tab stops asking the database, and the next start
of its process closes the firewall path.

### When the switch fails

| It fails at | The site | The database |
|---|---|---|
| The checks or the rehearsal | Never stopped | Untouched |
| The copy | Restarted on its file | Nothing committed |
| The start on the database | Restarted on its file | The copied rows are removed |

A switch and a deployment hold the same lock: each is refused while the other
runs. After the stop, the switch waits out the drain of a version a deployment
replaced a moment earlier, so nothing can still write to the file while it is
copied. Asking for a switch a project has already made is refused as
`already_on_postgres` or `already_local`.

Where the data lives is the storage routes' to write and nobody else's. Every
other save of a project record leaves that field as the disk has it, so a
deployment working from a record it read earlier cannot put a switched project
back on its file.

### Going back

"Go back to local files" asks for your password, restarts the site without
`DATABASE_URL` and puts the firewall rules back. Rows written to the database
since the switch stay there and are not copied back. The connection is kept, and
a second switch offers to replace the rows the first one copied, for that
database only.

### The network path

`Create-BuildAccounts.ps1` gives each sandbox account one outbound block rule
per denied subnet. Windows applies a block over any allow, so the block is
narrowed instead: for the account a process is about to run as, each rule blocks
its subnet minus the database's address, and three more rules block that address
again on every TCP port but the database's, on UDP and on ICMPv4. A project that
also holds an internal network access (below) gets the same for that address:
the subnet loses both, and each has its own three rules. A project with nothing
to reach gets its account's rules put back whole. This runs at every process
start, and only where `AEGIS_DEPLOY_FIREWALL=1`.

The per-address rules are named after the address they confine. Rules written
by an earlier version, which carried no address in their name, are replaced at
the first start.

Nothing probes the path as the account before the switch. The proof is the
application booting on the database.

### What the core has to provide

`postgres`, `reauthenticate` and `readOnlyDb.rows`, listed in `CONTRACT.md`. On
an Aegis that predates them the gear's page says so, the `capability` check
fails, and nothing else changes.

### Routes

All under `/api/deploy/projects/:id/storage`, all for a tenant administrator.

| Route | Does |
|---|---|
| `GET` | The record, without its password, and whether the gear applies |
| `POST /check` | Saves the target and runs the checks |
| `POST /preview` | The rehearsal |
| `POST /switch` | `{ to: 'postgres' \| 'local', password }`. The password is your Aegis one |
| `GET /summary` | Tables and row counts, for the Data tab |

Refusals: `bad_kind`, `bad_host`, `bad_port`, `bad_database`, `bad_user`,
`bad_console_url`, `switch_back_first`, `not_approved`, `no_target`,
`never_deployed`, `core_too_old`, `password`, `deploy_in_progress`,
`not_on_postgres`, `already_on_postgres`, `already_local`.

### Not built

Browsing or editing the database's tables in Aegis: its own console does that,
and the Data tab links to it. Copying rows back from Postgres to the file. A
probe of the network path as the sandbox account.

## Internal network access

A project on local files can still need one server on the internal network: a
business system's database, an internal API. Its process runs under a sandbox
account that is denied those networks. An administrator opens one server for
it, on the project's **Settings** tab, section **Internal network access**,
under the tracked branch. The Variables tab points there.

What opens is one TCP port of one machine, for the live site's process only. It
uses the same network path as a database (above): the deny rules are narrowed by
that one address, and every other port of it, UDP and ICMP stay blocked.

Three rules hold it:

- **An IPv4 address and a port.** Not a host name, which resolves to whatever
  DNS says on the day; not a list. `0.0.0.0`, `255.255.255.255` and `127.x` are
  refused.
- **Approved by the administrator who opens it**, in the same
  `database-targets.txt` as a database. An address no site on the server has
  reached before asks that administrator to confirm, then Aegis adds the line
  itself, with who approved it, for which project, and when. Nobody has to run a
  command on the server. The `Add-Content` line is shown only when Aegis cannot
  write the file. The list is read again at every process start: take the line
  off on the server and the next start closes the path.

  This is a deliberate trade. Until 0.2.10 the approval took a second person, or
  at least a session on the machine: a tenant administrator alone could not make
  a site reach the internal network. Now one administrator account is enough.
  What still holds the opening narrow is everything else on this page: one
  address, one port, TCP only, the live site only, never the repository.
- **Set by a tenant administrator, never by the repository.** `aegis.deploy.json`
  has no key for it, and every save of a project record other than these routes
  keeps the field as the disk has it.

A running site is restarted at once when the access is opened or closed, the way
a deployment restarts it: the new process starts, the proxy moves once it
answers. Nothing running means it applies at the next start.

A preview never gets it. It is independent of where the project keeps its data:
a project on an external database can hold one too, and switching the storage
either way leaves it as it is. The process then reaches two addresses, its
database and this server, each on its one port, each approved on its own. Two
targets on the same machine open two ports of it.

The password for that server goes in Variables with the target **Live site only,
never the build** (`runtime`), so the install and the build never see it.

| Route | Does |
|---|---|
| `POST /api/deploy/projects/:id/egress` | `{ host, port }`. Admin only. Answers `applied`: `restarted`, `next_start` or `restart_failed` |
| `DELETE /api/deploy/projects/:id/egress` | Closes it. Admin only |

The project record in `GET /api/deploy/projects` carries `egress` for an administrator:
`{ host, port, approved, setAt, setBy }` or `null`.

Refusals: `bad_egress_host`, `bad_egress_port`, `preview_egress`,
`egress_not_approved` (with `approveCommand`),
`no_egress`, `settings_write_failed`.

Proof on the host, as the runtime account (`aegis-run-01`), after opening
`<address>:<port>`:

```powershell
Test-NetConnection <address> -Port <port>   # succeeds
Test-NetConnection <address> -Port 445      # fails
Test-NetConnection <another LAN host> -Port <port>   # fails
```

If the host's firewall blocks outbound traffic by default, narrowing the deny
rules is not enough: the account also needs an allow rule for that port. Deploy
does not write one.
