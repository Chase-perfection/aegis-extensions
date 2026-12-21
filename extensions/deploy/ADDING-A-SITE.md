# Putting a site on Deploy

The five-minute version, then an honest account of where Deploy is strong and
where it stops. The full operator contract, every refusal and its fix, is
[DEPLOY-CONTRACT.md](DEPLOY-CONTRACT.md).

## The five minutes

Deploy needs a git branch and somewhere to serve from. You give it a repository
URL and a branch. If the repository already contains the files to serve, that
is all it needs. Files Windows cannot store (a name ending in a dot, `CON.txt`)
are left out of the clone and named in the console, so a repository written on
Linux or macOS deploys anyway.

Before the first site, once per host: install Deploy from the store and restart
the Aegis service, then let the store drawer install git if it is missing. A
project with an install, build or start command also needs **Finish setup on
this host** on the Deploy card, then one more restart. The full list is
**Preconditions on the Aegis host** in the contract. If it has to build them, you add an install command, a build
command, and the directory the build writes into.

Aegis allocates a port at creation and never moves it, so the URL you hand out
stays put. It clones the branch, runs the build inside a restricted local
account, and serves the result. Then it polls the branch every 20 seconds and
does it again whenever the head commit changes.

A project with a start command is a different animal. Aegis publishes the
folder and starts your command in it, then proxies to it. There is no separate
switch: the command is the reason.

Two things get installed, by two different owners. What Deploy itself needs on
the server, git and, for applications, Python or Node, Deploy installs: the
store drawer lists it and installs what is missing, for all users. What one site
needs, `openpyxl` for a Python reports app or `express` for a Node app, is that site's business.
The branch declares it (a `requirements.txt`, a `package.json`) and the install
command installs it. When a site served by a process declares packages and has
no install command, Deploy stops before publishing and asks on the project page:
**"Reports needs openpyxl to run. Do you want to install it?"** Yes saves the
install command it worked out and deploys again; No changes nothing. Either way
the version that was serving keeps serving while you decide.

Optional, in rough order of how often you will want it: environment variables,
encrypted at rest; a hostname so the site answers by name through one shared
listener; HTTPS, with a certificate Aegis generates and signs with the
tenant's own authority, or your own given as paths; a `vercel.json` for redirects, rewrites, headers and a single-page
fallback; a login form backed by your directory, which keeps its own failed
attempts under the domain's lockout threshold; a SQLite file and a migrations
directory.

## What it does well

Push to deploy works on a network GitHub cannot reach, and this is the part
that earns its keep. A webhook needs an App registration and a public host, and
a LAN server has neither. The poller costs one conditional request per project
per tick, GitHub answers 304 with no body and no rate-limit charge, and a
project nobody is pushing to is close to free. You push, and twenty seconds
later the site is new.

A build cannot touch the machine. It runs as a restricted local account, scoped
by NTFS ACL to its own workspace, inside a Job Object capped at 16 processes
and 1 GiB, with outbound firewall rules that deny the domain and the private
ranges and allow only 443, 80 and 53. A build that goes wrong takes its own
workspace with it and nothing else.

A version that fails never becomes the live one. For a static project the
acceptance test is an `index.html`. For a process project it is the application
answering on its health check. A new version starts on the port the running one
is not using, answers there, becomes the proxy's target, and only then is the
old process killed, five seconds later. A push does not take the site down for
as long as your application takes to boot.

Rollback is one click and not a redeploy. Five releases are kept, and promote
and rollback move the pointer.

The application knows who is reading it. Behind the directory login, the proxy
sets `X-Aegis-User`, `X-Aegis-Name` and `X-Aegis-Groups`, percent-encoded,
stripped of anything the client sent under those names, plus `X-Aegis-Admin`
(`1` for the site administrator) and `X-Aegis-Resources` (the
`aegis.access.json` resources the person holds). An application with roles of
its own does not have to put a second login in front of the first, and reads
these headers rather than asking `/__aegis/whoami` from its server side.

Deploy sets itself up. Installing the extension creates the sandbox accounts
and their rules and works out which subnets to deny by looking at the
interfaces that carry the domain. Turning on application processes is a click
on the extension card.

## Native Python site

The `aegis` branch carries `aegis.deploy.json`, so creating this project takes
the repository URL and the branch and nothing else: the install command, the
start command, the database file and the migrations folder are read from the
branch. The values below are what that file declares, kept here so the record is
readable without opening the repository, and so a field can be overridden from
the form when someone needs to. Whatever the form leaves empty comes from the
branch, and the branch is read again on every deployment: the build keys are
applied, the ones that decide the process are reported on the console and set on
the Settings tab. The branch may also declare `auth`, which settles the method
for a project being created; who may enter is the Authentication tab's, always.

```json
{
  "repoUrl": "https://github.com/example-org/reports.git",
  "branch": "aegis",
  "name": "Reports",
  "installCmd": "pip install --no-cache-dir -r packaging/api/requirements.txt --target .",
  "buildCmd": "",
  "outputDir": "",
  "startCmd": "python packaging/api/reports_api.py",
  "dbFile": "reports.db",
  "migrationsDir": "migrations"
}
```

Choose LDAP for the project's Aegis authentication. Do not add a project
variable named `AEGIS_PROXY_KEY`; Deploy owns that internal value and generates
it again whenever the process starts. The app reads `AEGIS_DATA_DIR` for its
persistent `reports.db`, and Deploy runs the `migrations` directory before the
process starts. The app has no `reports-api.json` in this mode.

The requirements file also names PyInstaller, which builds `Reports.exe` and has no
part in a project served as a process. The build skips it on its own and says so
in the console, so the install command above needs no editing. See
**Dependencies the build skips** in `DEPLOY-CONTRACT.md`.

**Only `aegis` carries `aegis.deploy.json`.** A project pointed at `main`, or at
`deploy-aegis` (the same commit as `main` today), gets no install command from
the branch, and `requirements.txt` is in `packaging/api/`, not at the root where
creation looks. Before 0.2.8 that project passed every stage and then died on
start with `ModuleNotFoundError: No module named 'openpyxl'`, and the previous
version was put back. Deploy now reads the requirements beside the start script,
refuses before publishing with `needs_dependencies`, and asks whether to
install openpyxl. Answer Yes, or point the project at `aegis`.

The manifest says `pip install`; `python -m pip install` is the safer spelling,
because a Python installed for all users does not always put its `Scripts\`
folder, where `pip.exe` lives, on the PATH. The command Deploy proposes uses it.

Checklist before handing out the site:

1. Confirm the repository is on `aegis` and the install command completes. On
   another branch, expect the openpyxl question on the first deployment.
2. Confirm the process starts with `python packaging/api/reports_api.py` and the
   health check answers through the Deploy URL.
3. Confirm the deployed data directory contains `reports.db` and that a migration
   is recorded before the application serves traffic.
4. Sign in through the Aegis LDAP gate. Confirm the app receives the canonical
   `X-Aegis-User` (`sAMAccountName`) and that a client-supplied value is ignored.
5. Confirm the application is reachable through the proxy but not through its
   internal loopback port from another machine.
6. Repeat one request with the project's authentication method set to `none`:
   identity headers must be absent, while `X-Aegis-Proxy-Key` remains present
   only between Deploy and the process.

## Where it stops

The login form is not single sign-on. Site authentication is a username, a
password, and an LDAP bind. It is not integrated Windows authentication, so
people type their domain password into a web form. On an intranet that is also
a phishing target that Kerberos removes by construction. An application that
needs silent sign-on keeps IIS or another Kerberos front end. If your users
expect it, Deploy's grid is not the answer.

A protected site is served over HTTPS only, and you no longer bring the
certificate. Protecting a site, or ticking HTTPS with no file named, makes Aegis
generate one for the host's names and addresses, signed by one authority per
tenant, renewed 30 days before it ends. Aegis refuses to turn TLS off under a
protected site and answers 503 on a plain connection to one, so a password and a
session cookie never cross the network in clear. A protected site left without
TLS by an older version gets its certificate at the next service start.

Browsers warn until client machines trust the tenant's authority. Either
download it from the HTTPS block and deploy it yourself, or turn on **Trust on
domain computers**: Aegis keeps the GPO `SEC-TrustedRoot-DeployCA` holding
exactly the authorities to trust, through the agent of a domain controller, and
rotates the authority on its own. That GPO needs an Aegis release that provides
it. A certificate you name under "Use my own certificate" is never replaced.

A certificate and a key you name must be files inside your tenant's folder, and
not under `deploy\sites\`, where sites write. Copy them there first. A file with
several hard links is refused: copy it instead. No folder or file name in the
path may end with a dot or a space. Aegis reads each file once, when you save and when
the site starts. If a site does not start after an update because its pair is
outside the folder, copy the files in and save HTTPS again, or save it with both
fields empty to have Aegis make a pair.

Aegis restricts the key you name to the service when you save, and again every
time the site starts: inheritance is cut, and only SYSTEM and the account the
service runs as keep access, as for a key Aegis generates. Only a file that
reads as a PEM private key is touched; any other file named as the key is
refused. A key written by a renewal is restricted when the site
restarts to load it. After that, an administrator who wants to read or rewrite
the key has to grant themselves access again first (the file's owner can), or
take ownership. If Aegis cannot restrict it, the save is refused with
`tls_key_protect_failed` and nothing changes, and at start the site stays
stopped: check that the service account can change the file's permissions,
then save again or restart the site.

A pair Aegis generated that gains a second name (a hard link made by somebody
else) is made again when the site starts, or when you save HTTPS with both
fields empty. A protected site whose certificate cannot be made stays stopped
rather than open without HTTPS.

Sessions live in memory, so a backend restart logs everyone out of every
protected site. A session ends eight hours after login, or after thirty minutes
with no request. For reads, group membership is re-checked on a timer, not per
request, so somebody removed from an allowed group can still read pages until
the next check. A write (any method but GET, HEAD, OPTIONS) re-checks first: it
is refused with 403 once the person is out of the group, and with 503 while the
directory cannot answer. To get somebody out now, close their sessions from the
site's Authentication tab, under Signed in now.

Failed sign-ins are counted per address (5, then a minute) and per account,
whatever spelling of the name was typed. Deploy reads the domain's
`lockoutThreshold` and `lockOutObservationWindow` as the service account and
sends at most the threshold minus two refused binds per account per window (5
per 15 minutes when AD never locks, 2 per 30 minutes when the policy cannot be
read, which is the case without a service account). So this form alone never
locks anyone out of the domain. It cannot account for bad passwords typed
elsewhere (Windows logons, other applications), which AD counts too, nor for
fine-grained password policies, which are not read. DEPLOY-CONTRACT.md, "Too
many attempts", has the details.

Cookies are scoped by host and not by port. Every protected project therefore
has its own cookie names, `aegis_site_<slug>_<projectId>` for the session and
`aegis_csrf_<slug>_<projectId>` for the login form, so logging into one
site leaves the others signed in. A slug or id with a character outside
`A-Z a-z 0-9 _ -` is replaced in the name by 16 hex characters of its SHA-256.
The session record also carries the slug and project id and is rejected when
they do not match. The shared names `aegis_site` and `aegis_site_csrf` of earlier
versions are never read; a browser that still holds them gets them cleared on
its first answer from a protected site, so everyone signs in once more after
the update.

Your application never sees those cookies, nor the dashboard's: Deploy removes
every cookie whose name starts with `aegis_` or `aegis.` before forwarding a request, and
ignores any such cookie your application tries to set. Name your own cookies
otherwise. Read the visitor from `X-Aegis-User`, never from a cookie.

There is no WebSocket upgrade. The proxy forwards requests, not socket
upgrades. Anything that needs a live socket needs something else in front.

One process per project, and no autoscaling. The count of runtime accounts is
the count of projects that can run a process at all. Restarting the backend
restarts every one of them, and a process that does not start or stops by
itself is started again: after 15 seconds, then less and less often, down to
every 15 minutes. A process that stays up for 10 minutes starts that count
again. A request arriving while no process is running gets
a 503 and never falls through to the files, because `current/` for a
server-rendered application is its source and publishing that is worse than
being down.

`vercel.json` does nothing for a process project. Routing is the application's
job there.

Deliberately absent, and not on the roadmap: object storage, image
optimisation, a CDN, a WAF, and a marketplace. Those refusals are argued in
`docs/plans/0002-deploy-vercel-parity.md` in the Aegis repository.

## Correcting a project

Nothing in the list above is a reason to delete a project any more. The Settings
tab carries the subfolder, the install, build and start commands, the output
directory, the database file and the migrations folder, and the next deployment
uses what was saved. Emptying the start command turns a process back into a
static site and stops the process on that deployment; filling one needs the host
to allow processes. The repository is the exception: that is what the project
is, so changing it is still a new project. A preview follows its parent and
refuses its own settings.

## Choosing between static and a process

Serve files if you can. A static project needs no host switch, no local
account, no health check and no restart discipline, and everything above about
builds, rollback and the poller still applies to it. Reach for a start command
when the application has to run code per request.

## A site that is not static

A Node server, a Python API, anything that answers requests with code. Once per
host, then once per project.

Once per host:

1. On the Deploy card, run the host setup and allow application processes. It
   creates the runtime accounts (`aegis-run-01`, `aegis-run-02`), grants them
   "Log on as a batch job" and denies them every interactive logon. Two
   accounts means two process projects; see **Projects served by a process** in
   the contract to add more.
2. Let the store drawer install Python or Node for all users if the project
   needs one. A per-user install is invisible to the sandbox accounts.

Once per project, in the form or in `aegis.deploy.json` on the branch:

1. **Install command**: what fills `current/` with dependencies, for example
   `python -m pip install --no-cache-dir -r requirements.txt --target .` or
   `npm ci`. `--target .` matters for Python: the runtime account has no
   site-packages of its own, so the packages must sit beside the code.
   Never `pip install` by hand on the server instead: a package installed in
   your own profile, or in any one account's, is invisible to the runtime
   account, and the next deployment would not have it either. Left empty,
   Deploy looks for what the site declares and asks (below).
2. **Build command**: empty unless something must be compiled.
3. **Start command**: run from `current/`, so paths are relative to the
   repository root, for example `python packaging/api/reports_api.py` or
   `node server.js`.
4. **Database file** and **migrations directory**, if the application has them.

### Who installs what

| Needed by | Example | Installed by | When |
|---|---|---|---|
| Deploy, on the server | git, Python, Node | The store drawer on the Deploy card, for all users, from pinned installers | Once per host, before the first project that needs it |
| One site | `openpyxl`, `express` | The project's install command, into `current/` | On every deployment of that site |

When a project has a start command and no install command, Deploy looks for
what the site declares before it publishes anything:

- for `python <script>`, the nearest `requirements.txt` from the script's folder
  up to the repository root (`packaging/api/requirements.txt` for the reports app);
- for `node`, `npm` and the like, the nearest `package.json` with
  `dependencies` and no committed `node_modules`.

Packaging-only entries such as PyInstaller are not counted. If something is
left, the deployment is refused with `needs_dependencies`, nothing is published,
and the project card, its overview and the deployment console ask:

> **Reports needs openpyxl to run. Do you want to install it?**
> Declared in packaging/api/requirements.txt. Yes runs this before every
> deployment of this site:
> `python -m pip install --no-cache-dir -r packaging/api/requirements.txt --target .`
>
> [Yes, install and deploy] [No]

**Yes** writes that command into the project's Settings, where you can read and
change it, and deploys again; every later push installs the same way. **No**
changes nothing: the previous version keeps serving, and this one will not start
until an install command exists, in Settings or in `aegis.deploy.json`. A
preview branch cannot answer for itself, since it deploys the way its production
project does: answer there. Only admins see the buttons.

What the application must do:

- listen on the `PORT` and `HOST` it is given (`HOST` is `127.0.0.1`);
- keep anything it writes under `AEGIS_DATA_DIR`, and temporary files in `TEMP`;
- never write into its own folder, which it can only read.

Where things are on the server, under
`C:\ProgramData\Aegis\tenants\<tenant>\deploy\sites\<project>\`:

| Folder | Holds | The application may |
|---|---|---|
| `current\` | The published code and its installed dependencies | read |
| `data\` | `AEGIS_DATA_DIR`: the database, uploads. Survives every deployment | read and write |
| `run-home\<port>\` | Its `TEMP` and profile | read and write |

Aegis sets these rights itself before every start. If the start fails, the
console says which Windows error refused it and what to run; the table is
**When the process does not start** in the contract. What the application
printed before it stopped is in `sites\<id>\run-logs\<port>.log`, which only
administrators of the server can open.

## When something is refused

Every refusal has a code and a fix, listed in
[DEPLOY-CONTRACT.md](DEPLOY-CONTRACT.md). The ones you are most likely to meet
first: `runtime_disabled` and `no_runtime_account` mean the host has not been
told to allow application processes, `needs_dependencies` means the site
declares packages that nothing installs (answer the question on the project
page), `start_failed` means your command exited before answering, and
`unhealthy` means nothing answered within 60 seconds.

A `start_failed` whose console ends in `ModuleNotFoundError` or
`Cannot find module` is the same problem the question exists for, on a project
Deploy could not read: the install command is missing, or does not install
that package. Fix the install command, not the server. One exception: on Deploy
0.2.7 and older, a Python script in a subfolder (the reports app's
`packaging/api/reports_api.py`) did not see the packages pip had installed at the
site root, even with a correct install command. The install log shows the
package installed; updating Deploy to 0.2.8 is the fix.
