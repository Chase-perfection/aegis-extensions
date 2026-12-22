# Deploy

Clones a git branch and serves it as a site, with an optional sandboxed build.

## Unreleased

New:

- A program can reach a protected site without the sign-in form. A tenant
  administrator creates a program access token in the project's Settings,
  limited to path prefixes, with an optional expiry, and revokes it there. The
  program sends `Authorization: Bearer <token>` over HTTPS; the site receives
  its name in `X-Aegis-Client`. The value is shown once and stored as a hash.
  Bad tokens lock the address like bad passwords. `DEPLOY-CONTRACT.md` § "A
  program on a protected site".
- A tenant administrator puts files in a project's data folder from the Data
  tab: browse, upload into a subfolder, replace after confirmation, download,
  delete. The site sees a file at once, without redeploying. Each upload,
  replacement and deletion goes to the activity log with the user, the path,
  the size and a SHA-256. Uploads are capped per tenant, 200 MB by default.
  Paths stay inside the folder and links are never followed, even one the site
  puts in place during the transfer.
  `DEPLOY-CONTRACT.md` § "Putting a file there".

Breaking changes:

- `AEGIS_DATA_DIR` holds a file `.aegis-keep` an application can neither read,
  delete nor rename: it keeps the folder from ever being empty, so the site
  account cannot turn it into a link. An application that walks this folder to
  delete or copy everything must skip names starting with a dot, or this one.
- At the first start after the update, each site's `data` folder is made
  again and its content moved into it by the site's own account. Nothing is
  copied. A file the account cannot move puts the old folder back, twice at
  most; after that the site starts without it, the file stays in
  `data.legacy-<hex>` beside `data`, and the log names it.
- Site previews are in `sites\<id>\shots`. The old `data\preview.png` is no
  longer read; the preview is taken again at the next deployment.
- Windows Developer Mode, which lets any account make a symbolic link, stops
  sites and builds. The host health names it.

- A site account holds rights on one project at a time. The first start of each
  site after the update reads the access lists of every project once and takes
  back what is left over, which can take minutes on a large site. When a
  project changes account, access lists an application set on its own files in
  `AEGIS_DATA_DIR` are dropped: they inherit the folder's again.

Other changes:

- Security: a site account holds rights on one project at a time. Before it
  starts another project, of another organisation maybe, its rights on the
  first are taken back and the files it wrote there are given to the service;
  until now both stayed. A project keeps its account across restarts.
  `deploy\site-accounts.json` records which account holds which project. A site whose rights cannot be settled does not start; it is
  tried again.
- Security: every process, scheduled task and BITS transfer of a build account
  is ended before a build, and again before its output is read. A process
  started through WMI is outside the build's Job and could outlive it. The
  same is done once for every site account, before the first site starts after
  the service does. An account something is still left of builds or serves
  nothing, and a host where this cannot be checked runs no build.
- Security: a static site answers a file only under its exact name. An encoded
  backslash, an alternate data stream, a trailing dot or a short 8.3 name no
  longer reaches a file the site did not mean to serve.
- Security: a build output or a served folder reached through a junction is
  refused, where only the last folder of the path was checked.
- Deleting a project removes its `.aegis-keep` file and its `data.legacy-*`
  folders.
- Security: a folder above a site's or a build's folders, under the data
  root, is checked by its real path before the account gets its traverse
  entry, so a mount point is refused like a junction. Such a refusal is a
  fault of the host: no build account is taken out of service. A data root
  that is itself a junction still works.
- Security: reading project files, the storage copy and migrations check that
  `data` is a plain folder and that the database and its three side files are
  plain files, by the folder's own listing, before the service opens them.
- Security: when a build account's folder does not hold its exact access list
  (the first build after an update), the list is set on a new, empty folder.
  The old one is renamed `deploy-build\.residue-<hex>` and removed if empty;
  anything another account wrote there is left for an administrator.
- Security: cancelling a build no longer kills the pwsh that runs it. pwsh is
  asked to stop, ends the build's Job and waits until no process of the build
  account is left before the next step starts. A cancel that arrived while
  Windows started the process could leave that process suspended, outside any
  Job. A build account that still runs a process 30 s after its Job was ended
  is taken out of service.
- Security: a site's log is `sites\<id>\run-logs\<port>.log`, in a folder only
  SYSTEM and Administrators open. It was `run-home\<port>\server.log`, in the
  profile the site account writes, where a link could send the service's
  writes anywhere. The old file is no longer written. The logs of ports no
  version runs on any more are removed at the next start.
- Security: a build writes its two logs in `deploy-build\<account>.logs`, a
  folder only SYSTEM and Administrators open. Each build gets its own pair,
  removed when the build ends. They are no longer in the workspace, so a site
  served from `.` no longer publishes them.
- Security: a build account gets Modify on its workspace and its profile, no
  longer full control, and OWNER RIGHTS is limited to Modify. A build can no
  longer open its folders, or a file it made, to another account. A build tool
  that changes the access list of its own files now fails. The first build
  after the update empties the account's package caches once, and its
  console says so. Running `Create-BuildAccounts.ps1` again is not required.
- Security: a build account empties its workspace and its profile itself, at
  the start of each build. The service no longer lists, moves or deletes
  anything in them, so a link a build leaves there, or in their place, reaches
  nothing.
- The npm and pip caches of a build account move to
  `deploy-build\<account>.cache`, beside its profile, through
  `npm_config_cache` and `PIP_CACHE_DIR`. A project that sets either keeps its
  own. The first build after the update starts with empty caches.
- Folders named `deploy-build\.discard-*`, left by earlier versions, are no
  longer removed. Delete them by hand, with the Aegis service stopped.
- Security: an account listed in both `AEGIS_RUNTIME_ACCOUNTS` and
  `AEGIS_BUILD_ACCOUNTS` is never lent to a build. The sandbox health shows it
  as an error until the two lists have no account in common.
- Removing a project moves its folder aside at once, as
  `sites\.deleted-<hex>`, then empties it in the background: what a site
  account wrote is removed as that account, the rest by the service. A removal
  the service did not finish is taken up again by its next sweep.
- When a file of the project is in use, the removal is refused with
  `409 project_busy` and the project stays listed. The page says a file is in
  use: try again in a moment. A site whose process is still stopping often
  gives this once.
- A folder granted to an account Deploy does not know is not removed. It is
  kept as `sites\.residue-<hex>`, and the service log names it. It stays
  until an administrator removes it by hand, with the Aegis service stopped.

## 0.2.27

0.2.26 was tagged but never built: its release build stopped on the test below.

- A folder given as a certificate or key file is refused as unreadable on every
  file system. On Linux it was refused as outside the tenant, because the check
  for a second name of a file also counted a folder's links.

- Security: a site's rights are set on its served folder and its data folder
  alone, and reach what is inside by inheritance. Aegis no longer walks the
  tree, so a junction a site placed in its own folders can no longer earn it
  write access outside its project. A subfolder whose inheritance was cut by
  hand does not get the right back: a new account is refused there, which is
  the safe side. A missing data folder now stops the start instead of being
  skipped.
- Operators of an earlier version: search each fixed volume for entries of a
  site account outside its project (`icacls <volume>\ /findsid *<SID> /T /C /Q`)
  and remove the ones that are not inherited with `icacls <folder>
  /remove:g *<SID>`, without `/T`.

- A visit counts once, when the page is sent in full or the client hangs up,
  with the address read when the request arrived: a slow client no longer
  goes uncounted, and a closed connection no longer loses its address.

- The TLS key folder is restricted when the service runs as the built-in
  Administrator: the host writes that account as `LA` in an access list, which
  was read as a stranger and stopped the restriction. A probe file now shows
  how the host writes the service account, and only `LA` for a `-500` account
  is accepted.
- A site starts when the data root is reached through a junction or a short
  (8.3) name: its served folder is named by its path under the data root.
- `GET /api/deploy/status` is for administrators: it names the server's network
  interfaces and the state of its build accounts. A member gets `403 forbidden`,
  and the page then shows them the projects without the setup steps or the
  reachability block.
- Each site and build account may cross the folders above its own, up to the
  data root: one entry per account and folder, this folder only, no listing.
  This prepares the data root to stop granting read access to every local
  user. A served folder that leads outside its own project, or a parent that
  is a link, starts nothing and grants nothing, and the log says why.
- A member gets the same answer from every admin route, whatever the id: the
  role is checked before the preview guard, so a member can no longer tell a
  hidden preview from a visible one or from no project.
- An administrator who does not own a preview gets `404 unknown_project` for it
  on `tls/certificate`, as for an unknown id. With Deploy turned off, `stats`,
  `preview.png` and `icon` answer `503` for every id. Cancelling a run of a
  preview the caller cannot see answers `404 unknown_run`.
- Known limit: deleting a site still answers `409 busy` while a preview the
  caller cannot see is deploying.
- A certificate or key path must lie inside the tenant's folder and outside
  `deploy\sites\`. `POST /api/deploy/projects/:id/tls` answers
  `400 cert_path_outside_tenant` or `400 key_path_outside_tenant` for a path
  that does not, and `400 bad_cert_path` or `400 bad_key_path` for one that is
  not an absolute path. A file with several hard links is refused: copy it.
- A site whose recorded pair is outside the folder no longer starts, and the
  tenant's other sites are not affected. Save HTTPS again with both fields
  empty, or name a pair inside the folder. A generated pair left outside is
  stopped, not regenerated. When the generated pair cannot be used, the route
  answers `400 tls_path_outside_tenant`.
- Each file is read once, by the service, through the handle it checked. A
  file over 1 MiB is not read.
- The key an operator names is restricted to the service when it is saved, as
  a generated key is, HTTPS on or off, the key already stored included. Only a
  file that reads as a PEM private key is touched. A key that cannot be
  restricted is refused with `400 tls_key_protect_failed`, on `POST .../tls`
  and on `POST .../auth` when it switches a stored pair on.
- The operator's key is restricted again every time its site starts, which
  covers a renewal that writes a new file and a pair saved before this
  release. A site whose key cannot be restricted at start stays stopped.
- A generated key, the authority's included, is written in a work folder
  restricted to the service before the file exists, then renamed into place:
  no key file ever exists with the ACL of the folder it ends up in. A generated
  pair is written under fresh names and put in place whole or not at all, so a
  hard link to the old files does not reach the new ones. A generated pair
  that has a second name is made again when its site starts, and when HTTPS is
  saved with both fields empty.
- A protected site whose certificate cannot be made stays stopped instead of
  listening without HTTPS.
- A folder or file name ending with a dot or a space is refused as malformed,
  and a path that is itself a link leading nowhere is refused as outside the
  tenant.

- A member who is not an administrator sees each site and its state, and
  none of its configuration: `GET /api/deploy/projects` gives them an allow
  list of fields, `tls` cut to `{ enabled }`, and `configVisible: false`
  (`true` for an administrator). The people let in, the TLS paths, the build
  commands, the notices, the storage, the outbound access and the usage goal
  are for administrators.
- `GET /api/deploy/projects/:id/env` and `GET /api/deploy/auth` are admin
  only. A member gets `403 forbidden`, before the project id is looked at.
- A member reads a run without its console: no log lines, no stage detail,
  no branch, no `needs`. This holds for the creator of the project too, while
  they are not an administrator.
- A project has a source side and a site side. Its creator alone sees the
  repository, its branches, its previews and the clone log, and alone changes
  the branch or opens a preview; other administrators get `private_to_owner`.
  Running the site (environment, sign-in, settings, TLS, tokens, data,
  redeploy, promote) stays open to every administrator.
- The branch list of a repository another person tracks reads as one Aegis
  cannot reach.
- A preview reached by any project route answers 404 to anyone but the
  source owner. Redeploy and promote answer with the same view as the list,
  run stages lose the clone command line, and the sign-in pane and the
  sessions list name no preview of someone else's source.
- Only the owner of the source changes the subfolder, the install, build and
  start commands and the output directory: a build command that copies the
  tree, or an output directory of `.`, would serve the source.
- Closing the sessions of a site closes those of its previews only for the
  owner of the source.
- Known limit: a project left with its default name carries the
  repository's short name in its name and id.
- A project recorded before `createdBy` existed keeps its source open to
  administrators, and the log says so.
- Creating a project and changing its branch answer with the same view as
  the list, no longer the stored record with its environment values and
  GitHub identity.
- A create request whose `auth` is not a method this build serves is
  refused with `bad_auth_method` before GitHub is asked, instead of being
  stored. A value that is not the exact string is refused too, never filled
  in from `aegis.deploy.json`.
- An unknown or non-string `auth` in `aegis.deploy.json` still refuses with
  `bad_deploy_manifest`, and the answer now carries
  `code: "bad_auth_method"`.

## 0.2.25

- The GitHub connection is per user. Two administrators of one tenant used to
  share one App, and an App created from the page installs only on the account
  that created it, so the second one listed, and could deploy, the first one's
  private repositories. Each administrator now connects their own App and only
  reads through it. Pasting the URL of a repository only someone else's App can
  read is refused with `repo_not_accessible`.
- The installation and repository lists are administrator only.
- A project keeps deploying with the App of the person who created it, whoever
  is signed in, and every administrator still sees and manages every project.
- Projects created before this change keep deploying with the App registered
  then. It is not offered for new projects; its owner takes it over by
  connecting it by hand with the same App id and a new private key.

## 0.2.24

- Each published site says whether it is still used. The card shows Responding
  or In error from a probe every minute, visitors over 7 days with an arrow
  against the week before, returning visitors, finished journeys and
  availability, and a verdict: Active, Declining or Unused.
- The step that ends a journey (a method and a path) is declared in the project
  settings.
- A Performance pane ranks every site with the unused ones first, and shows one
  site over 30, 90 or 365 days: visitors, bounce, journeys, availability,
  response time and server errors, with a table of the figures. Each project
  has the same charts in a Performance tab of its own.
- Visitors are salted hashes, never addresses; robots are not counted; one file
  per day per project, kept 396 days. `DEPLOY-CONTRACT.md` § "Is the site still
  used" gives the rules and the limits. `AEGIS_DEPLOY_STATS_MS=0` turns it off.

## 0.2.23

- A site served by a process comes back by itself. When it does not start with
  Aegis, because its database is not up yet for example, or stops later, Aegis
  starts it again: after 15 seconds, then less and less often, down to every 15
  minutes, for as long as it takes. It used to stay down until someone deployed
  it again.
- The card says when a site is down. A site whose process had stopped still read
  "Live". It now reads "Restarting", then "Error" after three failed tries.
- Deleting a project, or moving its data, while its process is starting stops
  that process too.

## 0.2.22

- Restarting Aegis no longer takes a site down. Sites served by a process all
  start at once, and two of them could be given the same runtime account; the
  second one's network access then replaced the first one's, and the first could
  no longer reach its database. Each start now reserves its account.
- Publishing a site or starting its process no longer freezes Aegis. Setting the
  permissions of a large site held the whole dashboard for up to half a minute,
  long enough at boot for Postgres to drop the connection Aegis was opening.
- A new project is on Projects and Environment variables as soon as it is
  created, with its first build attached. Variables saved during a build are
  kept when it ends.
- A refused deployment says why and offers "Deploy now". "startCmd differ" shows
  only when it really differs, and a save that takes long says Aegis is busy.
- The create form's plan follows pasted and autofilled values.
- Enter that confirms characters being composed (Japanese, Chinese, Korean) no
  longer submits the form.

## 0.2.21

- A repository written on Linux or macOS deploys even when it holds a file
  Windows cannot store: a name ending in a dot or a space, a device name such
  as `CON.txt`, a forbidden character. Those paths are left out of the clone and
  the console names them. One such file used to fail the whole deployment.
- The Refusal states tab lists `migration_failed` and `migrations_unsupported`.
- `ADDING-A-SITE.md` and `DEPLOY-CONTRACT.md` describe the host preconditions as
  they are now (git from the store drawer, host setup, generated HTTPS) and list
  every refusal code the backend returns.

## 0.2.20

- The tenant's authority rotates by itself. Two years before its end a
  successor is made (`certs/ca/next.crt`) and published beside it; a year
  before the end, once domain computers have held the successor for 30 days,
  it signs the sites and every generated certificate is made again. The old
  authority stays trusted 30 more days. An authority that is gone or expired is
  replaced at once. A sweep at boot and twice a day also renews site
  certificates that near their end without waiting for a restart.
- Distribution by group policy, on request. In the HTTPS block, "Trust on
  domain computers" turns on, with the administrator's password, a GPO
  `SEC-TrustedRoot-DeployCA` that Aegis keeps holding exactly the authorities
  computers must trust, through the agent of a domain controller. Needs the
  Aegis release that brings `trustedRoot`; on an older one the panel says so
  and rotation still runs, unpublished. "Prepare a successor" and "Switch to
  the successor" move a rotation forward by hand.
- New authorities carry the year in their name, so the current one and its
  successor are told apart in the certificate store.

## 0.2.19

- Generated certificates are now signed by one local authority per tenant
  (`deploy/certs/ca/`, ten years). Client machines trust that authority once,
  by group policy under Trusted Root Certification Authorities, and every site
  of the tenant and every renewal is trusted with nothing more to distribute.
  The HTTPS block offers "Download the Aegis authority". The self-signed
  certificates 0.2.18 made are replaced at the next start.
- The proxy now tells the application what the guard knows:
  `X-Aegis-Admin` (`1` for the site administrator) and `X-Aegis-Resources`
  (the `aegis.access.json` resources the person holds, all of them for the
  administrator). Since 0.2.15 Aegis's cookies are not forwarded to the
  application, so an application that asked `/__aegis/whoami` or probed a path
  from its server side with the visitor's session saw nobody as admin and no
  resource granted. Read the two headers instead.

## 0.2.18

- HTTPS needs no certificate by hand. Protecting a site, or ticking "Serve
  this site over HTTPS" with no file named, makes Aegis create a certificate
  for the host's names and addresses, store it under the tenant's
  `deploy/certs/`, and restart the site on HTTPS. The key is readable only by
  SYSTEM and the service account.
- A protected site that was answering 503 "requires an encrypted connection"
  gets its certificate the next time the dashboard starts, and comes back on
  `https://` at the same port.
- A generated certificate is renewed 30 days before it expires. A certificate
  the operator names under "Use my own certificate" is never replaced.
- The HTTPS block shows where the certificate is and offers it for download,
  to install on client machines (Trusted Root Certification Authorities, by
  group policy for a domain) so browsers stop warning.

## 0.2.17

Fixes only. 0.2.16 was never published.

- A site's link opened on the server itself (127.0.0.1, localhost) now names
  the server's network address, so it can be copied to the people who use the
  site. Opened from another machine, the address typed is kept.
- "Aegis could not ask GitHub" no longer stays on a card after one failed
  poll: the next poll that gets an answer clears it.
- Project cards: the buttons sit on the bottom edge of every card in a row,
  Protected is on the name's line, a long name ends in an ellipsis before it,
  no button label breaks over two lines, and the grid drops from three columns
  to two then one by the room it has.
- Domains: Save says what it did in a notice, the name row shows the saved
  name and why it does not answer yet, and the tab lists the two steps a name
  needs (shared listener on, DNS record).
- The page spacing fixed on 2026-10-20 ships: hints, headings and errors no
  longer touch the blocks around them.
- A select's arrow stays in place when the list opens and closes; the status
  chip on the overview gets room under its label.

## 0.2.15

**Breaking on upgrade.** Read this list before installing. Each item changes
what an operator or a visitor sees the first time the new version runs.

- A protected site served over plain HTTP answers 503 until TLS is configured.
  A site that asks for sign-in is no longer served in the clear.
- Visitors of a site whose directory is saved as `ldap://` without StartTLS, or
  with certificate validation switched off, see "Sign-in is unavailable for
  this site" until the directory is saved again over TLS. For a private
  certificate authority, use "Trust this authority" in the directory form.
- Every signed-in visitor signs in once more. Each protected site now has its
  own session cookie name, so the old cookies no longer match.
- Writes on a protected site (any method but GET, HEAD and OPTIONS) get 503
  while the directory is unreachable: each write is checked against it first.
- The secrets key gets a restricted ACL at start (SYSTEM and the service
  account), and the Deploy data folder too (SYSTEM, the service account and
  Administrators). Other local accounts can no longer read that folder.
  Before restricting it, the service account takes ownership of the folder and
  of everything in it: a local user who had created it first kept, as owner,
  the right to reopen its ACL. Any entry for another account, or any deny
  entry, is removed from the folder and the key, and the files in the folder
  are reset to inherit its ACL. A link (symbolic link or junction) in or as the
  folder, or a file the service account cannot take, stops the key check at
  start; no secret is encrypted or read until a later attempt succeeds.
- Needs an installer that restricts the data root (local users read only, no
  create). Without it, a local user who created `deploy\`, a key and its
  marker before Deploy's first start would not be detected.
- Logins, refusals and logouts are journalled only with a core that provides
  `recordSiteEvent`, which Aegis 1.0.12 does not have yet. Deploy still
  installs on 1.0.5 and later; on those, sign-ins are written to the backend
  log only.
- An application that links to `/__aegis/logout` now leads its visitors to a
  confirmation page with a "Sign out" button: the link alone no longer signs
  anyone out.
- An application no longer receives any cookie whose name starts with `aegis_`
  or `aegis.`, and a `Set-Cookie` it sends under such a name is dropped. An
  application that named its own cookie that way loses it.
- A sign-in or sign-out form posted from another origin, a sibling site on the
  same host included, is refused with "Your session expired".

**A site no longer sees the cookies of the others.** Cookies ignore the port,
so a browser sent every protected site's session cookie, and the dashboard's
`aegis.sid`, to every site on the same host, and the proxy passed them to the
application: code from one repository could read and replay another site's
session. The proxy now removes Aegis's cookies from each request and refuses
them in each response. Sign-in and sign-out also check `Origin` (or
`Sec-Fetch-Site`) against the site's own scheme, host and port, because a
sibling site could plant the double-submit CSRF cookie and post its match. The
sign-in pages now send `Referrer-Policy: same-origin` instead of `no-referrer`,
under which Chromium posts the form with `Origin: null`. A CSRF cookie a
sibling site adds under `Path=/__aegis` no longer shadows the genuine one: the
form's token is compared with every value the browser sends.

**A protected site is served over TLS only.** Sign-in over plain HTTP sent the
password and the session cookie in the clear. A protected site now answers 503
on a clear socket instead of serving the sign-in page. Turning protection on
for a site without TLS is refused with `400 auth_requires_tls`, and turning TLS
off (or clearing the host name that carries it) on a protected site with
`409 tls_required_by_auth`. A plain HTTP router in front of a site with its own
HTTPS port answers 308 to that port; `http://` typed on a TLS port is a failed
handshake, not a redirect. Strict-Transport-Security (one year, this host name
only) is sent on a protected site answered under its own host name, never on
`host:port`.

**The directory is reached over TLS with validation on.** A directory saved as
plain LDAP, or with certificate validation off, let anyone on the path read the
bind and the password. Both are refused at save and again at use. A private
certificate authority is trusted explicitly, one authority at a time.

**The secrets key is readable by SYSTEM and the service account only.** The key
is protected before it holds any bytes, and staged in a restricted directory so
no copy is ever readable by another account. The Deploy data folder is
restricted at boot before any key is made in it, so a key planted by another
local account is no longer adopted; a key found in a folder that was never
restricted logs one warning recommending rotation. If the protection cannot be
set, every secret operation fails and says why; the backend keeps running.

**Failed logins stop before the directory locks the account.** Attempts are
counted per address on each site, and per account across every protected site
and preview of the tenant, since the directory counts bad passwords per
account. The lockout threshold and observation window are read from the domain
object; with no readable policy (or a window over 99,999 minutes, or AD's
"never"), the cap is 2 failed binds per 30 minutes. At the cap no bind is sent
until the window has passed. The counters are kept in memory: a restart forgets
them. Two tenants pointed at the same directory still count apart.

**Each protected site has its own session cookie.** A session from one site is
no longer accepted by another on the same host. When HSTS was set, clearing the
legacy cookies dropped the `Set-Cookie` headers the upstream application sent;
they are now kept beside the clear.

**Idle sessions close, and a write rechecks the group.** A session closes after
30 minutes without a request, whatever the 8 hour cap says; the notices and
release-check polls of an open tab do not count as activity. Each write first
asks the directory whether the visitor is still allowed. An administrator sees
who is signed in to a site in its sessions panel and can close one session or
all of them (`GET` and `DELETE /api/deploy/projects/:id/sessions`).

**Logins, refusals and logouts go to the tenant journal and the Windows log.**
Each carries its outcome. In the Application log they are event IDs 201 to
205, source `Aegis`, and name the account. Core keeps the journal rows 365
days. This needs a core with `recordSiteEvent`. A request refused because the
site is not served over TLS is a state of the site, not a journal event. A
session that ends without a logout is journalled too, as `session_closed` with
reason `admin`, `idle` (30 minutes without a request) or `expired` (the 8 hour
cap); sessions are swept once a minute, so the event comes within a minute
whether or not anyone visits.

**Signing out needs the form's token.** Any request to `/__aegis/logout`
closed the session, so a link or an image on another site could sign a visitor
out and write a logout in their name. A GET now shows a confirmation; only its
POST, carrying the CSRF token of the form, signs out. A POST without it gets
400 and closes nothing.

**A refused directory search is no answer.** A search the directory refuses is
reported as such and is not read as "no such user". An account the service
account cannot read is reported as looking deleted.

**A push that waits for the previous version says so.** The card shows the
queued push and a toast says when it goes live. While the Deploy page is open
it asks the project list every 20 seconds and announces a new pending commit,
then the commit that went live, once each. A refusal line on a card now sits
inside the card body, under its buttons, instead of against the clipped edge.

**The page is in French when Aegis is.** Internal network access,
Reachability, the runtime-only variable hint, the migration errors and the
queue messages were still in English: 42 strings had no French. They are in
the page's own string table now.

**Layout.** The facts of a project's overview sit next to their labels; they
were pushed to the far right of a wide screen. The "Deploy this branch" form of
a preview no longer stretches its button across the whole row.

## 0.2.14

**The sign-in page shows the site's own icon for a project served by a
process.** The icon was looked for in an `index.html` at the root or in
`public/`, `static/` or `assets/`. A server project whose pages live in a folder
of their own declared its icon where nobody looked, and its sign-in page showed
the first letter of its name instead. The site's HTML pages are now read
wherever they sit, dependencies, version control and dot folders aside, and the
icon most of them declare is the one shown, its href read against the page that
declares it. `app/icon.*` and `app/favicon.ico`, which some frameworks use
instead of a link tag, are recognised too. What may leave before sign-in has
not changed: an image, inside the site, up to 512 KB.

**The project card shows the site's icon beside its name**, the same one the
sign-in page and the browser tab show, or the first letter of the name when the
site declares none.

## 0.2.13

**A push no longer cuts the people using the site.** For a project served by a
process, the version that was serving keeps the visitors already on it, and
the new one gets everyone who arrives. A cookie set by the proxy,
`aegis_release`, names the commit that served each visitor; the old version
stops after 30 minutes without a request from them, or 8 hours after the push
whatever happens (`AEGIS_DRAIN_IDLE_MS`, `AEGIS_DRAIN_MAX_MS`). Before, it was
killed five seconds after the flip, so a push had to wait until nobody was
using the site.

**A page can tell its visitor a new version is here.** Every proxied response
carries `X-Aegis-Release`, the commit that answered. `GET /__aegis/release`
returns `{ served, latest }`, and `/__aegis/release/switch?next=` moves the
visitor to the newest version and back to their page. On a protected site both
routes need a signed-in visitor. A request carrying `X-Aegis-Background: 1` is
not counted as activity, so a page polling for a new version does not keep the
old one alive.

**Visitors are told, with no code in the site.** The proxy adds
`/__aegis/notices.js` to every HTML page it serves, and the script shows a
notice in a corner of the page. Two are built in and on for every project: one
for a visitor still on the previous version, saying it stops after 30 minutes
without activity, with a button to switch now; one for a page whose version no
longer answers, with a button to reload. Both can be reworded or switched off
on the Settings tab, section Notices to visitors, and an operator can add
messages of their own, shown to every visitor until they close them. An empty
field keeps the built-in sentence in the visitor's language. The injection can
be turned off for a site that loads the script itself.

**Two versions at most.** A commit pushed while a previous version still serves
its visitors waits, shown on the card, and deploys once that version stops. One
place in the queue: a newer commit replaces the one waiting. **Deploy now**
stops the draining version and deploys at once; a rollback never waits.

**The runtime tests run on a range of their own.** They listened on 3200, the
default runtime base, and failed with `EADDRINUSE` on any machine with something
there.

## 0.2.12

**A site on an external database can also reach one server on the internal
network.** Until now a project held one opening at a time: switching its data to
a database was refused while an internal network access was set, and the access
was refused once the project was on a database. They are two decisions, where
the rows live and which other service the site talks to, and a project can now
hold both. The storage switch leaves the access as it is, both ways.

The site's process then reaches two addresses and nothing else: each is still
one TCP port of one machine, approved on the server on its own, and closed at
the next start when it is taken off the approved list. Two targets on the same
machine open two ports of it. The limits have not moved: one database, one
internal service, the live site only, never set from the repository.

The firewall rules that confine an opened address now carry that address in
their name. Rules written by an earlier version are replaced at the first start
of each site; nothing has to be done on the server.

## 0.2.11

**Opening a server on the internal network no longer sends anyone to the Aegis
server.** In Settings, section Internal network access, an address that no site
on the server had reached before was refused with a PowerShell line for an
administrator of the machine to run. The administrator setting up the site is
now asked to confirm, and Aegis records the approval itself in
`database-targets.txt`, with their name, the project and the date. The line to
run is shown only if Aegis cannot write that file.

One administrator account is now enough to let a site reach one port of one
internal machine; before, it also took a session on the server. A database
address (Storage) is still approved on the host.

## 0.2.10

**A site can reach one server on the internal network.** A project's process
runs under an account denied the internal networks, which kept a site on local
files from reading a business database or an internal API. An administrator now
opens one server for it on the Settings tab, section Internal network access:
an IPv4 address and a port, already approved on the Aegis server in
`database-targets.txt`. Only that port of that machine opens, for the live
site's process, never for a preview. Opening or closing it restarts a running
site at once. The repository cannot set it, and no other write of the project
record can change it.

**A variable can be kept from the build.** The new target "Live site only, never
the build" (`runtime`) hands a value to the live site's process and to nothing
else: not the install, not the build, not a preview. The install and the build
run code the branch chose, and a package compromised upstream would read every
variable they are given. A password to another server belongs there.

A project holds one opening at a time: a project on an external database
cannot also open a server, and the switch to an external database is refused
while an access is set.

## 0.2.9

**The sign-in page of a protected site follows the Aegis design system.** It
was dark with a bright blue button. It is now light: a white card on a grey
ground, an ink pill to sign in, the site's own icon and name in the top left
corner, and the Aegis mark in the bottom left. The refusal pages carry the
mark too.

**The site's icon is read from its files before sign-in, and nothing else
is.** `/__aegis/site-icon` takes the icon the entry page declares, or a
`favicon.*` at the root or in `public/`, `static/` or `assets/`. It serves
only an image type, only a file whose real path stays inside the site, and
only up to 512 KB, with `sandbox` in its CSP. A site without an icon gets the
first letter of its name on an ink tile.

**Fixed: the page shown during a lockout could not be submitted.** Its form
carried a CSRF token with no matching cookie, so the first try after the wait
was refused as an expired session and counted as one more failure.

**The site administrator opens every part of the site.** A person ticked
Administrator in the Authentication tab passes every rule of
`aegis.access.json` without being named under each resource. Before, the person
Aegis named to run a site found its private paths closed until somebody named
them again, resource by resource, and a resource added by a later commit
locked them out of it.

**Who opens what, at a glance.** The resources a site declares are drawn as one
section in the Authentication tab: a matrix of every person and group named
under a resource, one column per resource, worked out from the form before it
is applied, then one card per resource with its status ("Ouverte, 2 personnes,
1 groupe", "Administrateurs seulement", "Fermée"), the administrators who hold
it automatically, its groups and its people. The labels of the tab follow the
design system: captions in sentence case, no uppercase.

The login page now also sends `Referrer-Policy: no-referrer` and
`Cross-Origin-Opener-Policy: same-origin`, and compares the CSRF pair in
constant time.

## 0.2.8

**A project can keep its data in a Postgres database you run.** A gear at the
right of the project header opens a page that says where the data lives and
offers a five-step setup: the address, the credentials, ten checks, a rehearsal
of the copy, the switch. Each field has a note with an arrow pointing at it that
says what the value is and where to find it, for a Supabase stack or for any
other Postgres server. The rehearsal plays the project's migrations and copies
every row inside a transaction it rolls back, with the site still up, so what
the page shows is what a real copy did. The switch stops the site, does the same
for real, compares row counts and restarts the site with `DATABASE_URL`. A
failure at any point leaves the site running on its local file. The file is
never written again, and "Go back to local files" restarts the site on it.

**A database address is approved on the server, never from a browser.** A
deployed site is denied the internal network. An administrator adds each
`host:port` to `database-targets.txt` in the Deploy data folder, with one
command the page shows, and no restart. With `AEGIS_DEPLOY_FIREWALL=1`, Deploy
then narrows the sandbox account's block rules around that one address and
port at each process start, and puts them back for a project on local files.

**The project's code has to speak Postgres.** Deploy knows it does when the
deployed version carries `migrations/postgres/*.sql`, and refuses the switch
otherwise. Once a project is on Postgres, a deployment plays those files on the
database and leaves the SQLite migrations unplayed.

**The Data tab of a switched project** shows whether the database answers, its
tables with their row counts, and a link to the database's own console.

Needs an Aegis core that hands extensions `postgres`, `reauthenticate` and
`readOnlyDb.rows`. On an older core the page says so and nothing else changes.
This was republished under 0.2.8 rather than released as 0.3.0.

**Every state on the page is the Aegis status chip.** A project, a deployment,
a build stage, a readiness line and the directory connection used to show a
coloured dot of Deploy's own, and the Status row of a project stretched its
chip across the whole column. They now use the chip the rest of Aegis draws: a
line glyph and the word, with only the glyph in colour. A stage reads as a
tick, an exclamation, the loader or a dashed ring, a cancelled deployment as
stopped rather than as never published, and the square beside the tenant name
is gone. On an Aegis core older than the chip, the words show without glyphs.
This was republished under 0.2.8 rather than released as 0.2.9.

**A project served by a process deploys again after its first version.** Every
push after the first failed with `EBUSY: resource busy or locked, rename
'...\current' -> '...\releases\<sha>'`, with the site still up and nothing
new reaching it. Deploy renamed `current/` before starting the new process,
while the old one was still running inside it, and Windows refuses to rename a
folder a process works in. Each version of such a project now stays in
`releases/<sha>` for its whole life, its process starts there, and `current/`
is a junction repointed once the new process answers. Promote and rollback do
the same, without renaming anything. A start or a migration that fails leaves
nothing to put back, because nothing on the port moved. The first deployment
after the upgrade files the old `current/` folder under its commit once its
process has stopped. Static sites are unchanged. This fix was republished
under 0.2.8 rather than released as 0.2.9.

**A Python site started from a subfolder finds the packages pip installed.**
The install Deploy proposes, `pip install --target .`, puts packages at the
root of the site, and `python packaging/api/reports_api.py` puts only
`packaging/api/` on `sys.path`. A Python site installed openpyxl on every deployment and
then died on start with `ModuleNotFoundError: No module named 'openpyxl'`, and
the previous version was put back. The process now gets the site root first on
`PYTHONPATH`, ahead of any the project sets. This fix was on `main` after 0.2.7
was cut and had never shipped.

**Build accounts are created on hardened hosts.** Their passwords meet a
14-character domain policy, and their logon rights go through
`LsaAddAccountRights` instead of `secedit`.

**Deploy asks before installing what a site needs.** What Deploy needs on the
server, git, Python and Node, it installs from the store drawer, as before. What
one site needs is that site's decision. A project with a start command and no
install command, whose branch declares packages (the nearest `requirements.txt`
from the start script up to the root, or `package.json` dependencies), is
refused with `needs_dependencies` before anything is published, and the card,
the overview and the console ask: "reports needs openpyxl to run. Do you
want to install it?" Yes saves the install command Deploy worked out
(`python -m pip install ... --target .`, or the lockfile's install) in the
project's Settings and deploys again; No changes nothing. Packaging-only
entries such as PyInstaller are not counted. Any install command, typed or
declared, is an answer and is never questioned.

**The build console follows the build.** It stays anchored to its last line;
scrolling up to read something lets go of it, scrolling back to the bottom
anchors it again. Every poll used to take the log out of the page and put it
back, which reset its scroll to the first line, so the reader was pinned to the
top.

**The build console prints each line once.** A poll slower than half a second
was overtaken by the next one, both asked for the lines after the same cursor,
and every line came twice: a deployment read as if it had run several times.

## 0.2.7

**A project served by a process starts.** Every Node or Python project failed
at its start command with "Accès refusé", after a build that succeeded. The
application was started with `Process.Start` and a password, which Windows
refuses from LocalSystem; it now starts exactly as a build does (batch logon,
its own desktop, the Job Object before its first instruction), from one shared
script, so the two cannot drift again. It gets a writable home of its own
(`run-home\<port>`, its `TEMP` and `server.log`), and a server that logs more
than a megabyte is no longer killed for it.

**Deploy says what it needs on the server, and installs what is missing.** Git
is required, Python and Node are optional. The store drawer shows what the
server already has for all users and installs the rest, from the official
installers (Git 2.56.0, Python 3.13.15, Node 22.23.3), each refused unless it
matches a pinned SHA-256. A tool already installed is left alone.

**A build finds a tool installed after the Aegis service started.** Builds and
sites read the machine PATH when they start, plus the registered all-users
Python folders, instead of the PATH the service read at boot. No restart.

**Python projects install with `python -m pip`.** It works when `python.exe`
is on PATH and its `Scripts\` folder, where `pip` lives, is not.

**A build that needs Python or Node the server lacks stops at once and says
so.** It used to fail minutes later inside the sandbox with "'python' n'est pas
reconnu", which read as the project's fault.

## 0.2.6

**Connecting GitHub is no longer refused with "Name is already taken".** The
App was named `Aegis Deploy (<tenant>)`, and GitHub App names are unique across
all of github.com, not per account. Once one install had registered a tenant's
name, every other install with a tenant of that name was refused, and so was
the same operator setting up again after forgetting the registration. The name
now ends with a six-character tag drawn from this install's machine key, for
example `Aegis Deploy (acme-3f9a1c)`: the same on every rerun here, never
proposed by another install. It is also cut to the 34 characters GitHub allows.

**A forgotten App can be found again.** A private App's page on GitHub never
names its owner. Aegis now records the owning account at registration, and
forgetting the registration keeps the App's name and owner (no key). "Reuse the
existing App" then opens its settings under that account, whatever the owner
field says, and shows the owner beside the link.

## 0.2.5

**A build starts as its account, and says why when it cannot.** Five faults
stopped every build on a host setup had prepared, each one hidden behind the
next. The workspace was deleted and made again before each build, which dropped
the permissions setup gave it ("Access is denied"). The account was named
`.\name` with no domain, which Windows reads as a wrong password (1326). The
build logged the account on interactively, which setup denies on purpose (1385).
It ran on the service's desktop, where any program loading the Windows UI
libraries (whoami, node, so npm) hung until the timeout. And its environment
set `PATHEXT` to `.CPL`, so no `.exe` or `.cmd` was found. A build now logs on
as a batch job, which setup grants, runs on a window station and desktop of its
own, joins its Job Object before its first instruction, and gets the machine's
`PATHEXT` and a home folder beside the workspace. Its output reaches the
console, and `a && b` runs as one command.

**A broken build account is taken out of service.** When Windows refuses to
start a build as an account, the console names the account, the Windows error
and the fix, that account stops receiving builds, and the build runs on
another. The page says the sandbox is at fault, not the project. Every account
is checked when Aegis starts and on `POST /api/deploy/sandbox/probe`, and
`/api/deploy/status` lists each one.

**Installing on a server creates the build accounts.** Two refusals stopped the
install at "Preparing the accounts". The account description was 72 characters,
and `New-LocalUser` takes 48 at most. The workspace ACL named `Administrators`
and `SYSTEM`, which a French Windows calls `Administrateurs` and `Système`.
Every principal is now named by SID. The deny-logon rights, which were written
where `secedit` never reads them, now land in `[Privilege Rights]` next to
whoever already holds them, and are checked on every run.

**A finished setup says to restart, not to finish.** Once the host setup has
run and the Aegis service has not restarted since, the refusals that sent the
operator back to "Finish setup on this host" say to restart the service
instead. The page reads that state from Aegis, which shows it on every
extension page.

**Finish setup on this host creates the accounts it needs.** The click used to
refuse when the runtime accounts did not exist and told the administrator to
reinstall the extension. A host reaches that click without `prepare` having run
more often than expected: an extension linked in place, a `prepare` that failed
at install and nobody read, accounts deleted since. `enable` now runs the
preparation itself, and refuses only when the accounts still cannot be created,
saying the service must run as an administrator or as SYSTEM. A failure is
printed rather than thrown, so the card shows the reason and not "Command
failed".

**Deleting Deploy from a server cleans the host.** `Provision.ps1` gains a
`remove` phase, run when an administrator deletes the extension. It stops any
site still running under a Deploy account, then deletes those accounts and
their profiles, the build and site firewall rules, the build workspaces, the
machine store and each tenant's deploy folder, and clears the three service
variables. Everything is found by the mark Deploy wrote on it, never by a name
pattern. A site that cannot be stopped is a refusal and nothing is deleted.

**A tenant that was connected before reuses its GitHub App.** The App name is
fixed per tenant, so a recreated tenant, or a second install on the same GitHub
account, met "name already taken" and was told to rename, which made a second
App with no installation. The GitHub card now has **Reuse my existing App**: it
opens that App's settings page on GitHub, where the operator copies the App ID
and generates a private key, and the manual form stores the pair. Aegis cannot
check the App exists beforehand: GitHub hides a private App from an anonymous
lookup and never hands out an existing key.

**Setup errors name the click that fixes them.** The messages for missing
build accounts, a runtime that is off and no free runtime account sent the
operator to environment variables or a PowerShell script on the host. They now
point to Extensions, Deploy, **Finish setup on this host**, then a restart of
the service.

## 0.2.4

**A project is corrected instead of being deleted.** Everything a project was
created with, except the repository itself, is a field on its Settings tab: the
subfolder, the install, build and start commands, the output directory, the
database file and the migrations folder. The page saved them through a new
`PATCH /api/deploy/projects/:id/settings`, and the next deployment uses them.
The start command is the one that mattered: it decided at creation whether the
project was a set of files or a process, and it could never be changed, so the
documented repair for a typo was to delete the project and make another.

Emptying it now turns a process back into a static site, and the deployment that
follows stops the process. Filling it needs the host to allow processes, which
is the same refusal creation gives and the host's decision, not the tenant's.
Nothing here restarts anything: the record is what the next deployment reads,
which keeps one path into the runtime rather than two. A preview refuses its own
settings with `preview_settings_fixed`, because it is built the way the project
it branches from is built.

**`aegis.deploy.json` is read on every deployment, not only at creation.** It
was read once, through the GitHub API, before the first clone existed. So
correcting the file in the branch corrected nothing: every deployment after the
first ignored it. It is now read out of the clone as well, beside `vercel.json`
and `aegis.access.json`, and what it may change is deliberately split. The build
keys -- `installCmd`, `buildCmd`, `outputDir`, `rootDir` -- are applied and take
effect on that deployment. The ones that decide whether there is a process at
all, or which database holds the data, are reported on the console and left
alone: a file in a branch must not turn a static site into a process under an
operator who is not looking. The console names them and says to set them on the
Settings tab, where the consequence is visible. A file that will not parse
refuses the deployment with `bad_deploy_manifest` rather than being ignored.

**A branch may declare its authentication method.** `auth` in
`aegis.deploy.json` says `none` or `ldap`, and it settles the method for a
project being created that has no authentication record yet. Only the method: a
repository naming the colleagues who may read the site it produces would be a
grant written by whoever can push to it, so who is allowed in stays in the
Authentication tab. A method this build does not implement refuses the file
rather than serving the site to everyone.

**A GitHub App installed on no account stops reading as a working connection.**
The readiness list turned green on the registration alone, while the repository
list below it was empty for exactly the reason the green line said was fine. The
count of installations is a call to GitHub and the page already makes it, so the
row is corrected when that answer arrives and says what is missing.

**Aegis works out the install and build commands from the branch.** A lockfile
names its package manager and `package.json` names its own build script, so both
are read rather than typed: `pnpm-lock.yaml` means pnpm, `package-lock.json`
means `npm ci`, `requirements.txt` means pip. The deployment prints what it read
and why. Nothing is inferred from a framework, and no start command is ever
detected.

**The build's output directory is found after the build, not guessed before it.**
An empty output directory used to mean "serve the whole workspace", which for a
build writing into `dist/` serves the source sitting beside it. Aegis now takes
the first of `dist`, `build`, `out`, `_site`, `public` holding an `index.html`
that this build wrote. A `public/index.html` committed in the repository carries
the timestamp of the clone and is passed over, so a source folder is never
mistaken for a build. Nothing found serves the workspace, exactly as before.

**A branch can say how it wants to be deployed, so the form can be left empty.**
Creating a project meant typing eight fields for a repository that already knows
what it is. A branch carrying
`aegis.deploy.json` now answers them: install and build commands, output
directory, subfolder, start command, database file and migrations folder.

Third file of the family, after `vercel.json` and `aegis.access.json`, and it
keeps their rule: a file that will not parse refuses with
`bad_deploy_manifest` rather than creating a project whose declared settings
were dropped, and keys Aegis does not read are named on the deployment. It adds
one of its own: the form wins. A field the operator filled is a field they are
looking at, so the manifest answers only what was left empty, and the deployment
says which keys came from the branch.

Nothing is guessed. A start command has no reliable convention outside
`package.json`, and guessing one wrong starts the wrong process on a server that
holds directory audit data. A repository that declares nothing is asked, exactly
as before. A start command still needs the host to allow processes: a file in a
repository cannot grant that.

## 0.2.3

**A branch that holds no site says so, instead of naming a folder that is not
there.** One refusal covered two different problems. When a subfolder holds the
site, the refusal knows which one and always did; when there is no page anywhere,
it said the same sentence and sent the operator looking for a subfolder field to
point at nothing. That is what deploying a Python application looked like. The
second case is now `not_a_site`, and it says what it is: no page to serve, so if
this is an application give it a start command and Aegis runs it instead of
serving files. `no_index` keeps the first case and now says the subfolder is
named in the build log.

## 0.2.2

**A registered App can be replaced.** Both registration routes refuse once one
exists, and nothing undid that, so an App created under the wrong account was
permanent. It is not a setting to correct either: an App belongs to the account
that created it and, while it is private, installs only there, so reading
another account's repositories means a different App. The GitHub pane now names
the App it is registered with and offers to forget it, which drops the key Aegis
holds and leaves the App on GitHub. The answer says how many projects stop
deploying, so the click is informed.

**A project survives the App being registered again.** `installationId` was
written when the project was created and never checked against GitHub, so
registering a new App, or uninstalling and installing again, left every project
pointing at an installation the App no longer owns. GitHub answers 404 there,
404 was not a named reason, and the page said the clone had failed and the
branch was worth checking, which is the one thing that was fine. A refused
installation is now looked up again, the id found is written back, and a
repository no installation covers is called `needs_install`. Installing the App
after creating a project works too, without recreating it.

**The deploy form says why it offers no repositories.** The repository picker
sits on that pane, above the URL field, and hides itself when the App is
installed on no account. What explained that was rendered on the GitHub pane,
which nobody is reading while they are trying to deploy something, so the form
showed a bare URL field and no reason for it. The sentence and the install link
are now on the form itself, and pasting a public URL still works.

## 0.2.1

**A branch field shows the branches instead of waiting to be guessed.** The
field was backed by a datalist alone, which stays invisible until someone types,
so it read as a box you had to know the answer to. The branches now appear as
buttons under the field, default first, and clicking one fills it. Typing still
works, because a branch the App cannot list is exactly the one an operator needs
to type. This covers the tracked branch in Settings and the branch a preview
deploys.

**A branch list Aegis cannot read says so.** The call was made and its refusal
was dropped into the console, leaving an empty field that looked like a
repository with no branches. The reason is now on the page, in the words the
rest of Deploy uses for it, with a link to the GitHub connection where the App
is registered again.

**A build no longer installs the tool that builds an executable.** A Python
project that also ships as an `.exe` keeps PyInstaller in the requirements file
Deploy installs, so every deployment downloaded it and nothing ever ran it. The
build now comments those lines out in its own copy of the project before pip
starts, and says in the console which ones it skipped. A dependency stays if the
build command invokes it, and only the requirements file the install command
names is read. The copy is wiped after the build, so the repository, the clone
and the served directory are untouched, and the decision is made again from the
real files on the next deployment. Packaging tools only: test runners and
linters stay installed, because a project may run its tests as its build step.

The operator contract now documents the native Python process path: the `aegis`
branch, the Python install and start commands, SQLite data below
`AEGIS_DATA_DIR`, and the `migrations` directory. It also records the per-start
`X-Aegis-Proxy-Key` contract, conditional identity headers, and the existing IIS
path as a historical alternative in the application repository. Such a site
deploys from `aegis` rather than `main`: `main` serves the production install
under IIS until the switch, and the two run side by side.

## 0.2.0

Who may open a site is answered on that site's own page, and what they may reach
inside it is answered there too.

**A site's protection moved to its project page.** It was configured in the
directory pane, in a list of every site at once, which is the wrong place to
decide something about one of them. `#auth` now keeps what it is actually for:
the one directory connection every site shares. Each project has an
Authentication tab instead.

**People are picked out of the directory.** The field takes initials, a first
name, a surname or a mail address and searches; what gets stored is the SID,
which is what a login is matched against and what nobody can type. An exact
login match is offered first, because typing your colleague's initials and
pressing Enter is the whole point of the field.

**A directory that refused a search no longer reads as an empty directory.**
Active Directory accepts an anonymous bind and then refuses every search on that
connection, and the search code returned the refusal as zero results. An
operator typing their own initials was told nobody by that name existed, which
sends them to check a name that was never the problem. The refusal is now
reported, and names the repair: a service account with read access. The Test
button was reporting the same false success and now proves it can read before it
says the directory works.

**A field that cannot answer is not offered.** Without a service account the
picker is replaced by the reason and a link to the page that fixes it. People
already named stay listed and can still be removed; losing the ability to search
is not losing the ability to revoke.

**Access to parts of a site, declared by the site.** A repository can carry
`aegis.access.json` naming the paths it wants closed and the resource each one
needs:

```json
{ "version": 1,
  "rules": [ { "path": "/admin/*", "require": "admin" } ] }
```

The Authentication tab draws one binding per resource, and each is closed until
a group or a person is named under it. Aegis answers 403 itself, before the
request reaches the application, so an application cannot serve a private page
by forgetting to check. A manifest that will not parse refuses the deployment,
for the reason `vercel.json` already does: a site whose rules were ignored looks
exactly like a site whose rules were wrong, and the ignored one is serving
everything to everybody.

The rule is matched against the path the file server will resolve rather than
the one the browser sent, so `/ADMIN/x`, `/%61dmin/x` and `/public/../admin/x`
are all refused. Sites carrying no manifest are unchanged.

**A field went black when you clicked into it.** Core's stylesheet paints a
near-black background on any focused input, written for the dark skin, and this
page only ever restated the border. On the white skin the field an operator was
typing in was the one field they could not read.

## 0.1.6

Making a site reachable is a click on a card and a field in a pane, not two
environment variables and a service restart.

0.1.5 opened the port. It also asked whoever installed Deploy to open PowerShell
as an administrator, know the notation Windows expects for a subnet, set two
machine environment variables and restart the service, which is the same
sentence Deploy's own setup script was written to delete for the application
runtime. Shipping a feature that only its author can turn on is shipping it to
one person.

**The switch is written by Finish setup on this host.** The button on the Deploy
card in the extension store already runs the extension's setup step as the
service and writes what it asks for; `AEGIS_DEPLOY_FIREWALL=1` now rides along
with it. Nothing is typed and no core code learns that an extension called
Deploy exists: the script says what it needs and core writes it, which is what
`hostOptIn.setVars` was generalised for.

It rides along rather than getting a decision of its own because it is not one.
A site binds `0.0.0.0` whatever the answer is, so the rule grants no reach that
creating the project did not already ask for. It stops the packets from being
dropped on the way to a listener that is already there. Withholding it produces
the most expensive failure in the product: a site that is up, correct, and
reported by every browser as a timeout, because a firewall drops in silence
where a closed port would have answered with a reset.

**Which networks is a real decision, and it has a screen.** The Domains pane now
opens with whether sites are reachable and from where. Three states, and each
says what to do: no firewall for Aegis to drive, which is the normal answer
behind a reverse proxy; reachable from this machine only, with the button to
press; or reachable, with the networks and a field to change them.

The field prints the networks this machine is actually on, read from the
interfaces. Widening a scope is otherwise a guess, and the guess that always
works is `Any`, which is the one nobody should make on a server holding
directory audit data.

**The scope moved out of the environment.** It is stored, and read on every rule
that gets written, so a new VLAN or a site move takes effect when the form is
submitted. As an environment variable it could not: the SCM caches a service's
environment at boot, so changing which network may reach a site meant restarting
the service that serves them. `AEGIS_DEPLOY_FIREWALL_SCOPE` still wins when it
is set, on the same pattern as `AEGIS_PUBLIC_URL`, and the pane then shows the
value and disables the field rather than offering one that would be ignored.

Both refusals still fall towards less reach. The form rejects a value the
firewall would not take, at the point the operator can still see the field, and
a value that somehow reaches the rule writer unusable becomes `LocalSubnet`. A
typo must not be the reason a site becomes visible from somewhere nobody
intended.

## 0.1.5

A deployed site is reachable from the other machines on the network, which is
what deploying it was for.

**It was not, and nothing said so.** `siteServer` binds `0.0.0.0` on purpose,
with a comment saying a site is reached from other machines. On Windows that is
half of it: the listener is up, and the host firewall drops the packets before
they arrive. Aegis opened exactly one port ever, 3000, in
`start-dashboard.ps1`, and no site's. The symptom is the worst kind, because it
looks like the wrong thing: a browser reports a timeout, not a refusal, so a
site that is running and correctly configured reads as a site that is down.
A closed port answers with a reset and says "nothing here"; a firewall says
nothing at all.

With `AEGIS_DEPLOY_FIREWALL=1` Deploy now opens one inbound TCP rule per
project, on the port that project was actually given. Created when the site
starts, removed when the project is deleted, including when a preview ages out
of the expiry sweep, and the whole set reconciled against the records at every
boot. That last one is not redundancy: nothing fires for a project deleted while
the service was stopped, and a rule left behind is a port open on a host with no
project left to explain it.

One port, never the range. The first shape this took was a single rule over
3081-3180, which is ninety-nine ports opened for one site, and still wrong the
day `AEGIS_SITES_PORT_BASE` moves.

**Off unless the host says so.** The switch is read from the service's
environment and reachable from no browser, exactly like `AEGIS_DEPLOY_ENABLED`
and `AEGIS_DEPLOY_RUNTIME`. Opening a port because a tenant administrator
clicked New Project is a privilege the extension would be granting itself, on a
machine holding AD audit data. Unlike `AEGIS_DEPLOY_ENABLED`, installing the
extension does not write this one: it is a change-management decision about a
server, not a consequence of clicking Install.

**`LocalSubnet` by default, not `Any`.** It is the Windows primitive for the
networks the machine is actually on, so there is no subnet arithmetic here to
get wrong and the default stays correct on a host that is not yours.
`AEGIS_DEPLOY_FIREWALL_SCOPE` takes an address, a CIDR block, a range or a list
for a domain that spans subnets. A value Windows would not take falls back to
`LocalSubnet` rather than to something wider: a typo must never be the reason a
site becomes reachable from more places than anybody meant. Profiles are Domain
and Private, because `Public` is the profile a machine uses on a network it does
not trust, and reaching it takes naming it.

**A firewall call never fails a deployment.** The site comes up either way, and
a refusal is logged with the reason and with the command to run by hand. A site
that is up and unreachable is a problem an operator can see and fix in a minute;
a deployment rolled back because a firewall call timed out is one they cannot.

None of it runs anywhere but Windows. Behind a reverse proxy or a load balancer
the local firewall is not the door, and there is nothing here to do.

## 0.1.4

A site can name the people who may sign in, and one of them as its
administrator.

**Groups were the only way to say who gets in.** A group is a standing rule the
directory already maintains, which is the right answer when one exists and the
wrong one when it does not: naming three colleagues meant asking a domain
administrator for a group, or leaving the site open to everybody the directory
authenticates. Named people are now a second allow list beside the groups.
Either one being satisfied opens the site.

They are matched on `objectSid` and not on a login or a DN. It is the only
identifier that survives a rename and a move between OUs, so an account that
changes desk keeps its access and an account that is deleted and recreated does
not inherit it. `objectSid` is now read on every login rather than only when
nested groups are switched on, and the picker in the Authentication pane
searches the directory rather than asking anybody to type a SID.

There is a case that fails closed and is worth knowing. When the directory is
configured with a user DN template, a login binds directly and reads the
account's entry best effort, so a directory that refuses that read returns no
SID. If people are named on the site, that login is refused rather than falling
through to the group rule, and the log says the SID was missing rather than
saying the person was not on the list. Those are two different problems and they
send an administrator to two different places.

**Who gets in is now stored instead of being inferred from an empty field.**
An empty group list used to mean "anyone the directory authenticates". That was
deliberate and documented, and it stopped working the moment a second list
existed: an operator who names one person to make them the administrator has not
said that nobody else may enter, and an operator who names nobody has not said
that everybody may. A site now carries the answer as a choice, `directory` or
`listed`, and the pane asks it above the two lists that qualify it.

Nothing migrates. A record written before this release is read under the old
rule exactly: groups named means those groups, none named means the directory.
Every existing project keeps the access it has until somebody changes it on
purpose. What is gone is the shape that used to be indistinguishable from an
open site, `listed` with both lists empty, which is now closed.

**A site is told who is reading it, so it can manage its own roles.** Aegis says
two things and stops there:

    GET /__aegis/whoami
    { "authenticated": true, "login": "jdoe", "name": "Jane Doe",
      "sid": "S-1-5-21-...-1103", "admin": true }

The administrator is designated in Aegis, once, when the project is set up. What
that person may then do is the application's business: it reads this endpoint,
sees `admin`, and builds whatever access console it wants. The alternative was an
access panel per deployed application, living in Aegis and edited in Aegis every
time an application changed its mind about roles, and the point of stopping here
is that Deploy does not accumulate one product's permission model.

Traffic stays one way, as everywhere else in the extension seam. The site reads
a fact and can write nothing back. The endpoint answers `no-store`, because a
cached answer is a stale role and a shared cache would hand one visitor's
identity to the next. It is served on protected sites only: an unprotected site
answers 404 on the whole reserved prefix, which is the honest answer, since there
is no directory identity behind one. An application reads any non-200 as "no
Aegis identity here".

A group can never confer `admin`. "Whoever is in this group administers the site"
is a promotion nobody reviews, so the flag is carried by a named person or by no
one. Demotion takes effect on the group revalidation timer rather than at the end
of the session: unticking the box says something about now.

## 0.1.3

Three things a deployment said about itself were not true.

**The rail said a deployment was running after it had finished.** A first
deployment showed "1 running" beside a console whose five stages were all green,
and kept showing it for as long as the page stayed open, so the one number that
says whether anything is happening contradicted everything next to it. The page
counted runs by project id, and a first deployment starts recording before its
repository has been parsed: its entry went in under an empty id, became a real
id one poll later, and the removal then looked for something that was no longer
there. Runs are counted by run id now, which never changes. Two more holes went
with it: the count only ever moved while a build console was open, so leaving one
mid-build or reloading the page left it frozen, and it is reconciled against
`/api/deploy/runs` every five seconds when no console is watching.

**A deployment reported migrations it had not played.** A project with no
migrations printed "cette version d Aegis ne sait pas jouer de migration" on
every deployment, which is alarming and was about nothing: nothing was skipped
because there was nothing to skip. Worse, a project that did carry migrations on
an Aegis too old to play them printed the same line and published anyway. A
version whose code expects a column that does not exist answers the health
check, passes every stage in green, and fails on the first request from a user,
which is the most expensive failure in the sequence because the proxy has
already moved. A check nobody can perform is a failure, not a remark: the
deployment is now refused, the previous version goes back on the port, and the
message names what to do on the host. A project with no migrations says nothing
at all, and one whose schema is already current says so.

Migrations also have a stage on the console. They never had one: `migrate` was
missing from the list of stages, so the call that would have moved it matched
nothing and returned. Migrations ran, or did not, with no box either way.

**A commit that could not build was redeployed forever.** The sweep retried on a
backoff that spaced the attempts out and stopped nothing, so a branch pushed on a
Friday spent the weekend cloning, running the build account and failing, and
filed a console for each attempt. One project on a live install had eight
consecutive identical refusals and would have had a ninth. The backoff was doing
what it was written for; what was missing is that a refusal about what a
repository contains does not become right by being run again. A commit now gets
three attempts, counted against the commit rather than against the project, and
the block clears itself on the next push because that is a different commit.
Failures that are not the commit's fault are unaffected: an unreachable GitHub
still retries on the backoff alone, and a deployment an operator cancelled counts
for nothing.

Deploy and Redeploy never go through the sweep, so a commit it has given up on
can still be deployed by hand at any time. The card says when that is the
situation, because one that has been given up on otherwise looks exactly like one
about to be tried again.

A GitHub App registration belongs to one tenant instead of to the machine.

It was stored once per host, which on a host with several tenants meant any
tenant administrator could list another tenant's GitHub installations and mint a
token that clones its private repositories. What the tenants share is the
callback URL, and that already carries the slug in its path; the credential
never had to be shared with it. Every route now reads and writes the
registration under `req.tenant.slug`, and the poller resolves one per tenant
inside its sweep rather than holding one for the whole pass.

Upgrading moves an existing registration rather than dropping it. On the
single-tenant host, which is what an Aegis install normally is, there is exactly
one candidate and it is handed over at the next boot. On a host with several
there is no record of who registered it, so it is set aside under
`githubAppUnattributed` in the machine store, no tenant can read it, and each
registers its own App from the Deploy page. Guessing the owner would have been
the leak this change closes.

The page now says what to do rather than what is true. The empty Projects pane
used to offer "Connect GitHub" whether or not GitHub was connected, so an
operator who had just finished connecting it landed on an empty grid pointing
back at the screen they came from; once an App is registered it offers "Deploy a
repository" with the four steps of a first deployment above it. The one-click
card lists what the button is about to do, including the two things a reader
cannot guess: the App name is unique across the whole of GitHub and stays
editable on GitHub's own form, and installing the App on repositories is a
separate step without which the repository list stays empty. The by-hand
instructions name the exact address for a personal account and for an
organisation, say that the choice is final, and say which box to untick and why.

## 0.1.1

Deploy sets itself up on the host. Installing it now creates the sandbox
accounts, their ACLs and their firewall rules, and works out which subnets to
deny by looking at the interfaces that carry the domain instead of asking. When
an administrator clicks "Finish setup on this host" on the extension card, the
application runtime is switched on: the two environment variables the service
needs are written into its own environment, and the restart notice says so.

What this replaces: an administrator opening PowerShell, knowing the subnet of
their own Active Directory, and setting two machine environment variables by
hand. Aegis ships to customers who will do none of those three, so the runtime
was a feature only its author could reach.

What it deliberately does not do is turn the runtime on by itself. Installing an
extension is not the same sentence as allowing application code to run on a
server that holds directory audit data, and `DEPLOY-CONTRACT.md` calls that a
change-management decision. The procedure is gone; the decision is a click.

The mechanism is core's and belongs to no version: an extension declares
`provision` in its manifest and owns a prepare phase and an enable phase. Aegis
runs the first at every install and the second when an administrator asks.

`Create-BuildAccounts.ps1` runs again on a real install. It reached
machineStore.js by walking five levels up from itself to a `backend` folder,
which only existed while the extension lived inside the Aegis tree. On an
install the extension is unpacked under ProgramData, so that path resolved to
nothing and the script failed with a Node stack about a missing module, naming
neither itself nor the move that broke it. It now loads the machineStore sitting
beside it, which needs no node_modules and no path into the Aegis install.

This is the script that creates the sandbox accounts, so until now the node
runtime could not be enabled on any install that took Deploy from the store.

The generated account password no longer travels as an argument to `node`, where
anyone able to list processes could read it, but through the environment of that
one call.

## 0.1.0

The extension now ships from the extension repository rather than from the Aegis
tree. Its source, its tests and its release are all in one place, and the package a
store install downloads is built from that source by CI rather than zipped by hand
from the core repository.

What this changes for an install: the code arrives by installing Deploy from the
store, and the host opt-in is granted by that install rather than by anything the
Aegis installer does. A new Aegis starts with no extensions at all.

A site behind the directory now tells the application it serves who is reading
it. The proxy sets `X-Aegis-User`, `X-Aegis-Name` and `X-Aegis-Groups` from the
session the access guard already holds, and removes any header of those names
that came from the client, on every site. Until now a protected project was
guarded without ever learning the visitor's identity, so anything with roles of
its own had to ask for a second login in front of the first. Open sites receive
none of the three, and the values are percent-encoded so that a name the
directory spells with an accent cannot fail the request. `DEPLOY-CONTRACT.md`,
section `Who the request is from`, is where the names are fixed.

Projects get a database of their own. A project can name a SQLite file inside
its `data/` folder and a migrations directory beside it; Deploy plays the
migrations between the code and the process, in name order, and records what it
played in a registry table so a rerun does not replay them. The Data tab reads
the tables back, and a cell can be edited in place. A write that is refused now
says which of the reasons it was, instead of failing silently: a static project
has no process to write with, and a read-only reader cannot be talked into one.

The page says where the data folder is, because an operator restoring a backup
had no way to find it from the interface.

Project settings validate offline. Saving a repository URL no longer calls
GitHub, so a settings change on a machine that cannot reach it stops failing for
a reason that has nothing to do with what was typed.

A GitHub App can be registered on an install with no public host, which is what
every LAN deployment is.

`Create-BuildAccounts.ps1 -WithPython` grants each sandbox account read and
execute on a machine-wide Python, so a project whose install or start command is
Python can be deployed. Opt-in, never write, and it refuses outright when the
only Python on the host is a per-user install: an ACL on that path succeeds and
unblocks nothing, which is the worst of both answers.

## 0.0.0

First store release. Until it, the extension reached a customer inside the Aegis
application copy, with no version of its own; publishing it here gives it an update
cadence separate from the dashboard's.
