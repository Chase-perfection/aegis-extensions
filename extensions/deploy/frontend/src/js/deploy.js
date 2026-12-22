/**
 * Deploy page.
 *
 * One document, several panes, and the hash decides which one is on screen.
 * There is no router library and no build step here, so `location.hash` and the
 * `hashchange` event do the whole job: `#projects`, `#new`, `#github`, `#auth`,
 * `#refusals`, `#runs`, plus `#project/<id>` and `#run/<id>` for the two views
 * that address one thing. The back button works because the browser's own
 * history is what is being used.
 *
 * The rail on the left is Deploy's; the bar on top is the platform's. The gear
 * menu that used to fold setup away is gone: the rail reaches every pane
 * directly, and a menu duplicating it would be a second way to say the same
 * thing.
 */

(function () {
    'use strict';

    var readinessEl, listEl, errorEl;

    function tr(key, fallback) {
        var v = (typeof t === 'function') ? t(key) : null;
        return v && v !== key ? v : fallback;
    }

    /**
     * Strings this extension owns, merged into the core table at load.
     *
     * Added, never overwritten: a key the core already defines keeps the core's
     * wording, so a core translation fix always wins. Kept here rather than in
     * the core's translations.js so the extension ships its own copy and
     * deleting extensions/deploy/ leaves no orphan keys behind (ADR 0001).
     */
    var OWN_STRINGS = {
        en: {
            deploy_access_title: 'Access by resource',
            deploy_access_meta: '{n} declared in aegis.access.json',
            deploy_access_lead: 'Each resource opens one part of the site. It stays closed until somebody is named under it. The site administrators hold every resource without being named.',
            deploy_state_restarting: 'Restarting',
            deploy_state_stopped: 'Error',
            deploy_card_stopped: 'This application does not stay up. Aegis tried $1 times and tries again about every 15 minutes. Its own log says why it stops.',
            deploy_source_private: 'The repository and its branches are visible only to the person who connected this project.',
            deploy_build_private: 'The subfolder, the commands and the output directory are read from the repository, so only the person who connected this project changes them.',
            deploy_access_matrix: 'Who opens what',
            deploy_access_matrix_note: 'Worked out from the settings below, before you apply them.',
            deploy_access_col_who: 'Person or group',
            deploy_access_yes: 'Access',
            deploy_access_no: 'No',
            deploy_access_admin_cell: 'Every resource, as site administrator',
            deploy_access_row_admin: 'Site administrator',
            deploy_access_row_person: 'Person',
            deploy_access_row_group: 'Directory group',
            deploy_access_none: 'Nobody is named under a resource yet, so only the administrators get in.',
            deploy_access_admins: 'Administrators',
            deploy_access_admins_auto: 'automatic access',
            deploy_access_admins_none: 'Nobody is ticked Administrator above.',
            deploy_access_groups: 'Directory groups',
            deploy_access_groups_help: 'Separated by commas.',
            deploy_access_people: 'People',
            deploy_access_open: 'Open',
            deploy_access_closed: 'Closed',
            deploy_access_admins_only: 'Administrators only',
            deploy_access_person_one: 'person', deploy_access_person_many: 'people',
            deploy_access_group_one: 'group', deploy_access_group_many: 'groups',
            // Site sessions and the HTTPS rules of a protected site.
            deploy_sessions_title: 'Signed in now',
            deploy_sessions_none: 'Nobody is signed in to this site.',
            deploy_sessions_close_all: 'Close sessions',
            deploy_sessions_close: 'Close',
            deploy_sessions_close_user: 'Close the sessions of $1',
            deploy_sessions_login: 'signed in $1',
            deploy_sessions_seen: 'last seen $1',
            deploy_sessions_confirm: 'Close every session on this site? Whoever is signed in gets the login form at their next request.',
            deploy_sessions_closed: '$1 session(s) closed.',
            deploy_sessions_failed: 'Could not read or close the sessions of this site.',
            deploy_sessions_no_recheck: 'Writes are not rechecked against the group: the directory settings cannot be searched. Either the service account has no saved password, or the base DN or user filter is missing and the logon template is not a DN with {username}. Fix the directory settings.',
            deploy_auth_recheck_hint: 'A login lasts eight hours. Without this, someone removed from an allowed group keeps reading the site for the rest of it. 0 turns off this timer only: every write is still checked against the directory first. If the directory cannot be reached, reads go on and writes get 503 until it answers again.',
            deploy_auth_test_writes_refused: 'Until the directory can be searched, writes on protected sites are refused with 503.',
            deploy_auth_err_requires_tls: 'A site behind a login must be served over HTTPS. Turn HTTPS on for this site first, or give it a host name served by the HTTPS host router, then protect it.',
            deploy_tls_err_required_by_auth: 'This site is behind a login, which needs HTTPS. Switch the protection off first, then turn HTTPS off.',
            deploy_tls_err_generate_failed: 'Aegis could not create a certificate for this site. The backend log has the reason.',
            deploy_tls_auto_note: 'A login turns HTTPS on by itself, with a certificate Aegis creates.',
            deploy_tls_generated_at: 'Certificate created by Aegis and renewed automatically:',
            deploy_tls_own_at: 'Your certificate:',
            deploy_tls_download: 'Download the certificate',
            deploy_tls_download_ca: 'Download the Aegis authority',
            deploy_tls_trust_hint: 'Browsers warn until the Aegis authority is trusted on each computer. Install the downloaded file once under Trusted Root Certification Authorities, by group policy for a whole domain: it covers every site this tenant serves and every renewal.',
            deploy_tls_own: 'Use my own certificate',
            deploy_tls_own_hint: 'Full paths on the Aegis host. The site restarts on Apply and keeps its port. Clear both fields and apply to go back to a certificate Aegis creates.',
            deploy_tls_working: 'Turning HTTPS on and restarting the site.',
            deploy_ca_title: 'Trust on domain computers',
            deploy_ca_intro: 'Aegis can put its authority on every computer of the domain by group policy, through the Aegis agent of a domain controller, and keep it current when the authority is replaced. Whoever holds the authority key on this server can then vouch for any site on those computers: turn it on only if this server is protected like a domain controller.',
            deploy_ca_on: 'On: the GPO {gpo} is kept in step automatically.',
            deploy_ca_off: 'Off. The GPO {gpo} is not managed by Aegis.',
            deploy_ca_unavailable: 'This version of Aegis cannot write group policy for an extension. Update Aegis, or trust the downloaded authority by hand.',
            deploy_ca_status_queued: 'Update queued on {host}. Its agent applies it at its next check-in.',
            deploy_ca_status_done: 'The GPO holds these authorities since {at}. Computers receive them at their next group policy refresh.',
            deploy_ca_status_failed: 'The last update failed: {message}',
            deploy_ca_status_lost: 'The last update got no answer. It is sent again at the next pass.',
            deploy_ca_status_no_dc: 'No domain controller has a live Aegis agent. Install or start the agent on a domain controller.',
            deploy_ca_role_current: 'Signs the sites',
            deploy_ca_role_next: 'Successor, published ahead',
            deploy_ca_role_previous: 'Retired, still trusted for 30 days',
            deploy_ca_until: 'until {date}',
            deploy_ca_password: 'Your Aegis password',
            deploy_ca_enable: 'Distribute by group policy',
            deploy_ca_disable: 'Stop distributing',
            deploy_ca_disable_hint: 'Stopping leaves the GPO as it is: unlink or delete it in the GPO console if computers must stop trusting the authority.',
            deploy_ca_rotation: 'Replace the authority',
            deploy_ca_rotation_hint: 'Aegis does this alone: a successor is published two years before the end and signs the sites one year before, once the GPO has held it for 30 days. To do it now, prepare a successor, wait until computers have it (gpupdate), then switch.',
            deploy_ca_prepare: 'Prepare a successor',
            deploy_ca_switch: 'Switch to the successor',
            deploy_ca_switch_confirm: 'Switch now? Computers that do not hold the successor yet will warn on every site of this tenant.',
            deploy_ca_err_password_refused: 'Password refused.',
            deploy_ca_err_no_next: 'There is no successor to switch to. Prepare one first.',
            deploy_ca_err_gpo_unavailable: 'This version of Aegis cannot write group policy for an extension.',
            deploy_ca_err_generic: 'That did not work. The backend log has the reason.',
            deploy_settings_tls_required: 'This site is behind a login served over its host name, so the name cannot be removed. Switch the protection off first, or turn HTTPS on for the site itself.',
            deploy_auth_err_requires_tls_ldap: 'The directory password is never sent in clear. Use an ldaps:// address, or keep ldap:// and tick StartTLS.',
            deploy_auth_err_requires_validation: 'The directory certificate is always checked. If the controller uses a certificate Aegis does not know, use "Trust this authority" on the certificate shown after the test, then save again.',
            // Environment, migrations
            deploy_env_target_runtime: 'Live site only, never the build',
            deploy_env_runtime_hint: 'A password or a key for another server: choose "Live site only, never the build". The site\'s process reads it, the install and the build never do, and neither does a preview. To let the site reach a server on the internal network, open it in Settings, Internal network access.',
            deploy_new_migration_failed: 'A migration was refused. What SQLite said is in the console above; the version that was serving has been put back.',
            deploy_ref_migration_failed: 'A migration in that branch was refused',
            deploy_new_migrations_unsupported: 'That branch carries migrations and this Aegis is too old to play them. Update Aegis on this server, or take the migrations folder out of the branch.',
            deploy_ref_migrations_unsupported: 'This Aegis cannot play the migrations in that branch',
            deploy_stage_migrate: 'Migrations',
            // Internal network access
            deploy_egress_err_host: 'Type an IPv4 address such as 10.0.0.25, with no name and no port.',
            deploy_egress_err_port: 'The port is a number from 1 to 65535.',
            deploy_egress_err_preview: 'A preview never reaches the internal network.',
            deploy_egress_err_none: 'Nothing is open for this project. Reload the page.',
            deploy_egress_err_write: 'Aegis could not write the project record. The backend log has the detail.',
            deploy_egress_restarted: 'Done. The site restarted with the new access.',
            deploy_egress_next: 'Saved. It applies at the next deployment or start of the site.',
            deploy_egress_restart_failed: 'Saved, but the site did not restart: the previous version is still serving. Redeploy to apply it.',
            deploy_egress_title: 'Internal network access',
            deploy_egress_body: 'The site runs under an account that cannot reach the internal network. Open one server here, by address and port, when the site needs it: a business database, an internal API. Only that port of that machine opens, for the live site only. It is separate from where the site keeps its data: a site on an external database can hold one too. An address opened for the first time asks you to confirm.',
            deploy_egress_host: 'Address, e.g. 10.0.0.25',
            deploy_egress_host_label: 'Server address',
            deploy_egress_port: 'Port',
            deploy_egress_open: 'Open',
            deploy_egress_close: 'Close',
            deploy_egress_none: 'Nothing open. The site reaches the internet only.',
            deploy_egress_current: 'Open: $1',
            deploy_egress_unapproved: 'no longer approved on the server, so closed',
            deploy_egress_approve_confirm: 'No site on this server has reached $1 before. Approve this address and open it for this site? Your name is recorded with the approval.',
            deploy_egress_approve_declined: 'Nothing was opened.',
            deploy_egress_err_approval: 'Aegis could not record the approval on this server. An administrator of that machine runs the line below in PowerShell, then clicks Open again.',
            deploy_egress_close_confirm: 'Close the access to $1? The site restarts without it.',
            // Reachability
            deploy_net_title: 'Reachability',
            deploy_net_unsupported: 'This host has no firewall Aegis drives. A site answers as soon as whatever sits in front of it allows the port.',
            deploy_net_off: 'Sites answer on this machine only. From another machine the port is dropped, which a browser reports as a timeout and reads as the site being down.',
            deploy_net_off_fix: 'To open it, go to the extension store and use "Finish setup on this host" on the Deploy card. It is a decision taken on the host, not from here.',
            deploy_net_on: 'Sites are reachable from $1.',
            deploy_net_scope: 'Networks allowed',
            deploy_net_pinned: 'Set in the service environment by AEGIS_DEPLOY_FIREWALL_SCOPE, so this field cannot change it.',
            deploy_net_hint: 'LocalSubnet means the networks this machine is on: $1. Widen it for a domain that spans subnets, for example 192.168.0.0/16. Comma separated.',
            deploy_net_hint_bare: 'LocalSubnet means the networks this machine is on. Widen it for a domain that spans subnets, for example 192.168.0.0/16. Comma separated.',
            deploy_net_save: 'Apply',
            deploy_net_applied: 'Saved. Every open port was rewritten to match.',
            deploy_net_bad: 'That is not a network. Use LocalSubnet, an address, a CIDR block or a range, separated by commas.',
            deploy_net_failed: 'Aegis refused the change ($1).',
            // Host name, step by step
            deploy_hostname_steps_title: 'For $1 to open this site, two things are needed, both outside this page:',
            deploy_hostname_step_router_off: 'Shared listener: off. An administrator of this server adds AEGIS_SITES_ROUTER_PORT=80 to the Aegis service environment, opens that port in this server\'s firewall, then restarts the Aegis service.',
            deploy_hostname_step_router_on: 'Shared listener: on, port $1.',
            deploy_hostname_step_dns: 'Name resolution: a DNS record (type A) points $1 at this server, $2. On one test machine, a line in its hosts file does the same.',
            deploy_hostname_step_result: 'Then $1 opens this site. Until then, it answers on $2.',
            deploy_hostname_toast_off: 'Saved. $1 is kept for this site and starts answering once the shared listener is on: the steps are under Host name.',
            deploy_hostname_toast_on: 'Saved. $1 opens this site once a DNS record points it at this server.',
            deploy_hostname_toast_cleared: 'Name removed. The site answers on its port only.',
            deploy_domains_name_waiting: '$1, not answering yet: shared listener off',
            deploy_run_not_started: 'Not started',
            deploy_save_slow: 'Still waiting for Aegis: a deployment or a restart is holding it. This updates when it answers.',
            deploy_egress_restarting: 'Saved. The site is restarting with the new access; the previous version serves until the new one answers.',
            deploy_state_ok: 'Responding',
            deploy_state_error: 'Erroring',
            deploy_perf_verdict_active: 'Active',
            deploy_perf_verdict_declining: 'Declining',
            deploy_perf_verdict_unused: 'Unused',
            deploy_perf_visitors_tip: 'Visitors over the last 7 days',
            deploy_perf_trend_tip: '$1 visitors over the last 7 days, $2 the 7 days before',
            deploy_perf_returning: '$1 returning',
            deploy_perf_journeys: '$1 journeys',
            deploy_perf_up: '$1 up',
            deploy_perf_goal_title: 'Visitor journey',
            deploy_perf_goal_help: 'The page or call that means a visitor finished. End with * to match a prefix.',
            deploy_perf_goal_method: 'Method',
            deploy_perf_goal_path: 'Path',
            deploy_perf_goal_bad: 'That is not a path. It starts with /, and * may only end it.',
            deploy_perf_goal_saved: 'Saved. Journeys count from now on.',
            deploy_nav_performance: 'Performance',
            deploy_perf_pane_body: 'Which published sites are still used. The ones nobody opens any more come first.',
            deploy_perf_verdict_new: 'New',
            deploy_perf_col_project: 'Site',
            deploy_perf_col_verdict: 'Verdict',
            deploy_perf_col_visitors30: 'Visitors, 30 days',
            deploy_perf_col_date: 'Day',
            deploy_perf_col_visitors: 'Visitors',
            deploy_perf_col_returning: 'Returning',
            deploy_perf_col_bounce: 'Bounce',
            deploy_perf_col_journeys: 'Journeys',
            deploy_perf_col_up: 'Availability',
            deploy_perf_col_disk: 'Disk',
            deploy_perf_mb: ' MB',
            deploy_perf_back: 'All sites',
            deploy_perf_days: '$1 days',
            deploy_perf_empty: 'No data yet. Figures appear after the first visits.',
            deploy_perf_table: 'Figures by day',
            deploy_perf_chart_visitors: 'Visitors per day',
            deploy_perf_chart_bounce: 'Bounce rate',
            deploy_perf_chart_journeys: 'Finished journeys',
            deploy_perf_chart_up: 'Availability',
            deploy_perf_chart_latency: 'Response time',
            deploy_perf_chart_errors: 'Server errors (5xx)',
            deploy_perf_returning_short: 'Returning',
            deploy_perf_new_short: 'New',
            // The GitHub connection is per user, not per tenant. New keys rather
            // than new wording under the old ones: the core table keeps the old
            // wording for a key it already defines.
            deploy_mine_title: 'Your GitHub connection',
            deploy_mine_body: 'This App is yours: only you can list and deploy the repositories it reads, and each administrator connects their own. It belongs to the account that created it, and while it is private it installs only there. To read repositories owned by another account, forget it here and register one under that account. Only your App is forgotten: projects other people created keep deploying with theirs.',
            deploy_mine_forget: 'Forget my App',
            deploy_mine_connect_body: 'Aegis registers a GitHub App of its own, for you alone. You confirm it on GitHub, you choose which repositories it may read, and no personal access token is ever stored here. The App and its key are yours: no other administrator, and no other tenant on this server, can use them or see your repositories.',
            deploy_mine_missing_detail: 'Aegis registers a GitHub App of your own, so it never holds a personal access token. Use Connect GitHub below: it takes one click and a confirmation on github.com.',
            deploy_mine_registered_which: 'Registered by you: $1',
            deploy_mine_already: 'You already have a GitHub App connected. Reload the page to see it.',
            deploy_mine_not_connected: 'Connect your GitHub first.',
            deploy_mine_legacy: 'Projects created before connections were per user keep deploying with the earlier App. Its owner takes it back by connecting it by hand with a new private key.',
            deploy_mine_legacy_cta: 'Connect it by hand',
            deploy_mine_not_visible: 'That repository is not visible to your GitHub connection. If it is private, install your App on it; if the URL is wrong, check it.',
            deploy_delete_in_use: 'A file of that project is in use. Try again in a moment.'
        },
        fr: {
            deploy_access_title: 'Accès par ressource',
            deploy_access_meta: '{n} déclarées dans aegis.access.json',
            deploy_access_lead: 'Chaque ressource ouvre une partie du site. Elle reste fermée tant que personne n\'y est nommé. Les administrateurs du site les détiennent toutes, sans y être nommés.',
            deploy_state_restarting: 'Redémarrage',
            deploy_state_stopped: 'En erreur',
            deploy_source_private: 'Le dépôt et ses branches ne sont visibles que par la personne qui a relié ce projet.',
            deploy_build_private: 'Le sous-dossier, les commandes et le dossier de sortie se lisent dans le dépôt : seule la personne qui a relié ce projet les modifie.',
            deploy_card_stopped: 'Cette application ne reste pas démarrée. Aegis a essayé $1 fois et réessaie environ toutes les 15 minutes. Le journal de l\'application dit pourquoi elle s\'arrête.',
            deploy_access_matrix: 'Qui ouvre quoi',
            deploy_access_matrix_note: 'Calculé à partir des réglages ci-dessous, avant de les appliquer.',
            deploy_access_col_who: 'Personne ou groupe',
            deploy_access_yes: 'Accès',
            deploy_access_no: 'Non',
            deploy_access_admin_cell: 'Toutes les ressources, en tant qu\'administrateur du site',
            deploy_access_row_admin: 'Administrateur du site',
            deploy_access_row_person: 'Personne',
            deploy_access_row_group: 'Groupe de l\'annuaire',
            deploy_access_none: 'Personne n\'est encore nommé sous une ressource : seuls les administrateurs entrent.',
            deploy_access_admins: 'Administrateurs',
            deploy_access_admins_auto: 'accès automatique',
            deploy_access_admins_none: 'Personne n\'est coché Administrateur plus haut.',
            deploy_access_groups: 'Groupes de l\'annuaire',
            deploy_access_groups_help: 'Séparés par des virgules.',
            deploy_access_people: 'Personnes',
            deploy_access_open: 'Ouverte',
            deploy_access_closed: 'Fermée',
            deploy_access_admins_only: 'Administrateurs seulement',
            deploy_access_person_one: 'personne', deploy_access_person_many: 'personnes',
            deploy_access_group_one: 'groupe', deploy_access_group_many: 'groupes',
            // Two versions side by side: the English stays the fallback in the
            // code, only the French was missing and showed through in English.
            deploy_err_queued: 'La version précédente sert encore les visiteurs qui étaient dessus. Le dernier commit sera déployé dès qu\'elle s\'arrête, ou utilisez « Déployer maintenant ».',
            deploy_err_slot_busy: 'La version précédente sert encore les visiteurs qui étaient dessus. Réessayez, ou utilisez « Déployer maintenant ».',
            deploy_card_draining: '$1 sert encore les visiteurs qui étaient dessus, dernière activité $2.',
            deploy_card_pending: '$1 attend et sera déployé dès que la version précédente s\'arrête.',
            deploy_card_gave_up: 'Aegis a cessé de réessayer ce commit. Poussez un correctif, ou redéployez-le à la main.',
            deploy_now_cta: 'Déployer maintenant',
            deploy_run_not_started: 'Non lancé',
            deploy_save_slow: 'Aegis n\'a pas encore répondu : un déploiement ou un redémarrage l\'occupe. Ce message se met à jour dès qu\'il répond.',
            deploy_egress_restarting: 'Enregistré. Le site redémarre avec le nouvel accès ; la version précédente sert jusqu\'à ce que la nouvelle réponde.',
            deploy_toast_live: '$1 : $2 est en ligne.',
            deploy_toast_queued: '$1 : $2 attend que la version précédente ne serve plus ses visiteurs.',
            deploy_sessions_title: 'Connectés en ce moment',
            deploy_sessions_none: 'Personne n\'est connecté à ce site.',
            deploy_sessions_close_all: 'Fermer les sessions',
            deploy_sessions_close: 'Fermer',
            deploy_sessions_close_user: 'Fermer les sessions de $1',
            deploy_sessions_login: 'connecté $1',
            deploy_sessions_seen: 'vu pour la dernière fois $1',
            deploy_sessions_confirm: 'Fermer toutes les sessions de ce site ? Les personnes connectées retrouvent le formulaire de connexion à leur prochaine requête.',
            deploy_sessions_closed: '$1 session(s) fermée(s).',
            deploy_sessions_failed: 'Impossible de lire ou de fermer les sessions de ce site.',
            deploy_sessions_no_recheck: 'Les écritures ne sont pas revérifiées auprès de l\'annuaire : les réglages de l\'annuaire ne permettent pas de recherche. Soit le compte de service n\'a pas de mot de passe enregistré, soit le DN de base ou le filtre utilisateur manque et le modèle de connexion n\'est pas un DN contenant {username}. Corrigez les réglages de l\'annuaire.',
            deploy_auth_recheck_hint: 'Une connexion dure huit heures. Sans cela, une personne retirée d\'un groupe autorisé continue de lire le site jusqu\'au bout. 0 désactive seulement ce minuteur : chaque écriture reste vérifiée auprès de l\'annuaire avant de passer. Si l\'annuaire est injoignable, la lecture continue et les écritures reçoivent une erreur 503 jusqu\'à son retour.',
            deploy_auth_test_writes_refused: 'Tant que l\'annuaire ne peut pas être interrogé, les écritures sur les sites protégés sont refusées avec une erreur 503.',
            deploy_auth_err_requires_tls: 'Un site protégé par une connexion doit être servi en HTTPS. Activez d\'abord le HTTPS pour ce site, ou donnez-lui un nom d\'hôte servi par le routeur HTTPS, puis protégez-le.',
            deploy_tls_err_required_by_auth: 'Ce site est protégé par une connexion, qui exige le HTTPS. Désactivez d\'abord la protection, puis le HTTPS.',
            deploy_tls_err_generate_failed: 'Aegis n\'a pas pu créer de certificat pour ce site. Le journal du backend donne la raison.',
            deploy_tls_auto_note: 'Une connexion active le HTTPS d\'elle-même, avec un certificat créé par Aegis.',
            deploy_tls_generated_at: 'Certificat créé par Aegis et renouvelé automatiquement :',
            deploy_tls_own_at: 'Votre certificat :',
            deploy_tls_download: 'Télécharger le certificat',
            deploy_tls_download_ca: 'Télécharger l\'autorité Aegis',
            deploy_tls_trust_hint: 'Les navigateurs avertissent tant que l\'autorité Aegis n\'est pas approuvée sur chaque poste. Installez une seule fois le fichier téléchargé dans Autorités de certification racines de confiance, par stratégie de groupe pour tout un domaine : il couvre tous les sites de ce tenant et tous les renouvellements.',
            deploy_tls_own: 'Utiliser mon propre certificat',
            deploy_tls_own_hint: 'Chemins complets sur le serveur Aegis. Le site redémarre à l\'application et garde son port. Videz les deux champs et appliquez pour revenir à un certificat créé par Aegis.',
            deploy_tls_working: 'Activation du HTTPS et redémarrage du site.',
            deploy_ca_title: 'Approbation sur les postes du domaine',
            deploy_ca_intro: 'Aegis peut installer son autorité sur tous les postes du domaine par stratégie de groupe, via l\'agent Aegis d\'un contrôleur de domaine, et la tenir à jour quand l\'autorité est remplacée. Qui détient la clé de l\'autorité sur ce serveur peut alors se porter garant de n\'importe quel site sur ces postes : activez-le seulement si ce serveur est protégé comme un contrôleur de domaine.',
            deploy_ca_on: 'Activé : la GPO {gpo} est tenue à jour automatiquement.',
            deploy_ca_off: 'Désactivé. La GPO {gpo} n\'est pas gérée par Aegis.',
            deploy_ca_unavailable: 'Cette version d\'Aegis ne permet pas à une extension d\'écrire une stratégie de groupe. Mettez Aegis à jour, ou approuvez l\'autorité téléchargée à la main.',
            deploy_ca_status_queued: 'Mise à jour en file sur {host}. Son agent l\'applique à son prochain contact.',
            deploy_ca_status_done: 'La GPO contient ces autorités depuis le {at}. Les postes les reçoivent à leur prochaine actualisation des stratégies.',
            deploy_ca_status_failed: 'La dernière mise à jour a échoué : {message}',
            deploy_ca_status_lost: 'La dernière mise à jour est restée sans réponse. Elle est renvoyée au prochain passage.',
            deploy_ca_status_no_dc: 'Aucun contrôleur de domaine n\'a d\'agent Aegis actif. Installez ou démarrez l\'agent sur un contrôleur de domaine.',
            deploy_ca_role_current: 'Signe les sites',
            deploy_ca_role_next: 'Successeur, publié à l\'avance',
            deploy_ca_role_previous: 'Retirée, encore approuvée 30 jours',
            deploy_ca_until: 'jusqu\'au {date}',
            deploy_ca_password: 'Votre mot de passe Aegis',
            deploy_ca_enable: 'Distribuer par stratégie de groupe',
            deploy_ca_disable: 'Arrêter la distribution',
            deploy_ca_disable_hint: 'Arrêter laisse la GPO telle quelle : déliez-la ou supprimez-la dans la console GPO si les postes doivent cesser d\'approuver l\'autorité.',
            deploy_ca_rotation: 'Remplacer l\'autorité',
            deploy_ca_rotation_hint: 'Aegis le fait seul : un successeur est publié deux ans avant la fin et signe les sites un an avant, une fois que la GPO le contient depuis 30 jours. Pour le faire maintenant, préparez un successeur, attendez que les postes l\'aient reçu (gpupdate), puis basculez.',
            deploy_ca_prepare: 'Préparer un successeur',
            deploy_ca_switch: 'Basculer sur le successeur',
            deploy_ca_switch_confirm: 'Basculer maintenant ? Les postes qui n\'ont pas encore reçu le successeur afficheront un avertissement sur tous les sites de ce tenant.',
            deploy_ca_err_password_refused: 'Mot de passe refusé.',
            deploy_ca_err_no_next: 'Aucun successeur vers lequel basculer. Préparez-en un d\'abord.',
            deploy_ca_err_gpo_unavailable: 'Cette version d\'Aegis ne permet pas à une extension d\'écrire une stratégie de groupe.',
            deploy_ca_err_generic: 'Cela n\'a pas marché. Le journal du backend donne la raison.',
            deploy_settings_tls_required: 'Ce site est protégé par une connexion servie via son nom d\'hôte : le nom ne peut pas être retiré. Désactivez d\'abord la protection, ou activez le HTTPS sur le site lui-même.',
            deploy_auth_err_requires_tls_ldap: 'Le mot de passe de l\'annuaire n\'est jamais envoyé en clair. Utilisez une adresse ldaps://, ou gardez ldap:// et cochez StartTLS.',
            deploy_auth_err_requires_validation: 'Le certificat de l\'annuaire est toujours vérifié. Si le contrôleur utilise un certificat qu\'Aegis ne connaît pas, utilisez « Faire confiance à cette autorité » sur le certificat affiché après le test, puis enregistrez de nouveau.',
            // Environment, migrations
            deploy_env_target_runtime: 'Site en ligne uniquement, jamais le build',
            deploy_env_runtime_hint: 'Un mot de passe ou une clé pour un autre serveur : choisissez « Site en ligne uniquement, jamais le build ». Le processus du site la lit, l\'installation et le build ne la lisent jamais, ni un aperçu. Pour que le site atteigne un serveur du réseau interne, ouvrez-le dans Réglages, Accès au réseau interne.',
            deploy_new_migration_failed: 'Une migration a été refusée. Le message de SQLite est dans la console ci-dessus ; la version qui était en ligne a été remise.',
            deploy_ref_migration_failed: 'Une migration de cette branche a été refusée',
            deploy_new_migrations_unsupported: 'Cette branche contient des migrations et cette version d\'Aegis est trop ancienne pour les jouer. Mettez Aegis à jour sur ce serveur, ou retirez le dossier de migrations de la branche.',
            deploy_ref_migrations_unsupported: 'Cette version d\'Aegis ne peut pas jouer les migrations de cette branche',
            deploy_stage_migrate: 'Migrations',
            // Internal network access
            deploy_egress_err_host: 'Saisissez une adresse IPv4 comme 10.0.0.25, sans nom et sans port.',
            deploy_egress_err_port: 'Le port est un nombre de 1 à 65535.',
            deploy_egress_err_preview: 'Un aperçu n\'atteint jamais le réseau interne.',
            deploy_egress_err_none: 'Rien n\'est ouvert pour ce projet. Rechargez la page.',
            deploy_egress_err_write: 'Aegis n\'a pas pu écrire la fiche du projet. Le détail est dans le journal du backend.',
            deploy_egress_restarted: 'Terminé. Le site a redémarré avec le nouvel accès.',
            deploy_egress_next: 'Enregistré. Il s\'applique au prochain déploiement ou au prochain démarrage du site.',
            deploy_egress_restart_failed: 'Enregistré, mais le site n\'a pas redémarré : la version précédente est toujours en ligne. Redéployez pour l\'appliquer.',
            deploy_egress_title: 'Accès au réseau interne',
            deploy_egress_body: 'Le site tourne sous un compte qui ne peut pas atteindre le réseau interne. Ouvrez ici un serveur, par adresse et port, quand le site en a besoin : une base de données métier, une API interne. Seul ce port de cette machine s\'ouvre, pour le site en ligne uniquement. C\'est distinct de l\'endroit où le site garde ses données : un site sur une base externe peut aussi en avoir un. Une adresse ouverte pour la première fois demande une confirmation.',
            deploy_egress_host: 'Adresse, par ex. 10.0.0.25',
            deploy_egress_host_label: 'Adresse du serveur',
            deploy_egress_port: 'Port',
            deploy_egress_open: 'Ouvrir',
            deploy_egress_close: 'Fermer',
            deploy_egress_none: 'Rien d\'ouvert. Le site n\'atteint que internet.',
            deploy_egress_current: 'Ouvert : $1',
            deploy_egress_unapproved: 'n\'est plus approuvé sur le serveur, donc fermé',
            deploy_egress_approve_confirm: 'Aucun site de ce serveur n\'a encore atteint $1. Approuver cette adresse et l\'ouvrir pour ce site ? Votre nom est enregistré avec l\'approbation.',
            deploy_egress_approve_declined: 'Rien n\'a été ouvert.',
            deploy_egress_err_approval: 'Aegis n\'a pas pu enregistrer l\'approbation sur ce serveur. Un administrateur de cette machine exécute la ligne ci-dessous dans PowerShell, puis clique de nouveau sur Ouvrir.',
            deploy_egress_close_confirm: 'Fermer l\'accès à $1 ? Le site redémarre sans lui.',
            // Reachability
            deploy_net_title: 'Accessibilité réseau',
            deploy_net_unsupported: 'Cet hôte n\'a pas de pare-feu piloté par Aegis. Un site répond dès que ce qui se trouve devant lui autorise le port.',
            deploy_net_off: 'Les sites répondent sur cette machine uniquement. Depuis une autre machine, le port est bloqué : un navigateur l\'affiche comme un délai dépassé et croit que le site est en panne.',
            deploy_net_off_fix: 'Pour l\'ouvrir, allez dans le catalogue des extensions et utilisez « Terminer l\'installation sur cet hôte » sur la carte Deploy. C\'est une décision prise sur l\'hôte, pas d\'ici.',
            deploy_net_on: 'Les sites sont accessibles depuis $1.',
            deploy_net_scope: 'Réseaux autorisés',
            deploy_net_pinned: 'Défini dans l\'environnement du service par AEGIS_DEPLOY_FIREWALL_SCOPE : ce champ ne peut pas le modifier.',
            deploy_net_hint: 'LocalSubnet désigne les réseaux sur lesquels se trouve cette machine : $1. Élargissez-le pour un domaine qui couvre plusieurs sous-réseaux, par exemple 192.168.0.0/16. Séparés par des virgules.',
            deploy_net_hint_bare: 'LocalSubnet désigne les réseaux sur lesquels se trouve cette machine. Élargissez-le pour un domaine qui couvre plusieurs sous-réseaux, par exemple 192.168.0.0/16. Séparés par des virgules.',
            deploy_net_save: 'Appliquer',
            deploy_net_applied: 'Enregistré. Tous les ports ouverts ont été réécrits en conséquence.',
            deploy_net_bad: 'Ce n\'est pas un réseau. Utilisez LocalSubnet, une adresse, un bloc CIDR ou une plage, séparés par des virgules.',
            deploy_net_failed: 'Aegis a refusé la modification ($1).',
            // Nom d'hôte, étape par étape
            deploy_hostname_steps_title: 'Pour que $1 ouvre ce site, il faut deux choses, toutes deux en dehors de cette page :',
            deploy_hostname_step_router_off: 'Écouteur partagé : éteint. Un administrateur de ce serveur ajoute AEGIS_SITES_ROUTER_PORT=80 à l\'environnement du service Aegis, ouvre ce port dans le pare-feu de ce serveur, puis redémarre le service Aegis.',
            deploy_hostname_step_router_on: 'Écouteur partagé : allumé, port $1.',
            deploy_hostname_step_dns: 'Résolution du nom : un enregistrement DNS (type A) fait pointer $1 vers ce serveur, $2. Sur un seul poste de test, une ligne dans son fichier hosts fait la même chose.',
            deploy_hostname_step_result: 'Ensuite, $1 ouvre ce site. D\'ici là, il répond sur $2.',
            deploy_hostname_toast_off: 'Enregistré. $1 est réservé à ce site et répondra dès que l\'écouteur partagé sera allumé : les étapes sont sous Nom d\'hôte.',
            deploy_hostname_toast_on: 'Enregistré. $1 ouvrira ce site dès qu\'un enregistrement DNS le fera pointer vers ce serveur.',
            deploy_hostname_toast_cleared: 'Nom retiré. Le site répond sur son port uniquement.',
            deploy_domains_name_waiting: '$1, ne répond pas encore : écouteur partagé éteint',
            deploy_state_ok: 'Répond',
            deploy_state_error: 'En erreur',
            deploy_perf_verdict_active: 'Actif',
            deploy_perf_verdict_declining: 'En baisse',
            deploy_perf_verdict_unused: 'Inutilisé',
            deploy_perf_visitors_tip: 'Visiteurs des 7 derniers jours',
            deploy_perf_trend_tip: '$1 visiteurs sur les 7 derniers jours, $2 les 7 jours précédents',
            deploy_perf_returning: '$1 reviennent',
            deploy_perf_journeys: '$1 parcours',
            deploy_perf_up: '$1 dispo',
            deploy_perf_goal_title: 'Parcours visiteur',
            deploy_perf_goal_help: 'La page ou l\'appel qui signifie qu\'un visiteur a terminé. Terminez par * pour accepter un préfixe.',
            deploy_perf_goal_method: 'Méthode',
            deploy_perf_goal_path: 'Chemin',
            deploy_perf_goal_bad: 'Ce n\'est pas un chemin. Il commence par /, et * ne peut que le terminer.',
            deploy_perf_goal_saved: 'Enregistré. Les parcours sont comptés à partir de maintenant.',
            deploy_nav_performance: 'Performance',
            deploy_perf_pane_body: 'Les sites publiés encore utilisés. Ceux que plus personne n\'ouvre passent en premier.',
            deploy_perf_verdict_new: 'Nouveau',
            deploy_perf_col_project: 'Site',
            deploy_perf_col_verdict: 'Verdict',
            deploy_perf_col_visitors30: 'Visiteurs, 30 jours',
            deploy_perf_col_date: 'Jour',
            deploy_perf_col_visitors: 'Visiteurs',
            deploy_perf_col_returning: 'Reviennent',
            deploy_perf_col_bounce: 'Rebond',
            deploy_perf_col_journeys: 'Parcours',
            deploy_perf_col_up: 'Disponibilité',
            deploy_perf_col_disk: 'Disque',
            deploy_perf_mb: ' Mo',
            deploy_perf_back: 'Tous les sites',
            deploy_perf_days: '$1 jours',
            deploy_perf_empty: 'Pas encore de données. Les chiffres apparaissent après les premières visites.',
            deploy_perf_table: 'Chiffres par jour',
            deploy_perf_chart_visitors: 'Visiteurs par jour',
            deploy_perf_chart_bounce: 'Taux de rebond',
            deploy_perf_chart_journeys: 'Parcours complétés',
            deploy_perf_chart_up: 'Disponibilité',
            deploy_perf_chart_latency: 'Temps de réponse',
            deploy_perf_chart_errors: 'Erreurs serveur (5xx)',
            deploy_perf_returning_short: 'Reviennent',
            deploy_perf_new_short: 'Nouveaux',
            deploy_mine_title: 'Votre connexion GitHub',
            deploy_mine_body: 'Cette App est la vôtre : vous seul listez et déployez les dépôts qu\'elle lit, et chaque administrateur connecte la sienne. Elle appartient au compte qui l\'a créée et, tant qu\'elle est privée, ne s\'installe que là. Pour lire les dépôts d\'un autre compte, oubliez-la ici et enregistrez-en une sous ce compte. Seule votre App est oubliée : les projets créés par d\'autres continuent de se déployer avec la leur.',
            deploy_mine_forget: 'Oublier mon App',
            deploy_mine_connect_body: 'Aegis enregistre une App GitHub rien que pour vous. Vous la confirmez sur GitHub, vous choisissez les dépôts qu\'elle peut lire, et aucun jeton d\'accès personnel n\'est jamais stocké ici. L\'App et sa clé sont les vôtres : aucun autre administrateur, aucun autre tenant de ce serveur ne peut les utiliser ni voir vos dépôts.',
            deploy_mine_missing_detail: 'Aegis enregistre une App GitHub rien que pour vous, donc il ne détient jamais de jeton d\'accès personnel. Utilisez Connecter GitHub ci-dessous : un clic et une confirmation sur github.com.',
            deploy_mine_registered_which: 'Enregistrée par vous : $1',
            deploy_mine_already: 'Vous avez déjà une App GitHub connectée. Rechargez la page pour la voir.',
            deploy_mine_not_connected: 'Connectez d\'abord votre GitHub.',
            deploy_mine_legacy: 'Les projets créés avant que les connexions soient par utilisateur continuent de se déployer avec l\'App précédente. Son propriétaire la reprend en la connectant à la main avec une nouvelle clé privée.',
            deploy_mine_legacy_cta: 'La connecter à la main',
            deploy_mine_not_visible: 'Votre connexion GitHub ne voit pas ce dépôt. S\'il est privé, installez-y votre App ; si l\'URL est fausse, corrigez-la.',
            deploy_delete_in_use: 'Un fichier de ce projet est en cours d\'utilisation. Réessayez dans un instant.'
        }
    };
    (function mergeOwnStrings() {
        var table = window.translations;
        if (!table) return;
        Object.keys(OWN_STRINGS).forEach(function (lang) {
            var target = table[lang] || (table[lang] = {});
            Object.keys(OWN_STRINGS[lang]).forEach(function (k) {
                if (!(k in target)) target[k] = OWN_STRINGS[lang][k];
            });
        });
    })();

    /** `n` followed by the singular or plural word, both translated. */
    function counted(n, oneKey, manyKey) {
        var en = OWN_STRINGS.en;
        return n + ' ' + (n === 1 ? tr(oneKey, en[oneKey]) : tr(manyKey, en[manyKey]));
    }

    function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }

    /**
     * Writes a refusal on a project card, under its buttons.
     *
     * Into the padded body, not the card: appended to the card itself the line
     * sat flush against its edge, below the body, and the card's rounded,
     * clipped corner cut into it. An error line the card already shows (a last
     * failure) is reused, so the card never carries two.
     */
    function cardError(card, msg) {
        var line = card.querySelector('.dep-card-error') || el('p', 'dep-card-error', '');
        line.textContent = msg;
        (card.querySelector('.dep-card-body') || card).appendChild(line);
    }

    var NS = 'http://www.w3.org/2000/svg';

    /**
     * An icon, drawn rather than written.
     *
     * `el()` cannot build these: an SVG child created with createElement lands
     * in the HTML namespace and renders as nothing. A glyph or an emoji would
     * have been shorter and is ruled out by the house style.
     */
    function icon(paths, options) {
        var svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', (options && options.width) || '2');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        paths.forEach(function (d) {
            var p = document.createElementNS(NS, 'path');
            p.setAttribute('d', d);
            svg.appendChild(p);
        });
        return svg;
    }

    function lockIcon() {
        var svg = icon(['M8 11V7a4 4 0 0 1 8 0v4']);
        var body = document.createElementNS(NS, 'rect');
        body.setAttribute('x', '4');
        body.setAttribute('y', '11');
        body.setAttribute('width', '16');
        body.setAttribute('height', '10');
        body.setAttribute('rx', '2');
        svg.insertBefore(body, svg.firstChild);
        return svg;
    }

    /** A bin, for the one control on this page that destroys something. */
    function binIcon() {
        return icon([
            'M3 6h18',
            'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6',
            'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'
        ]);
    }

    function showError(detail) {
        if (!errorEl) return;
        errorEl.textContent = tr('deploy_load_failed', 'Could not load the deploy status. Reload the page.');
        errorEl.hidden = false;
        console.error('[Deploy] status load failed:', detail);
    }

    /** Whether this session may deploy. Set by `loadMe`, read by every button. */
    var isAdmin = false;

    /** The registered App, from the status call. Read when linking to GitHub. */
    var appInfo = null;
    /** What /api/deploy/status said about who can reach a site. */
    var networkInfo = null;

    /** The last project list the server sent, so a pane can repaint without refetching. */
    var projects = [];

    // --- Panes and the hash -----------------------------------------------

    var PANES = ['projects', 'new', 'console', 'project', 'runs', 'env', 'domains', 'usage', 'performance', 'github', 'auth', 'refusals'];

    /** Which rail entry lights up for a pane that has no entry of its own. */
    var RAIL_FOR = { console: 'runs', project: 'projects', new: 'projects' };

    function paneEl(name) {
        return document.querySelector('.dep-pane[data-pane="' + name + '"]');
    }

    /**
     * `#project/site-a/env` -> `{ name: 'project', arg: 'site-a', sub: 'env' }`.
     *
     * Three segments at most, and the third only means anything to the project
     * page. A run id can contain no slash (`RUN_ID_RE`) and a project id can
     * contain no slash either (`PROJECT_ID_RE`), so splitting on the second one
     * cannot cut an id in half.
     */
    function readHash() {
        var raw = (window.location.hash || '').replace(/^#/, '');
        var cut = raw.indexOf('/');
        var name = cut === -1 ? raw : raw.slice(0, cut);
        var rest = cut === -1 ? '' : raw.slice(cut + 1);
        var split = rest.indexOf('/');
        var arg = split === -1 ? rest : rest.slice(0, split);
        var sub = split === -1 ? '' : rest.slice(split + 1);
        return {
            name: PANES.indexOf(name) === -1 ? 'projects' : name,
            arg: decodeURIComponent(arg),
            sub: decodeURIComponent(sub)
        };
    }

    function showPane(name) {
        PANES.forEach(function (p) {
            var node = paneEl(p);
            if (node) node.hidden = p !== name;
        });
        var lit = RAIL_FOR[name] || name;
        var links = document.querySelectorAll('.dep-side-link');
        for (var i = 0; i < links.length; i++) {
            links[i].classList.toggle('is-current', links[i].getAttribute('data-pane') === lit);
        }
        // A pane the reader arrives at from the bottom of a long one should
        // start at its own top.
        var scroller = document.querySelector('.main-content');
        if (scroller) scroller.scrollTop = 0;
    }

    /**
     * Reads the hash and paints whatever it names.
     *
     * Every pane except the two addressed ones is already in the document, so
     * routing is mostly showing and hiding. The addressed ones fetch first,
     * because the id in the hash may be one this session has never loaded: a
     * link pasted from a colleague, or a reload of the console.
     */
    function route() {
        var at = readHash();
        showPane(at.name);
        stopRunPolling();

        if (at.name === 'console') return openConsole(at.arg);
        if (at.name === 'project') return renderDetail(at.arg, at.sub);
        if (at.name === 'runs') return loadRuns();
        if (at.name === 'env') return renderEnvPane();
        if (at.name === 'domains') return renderDomainsPane();
        if (at.name === 'usage') return renderUsagePane();
        if (at.name === 'performance') return renderPerformancePane(true);
        if (at.name === 'auth' && !authLoaded) return loadAuth();
        if (at.name === 'refusals') return renderRefusals();
        return undefined;
    }

    function goTo(hash) {
        if (window.location.hash === '#' + hash) return route();
        window.location.hash = hash;
        return undefined;
    }

    // --- Small shared pieces ----------------------------------------------

    // An unknown API path falls through to the SPA and answers 200 text/html,
    // so the content-type gets checked before parsing. Every deploy route
    // answers JSON, including its refusals (503 not enabled, 409 not
    // connected), so the body is always parsed and the caller reads `success`.
    // A non-JSON body means the request never reached the extension, and the
    // usual cause is a backend not restarted since the route was added.
    function readJson(r, path) {
        var type = r.headers.get('content-type') || '';
        if (type.indexOf('application/json') === -1) {
            throw new Error(path + ' answered ' + r.status + ' ' +
                (type || 'no content-type') + ' instead of JSON. Restart the backend.');
        }
        return r.json();
    }

    /** A relative time in words. Both consoles and cards ask the same question. */
    function ago(at) {
        if (!at) return '';
        var mins = Math.floor((Date.now() - at) / 60000);
        if (mins < 1) return tr('deploy_ago_now', 'moments ago');
        if (mins < 60) return tr('deploy_ago_mins', '$1 min ago').replace('$1', mins);
        var hours = Math.floor(mins / 60);
        if (hours < 24) return tr('deploy_ago_hours', '$1 h ago').replace('$1', hours);
        return tr('deploy_ago_days', '$1 d ago').replace('$1', Math.floor(hours / 24));
    }

    /** mm:ss. A build is read in seconds, and a clock time makes the reader subtract. */
    function elapsed(from, to) {
        var secs = Math.max(0, Math.floor(((to || Date.now()) - from) / 1000));
        var mins = Math.floor(secs / 60);
        return String(mins).padStart(2, '0') + ':' + String(secs % 60).padStart(2, '0');
    }

    function clock(ms) {
        return (ms / 1000).toFixed(1) + ' s';
    }

    /**
     * Deploy's state names onto the design system's StatusChip vocabulary
     * (core `agStatus`, ag-loader.css): a line glyph plus the word, no dot.
     * Callers keep speaking Deploy; only this table knows the other side.
     */
    var AG_KIND = {
        live: 'live', running: 'running', failed: 'error', down: 'error',
        restarting: 'running', stopped: 'error',
        responding: 'live', erroring: 'error',
        idle: 'inactive', published: 'active', cancelled: 'stopped',
        pending: 'queued', done: 'active',
        ok: 'active', todo: 'update', blocked: 'error'
    };

    function agKind(kind) {
        return AG_KIND[kind] || 'inactive';
    }

    function fromHtml(html) {
        var tpl = document.createElement('template');
        tpl.innerHTML = html;
        return tpl.content.firstElementChild;
    }

    /**
     * A state as a chip: glyph and word. A core older than the StatusChip has
     * no agStatus; the word alone is still right there, so it gets that.
     */
    function pill(kind, label) {
        if (typeof window.agStatus !== 'function') return el('span', 'ag-status', label);
        return fromHtml(window.agStatus(agKind(kind), label));
    }

    /**
     * The glyph alone, for a row whose own label already says what it is (a
     * readiness line, a build stage). The wrapper carries the colour class.
     */
    function statusMark(cls, kind) {
        var k = agKind(kind);
        var glyph = typeof window.agStatusGlyph === 'function' ? window.agStatusGlyph(k) : '';
        return fromHtml('<span class="' + cls + ' ag-status-' + k + '">' + glyph + '</span>');
    }

    /** Puts a fresh chip in a static slot of the page, replacing the last one. */
    function setPill(slot, kind, label) {
        slot.textContent = '';
        slot.appendChild(pill(kind, label));
    }

    /**
     * One label/value row, appended to `container` when there is a value to
     * show. `value` is a string (wrapped in a `dep-meta-value` span, and
     * skipped when falsy) or an already-built node (appended as-is, never
     * skipped: the caller decided it belongs, e.g. a link or a pill).
     */
    function metaRow(container, rowClass, key, value) {
        if (!value) return;
        var r = el('div', rowClass);
        r.appendChild(el('span', 'dep-meta-key', key));
        r.appendChild(value.nodeType ? value : el('span', 'dep-meta-value', value));
        container.appendChild(r);
    }

    /**
     * The state of a project, as one word.
     *
     * A project that published something and later failed is still live: the
     * previous version is on the port, and the failure is about the last
     * attempt. Saying "failed" there would send the operator looking for a site
     * that is down when it is not.
     */
    function projectState(p) {
        if (runningFor(p.id)) return 'running';
        // Published, and the port never opened. Another program holds it, or the
        // certificate of an HTTPS site could not be read. Saying Live here is
        // what sent an operator to debug a site that was never listening.
        if (p.lastSha && p.serving === false) return 'down';
        // The port is open and no process is behind it: visitors get a 503.
        if (p.lastSha && p.runtime === 'node' && p.running === false) {
            return p.relaunch && p.relaunch.attempts <= 3 ? 'restarting' : 'stopped';
        }
        // The minute probe, once it has run: whether the site answers, which
        // is what Live never said. Before the first probe, Live as before.
        if (p.lastSha && p.health) return p.health.ok ? 'responding' : 'erroring';
        if (p.lastSha) return 'live';
        if (p.lastError) return 'failed';
        return 'idle';
    }

    function stateLabel(state) {
        if (state === 'live') return tr('deploy_state_live', 'Live');
        if (state === 'responding') return tr('deploy_state_ok', 'Responding');
        if (state === 'erroring') return tr('deploy_state_error', 'Erroring');
        if (state === 'running') return tr('deploy_state_building', 'Building');
        if (state === 'failed') return tr('deploy_state_failed', 'Failed');
        if (state === 'down') return tr('deploy_state_down', 'Port closed');
        if (state === 'restarting') return tr('deploy_state_restarting', 'Restarting');
        if (state === 'stopped') return tr('deploy_state_stopped', 'Error');
        return tr('deploy_state_idle', 'Not published');
    }

    /**
     * The card's thumbnail: what a visitor sees first on that site.
     *
     * The backend photographs the page after every deployment, promote and
     * rollback (`shots.js`), so this only has to decide whether there is a
     * picture yet. There is not, for a site that has never published, on a host
     * with no Chromium, and for the moment between a deploy finishing and the
     * capture behind it completing — all of which keep the neutral plate.
     *
     * `deployedAt` rides along as the query so a redeployed site shows its new
     * first screen. The file is replaced in place, so without it the browser
     * would keep serving its copy of the release that is no longer on the port.
     *
     * This used to paint a gradient seeded from the project name — two dark
     * stops at 22% and 12% lightness — drawn for the near-black skin this page
     * used to wear.
     */
    function artFor(project) {
        var art = el('div', 'dep-card-art');
        if (!project || !project.hasPreview) return art;

        var img = document.createElement('img');
        img.className = 'dep-card-shot';
        img.alt = '';
        // Decorative: the project name is right below it, so a screen reader
        // announcing "screenshot of X" would say the name twice.
        img.setAttribute('aria-hidden', 'true');
        img.loading = 'lazy';
        img.src = window.tenantPrefix() + '/api/deploy/projects/' +
            encodeURIComponent(project.id) + '/preview.png?v=' + (project.deployedAt || 0);
        // A capture deleted by hand, or a 404 racing a fresh project, leaves
        // the plate rather than a broken-image glyph.
        img.addEventListener('error', function () { img.remove(); });
        art.appendChild(img);
        return art;
    }

    /**
     * The site's favicon, beside its name on the card.
     *
     * The icon the login page shows in its corner and the browser tab shows
     * once in (`siteIcon.js`), or the first letter of the name when the site
     * declares none. Only for a site that has published: before that there are
     * no files to read it from. `deployedAt` stamps it for the same reason it
     * stamps the thumbnail.
     */
    function iconFor(project) {
        if (!project || !project.lastSha) return null;
        var img = document.createElement('img');
        img.className = 'dep-card-icon';
        // Decorative: the name it sits beside says the same thing.
        img.alt = '';
        img.setAttribute('aria-hidden', 'true');
        img.width = 16;
        img.height = 16;
        img.src = window.tenantPrefix() + '/api/deploy/projects/' +
            encodeURIComponent(project.id) + '/icon?v=' + (project.deployedAt || 0);
        img.addEventListener('error', function () { img.remove(); });
        return img;
    }

    // --- Readiness ---------------------------------------------------------

    /**
     * One readiness row: a state, a sentence, what to run, and a footnote.
     *
     * `fix` takes a string or an array of them, and each entry renders as its
     * own chip. The reader of this page often has no shell on the host and
     * forwards these lines to whoever does, so a chip holds one command they
     * can copy whole. Naming only the variable, as this row used to, left them
     * to guess the shell, the elevation and the restart.
     */
    function row(state, label, detail, fix, note) {
        var wrap = el('div', 'dep-row dep-' + state);
        wrap.appendChild(statusMark('dep-row-mark', state));
        var body = el('div', 'dep-row-body');
        body.appendChild(el('span', 'dep-row-label', label));
        if (detail) body.appendChild(el('span', 'dep-row-detail', detail));
        var fixes = Array.isArray(fix) ? fix : (fix ? [fix] : []);
        for (var i = 0; i < fixes.length; i++) {
            body.appendChild(el('code', 'dep-row-fix', fixes[i]));
        }
        if (note) body.appendChild(el('span', 'dep-row-note', note));
        wrap.appendChild(body);
        return wrap;
    }

    function renderReadiness(s) {
        readinessEl.textContent = '';

        if (!s.enabled) {
            readinessEl.appendChild(row(
                'blocked',
                tr('deploy_off_label', 'Deploy is switched off on this server'),
                tr('deploy_off_detail', 'Building a repository runs its code on this machine, so only an administrator on the host can turn it on.')
                    + ' '
                    + tr('deploy_off_how', 'Install Deploy from the extension store, then restart the Aegis service and reload this page. There is nothing to tick: the install grants the host opt-in, because choosing to install the extension is the permission. Setting the variable by hand does not work: Windows caches a service environment at boot, so setx would only take effect after a reboot.'),
                // No command line. The installer stages no extensions at all, so
                // re-running it grants nothing; what grants the opt-in is the
                // store install, which writes the service's own environment and
                // asks for a restart. Nothing here for an operator to type.
                [],
                tr('deploy_off_dev', 'scripts/start-dashboard.ps1 switches Deploy on for its own window, so it needs none of the above. If you started the dashboard that way and are still reading this, AEGIS_DEPLOY_ENABLED is set to something other than "1" in that window: clear it, or set it to "1".')
            ));
            return false;
        }
        readinessEl.appendChild(row(
            'ok',
            tr('deploy_on_label', 'Deploy is enabled on this server'),
            '', ''
        ));

        if (s.github && s.github.connected) {
            // Kept rather than appended and forgotten: `markGithubRow` turns it
            // amber when the installations call comes back empty, which is the
            // one thing this status cannot know on its own.
            var ghRow = row(
                'ok',
                tr('deploy_gh_label', 'GitHub App registered'),
                s.github.slug || ('app ' + s.github.appId),
                ''
            );
            ghRow.id = 'deploy-readiness-github';
            readinessEl.appendChild(ghRow);
        } else {
            readinessEl.appendChild(row(
                'todo',
                tr('deploy_gh_missing_label', 'No GitHub App yet'),
                tr('deploy_mine_missing_detail', 'Aegis registers a GitHub App of your own, so it never holds a personal access token. Use Connect GitHub below: it takes one click and a confirmation on github.com.'),
                ''
            ));
        }

        if (s.detection === 'webhook') {
            readinessEl.appendChild(row(
                'ok',
                tr('deploy_webhook_label', 'GitHub can reach this server'),
                tr('deploy_webhook_detail', 'A push is picked up in a second or two.'),
                s.webhookUrl || ''
            ));
        } else if (s.github && s.github.connected) {
            // The App is already registered, so the manual form below is gone and
            // pointing at it would send the operator looking for nothing. Polling
            // is a supported detection path, not an unfinished step: green dot.
            readinessEl.appendChild(row(
                'ok',
                tr('deploy_poll_ok_label', 'Pushes picked up by polling'),
                tr('deploy_poll_ok_detail', 'GitHub cannot reach this server, so Aegis checks the branch every 20 seconds. Cloning goes over outbound HTTPS. Nothing to set up here.'),
                ''
            ));
        } else {
            readinessEl.appendChild(row(
                'todo',
                tr('deploy_poll_label', 'GitHub cannot reach this server'),
                tr('deploy_poll_detail', 'Pushes get picked up by polling the branch instead of by webhook. Registering the App is unaffected: GitHub only needs your browser to come back here, not to reach this server itself. Cloning works either way, over outbound HTTPS.'),
                ''
            ));
        }
        return true;
    }

    // --- GitHub connection ------------------------------------------------

    /**
     * Submits the manifest to GitHub as a real form POST.
     *
     * GitHub reads the App manifest from a form field, not from a JSON body or
     * a query string, so this builds a form and submits it. That also means the
     * operator leaves Aegis and comes back through the redirect, which is the
     * point: the App is created under their account, with their confirmation.
     */
    function submitManifest(action, manifest) {
        var form = document.createElement('form');
        form.method = 'POST';
        form.action = action;
        var field = document.createElement('input');
        field.type = 'hidden';
        field.name = 'manifest';
        field.value = JSON.stringify(manifest);
        form.appendChild(field);
        document.body.appendChild(form);
        form.submit();
    }

    function manualNote(msg) {
        var note = document.getElementById('deploy-manual-note');
        if (!note) return;
        note.textContent = msg;
        note.hidden = !msg;
    }

    // Each refusal names the field to fix. "Could not save" would send the
    // operator back to GitHub to re-read a page that was never the problem.
    var MANUAL_ERRORS = {
        bad_app_id: ['deploy_manual_bad_id', 'The App ID is the number on the App page, digits only.'],
        bad_private_key: ['deploy_manual_bad_key', 'That is not a private key. Paste the whole .pem file, including the BEGIN and END lines.'],
        github_rejected_credentials: ['deploy_manual_rejected', 'GitHub refused these credentials. Check the App ID, and generate a fresh key if the old one was deleted.'],
        app_id_key_mismatch: ['deploy_manual_mismatch', 'That key belongs to a different App than the ID you entered.'],
        github_already_connected: ['deploy_mine_already', 'You already have a GitHub App connected. Reload the page to see it.'],
        github_unreachable: ['deploy_manual_unreachable', 'Aegis could not reach github.com. Check outbound HTTPS from this server.']
    };

    function submitManual(btn) {
        var idEl = document.getElementById('deploy-manual-appid');
        var keyEl = document.getElementById('deploy-manual-key');
        btn.disabled = true;
        manualNote('');
        var status = 0;
        window.api('/api/deploy/github/app/manual', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ appId: idEl.value, privateKey: keyEl.value })
        })
            .then(function (r) { status = r.status; return readJson(r, 'app/manual'); })
            .then(function (data) {
                if (data && data.success) {
                    // The key is a credential and the operator has no reason to
                    // keep it on screen once it is stored.
                    keyEl.value = '';
                    manualNote(tr('deploy_manual_ok', 'GitHub App connected. Reloading.'));
                    return window.location.reload();
                }
                btn.disabled = false;
                var entry = MANUAL_ERRORS[data && data.error];
                if (entry) return manualNote(tr(entry[0], entry[1]));
                if (status === 403) {
                    return manualNote(tr('deploy_connect_admin_only',
                        'Only an administrator can connect GitHub.'));
                }
                throw new Error('app/manual refused with ' + status);
            })
            .catch(function (e) {
                btn.disabled = false;
                manualNote(tr('deploy_manual_failed', 'Could not save the App. Try again.'));
                console.error('[Deploy] manual registration failed:', e);
            });
    }

    function connectNote(msg) {
        var note = document.getElementById('deploy-connect-note');
        if (!note) return;
        note.textContent = msg;
        note.hidden = !msg;
    }

    function startConnect(btn) {
        btn.disabled = true;
        connectNote('');
        var status = 0;
        var ownerField = document.getElementById('deploy-connect-owner');
        window.api('/api/deploy/github/app/register-start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ owner: ownerField ? ownerField.value.trim() : '' })
        })
            .then(function (r) { status = r.status; return readJson(r, 'register-start'); })
            .then(function (data) {
                if (data && data.success) return submitManifest(data.action, data.manifest);
                // The button is visible to everyone, because hiding it would
                // leave a non-admin wondering where the feature went. The
                // backend is the check; this only explains the refusal.
                if (status === 403) {
                    btn.disabled = false;
                    return connectNote(tr('deploy_connect_admin_only',
                        'Only an administrator can connect GitHub.'));
                }
                // Named rather than left to the generic failure: the operator
                // typed this one, and it is the only field on the card.
                if (status === 400 && data && data.error === 'bad_owner') {
                    btn.disabled = false;
                    return connectNote(tr('deploy_connect_bad_owner',
                        'That is not a GitHub organisation name. Leave the field empty to use your own account.'));
                }
                throw new Error('register-start refused with ' + status);
            })
            .catch(function (e) {
                btn.disabled = false;
                connectNote(tr('deploy_connect_failed', 'Could not start the GitHub connection.'));
                console.error('[Deploy] register-start failed:', e);
            });
    }

    function reuseNote(msg) {
        var note = document.getElementById('deploy-reuse-note');
        if (!note) return;
        note.textContent = msg;
        note.hidden = !msg;
    }

    /**
     * Points the operator at the App a previous setup already registered.
     *
     * A link to click and not a `window.open`: the address arrives after a
     * fetch, and a popup opened outside the click is what browsers block. The
     * pair then goes through the manual form, which already checks it against
     * GitHub, so the App ID field is where the page lands.
     */
    function startReuse(btn) {
        btn.disabled = true;
        reuseNote('');
        var status = 0;
        var ownerField = document.getElementById('deploy-connect-owner');
        var owner = ownerField ? ownerField.value.trim() : '';
        window.api('/api/deploy/github/app/existing?owner=' + encodeURIComponent(owner))
            .then(function (r) { status = r.status; return readJson(r, 'app/existing'); })
            .then(function (data) {
                btn.disabled = false;
                if (data && data.success) {
                    var link = document.getElementById('deploy-reuse-link');
                    link.href = data.settingsUrl;
                    // The owner, when Aegis recorded it, is the account to be
                    // signed in as: GitHub answers 404 to any other.
                    link.textContent = data.owner ? data.name + ' · ' + data.owner : data.name;
                    document.getElementById('deploy-reuse').hidden = false;
                    var idEl = document.getElementById('deploy-manual-appid');
                    if (idEl) {
                        idEl.scrollIntoView({ block: 'center' });
                        idEl.focus({ preventScroll: true });
                    }
                    return null;
                }
                if (status === 403) {
                    return reuseNote(tr('deploy_connect_admin_only',
                        'Only an administrator can connect GitHub.'));
                }
                if (status === 400 && data && data.error === 'bad_owner') {
                    return reuseNote(tr('deploy_connect_bad_owner',
                        'That is not a GitHub organisation name. Leave the field empty to use your own account.'));
                }
                throw new Error('app/existing refused with ' + status);
            })
            .catch(function (e) {
                btn.disabled = false;
                reuseNote(tr('deploy_connect_failed', 'Could not start the GitHub connection.'));
                console.error('[Deploy] app/existing failed:', e);
            });
    }

    // Feedback from the callback redirect. Reported by code rather than a
    // generic failure, because "you took too long" and "GitHub refused the
    // exchange" need different responses from the operator.
    var CONNECT_RESULTS = {
        ok: ['deploy_connected_ok', 'GitHub connected.'],
        state_mismatch: ['deploy_connected_state', 'That registration link did not match this session. Start again.'],
        no_code: ['deploy_connected_nocode', 'GitHub sent no registration code. Start again.'],
        exchange_failed: ['deploy_connected_failed', 'GitHub refused the registration exchange. Start again.']
    };

    function reportCallback() {
        var code = new URLSearchParams(window.location.search).get('connected');
        if (!code) return;
        var entry = CONNECT_RESULTS[code] || CONNECT_RESULTS.exchange_failed;
        connectNote(tr(entry[0], entry[1]));
        goTo('github');
        // Drop the parameter so a reload does not repeat the message.
        window.history.replaceState({}, '', window.location.pathname + window.location.hash);
    }

    // --- Choosing a repository --------------------------------------------

    var repoCache = [];
    /** The installation the list on screen came from, for the branch calls. */
    var repoInstallationId = null;

    /**
     * A listbox this page draws itself, in place of a <select>.
     *
     * Two things a native select could not do here, and neither is cosmetic
     * alone. The popup it opens is drawn by the browser, no author rule reaches
     * inside it, and on Windows it came up as a grey slab with a blue highlight
     * bar that owes nothing to this design -- the page around it is white and
     * the control that lands on top of it was not. And the popup is a snapshot:
     * options appended while it is open never appear, so branches that arrive
     * from GitHub half a second after the click stayed invisible until the field
     * was closed and opened again. A reader who clicked once saw one branch and
     * concluded the repository had one.
     *
     * So: a button and a panel, both ordinary elements this stylesheet owns.
     * `value` and `disabled` keep the names the select used, because the call
     * sites read them and have no reason to care which control they hold.
     */
    var openDrop = null;

    function closeDrop(focusButton) {
        if (!openDrop) return;
        var was = openDrop;
        openDrop = null;
        was.classList.remove('is-open');
        was._panel.hidden = true;
        was._button.setAttribute('aria-expanded', 'false');
        if (focusButton) was._button.focus();
    }

    // One pair of listeners for every dropdown on the page rather than a pair
    // per row: a repository list is thirty rows, and thirty document listeners
    // to notice one click outside is thirty times the work for the same answer.
    document.addEventListener('mousedown', function (ev) {
        if (openDrop && !openDrop.contains(ev.target)) closeDrop(false);
    });
    document.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape' && openDrop) closeDrop(true);
    });

    function dropdown(cls, ariaLabel, onOpen) {
        var wrap = el('div', 'dep-drop' + (cls ? ' ' + cls : ''));
        var button = el('button', 'dep-drop-btn');
        button.type = 'button';
        button.setAttribute('aria-haspopup', 'listbox');
        button.setAttribute('aria-expanded', 'false');
        if (ariaLabel) button.setAttribute('aria-label', ariaLabel);
        var label = el('span', 'dep-drop-label');
        button.appendChild(label);
        button.appendChild(icon(['M6 9l6 6 6-6'], { width: '1.8' }));

        var panel = el('div', 'dep-drop-panel');
        panel.setAttribute('role', 'listbox');
        panel.hidden = true;

        wrap.appendChild(button);
        wrap.appendChild(panel);
        wrap._button = button;
        wrap._panel = panel;

        var names = [];
        var current = '';
        var note = '';

        function options() {
            return Array.prototype.slice.call(panel.querySelectorAll('.dep-drop-opt'));
        }

        function paint() {
            label.textContent = current || '';
            panel.textContent = '';
            names.forEach(function (name) {
                var opt = el('button', 'dep-drop-opt', name);
                opt.type = 'button';
                opt.setAttribute('role', 'option');
                opt.setAttribute('aria-selected', name === current ? 'true' : 'false');
                if (name === current) opt.classList.add('is-current');
                opt.addEventListener('click', function () {
                    current = name;
                    closeDrop(true);
                    paint();
                });
                panel.appendChild(opt);
            });
            // Under the options, not instead of them: "still reading" and "could
            // not read" both have to sit beside the one branch already showing,
            // or the field goes blank at the moment the reader is using it.
            if (note) panel.appendChild(el('p', 'dep-drop-note', note));
        }

        function move(from, step) {
            var list = options();
            if (!list.length) return;
            var at = list.indexOf(from);
            var next = list[(at + step + list.length) % list.length];
            if (next) next.focus();
        }

        button.addEventListener('click', function () {
            if (openDrop === wrap) { closeDrop(true); return; }
            closeDrop(false);
            if (button.disabled) return;
            openDrop = wrap;
            wrap.classList.add('is-open');
            panel.hidden = false;
            button.setAttribute('aria-expanded', 'true');
            if (onOpen) onOpen();
        });

        wrap.addEventListener('keydown', function (ev) {
            if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
            ev.preventDefault();
            if (openDrop !== wrap) { button.click(); return; }
            if (ev.target === button) {
                var list = options();
                if (list.length) list[ev.key === 'ArrowDown' ? 0 : list.length - 1].focus();
                return;
            }
            move(ev.target, ev.key === 'ArrowDown' ? 1 : -1);
        });

        Object.defineProperty(wrap, 'value', {
            get: function () { return current; },
            set: function (v) { current = v == null ? '' : String(v); paint(); }
        });
        Object.defineProperty(wrap, 'disabled', {
            get: function () { return button.disabled; },
            // Only this one: closeDrop() shuts whatever is open, and building a
            // row must not close a panel the reader has open on another row.
            set: function (v) { button.disabled = !!v; if (v && openDrop === wrap) closeDrop(false); }
        });

        /** The choice on screen survives a repaint: it may already have been made. */
        wrap.setOptions = function (list, chosen) {
            names = list || [];
            if (chosen != null) current = chosen;
            paint();
        };
        wrap.setNote = function (text) { note = text || ''; paint(); };
        return wrap;
    }

    /**
     * The branch one row will deploy.
     *
     * A field with a single option to start with, the default branch, so the
     * row still deploys in one click for the operator who wants that and only
     * costs a choice to the one who does not. The rest of the branches are
     * fetched the first time the field is reached rather than with the list:
     * a picker showing thirty repositories would otherwise make thirty calls
     * to GitHub for branches nobody opened.
     *
     * Whatever is showing stays selected when the real list arrives, because
     * the field may already have been read and left alone.
     */
    function branchPicker(repo) {
        var drop = dropdown('dep-branch', tr('deploy_repo_branch', 'Branch to deploy'), load);
        drop.setOptions([repo.defaultBranch], repo.defaultBranch);
        drop.disabled = !isAdmin;

        var state = 'idle';
        function load() {
            if (state !== 'idle') return;
            state = 'loading';
            drop.setNote(tr('deploy_branch_loading', 'Reading the branches.'));
            window.api('/api/deploy/github/branches?repo=' + encodeURIComponent(repo.fullName) +
                (repoInstallationId ? '&installation_id=' + encodeURIComponent(repoInstallationId) : ''))
                .then(function (r) { return readJson(r, '/api/deploy/github/branches'); })
                .then(function (d) {
                    if (!(d && d.success) || !d.branches || !d.branches.length) {
                        // Back to idle: GitHub refusing once is not a reason to
                        // leave the field stuck on one option for the session.
                        // And it says so, because a picker offering one branch
                        // of a repository that has six reads as the truth about
                        // the repository rather than as a call that failed.
                        state = 'idle';
                        drop.setNote(tr('deploy_branch_failed',
                            'Aegis could not read the branches of this repository. Try again, or check the App still has it.'));
                        return;
                    }
                    state = 'loaded';
                    var keep = drop.value;
                    var names = d.branches.map(function (b) { return b.name; });
                    if (names.indexOf(keep) === -1) names.unshift(keep);
                    drop.setNote('');
                    drop.setOptions(names, keep);
                })
                .catch(function (e) {
                    state = 'idle';
                    drop.setNote(tr('deploy_branch_failed',
                        'Aegis could not read the branches of this repository. Try again, or check the App still has it.'));
                    console.error('[Deploy] branches failed:', e);
                });
        }

        // A pointer gives warning by hovering, and the fetch started there is
        // usually back before the panel opens. Opening it is the other trigger,
        // and unlike a native popup this panel repaints when the answer lands,
        // so a slow call now fills the list under the reader's eyes instead of
        // leaving them looking at one branch.
        drop.addEventListener('mouseenter', load);
        return drop;
    }

    /**
     * The repository picker.
     *
     * A button per repository rather than a dropdown and a form: the branch and
     * the name are both already known here, so asking for them again would be
     * asking the operator to retype what is on the card in front of them. The
     * paste field below stays for anything this list cannot show, which is any
     * public repository the App was not given.
     */
    function renderRepos() {
        var list = document.getElementById('deploy-repo-list');
        var empty = document.getElementById('deploy-repo-empty');
        var search = document.getElementById('deploy-repo-search');
        var needle = (search && search.value.trim().toLowerCase()) || '';
        var shown = repoCache.filter(function (r) {
            return !needle || r.fullName.toLowerCase().indexOf(needle) !== -1;
        });

        list.textContent = '';
        // Measured against what the search actually left, not against the whole
        // list: a search matching nothing used to empty the rows and say
        // nothing, which reads as a picker that broke.
        empty.hidden = !!shown.length;

        shown.forEach(function (r) {
            var card = el('div', 'dep-listrow');
            var main = el('div', 'dep-listrow-main');
            main.appendChild(el('span', 'dep-listrow-name', r.fullName));
            main.appendChild(el('span', 'dep-listrow-sub',
                (r.private ? tr('deploy_repo_private', 'private') : tr('deploy_repo_public', 'public')) +
                ' · ' + tr('deploy_repo_default', 'default') + ' ' + r.defaultBranch));
            card.appendChild(main);

            var branch = branchPicker(r);
            card.appendChild(branch);

            var btn = el('button', 'dep-btn dep-btn-ghost dep-btn-small',
                tr('deploy_repo_deploy', 'Deploy this'));
            btn.type = 'button';
            btn.disabled = !isAdmin;
            btn.addEventListener('click', function () {
                deployFrom({
                    repoUrl: r.fullName,
                    // What the field says, which is the default branch until
                    // someone changes it. Reading the record here instead is
                    // what made the choice unreachable in the first place.
                    branch: branch.value || r.defaultBranch,
                    // listRepos sends no short name, so it is taken from the one
                    // field that has it. Empty would work too (the backend falls
                    // back), but then the console has nothing to title itself
                    // with while the deployment runs.
                    name: r.fullName.split('/').pop()
                }, btn, card);
            });
            card.appendChild(btn);
            list.appendChild(card);
        });
    }

    /**
     * Same rule as the history pane: a call that failed is not an empty list.
     *
     * `(d && d.repos) || []` turned a refusal into "this installation cannot see
     * a repository yet", which sends the reader to GitHub to fix an access
     * problem they do not have. And the catch rendered nothing at all, so a
     * network failure left the pane blank with no sentence in it.
     */
    function loadRepos(installationId) {
        repoInstallationId = installationId;
        var empty = document.getElementById('deploy-repo-empty');
        var failed = function (why) {
            repoCache = [];
            renderRepos();
            if (empty) {
                empty.hidden = false;
                empty.setAttribute('data-i18n', 'deploy_repos_unreadable');
                empty.textContent = tr('deploy_repos_unreadable',
                    'Aegis could not read the repositories of this installation. Reload the page, and check this server reaches github.com.');
            }
            console.error('[Deploy] repos failed:', why);
        };
        return window.api('/api/deploy/github/repos?installation_id=' + encodeURIComponent(installationId))
            .then(function (r) { return readJson(r, '/api/deploy/github/repos'); })
            .then(function (d) {
                if (!(d && d.success)) return failed((d && d.error) || 'no payload');
                if (empty) {
                    empty.setAttribute('data-i18n', 'deploy_repos_empty');
                    empty.textContent = tr('deploy_repos_empty',
                        'This installation can see no repository yet. Add one from GitHub.');
                }
                repoCache = d.repos || [];
                renderRepos();
                return undefined;
            })
            .catch(failed);
    }

    // --- The deploy form and its plan -------------------------------------

    function newNote(msg) {
        var note = document.getElementById('deploy-new-note');
        if (!note) return;
        note.textContent = msg;
        note.hidden = !msg;
    }

    function formValues() {
        return {
            repoUrl: document.getElementById('deploy-new-url').value.trim(),
            branch: document.getElementById('deploy-new-branch').value.trim(),
            name: document.getElementById('deploy-new-name').value.trim(),
            rootDir: document.getElementById('deploy-new-root').value.trim(),
            installCmd: document.getElementById('deploy-new-install').value.trim(),
            buildCmd: document.getElementById('deploy-new-buildcmd').value.trim(),
            outputDir: document.getElementById('deploy-new-outputdir').value.trim(),
            startCmd: (document.getElementById('deploy-new-startcmd') || { value: '' }).value.trim(),
            dbFile: (document.getElementById('deploy-new-dbfile') || { value: '' }).value.trim(),
            migrationsDir: (document.getElementById('deploy-new-migrations') || { value: '' }).value.trim()
        };
    }

    /**
     * Offers the branches of whatever repository the URL field names.
     *
     * A datalist and not a select, because this field is the way in for a
     * repository the list above cannot show, and that repository's branches are
     * exactly the ones Aegis may fail to read. So the suggestions are a help
     * and never a constraint: an empty answer leaves a plain text field, which
     * is what this was before.
     *
     * Keyed by repository so switching back and forth costs one call, and
     * guarded by `formBranchesFor` so a field that fires `change` without
     * changing does not fire a request.
     */
    var formBranchesFor = null;

    function loadFormBranches() {
        var list = document.getElementById('deploy-branch-options');
        var url = document.getElementById('deploy-new-url');
        if (!list || !url) return;

        var raw = url.value.trim();
        // The same two shapes the backend's parser accepts, checked here only
        // to avoid a round trip on a field someone is halfway through typing.
        var m = raw.match(/^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
        if (!m) {
            formBranchesFor = null;
            list.textContent = '';
            return;
        }
        var full = m[1] + '/' + m[2];
        if (full === formBranchesFor) return;
        formBranchesFor = full;

        window.api('/api/deploy/github/branches?repo=' + encodeURIComponent(full))
            .then(function (r) { return readJson(r, '/api/deploy/github/branches'); })
            .then(function (d) {
                // Checked again: the operator may have typed on while this was
                // in flight, and filling the list from the previous repository
                // would suggest branches that are not there.
                if (formBranchesFor !== full) return;
                list.textContent = '';
                if (!(d && d.success)) { formBranchesFor = null; return; }
                (d.branches || []).forEach(function (b) {
                    var opt = el('option', '', '');
                    opt.value = b.name;
                    list.appendChild(opt);
                });
                var field = document.getElementById('deploy-new-branch');
                if (field && d.defaultBranch) {
                    field.placeholder = d.defaultBranch;
                }
            })
            .catch(function (e) {
                formBranchesFor = null;
                console.error('[Deploy] form branches failed:', e);
            });
    }

    /**
     * The form, restated as the sequence the backend will run.
     *
     * Aegis inspects no repository before a real attempt, so this reads the
     * fields and nothing else. Calling it a detection preview would promise a
     * pre-flight check the backend does not make; what it does is turn seven
     * fields into the four steps they add up to, which is the part an operator
     * gets wrong (an output directory that is not where the build writes, a
     * subfolder that holds source rather than a site).
     */
    function renderPlan() {
        var box = document.getElementById('deploy-plan-steps');
        if (!box) return;
        var v = formValues();
        box.textContent = '';

        function step(text, code) {
            var li = document.createElement('li');
            li.appendChild(document.createTextNode(text));
            if (code) {
                li.appendChild(document.createTextNode(' '));
                li.appendChild(el('code', '', code));
            }
            box.appendChild(li);
        }

        step(tr('deploy_plan_clone', 'Clone the branch, one commit deep.'),
            v.branch || tr('deploy_plan_default_branch', 'default branch'));

        if (v.buildCmd) {
            step(tr('deploy_plan_build', 'Run install then build in the isolated sandbox.'),
                (v.installCmd ? v.installCmd + ' && ' : '') + v.buildCmd);
            step(tr('deploy_plan_output', 'Take what the build wrote here.'),
                v.outputDir || tr('deploy_plan_output_missing', 'output directory still empty'));
        } else if (v.rootDir) {
            step(tr('deploy_plan_root', 'Serve this folder from the branch.'), v.rootDir);
        } else {
            step(tr('deploy_plan_asis', 'Serve the root of the branch as it is, with no build.'), '');
        }

        if (v.startCmd) {
            step(tr('deploy_plan_start',
                'Start this command in the sandbox and serve every request through it.'), v.startCmd);
            step(tr('deploy_plan_health',
                'Refuse unless it answers, leaving the version that was running in place.'), '');
        } else {
            step(tr('deploy_plan_check',
                'Refuse unless index.html is there, leaving the current version serving.'), '');
        }
        step(tr('deploy_plan_publish', 'Publish on a free port and poll the branch every 20 seconds.'), '');
    }

    // Each refusal points at the thing to change. `needs_build` is the one an
    // operator will hit most, and it is a limit of this install rather than a
    // mistake they made, so it says so.
    //
    // An entry is [key, sentence] and, for the codes the refusal reference
    // lists, [key, sentence, shortKey, shortLabel]. The short label is the
    // heading that pane shows above the sentence. It lives here rather than in
    // a second table so a code cannot mean one thing on a card and another in
    // the reference; `REFUSAL_ORDER` below chooses which codes appear there and
    // in what order, which is an editorial decision and not this table's.
    var DEPLOY_ERRORS = {
        queued: ['deploy_err_queued', 'The previous version is still serving the visitors who were on it. The latest commit will deploy once it stops, or use Deploy now.'],
        slot_busy: ['deploy_err_slot_busy', 'The previous version is still serving the visitors who were on it. Try again, or use Deploy now.'],
        bad_repo_url: ['deploy_new_bad_url', 'That is not a GitHub repository URL. Paste something like https://github.com/owner/repo.',
            'deploy_ref_bad_repo_url', 'Not a github.com repository URL'],
        repo_not_found: ['deploy_new_repo_404', 'GitHub has no such repository, or the App cannot see it.',
            'deploy_ref_repo_not_found', 'GitHub has no such repository'],
        no_free_port: ['deploy_new_no_port', 'Every site port is taken. Delete a project or widen the range with AEGIS_SITES_PORT_BASE.',
            'deploy_ref_no_free_port', 'All 100 site ports are taken'],
        // Both of these reach a dozen panes, so they belong in the shared table
        // rather than in the one pane that happened to need them first. Every
        // caller falls back here, and a caller's own fallback sentence is wrong
        // for a code it never anticipated: redeploy used to answer a vanished
        // project with "already deploying".
        unknown_project: ['deploy_err_unknown_project', 'That site no longer exists. Reload the page.'],
        id_unavailable: ['deploy_err_id_unavailable', 'Ninety-nine projects here already share a name like that. Pick a different name.'],
        github_unreachable: ['deploy_manual_unreachable', 'Aegis could not reach github.com. Check outbound HTTPS from this server.',
            'deploy_ref_github_unreachable', 'Aegis could not reach github.com'],
        needs_build: ['deploy_new_needs_build', 'That branch holds source, not a built site. Fill in an install and build command above, or publish the build output to a branch or a subfolder whose root has index.html, then point Aegis at it.',
            'deploy_ref_needs_build', 'The branch holds source, not a site'],
        no_index: ['deploy_new_no_index', 'No index.html at the root of that branch, but a subfolder has one. The build log above names it. Put that folder in the subfolder field and deploy again.',
            'deploy_ref_no_index', 'The site is in a subfolder, not at the root'],
        not_a_site: ['deploy_new_not_a_site', 'This branch holds no web page anywhere, so there is nothing to serve as files. If it is an application, give it a start command and Aegis runs it instead. If its pages are built from source, fill in the build command and the output directory.',
            'deploy_ref_not_a_site', 'The branch holds no site and no source to build'],
        no_root_dir: ['deploy_new_no_root', 'That subfolder does not exist in this branch.',
            'deploy_ref_no_root_dir', 'That subfolder is not in this branch'],
        bad_root_dir: ['deploy_new_bad_root', 'That subfolder leaves the repository.',
            'deploy_ref_bad_root_dir', 'The subfolder path leaves the repository'],
        unsafe_symlink: ['deploy_new_unsafe_symlink', 'The site content contains a symlink or junction, which Aegis refuses to serve. Remove it from the build output.',
            'deploy_ref_unsafe_symlink', 'A symlink or junction in what would be served'],
        bad_site_config: ['deploy_new_bad_site_config', 'The vercel.json in that branch could not be read. Aegis refuses the deployment rather than serve a site whose config it ignored.',
            'deploy_ref_bad_site_config', 'The vercel.json in that branch will not parse'],
        bad_deploy_manifest: ['deploy_new_bad_manifest', 'The aegis.deploy.json in that branch could not be read. Aegis refuses rather than create a project whose declared settings it ignored.',
            'deploy_ref_bad_manifest', 'The aegis.deploy.json in that branch will not parse'],
        runtime_disabled: ['deploy_new_runtime_off', 'Deploy setup is not finished on this server, so it cannot run an application yet. An administrator opens Extensions, clicks "Finish setup on this host" on the Deploy card, then restarts the Aegis service. To serve files only, leave the start command empty.'],
        no_start_cmd: ['deploy_new_no_start', 'Name the command that starts the application.'],
        start_failed: ['deploy_new_start_failed', 'The start command stopped before it answered. What it printed is in the console above.'],
        unhealthy: ['deploy_new_unhealthy', 'The application never answered on its port. The version that was running is still serving.'],
        no_runtime_account: ['deploy_new_no_runtime_account', 'Every runtime account on this server is taken: each project that runs an application keeps one. Delete a project that runs a process to free one.'],
        bad_repo: ['deploy_new_bad_repo', 'Pick a repository from the list.'],
        bad_branch: ['deploy_new_bad_branch', 'That branch name is not one Aegis will pass to git.',
            'deploy_ref_bad_branch', 'A branch name Aegis will not pass to git'],
        bad_installation: ['deploy_new_bad_install', 'Pick an account above first.'],
        github_not_connected: ['deploy_mine_not_connected', 'Connect your GitHub first.'],
        // The repository is private to somebody else's GitHub connection, or does not
        // exist. Same fix as needs_install (install your App on it), same grant link.
        repo_not_accessible: ['deploy_mine_not_visible', 'That repository is not visible to your GitHub connection. If it is private, install your App on it; if the URL is wrong, check it.'],
        deploy_failed: ['deploy_new_failed', 'The clone failed. Check that the branch exists and that this server reaches github.com.',
            'deploy_ref_deploy_failed', 'The clone itself failed'],
        // Everything below used to arrive as deploy_failed, which told the
        // operator to go and check a branch that was never the problem.
        build_failed: ['deploy_new_build_failed', 'The build command failed. What it printed is in the console above.',
            'deploy_ref_build_failed', 'The install or build command exited non-zero'],
        build_account_unconfigured: ['deploy_new_no_sandbox', 'The build accounts are missing on this server. An administrator opens Extensions, clicks "Finish setup on this host" on the Deploy card to create them, then restarts the Aegis service.',
            'deploy_ref_no_sandbox', 'The build sandbox accounts are missing on the host'],
        sandbox_unavailable: ['deploy_new_sandbox_down', 'The build sandbox on this server could not start a process, so nothing of the project ran. The console above names the build account and the reason. An administrator repairs it on the host, usually by running the Deploy host setup again.',
            'deploy_ref_sandbox_down', 'The build sandbox could not start on the host'],
        // The machine key could not be locked down; the detail stays in the log.
        secrets_unavailable: ['deploy_new_secrets_unavailable', 'The secrets store of this server is not protected, so the deployment stopped before it started. An administrator finds the cause in the server log.'],
        tool_missing: ['deploy_new_tool_missing', 'This server could not start git or pwsh. Check both are on the PATH of the account Aegis runs as.',
            'deploy_ref_tool_missing', 'git or pwsh could not be started'],
        runtime_missing: ['deploy_new_runtime_missing', 'Python or Node is not installed for all users on this server. Open the Deploy extension in Extensions and click Install what is missing.',
            'deploy_ref_runtime_missing', 'A runtime the build needs is not installed for all users'],
        // What the server needs is Deploy's to install (the line above). What
        // one site needs is a question about that site, asked with Yes and No
        // under this sentence wherever it is shown: see `needsQuestion`.
        needs_dependencies: ['deploy_new_needs_deps', 'This site needs packages that nothing installs, so nothing was published and the version that was serving still is. Answer the question on the project to install them.',
            'deploy_ref_needs_deps', 'The site needs packages nothing installs'],
        github_auth_failed: ['deploy_new_gh_auth', 'GitHub refused the App credentials. Reconnect the App, or check it is still installed on that repository.',
            'deploy_ref_gh_auth', 'GitHub refused the App credentials'],
        busy: ['deploy_new_busy', 'This project is already deploying. Wait for the deployment in progress to finish.',
            'deploy_ref_busy', 'A deployment of this project is already running'],
        needs_install: ['deploy_new_needs_install', 'Aegis cannot see that repository. If it is private, install the GitHub App on it; if the URL is wrong, check it.',
            'deploy_ref_needs_install', 'Aegis cannot see the repository'],
        cancelled: ['deploy_run_was_cancelled', 'You stopped this deployment. Nothing changed on the port.'],
        // Recorded by the poller rather than by a click, so these two only ever
        // reach the card, never the create form.
        branch_gone: ['deploy_branch_gone', 'That branch or repository is gone from GitHub. Check the App still has access to it.',
            'deploy_ref_branch_gone', 'The branch or repository disappeared'],
        poll_failed: ['deploy_poll_failed', 'Aegis could not ask GitHub about this branch. Check outbound HTTPS from this server.'],
        // A schema that did not move is a deployment that did not happen. Both
        // of these put the previous version back on the port before refusing,
        // so the site an operator reads these next to is the one that worked.
        migration_failed: ['deploy_new_migration_failed', 'A migration was refused. What SQLite said is in the console above; the version that was serving has been put back.',
            'deploy_ref_migration_failed', 'A migration in that branch was refused'],
        migrations_unsupported: ['deploy_new_migrations_unsupported', 'That branch carries migrations and this Aegis is too old to play them. Update Aegis on this server, or take the migrations folder out of the branch.',
            'deploy_ref_migrations_unsupported', 'This Aegis cannot play the migrations in that branch']
    };

    /**
     * Whether core says host setup is done and only waits on a service restart.
     *
     * Core's module-guard.js publishes it for every extension page, because
     * this page cannot tell on its own: all it sees is its variables missing,
     * which is the same sight before the click and after it. Without this every
     * sentence below sent an operator back to a click already made.
     */
    var SETUP_RESTART = ['deploy_setup_restart',
        'Deploy setup is done on this server, but the Aegis service has not restarted since, so it is not in effect yet. Restart the service from the Extensions page.'];
    var SETUP_CODES = ['runtime_disabled', 'build_account_unconfigured'];
    var SETUP_TODO = {};
    SETUP_CODES.forEach(function (code) { SETUP_TODO[code] = DEPLOY_ERRORS[code]; });

    function setupWaitsOnRestart() {
        return !!(window.AegisModuleState && window.AegisModuleState.hostSetup === 'restart');
    }

    function applyHostSetup() {
        var restart = setupWaitsOnRestart();
        SETUP_CODES.forEach(function (code) {
            var todo = SETUP_TODO[code];
            DEPLOY_ERRORS[code] = restart ? [SETUP_RESTART[0], SETUP_RESTART[1], todo[2], todo[3]] : todo;
        });
    }
    applyHostSetup();
    document.addEventListener('aegis:module-state', applyHostSetup);

    /**
     * The sentence for a refusal, with the folder named when the server found one.
     *
     * `suggestRootDir` is the difference between "no index.html at the root" and
     * an instruction: a repository whose site lives in `frontend/` gets told to
     * point at `frontend`, instead of the operator opening GitHub to look.
     */
    function refusal(entry, data) {
        var msg = tr(entry[0], entry[1]);
        if (data && data.suggestRootDir) {
            msg += ' ' + tr('deploy_new_try_root', 'Try the subfolder $1.')
                .replace('$1', data.suggestRootDir);
        }
        return msg;
    }

    /**
     * Turns the named folder into one click.
     *
     * Naming `frontend/` in a sentence still leaves the operator to find the
     * subfolder field and retype the repository into it, and on a repository
     * row there is no field in front of them at all. The server already worked
     * the folder out, so the retry is offered where the refusal was written.
     */
    function offerRootDir(values, rootDir, card) {
        var label = tr('deploy_new_retry_root', 'Deploy $1 instead').replace('$1', rootDir + '/');

        if (!card) {
            // The paste form has the field, so filling it is less surprising
            // than a second button beside the one just clicked.
            var field = document.getElementById('deploy-new-root');
            if (field) field.value = rootDir;
            renderPlan();
            return;
        }
        if (card.querySelector('.dep-card-retry')) return;   // already offered

        var retry = el('button', 'dep-btn dep-btn-ghost dep-btn-small dep-card-retry', label);
        retry.type = 'button';
        retry.disabled = !isAdmin;
        retry.addEventListener('click', function () {
            // Kept in the DOM rather than removed: `deployFrom` disables it for
            // the duration and re-enables it, and a detached button reports
            // nothing back if the retry fails too.
            deployFrom({
                repoUrl: values.repoUrl,
                branch: values.branch,
                name: values.name,
                rootDir: rootDir
            }, retry, card);
        });
        card.appendChild(retry);
    }

    /** An id for the console, minted here because the response arrives too late. */
    function mintRunId() {
        var bytes = new Uint8Array(12);
        window.crypto.getRandomValues(bytes);
        return Array.prototype.map.call(bytes, function (b) {
            return b.toString(16).padStart(2, '0');
        }).join('');
    }

    /**
     * The action every deploy button repeats: mint a run id, jump to the
     * build console for it, POST, and on a refusal turn the error code into
     * a message with the caller's own table.
     *
     * The run id is the one thing that cannot be built ahead of time, so
     * this is the only place that mints one; it is merged in ahead of
     * `opts.body`'s own keys, which puts it first on the wire for every
     * caller. That changes the byte order of the previous body for `create`
     * (whose `runId` used to come last) and leaves it as it already was for
     * `deployFrom` and `redeploy`; nothing here or in the backend compares a
     * request body as a string, so the order is not observable.
     *
     * `opts.label` names the request for `readJson`'s error text; kept
     * explicit rather than derived from `opts.url` because `create`'s label
     * ('preview') does not match its url's last segment ('previews').
     *
     * `opts.errorFor(code)` is the caller's own error table, returning a
     * tr() pair or nothing; nothing means the caller has more to decide once
     * this resolves (deployFrom's needs_install grant flow, and its
     * 403/unknown fallback), so this helper reports only what the table
     * actually resolved and leaves the rest to the caller's own `.then`.
     * Resolves to `{data, status}` either way.
     */
    function deployAction(opts) {
        var runId = mintRunId();
        goTo('console/' + runId);
        var status = 0;
        return window.api(opts.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.assign({ runId: runId }, opts.body))
        })
            .then(function (r) { status = r.status; return readJson(r, opts.label); })
            .then(function (data) {
                if (!(data && data.success)) {
                    var entry = opts.errorFor(data && data.error);
                    if (entry) opts.report(refusal(entry, data));
                }
                return { data: data, status: status };
            });
    }

    /**
     * Deploys one repository, from wherever the values came from.
     *
     * The request is answered only when the deployment is over, which for a
     * project with a build command is minutes. So the console opens first, on
     * an id `deployAction` mints, and watches the run while this promise is
     * still in flight. The refusal still comes back on the response, and is
     * written where the operator clicked.
     */
    function deployFrom(values, btn, card) {
        var report = card
            ? function (msg) { cardError(card, msg); }
            : newNote;

        // Said in both places, because the operator is looking at the console
        // from the moment they click and the form note is behind it.
        function both(msg) { report(msg); consoleNote(msg); }

        btn.disabled = true;
        report(tr('deploy_new_working', 'Cloning and publishing. This takes a few seconds.'));

        var body = {
            repoUrl: values.repoUrl,
            branch: values.branch || '',
            name: values.name || '',
            rootDir: values.rootDir || '',
            installCmd: values.installCmd || '',
            buildCmd: values.buildCmd || '',
            outputDir: values.outputDir || '',
            startCmd: values.startCmd || ''
        };
        // Left out rather than sent empty, so the backend's own default (the
        // file and folder it already uses when nobody names either) applies.
        // A field sent as '' would work the same way today, but it would stop
        // being true the day a project wants to go back to no setting after
        // having one.
        if (values.dbFile) body.dbFile = values.dbFile;
        if (values.migrationsDir) body.migrationsDir = values.migrationsDir;

        return deployAction({
            url: '/api/deploy/projects',
            body: body,
            label: '/api/deploy/projects',
            // needs_install and repo_not_accessible have their own grant-link
            // handling below, so they are kept out of the table lookup this
            // helper does on our behalf.
            errorFor: function (code) {
                return code === 'needs_install' || code === 'repo_not_accessible' ? null : DEPLOY_ERRORS[code];
            },
            report: both
        })
            .then(function (res) {
                var data = res.data, status = res.status;
                btn.disabled = !isAdmin;
                if (data && data.success) {
                    report('');
                    return loadProjects();
                }
                if (data && (data.error === 'needs_install' || data.error === 'repo_not_accessible')) {
                    both(data.error === 'repo_not_accessible'
                        ? tr('deploy_mine_not_visible', DEPLOY_ERRORS.repo_not_accessible[1])
                        : tr('deploy_new_needs_install',
                            'Aegis cannot see that repository. If it is private, install the GitHub App on it; if the URL is wrong, check it.'));
                    if (data.installUrl) {
                        var link = el('a', 'dep-btn dep-btn-link',
                            tr('deploy_install_cta', 'Install the App on GitHub'));
                        link.href = data.installUrl;
                        link.target = '_blank';
                        link.rel = 'noopener noreferrer';
                        document.getElementById('deploy-new').appendChild(link);
                    }
                    return undefined;
                }
                // Already reported by deployAction when the table had an entry;
                // only the root-dir offer is still ours to add.
                if (DEPLOY_ERRORS[data && data.error]) {
                    if (data.suggestRootDir) offerRootDir(values, data.suggestRootDir, card);
                    return undefined;
                }
                if (status === 403) {
                    return both(tr('deploy_connect_admin_only',
                        'Only an administrator can connect GitHub.'));
                }
                // An error code this page does not know is not a clone failure,
                // and saying it was is what sends the operator to check a branch
                // that was never the problem.
                return both(tr('deploy_new_refused',
                    'Aegis refused this deployment for a reason this page does not know: $1. The backend log has the detail.')
                    .replace('$1', (data && data.error) || status));
            })
            .catch(function (e) {
                btn.disabled = false;
                // Everything that lands here is a request that never got an
                // answer: the backend is down, the session expired, the browser
                // could not reach it. None of that is the repository's fault.
                both(tr('deploy_new_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.'));
                console.error('[Deploy] deploy failed:', e);
            });
    }

    function submitDeploy(btn) {
        deployFrom(formValues(), btn, null);
    }

    /**
     * The grant step: an App exists, but it can see no repository yet.
     *
     * Creating an App on GitHub and installing it on an account are two separate
     * things, and the second is the one that hands over repository access. This is
     * the whole of it for the operator: one button, choose repositories on GitHub,
     * come back.
     *
     * While that tab is open the page watches for the installation appearing, so
     * coming back needs no reload. GitHub could redirect here instead, through the
     * App's setup URL, but an App registered by hand has none configured, and
     * polling costs one request every few seconds against a page someone is
     * actively looking at.
     */
    /**
     * The App this tenant is registered with, and the way out of it.
     *
     * Registering refuses once one exists, and nothing undid that, so an App
     * created under the wrong account was permanent. It is not a setting to
     * correct either: a private App installs only on the account that owns it,
     * so reading another account's repositories means a different App.
     *
     * Forgetting drops the key Aegis holds and leaves the App on GitHub, which
     * is why the confirmation says how many projects stop deploying rather than
     * asking whether the operator is sure.
     */
    var registeredWired = false;

    /**
     * Says so when an App from before per-user connections still serves projects
     * here and this user has none of their own. It is never offered for a new
     * project: its owner takes it back by registering it again by hand, which the
     * server accepts only for the same App id with a key GitHub verifies.
     */
    function paintLegacy(legacy, connected) {
        var note = document.getElementById('deploy-legacy-note');
        if (!note) return;
        note.hidden = !(legacy && !connected);
        if (note.hidden) return;
        note.textContent = tr('deploy_mine_legacy',
            'Projects created before connections were per user keep deploying with the earlier App. Its owner takes it back by connecting it by hand with a new private key.') + ' ';
        var link = el('a', 'dep-link', tr('deploy_mine_legacy_cta', 'Connect it by hand'));
        link.href = '#deploy-manual';
        note.appendChild(link);
    }

    function paintRegistered(gh) {
        var block = document.getElementById('deploy-registered');
        if (!block) return;
        var on = !!(gh && gh.connected);
        block.hidden = !on;
        if (!on) return;

        var which = document.getElementById('deploy-registered-which');
        if (which) {
            which.textContent = tr('deploy_mine_registered_which', 'Registered by you: $1')
                .replace('$1', gh.slug || ('app ' + gh.appId));
        }

        var btn = document.getElementById('deploy-registered-forget');
        if (!btn) return;
        btn.disabled = !isAdmin;
        if (registeredWired) return;
        registeredWired = true;

        btn.addEventListener('click', function () {
            var note = document.getElementById('deploy-registered-note');
            btn.disabled = true;
            window.api('/api/deploy/github/app', { method: 'DELETE' })
                .then(function (r) { return readJson(r, 'forget app'); })
                .then(function (d) {
                    if (!(d && d.success)) throw new Error('refused');
                    // Reloaded rather than repainted: registration decides which
                    // of four blocks on this pane is the next step, and load()
                    // is the one place that works that out.
                    window.location.reload();
                })
                .catch(function (e) {
                    btn.disabled = !isAdmin;
                    if (note) {
                        note.hidden = false;
                        note.textContent = tr('deploy_registered_failed',
                            'Aegis could not forget the App. Reload and try again.');
                    }
                    console.error('[Deploy] forget app failed:', e);
                });
        });
    }

    function renderGrantStep() {
        var wrap = document.getElementById('deploy-install');
        var link = document.getElementById('deploy-install-link');
        if (!wrap || !link) return;
        wrap.hidden = false;

        if (appInfo && appInfo.slug) {
            link.href = 'https://github.com/apps/' + encodeURIComponent(appInfo.slug) + '/installations/new';
            link.addEventListener('click', watchForInstallation, { once: true });
        } else {
            link.hidden = true;
        }
    }

    var installWatch = null;

    function stopWatching() {
        if (installWatch) clearInterval(installWatch);
        installWatch = null;
    }

    function watchForInstallation() {
        if (installWatch) return;
        var note = document.getElementById('deploy-install-note');
        if (note) {
            note.textContent = tr('deploy_grant_waiting',
                'Waiting for GitHub. This page updates itself once the App has access.');
            note.hidden = false;
        }

        // Capped so a tab left open overnight is not still polling in the morning.
        var attempts = 0;
        installWatch = setInterval(function () {
            attempts += 1;
            if (attempts > 75) {          // five minutes at four seconds
                stopWatching();
                if (note) {
                    note.textContent = tr('deploy_grant_timeout',
                        'Still no access. Reload this page once you have installed the App.');
                }
                return;
            }
            window.api('/api/deploy/github/installations')
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (d) {
                    if (d && d.installations && d.installations.length) {
                        stopWatching();
                        window.location.reload();
                    }
                })
                .catch(function () { /* a failed poll is the same as not yet */ });
        }, 4000);
    }

    /**
     * Says on the deploy form itself that there are no repositories to offer.
     *
     * `renderGrantStep` puts this on the GitHub pane, which is not the pane
     * anyone is reading when they are trying to deploy something: they land on
     * the form, the repository list is hidden because the App is installed
     * nowhere, and nothing on the page says so. A bare URL field looked like the
     * only way Deploy works.
     */
    function renderNoInstallNotice(none) {
        var block = document.getElementById('deploy-new-noinstall');
        if (!block) return;
        block.hidden = !none;
        if (!none) return;
        var link = document.getElementById('deploy-noinstall-link');
        if (!link) return;
        // No slug means no App registered at all, and the sentence to read then
        // is the one on the GitHub pane about registering one, not a link to
        // install something that does not exist.
        if (appInfo && appInfo.slug) {
            link.hidden = false;
            link.href = 'https://github.com/apps/' + encodeURIComponent(appInfo.slug) + '/installations/new';
        } else {
            link.hidden = true;
        }
    }

    /**
     * A registered App is not a working connection until something installed it.
     *
     * `publicStatus` cannot answer this: it is synchronous and reads the local
     * store, while the count of installations is a call to GitHub. The page
     * already makes that call, so the row is corrected when the answer arrives
     * rather than guessed at render, and stays green in the case that is fine.
     */
    function markGithubRow(none) {
        var rowEl = document.getElementById('deploy-readiness-github');
        if (!rowEl || !none) return;
        rowEl.className = 'dep-row dep-todo';
        var mark = rowEl.querySelector('.dep-row-mark');
        if (mark) rowEl.replaceChild(statusMark('dep-row-mark', 'todo'), mark);
        var detail = rowEl.querySelector('.dep-row-detail');
        if (detail) {
            detail.textContent = tr('deploy_gh_no_install',
                'Registered, but installed on no account, so Aegis can list no repository.');
        }
    }

    function renderInstallations(installs) {
        var select = document.getElementById('deploy-installation');
        var none = !installs || !installs.length;
        renderNoInstallNotice(none);
        markGithubRow(none);
        if (none) return renderGrantStep();
        document.getElementById('deploy-repos').hidden = false;
        select.textContent = '';
        installs.forEach(function (i) {
            var opt = document.createElement('option');
            opt.value = i.installationId;
            opt.textContent = i.accountLogin + ' (' + i.accountType + ')';
            select.appendChild(opt);
        });
        select.onchange = function () { loadRepos(select.value); };
        return loadRepos(select.value);
    }

    function loadGithub() {
        return window.api('/api/deploy/github/installations')
            .then(function (r) { return readJson(r, '/api/deploy/github/installations'); })
            .then(function (d) { renderInstallations(d && d.installations); })
            .catch(function (e) { console.error('[Deploy] installations failed:', e); });
    }

    // --- Projects ----------------------------------------------------------

    /** The line under the Projects grid, for what just happened to one. */
    function projectsNote(msg) {
        var note = document.getElementById('deploy-projects-note');
        if (!note) return;
        note.textContent = msg || '';
        note.hidden = !msg;
    }

    /**
     * Deletes a project after the operator confirms.
     *
     * `confirm` rather than an in-page two-step: the site is a clone of a
     * repository that still exists on GitHub, so the worst case is recreating it
     * with one click, and a bespoke confirmation panel would cost more attention
     * than the action is worth. What the sentence has to carry instead is the
     * part the word Remove does not: the files go, the port is freed, whoever is
     * signed in to the site is signed out, and GitHub keeps the repository.
     *
     * `card` is optional. From the grid the whole list repaints and there is no
     * card left to write on; from the detail pane there is.
     */
    /**
     * What a refused DELETE of a project or a preview says.
     *
     * Both go through the same route, so both read its refusals the same way.
     * `project_busy` is a file still held open in the project folder: the
     * project stays listed and a second try usually goes through, which is a
     * wait, not a failure of Aegis.
     */
    function deleteRefusal(code, otherwise) {
        if (code === 'busy') {
            return tr('deploy_delete_busy', 'That project is deploying. Stop it from its console, or try again in a moment.');
        }
        if (code === 'project_busy') {
            return tr('deploy_delete_in_use', 'A file of that project is in use. Try again in a moment.');
        }
        return otherwise;
    }

    function removeProject(project, btn, card) {
        var question = tr('deploy_delete_confirm',
            'Remove $1? Its files on this server are deleted, the port it holds is freed, and anyone signed in to the site is signed out. The repository on GitHub is untouched.')
            .replace('$1', project.name || project.id);
        if (!window.confirm(question)) return;

        btn.disabled = true;
        window.api('/api/deploy/projects/' + encodeURIComponent(project.id), { method: 'DELETE' })
            .then(function (r) { return readJson(r, 'delete project'); })
            .then(function (data) {
                if (data && data.success) {
                    // Written on the list rather than on the card, because the
                    // card is the thing that just stopped existing.
                    projectsNote(tr('deploy_delete_done', '$1 was removed.')
                        .replace('$1', data.name || project.name || project.id));
                    goTo('projects');
                    return loadProjects();
                }
                btn.disabled = !isAdmin;
                var msg = deleteRefusal(data && data.error,
                    tr('deploy_delete_failed', 'Aegis could not remove that project.'));
                if (card) {
                    cardError(card, msg);
                } else {
                    projectsNote(msg);
                }
                return undefined;
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                projectsNote(tr('deploy_delete_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.'));
                console.error('[Deploy] delete failed:', e);
            });
    }

    /**
     * A project or one of its previews, by id.
     *
     * The previews are searched too because `GET /api/deploy/projects` nests
     * them under their parent rather than listing them, while the page
     * addresses one exactly like a project: `#project/<id>/<tab>` is where
     * Active branches, the domains pane and a preview's own tab strip all
     * point, and the build console for a preview deployment looks its site up
     * by the same id. Reading only the top level meant every one of those
     * found nothing -- the link landed on "that project is not in the list"
     * and the console dropped its Site row -- for a record the response did
     * send, one level down. The backend already treats a preview as a project
     * on every route (`projectStore.getProject` reads one store), so the
     * asymmetry was the page's alone, and it belongs here rather than in each
     * call site learning where a preview lives.
     */
    function projectById(id) {
        for (var i = 0; i < projects.length; i++) {
            if (projects[i].id === id) return projects[i];
            var previews = projects[i].previews || [];
            for (var j = 0; j < previews.length; j++) {
                if (previews[j].id === id) return previews[j];
            }
        }
        return null;
    }

    function projectCard(p) {
        var card = el('article', 'dep-card');

        var art = artFor(p);
        var state = projectState(p);
        art.appendChild(pill(state, stateLabel(state)));
        card.appendChild(art);

        var body = el('div', 'dep-card-body');
        var head = el('div', 'dep-card-head');
        var name = el('h3', 'dep-card-name');
        var icon = iconFor(p);
        if (icon) name.appendChild(icon);
        var nameText = el('span', 'dep-card-name-text', p.name);
        // The name is cut with an ellipsis when it is long; the tooltip keeps it whole.
        nameText.title = p.name || '';
        name.appendChild(nameText);
        head.appendChild(name);

        // A site behind a directory login looks exactly like an open one from
        // this list, and the difference is the whole point of the setting.
        // Beside the name rather than under the dates: it says what the site
        // is, not what last happened to it.
        if (p.protected) {
            var lock = el('span', 'dep-card-lock', '');
            lock.appendChild(lockIcon());
            var lockText = el('span', '', tr('deploy_auth_locked', 'Protected'));
            lockText.setAttribute('data-i18n', 'deploy_auth_locked');
            lock.appendChild(lockText);
            head.appendChild(lock);
        }
        body.appendChild(head);

        if (p.lastSha) {
            var link = el('a', 'dep-card-link', p.url);
            link.href = p.url;
            // A deployed site is untrusted content on another origin, so it
            // opens in its own tab with no handle back on this one.
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            body.appendChild(link);
        } else {
            body.appendChild(el('p', 'dep-card-repo dep-card-noport', tr('deploy_no_port', 'port to assign')));
        }

        var source = [p.repoFullName, p.branch, p.lastSha ? p.lastSha.slice(0, 8) : '']
            .filter(Boolean).join(' · ');
        if (source) body.appendChild(el('p', 'dep-card-repo', source));
        var when = el('p', 'dep-card-when', '');
        when.appendChild(el('span', '', deployedLabel(p)));
        var verdict = verdictBadge(p.usage);
        if (verdict) when.appendChild(verdict);
        body.appendChild(when);
        if (p.usage) body.appendChild(usageLine(p.usage));

        if (state === 'down') {
            body.appendChild(el('p', 'dep-card-error',
                tr('deploy_card_not_listening',
                    'This site published, and its port is not open. Another program may hold port $1, or its certificate could not be read. The backend log names which.')
                    .replace('$1', p.port || '')));
        }
        if (state === 'stopped' && p.relaunch) {
            body.appendChild(el('p', 'dep-card-error',
                tr('deploy_card_stopped', 'This application does not stay up. Aegis tried $1 times and tries again about every 15 minutes. Its own log says why it stops.')
                    .replace('$1', p.relaunch.attempts)));
        }

        // The last failure stays on the card while it is the newest thing that
        // happened, because a site that stopped updating looks exactly like a
        // site nobody pushed to.
        if (p.lastError) {
            var entry = DEPLOY_ERRORS[p.lastError];
            body.appendChild(el('p', 'dep-card-error',
                entry ? tr(entry[0], entry[1]) : p.lastError));
        }
        if (p.needs) body.appendChild(needsQuestion(p.id, p.name, p.needs));

        // Said out loud, because the alternative is a card that looks exactly
        // like one about to be retried. A refusal about what the branch holds
        // does not become right by being run again, so the sweep stops after a
        // few attempts, and this is what tells the operator the next move is
        // theirs. The button below still works: it never goes through the sweep.
        if (p.pollGaveUp) {
            body.appendChild(el('p', 'dep-card-note',
                tr('deploy_card_gave_up',
                    'Aegis has stopped retrying this commit. Push a fix, or deploy it again by hand.')));
        }

        // Two versions side by side: the previous one keeps the visitors who
        // were on it until they leave, and a new commit waits for it. Said on
        // the card, because a push that does not deploy looks exactly like a
        // broken poller.
        if (p.draining) {
            body.appendChild(el('p', 'dep-card-note',
                tr('deploy_card_draining', '$1 still serves the visitors who were on it, last used $2.')
                    .replace('$1', String(p.draining.sha || '').slice(0, 7))
                    .replace('$2', ago(p.draining.lastSeen))));
        }
        if (p.pendingSha) {
            body.appendChild(el('p', 'dep-card-note',
                tr('deploy_card_pending', '$1 waits and deploys once the previous version stops.')
                    .replace('$1', String(p.pendingSha).slice(0, 7))));
        }

        var actions = el('div', 'dep-card-actions');

        var open = el('a', 'dep-btn dep-btn-ghost dep-btn-small',
            tr('deploy_card_open', 'Open'));
        open.href = '#project/' + encodeURIComponent(p.id) + '/overview';
        actions.appendChild(open);

        var again = el('button', 'dep-btn dep-btn-ghost dep-btn-small',
            tr('deploy_redeploy_cta', 'Deploy latest commit'));
        again.type = 'button';
        again.disabled = !isAdmin;
        again.addEventListener('click', function () { redeploy(p.id, again, card); });
        actions.appendChild(again);

        // Stops the version still serving its visitors and deploys the head of
        // the branch now. They move to the new version at their next request.
        if (p.draining) {
            var now = el('button', 'dep-btn dep-btn-ghost dep-btn-small',
                tr('deploy_now_cta', 'Deploy now'));
            now.type = 'button';
            now.disabled = !isAdmin;
            now.addEventListener('click', function () { redeploy(p.id, now, card, true); });
            actions.appendChild(now);
        }

        // Removing a project was reachable only by opening it first, which is a
        // click too many for the one thing an operator does to a site they
        // created by mistake. Icon-only and last, so the row still reads Open,
        // then Deploy, then the destructive one on its own.
        var drop = el('button', 'dep-btn dep-btn-ghost dep-btn-small dep-btn-danger dep-btn-icon');
        drop.type = 'button';
        drop.disabled = !isAdmin;
        drop.title = tr('deploy_delete_cta', 'Remove');
        drop.setAttribute('aria-label', tr('deploy_delete_cta', 'Remove') + ' ' + (p.name || p.id));
        drop.appendChild(binIcon());
        drop.addEventListener('click', function () { removeProject(p, drop, null); });
        actions.appendChild(drop);

        body.appendChild(actions);
        card.appendChild(body);
        return card;
    }

    /**
     * The empty state, pointed at whichever step is actually next.
     *
     * It used to offer "Connect GitHub" whether or not GitHub was connected,
     * which is the wrong instruction for the reader who has just finished
     * connecting it: they arrive at an empty Projects pane and the page sends
     * them back to the screen they came from. Once an App is registered, the
     * next thing to do is deploy something, so the primary button says that and
     * the steps above it say how.
     *
     * Reads `appInfo`, which `load()` fills from the status payload. That is
     * per tenant, like the registration behind it.
     */
    function paintHero() {
        var connected = !!(appInfo && appInfo.connected);
        var steps = document.getElementById('deploy-hero-steps');
        if (steps) steps.hidden = !connected || deployOff;
        var primary = document.getElementById('deploy-hero-primary');
        var secondary = document.getElementById('deploy-hero-secondary');
        // Nothing on the page switches Deploy back on, so nothing is offered.
        if (primary) primary.hidden = deployOff;
        if (secondary) secondary.hidden = deployOff;

        // The key goes on the element, not just the text: core's
        // `applyTranslations` repaints every [data-i18n] node on a language
        // switch, so a node whose text was set here and whose key was left
        // behind would snap back to the other state in the other language.
        var say = function (id, key, fallback) {
            var node = document.getElementById(id);
            if (!node) return;
            node.setAttribute('data-i18n', key);
            node.textContent = tr(key, fallback);
        };

        if (deployOff) {
            say('deploy-hero-title', 'deploy_hero_title_off', 'Deploy is switched off on this server');
            say('deploy-hero-body', 'deploy_hero_body_off',
                'No project can be listed or deployed until an administrator of the server switches it back on.');
            return;
        }
        say('deploy-hero-title',
            connected ? 'deploy_hero_title_ready' : 'deploy_hero_title',
            connected ? 'Deploy your first site' : 'Connect a repository and Aegis takes it from there');
        say('deploy-hero-body',
            connected ? 'deploy_hero_body_ready' : 'deploy_hero_body',
            connected
                ? 'GitHub is connected for this tenant. Four steps and a repository is live, then every push to the branch you pick republishes it on its own.'
                : 'Push to the production branch and the site follows.');
        say('deploy-hero-primary',
            connected ? 'deploy_hero_deploy' : 'deploy_hero_connect',
            connected ? 'Deploy a repository' : 'Connect GitHub');
        // A public repository clones with no App at all, so pasting a URL stays
        // a real way in even before anything is connected.
        say('deploy-hero-secondary',
            connected ? 'deploy_hero_manage' : 'deploy_hero_paste',
            connected ? 'Review the GitHub connection' : 'Paste a repository URL');

        if (primary) primary.href = connected ? '#new' : '#github';
        if (secondary) secondary.href = connected ? '#github' : '#new';
    }

    function renderProjects() {
        var hero = document.getElementById('deploy-hero');
        var block = document.getElementById('deploy-projects');
        var none = document.getElementById('deploy-project-none');
        var search = document.getElementById('deploy-project-search');
        var needle = (search && search.value.trim().toLowerCase()) || '';

        hero.hidden = !!projects.length;
        block.hidden = !projects.length;
        if (!hero.hidden) paintHero();

        var shown = projects.filter(function (p) {
            return !needle ||
                (p.name || '').toLowerCase().indexOf(needle) !== -1 ||
                (p.repoFullName || '').toLowerCase().indexOf(needle) !== -1;
        });
        none.hidden = !projects.length || !!shown.length;

        listEl.textContent = '';
        shown.forEach(function (p) { listEl.appendChild(projectCard(p)); });
        paintProjectCount();
    }

    /**
     * "N sites — N ports taken", beside the pane title.
     *
     * A port counts as taken when a project holds one, which is not the same as
     * the number of projects: a project that has never published has no port
     * yet, and one served through the shared host listener does not hold a port
     * of its own. Counting projects here would overstate what is actually
     * occupied on the machine.
     */
    function paintProjectCount() {
        var out = document.getElementById('deploy-projects-count');
        if (!out) return;
        var ports = projects.filter(function (p) { return !!p.port; }).length;
        var sitesKey = projects.length === 1 ? 'deploy_count_site_one' : 'deploy_count_sites';
        var portsKey = ports === 1 ? 'deploy_count_port_one' : 'deploy_count_ports';
        out.textContent = '';
        out.appendChild(el('span', '', tr(sitesKey, '{n} sites').replace('{n}', projects.length)));
        out.appendChild(el('span', 'dep-meta-sep'));
        out.appendChild(el('span', '', tr(portsKey, '{n} ports taken').replace('{n}', ports)));
    }

    /**
     * When the site was last published, in words the operator can act on.
     *
     * Relative rather than a timestamp: the question this answers is "did my push
     * from a minute ago land", and a clock time makes the reader do the
     * subtraction themselves.
     */
    /** A number as the page's language writes it, or a dash when there is none. */
    function figure(n, suffix) {
        if (n === null || n === undefined) return '-';
        var lang = document.documentElement.lang || undefined;
        return Number(n).toLocaleString(lang) + (suffix || '');
    }

    var TREND_PATHS = {
        up: ['M3 17l6-6 4 4 8-8', 'M14 7h7v7'],
        down: ['M3 7l6 6 4-4 8 8', 'M14 17h7v-7'],
        flat: ['M3 12h18', 'M17 8l4 4-4 4']
    };

    /**
     * Usefulness verdict beside the publish date. None for a site with less
     * than a week of figures: a verdict on three days would be a guess.
     */
    function verdictBadge(usage) {
        if (!usage || !usage.verdict || usage.verdict === 'new') return null;
        var labels = {
            active: tr('deploy_perf_verdict_active', 'Active'),
            declining: tr('deploy_perf_verdict_declining', 'Declining'),
            unused: tr('deploy_perf_verdict_unused', 'Unused')
        };
        return el('span', 'dep-card-verdict is-' + usage.verdict, labels[usage.verdict] || usage.verdict);
    }

    /**
     * The card's usage line: visitors over seven days and the week-on-week
     * arrow, the returning share, finished journeys when the project declares
     * a goal, and availability. Every figure is computed on the server tick.
     */
    function usageLine(u) {
        var line = el('p', 'dep-card-usage');
        function seg(cls) {
            var s = el('span', 'dep-card-usage-seg' + (cls ? ' ' + cls : ''), '');
            line.appendChild(s);
            return s;
        }

        var visitors = seg('');
        visitors.title = tr('deploy_perf_visitors_tip', 'Visitors over the last 7 days');
        visitors.appendChild(icon(['M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4 21a8 8 0 0 1 16 0']));
        visitors.appendChild(el('span', 'dep-card-visitors', figure(u.visitors7)));

        var trend = seg('');
        var dir = u.trend || 'flat';
        var arrow = icon(TREND_PATHS[dir]);
        arrow.setAttribute('class', 'dep-card-trend is-' + dir);
        trend.appendChild(arrow);
        trend.appendChild(el('span', '', u.trendPct === null || u.trendPct === undefined
            ? '-' : (u.trendPct > 0 ? '+' : '') + figure(u.trendPct, ' %')));
        trend.title = tr('deploy_perf_trend_tip', '$1 visitors over the last 7 days, $2 the 7 days before')
            .replace('$1', figure(u.visitors7)).replace('$2', figure(u.visitorsPrev7));

        seg('').textContent = tr('deploy_perf_returning', '$1 returning')
            .replace('$1', figure(u.returningPct, ' %'));
        if (u.goalVisits7 !== null && u.goalVisits7 !== undefined) {
            seg('dep-card-journeys').textContent = tr('deploy_perf_journeys', '$1 journeys')
                .replace('$1', figure(u.goalVisits7));
        }
        seg('').textContent = tr('deploy_perf_up', '$1 up')
            .replace('$1', figure(u.availability7, ' %'));
        return line;
    }

    function deployedLabel(p) {
        if (!p.deployedAt) return tr('deploy_never', 'Never published');
        return tr('deploy_published', 'Published $1').replace('$1', ago(p.deployedAt));
    }

    function redeploy(projectId, btn, card, force) {
        var idle = btn.textContent;
        stopWatching();
        btn.disabled = true;
        btn.textContent = tr('deploy_redeploy_working', 'Deploying');

        deployAction({
            url: '/api/deploy/projects/' + encodeURIComponent(projectId) + '/redeploy',
            body: force ? { force: true } : {},
            label: 'redeploy',
            errorFor: function (code) {
                return DEPLOY_ERRORS[code] || ['deploy_redeploy_busy', 'That project is already deploying.'];
            },
            report: function (msg) {
                // A refusal replaces the card's error line, so the reason sits
                // next to the project it belongs to rather than at the top of
                // the page.
                consoleNote(msg);
                if (card) cardError(card, msg);
            }
        })
            .then(function (res) {
                btn.disabled = !isAdmin;
                btn.textContent = idle;
                if (res.data && res.data.success) return loadProjects();
                return undefined;
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                btn.textContent = idle;
                console.error('[Deploy] redeploy failed:', e);
            });
    }

    /**
     * "reports-app needs openpyxl to run. Install it?" and two buttons.
     *
     * What the server needs (git, Python, Node) Deploy installs from the store
     * drawer, because Deploy is what needs it. What one site needs is that
     * site's decision, so it is asked. The backend has already worked out the
     * answer -- which file, which packages, which command -- and refused before
     * publishing, so nothing is down while the question waits.
     *
     * Yes writes the install command into the project's settings, where it is
     * visible and can be changed, then deploys again. It is not a one-off: the
     * same command runs on every deployment after, which is what makes the
     * next push work too. No changes nothing, and says what that means.
     *
     * A preview cannot answer: its settings are its parent's.
     */
    function needsQuestion(projectId, projectName, needs) {
        var box = el('div', 'dep-needs');
        var list = needs.packages && needs.packages.length
            ? packageList(needs.packages)
            : tr('deploy_needs_what_file', 'what $1 lists').replace('$1', needs.file);

        box.appendChild(el('p', 'dep-needs-question',
            tr('deploy_needs_question', '$1 needs $2 to run. Do you want to install it?')
                .replace('$1', projectName || projectId)
                .replace('$2', list)));

        var how = el('p', 'dep-needs-how', '');
        how.appendChild(document.createTextNode(
            tr('deploy_needs_how', 'Declared in $1. Yes runs this before every deployment of this site:')
                .replace('$1', needs.file) + ' '));
        how.appendChild(el('code', 'dep-code', needs.installCmd));
        box.appendChild(how);

        if (needs.preview) {
            box.appendChild(el('p', 'dep-note', tr('deploy_needs_preview',
                'A branch deploys the way its production project does. Answer on the production project, then remove and redeploy this branch.')));
            return box;
        }

        var note = el('p', 'dep-note', '');
        note.hidden = true;
        var actions = el('div', 'dep-card-actions');
        var yes = el('button', 'dep-btn dep-btn-small', tr('deploy_needs_yes', 'Yes, install and deploy'));
        var no = el('button', 'dep-btn dep-btn-ghost dep-btn-small', tr('deploy_needs_no', 'No'));
        yes.type = 'button';
        no.type = 'button';
        yes.disabled = !isAdmin;
        no.disabled = !isAdmin;

        yes.addEventListener('click', function () {
            yes.disabled = true;
            no.disabled = true;
            note.hidden = false;
            note.textContent = tr('deploy_auth_working', 'Saving.');
            window.api('/api/deploy/projects/' + encodeURIComponent(projectId) + '/settings', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ installCmd: needs.installCmd })
            })
                .then(function (r) { return readJson(r, 'settings'); })
                .then(function (data) {
                    if (!(data && data.success)) {
                        yes.disabled = !isAdmin;
                        no.disabled = !isAdmin;
                        note.textContent = settingsRefusal(data && data.error);
                        return;
                    }
                    note.hidden = true;
                    redeploy(projectId, yes, null);
                })
                .catch(function (e) {
                    yes.disabled = !isAdmin;
                    no.disabled = !isAdmin;
                    note.textContent = settingsRefusal(null);
                    console.error('[Deploy] installing what the site needs failed:', e);
                });
        });

        no.addEventListener('click', function () {
            actions.hidden = true;
            note.hidden = false;
            note.textContent = tr('deploy_needs_declined',
                'Nothing installed. The version that was serving still is, and this one will not start without $1. Declare an install command in aegis.deploy.json or in Settings when you are ready.')
                .replace('$1', list);
        });

        actions.appendChild(yes);
        actions.appendChild(no);
        box.appendChild(actions);
        box.appendChild(note);
        return box;
    }

    /** "openpyxl", or the first six and "and 3 more". Same cut as the backend's. */
    function packageList(packages) {
        var max = 6;
        if (packages.length <= max) return packages.join(', ');
        return packages.slice(0, max).join(', ') + ' '
            + tr('deploy_needs_more', 'and $1 more').replace('$1', String(packages.length - max));
    }

    /**
     * The question again, under the console's refusal line, because that is
     * where the operator is looking when a deployment they clicked stops on it.
     * Cleared on every poll that has nothing to ask, so a new run never shows
     * the previous one's question.
     */
    function consoleNeeds(run) {
        var note = document.getElementById('deploy-run-note');
        var old = document.getElementById('deploy-run-needs');
        if (old) old.parentNode.removeChild(old);
        if (!note || run.status === 'running' || run.error !== 'needs_dependencies' || !run.needs) return;
        var box = needsQuestion(run.projectId, run.projectName, run.needs);
        box.id = 'deploy-run-needs';
        note.parentNode.insertBefore(box, note.nextSibling);
    }

    // --- The build console --------------------------------------------------

    /**
     * How often the console asks what happened.
     *
     * Polled, not streamed. Server-sent events fit the shape better and fail
     * worse: this backend is installed behind whatever reverse proxy the
     * customer already runs, and a buffered SSE connection shows an empty
     * console rather than an error. Twice a second reads as live.
     *
     * ponytail: a poll with a line cursor. Worth revisiting only if a tenant
     * ever watches many builds at once.
     */
    var RUN_POLL_MS = 500;

    var runTimer = null;
    var runClockTimer = null;
    var currentRun = null;
    var runCursor = 0;
    /**
     * One poll at a time. A poll slower than RUN_POLL_MS used to be overtaken by
     * the next one, both asked for the lines after the same cursor, and every
     * line arrived twice: the console read as the deployment repeating itself.
     */
    var runPolling = false;
    /** The run the console shows now. An answer about another one is dropped. */
    var runShown = null;
    /**
     * Whether the log follows its last line. On by default, off while the
     * reader has scrolled up to read something, on again once they scroll back
     * to the bottom.
     */
    var runFollow = true;
    /** Consecutive 404s tolerated while the backend is still resolving the repository. */
    var runMisses = 0;
    var RUN_MISS_LIMIT = 40;

    /**
     * Runs still going: run id -> project id. Feeds the card's "Building" badge
     * and the "N running" pill on the rail.
     *
     * Keyed by run id and not by project id, which is what it was until 0.1.3
     * and is why the pill got stuck. A first deployment starts recording before
     * the repository has been parsed, so its `projectId` is empty on the first
     * polls and becomes the real id a second later. The entry went in under `''`
     * and the delete looked for the project id, found nothing, and left it: the
     * rail then read "1 running" over a deployment whose every stage was green,
     * for as long as the page stayed open. A run id never changes, so the key
     * used to file an entry is the key used to remove it.
     */
    var runningRuns = {};

    function runningFor(projectId) {
        if (!projectId) return false;
        for (var id in runningRuns) {
            if (runningRuns[id] === projectId) return true;
        }
        return false;
    }

    /** Files or forgets one run, and repaints only when that changed something. */
    function markRun(runId, projectId, isRunning) {
        if (!runId) return;
        var had = Object.prototype.hasOwnProperty.call(runningRuns, runId);
        // The project id is refreshed on every poll even when the count did
        // not move: it is empty on a first deployment's first polls, and the
        // card that says "Building" is found through it.
        if (isRunning) runningRuns[runId] = projectId || '';
        else delete runningRuns[runId];
        if (had !== !!isRunning) paintRunningCount();
    }

    function stopRunPolling() {
        if (runTimer) clearInterval(runTimer);
        if (runClockTimer) clearInterval(runClockTimer);
        runTimer = null;
        runClockTimer = null;
        // The console was the thing watching. Leaving it mid-build is what left
        // the rail's pill frozen on a count nothing would ever correct, so the
        // slower watch takes over here.
        syncRunWatch();
    }

    /**
     * "Saving." that does not stay "Saving." forever. A request still open
     * after a few seconds says so, and that the page will update, instead of
     * leaving the operator to guess whether anything is happening. Returns the
     * function that cancels it, called once the answer arrives.
     */
    var SLOW_SAVE_MS = 6000;
    function slowSaveNote(say) {
        var timer = setTimeout(function () {
            say(tr('deploy_save_slow',
                'Still waiting for Aegis: a deployment or a restart is holding it. This updates when it answers.'));
        }, SLOW_SAVE_MS);
        return function () { clearTimeout(timer); };
    }

    function consoleNote(msg) {
        var note = document.getElementById('deploy-run-note');
        if (!note) return;
        note.textContent = msg || '';
        note.hidden = !msg;
    }

    /**
     * "Deploy now" under a run that waited on the previous version. The note
     * above it says to use Deploy now, and the only one was on the project
     * card, two pages away. Admins only, like the card's.
     */
    function consoleDeployNow(run) {
        var note = document.getElementById('deploy-run-note');
        if (!note || !isAdmin || (run.error !== 'queued' && run.error !== 'slot_busy')) return;
        var now = el('button', 'dep-btn dep-btn-ghost dep-btn-small', tr('deploy_now_cta', 'Deploy now'));
        now.type = 'button';
        now.id = 'deploy-run-now';
        now.addEventListener('click', function () { redeploy(run.projectId, now, null, true); });
        note.appendChild(document.createTextNode(' '));
        note.appendChild(now);
    }

    /**
     * A run refused before it did anything: another deployment of the project
     * was going, or the previous version was still serving its visitors. Not a
     * failure of the commit, so not painted as one.
     */
    var NOT_STARTED = { busy: true, queued: true, slot_busy: true };

    function runStateOf(run) {
        if (run.status === 'running') return 'running';
        if (run.status === 'ready') return 'published';
        if (run.status === 'cancelled' || NOT_STARTED[run.error]) return 'cancelled';
        return 'failed';
    }

    function runStateLabel(run) {
        if (run.status === 'running') return tr('deploy_run_running', 'Building');
        if (run.status === 'ready') return tr('deploy_run_ready', 'Published');
        if (run.status === 'cancelled') return tr('deploy_run_cancelled', 'Cancelled');
        if (NOT_STARTED[run.error]) return tr('deploy_run_not_started', 'Not started');
        return tr('deploy_run_failed', 'Failed');
    }

    var STAGE_LABELS = {
        clone: ['deploy_stage_clone', 'Clone'],
        install: ['deploy_stage_install', 'Install'],
        build: ['deploy_stage_build', 'Build'],
        check: ['deploy_stage_check', 'Acceptance test'],
        publish: ['deploy_stage_publish', 'Publish'],
        migrate: ['deploy_stage_migrate', 'Migrations']
    };

    /**
     * A stage's name, or its key when this page has never heard of it.
     *
     * A backend can be newer than the page in front of it -- the files are read
     * per request, the module tree is read at boot -- and looking the key up
     * blind used to throw here, which blanked the whole console over a stage
     * that had only just been added.
     */
    function stageLabel(key) {
        var entry = STAGE_LABELS[key];
        return entry ? tr(entry[0], entry[1]) : key;
    }

    var TRIGGER_LABELS = {
        create: ['deploy_trigger_create', 'First deployment'],
        manual: ['deploy_trigger_manual', 'Started by hand'],
        push: ['deploy_trigger_push', 'Push on the branch'],
        poll: ['deploy_trigger_poll', 'New commit found by polling'],
        rollback: ['deploy_trigger_rollback', 'Rollback']
    };

    function triggerLabel(trigger) {
        var entry = TRIGGER_LABELS[trigger];
        return entry ? tr(entry[0], entry[1]) : trigger;
    }

    /**
     * Repaints the console.
     *
     * The stage list is rebuilt on every poll and the log is appended to, not
     * rebuilt: a log that is re-rendered twice a second cannot be selected with
     * the mouse, and losing a half-copied error message is the one thing an
     * operator needs from this screen.
     */
    /** The header clock. Called from paintRun and from its own tick. */
    function paintClock() {
        var node = document.getElementById('deploy-run-clock');
        if (!node || !currentRun) return;
        node.textContent = elapsed(currentRun.startedAt, currentRun.endedAt);
    }

    function paintRun(run, lines, resync) {
        document.getElementById('deploy-run-name').textContent = run.projectName || run.projectId;
        // Painted here as well as on the tick: a run that was already over when
        // the console opened stops the tick on its first poll, and the clock
        // would never have been written at all.
        paintClock();

        var branchEl = document.getElementById('deploy-run-branch');
        branchEl.textContent = run.branch || '';
        branchEl.hidden = !run.branch;

        var shaEl = document.getElementById('deploy-run-sha');
        shaEl.textContent = run.sha ? run.sha.slice(0, 8) : '';
        shaEl.hidden = !run.sha;

        setPill(document.getElementById('deploy-run-status'), runStateOf(run), runStateLabel(run));

        var cancel = document.getElementById('deploy-run-cancel');
        cancel.hidden = run.status !== 'running' || !isAdmin;

        // The stage list is rebuilt on every poll; the log is not. It hangs
        // below the list rather than under the running stage, because moving a
        // scrollable node between parents resets its scroll, and losing the
        // reader's place mid-error is worse than the nesting is worth.
        //
        // Nor is it taken out and put back. It used to be, around a
        // `textContent = ''` on the list, and a node out of the document loses
        // its scroll position: every poll put the log back at its first line,
        // so it could never follow the build and the reader was pinned to the
        // top. The stages are now removed around it and inserted before it.
        var stagesBox = document.getElementById('deploy-run-stages');
        var logBox = document.getElementById('deploy-run-log');
        var keepLog = logBox && !resync && logBox.parentNode === stagesBox ? logBox : null;
        Array.prototype.slice.call(stagesBox.childNodes).forEach(function (n) {
            if (n !== keepLog) stagesBox.removeChild(n);
        });

        run.stages.forEach(function (s) {
            // A skipped stage is not a stage. A static site installs nothing and
            // builds nothing, and a box for each says the opposite of that: it
            // reads as work still to come. They appear the moment the clone
            // shows there is something to install, and never otherwise.
            if (s.status === 'skipped') return;
            var wrap = el('div', 'dep-stage is-' + s.status);
            var head = el('div', 'dep-stage-head');
            head.appendChild(statusMark('dep-stage-mark', s.status));
            head.appendChild(el('span', 'dep-stage-name', stageLabel(s.key)));
            if (s.startedAt && s.endedAt) {
                head.appendChild(el('span', 'dep-stage-time', clock(s.endedAt - s.startedAt)));
            } else if (s.status === 'running') {
                head.appendChild(el('span', 'dep-stage-time', elapsed(s.startedAt || run.startedAt)));
            }
            wrap.appendChild(head);
            if (s.detail) wrap.appendChild(el('p', 'dep-stage-detail', s.detail));
            stagesBox.insertBefore(wrap, keepLog);
        });

        var log = keepLog;
        if (!log) {
            log = el('div', 'dep-log');
            log.id = 'deploy-run-log';
            log.addEventListener('scroll', function () {
                runFollow = log.scrollTop + log.clientHeight >= log.scrollHeight - 24;
            });
            stagesBox.appendChild(log);
            runFollow = true;
        }

        (lines || []).forEach(function (line) {
            var node = el('div', 'dep-log-line');
            node.appendChild(el('span', 'dep-log-at', new Date(line.at).toTimeString().slice(0, 8)));
            node.appendChild(el('span', 'dep-log-text', line.text));
            log.appendChild(node);
        });
        var placeholder = log.querySelector('.dep-log-wait');
        if (placeholder && log.childNodes.length > 1) placeholder.remove();
        else if (!log.childNodes.length) {
            log.appendChild(el('div', 'dep-log-line dep-log-wait',
                tr('deploy_run_waiting', 'Waiting for output.')));
        }
        // Anchored to the last line, so what is happening now is what is on
        // screen. Scrolling up to read an earlier error lets go of it, and the
        // next line does not snatch the reader back; scrolling to the bottom
        // anchors it again.
        if (runFollow) log.scrollTop = log.scrollHeight;

        var meta = document.getElementById('deploy-run-meta');
        meta.textContent = '';
        metaRow(meta, 'dep-meta-row', tr('deploy_meta_trigger', 'Trigger'), triggerLabel(run.trigger));
        metaRow(meta, 'dep-meta-row', tr('deploy_meta_actor', 'Started by'), run.actor);
        metaRow(meta, 'dep-meta-row', tr('deploy_meta_branch', 'Branch'), run.branch);
        metaRow(meta, 'dep-meta-row', tr('deploy_meta_commit', 'Commit'), run.sha ? run.sha.slice(0, 8) : '');
        metaRow(meta, 'dep-meta-row', tr('deploy_meta_started', 'Started'), ago(run.startedAt));
        metaRow(meta, 'dep-meta-row', tr('deploy_meta_duration', 'Duration'),
            run.endedAt ? clock(run.endedAt - run.startedAt) : '');

        var project = projectById(run.projectId);
        if (project && project.url && project.lastSha) {
            var a = el('a', 'dep-meta-value', project.url);
            a.href = project.url;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            metaRow(meta, 'dep-meta-row', tr('deploy_meta_site', 'Site'), a);
        }
    }

    function pollRun(runId) {
        if (runPolling) return Promise.resolve();
        runPolling = true;
        return window.api('/api/deploy/runs/' + encodeURIComponent(runId) + '?after=' + runCursor)
            .then(function (r) {
                if (runId !== runShown) return null;
                if (r.status === 404) {
                    runMisses += 1;
                    if (runMisses < RUN_MISS_LIMIT) return null;
                    stopRunPolling();
                    consoleNote(tr('deploy_run_gone',
                        'That build console is no longer in memory. Its result is on the project.'));
                    return null;
                }
                runMisses = 0;
                return readJson(r, 'run');
            })
            .then(function (data) {
                if (!data || !data.success || runId !== runShown) return undefined;
                var run = data.run;
                currentRun = run;
                // The answer covers [cursor - lines, cursor). Anything below
                // the cursor this page already holds is painted, and is cut
                // rather than painted twice.
                var lines = run.lines || [];
                if (!run.resync) {
                    var from = run.cursor - lines.length;
                    if (from < runCursor) lines = lines.slice(runCursor - from);
                }
                runCursor = run.resync ? run.cursor : Math.max(runCursor, run.cursor);

                var wasRunning = Object.prototype.hasOwnProperty.call(runningRuns, runId);
                markRun(runId, run.projectId, run.status === 'running');
                if (wasRunning && run.status !== 'running') {
                    // The card said "Building"; the run is over and the project
                    // record now says what happened.
                    loadProjects();
                }

                paintRun(run, lines, run.resync);
                if (run.status !== 'running') {
                    stopRunPolling();
                    if (run.error) {
                        var entry = DEPLOY_ERRORS[run.error];
                        consoleNote(entry ? tr(entry[0], entry[1]) : run.error);
                        consoleDeployNow(run);
                    }
                }
                consoleNeeds(run);
                return undefined;
            })
            .catch(function (e) {
                // Reached when the answer was not JSON, which on this page means
                // the request fell through to the SPA instead of reaching the
                // extension: a backend that has not been restarted since this
                // route was added. Saying so beats a console that just stops.
                stopRunPolling();
                consoleNote(tr('deploy_run_unreadable',
                    'Aegis stopped answering about this deployment. Restart the backend if it has not been restarted since the last update, then reopen this console.'));
                console.error('[Deploy] run poll failed:', e);
            })
            .then(function () { runPolling = false; });
    }

    /**
     * The console before the server has answered anything about this run.
     *
     * The id is minted here and the deployment starts on the request that
     * carries it, so for the first poll or three there is genuinely nothing to
     * fetch. Painting the five stages as pending says "this has started and is
     * waiting", which a blank pane does not: a blank pane reads as a broken
     * page, and that is what it was read as.
     */
    function pendingRun() {
        return {
            projectId: '',
            projectName: tr('deploy_run_starting', 'Starting'),
            branch: null,
            sha: null,
            trigger: '',
            actor: null,
            status: 'running',
            error: null,
            startedAt: Date.now(),
            endedAt: null,
            stages: ['clone', 'install', 'build', 'check', 'publish'].map(function (k) {
                return { key: k, status: 'pending', startedAt: null, endedAt: null, detail: null };
            })
        };
    }

    function openConsole(runId) {
        if (!runId) return goTo('runs');
        runShown = runId;
        runCursor = 0;
        runMisses = 0;
        currentRun = pendingRun();
        consoleNote('');
        document.getElementById('deploy-run-stages').textContent = '';
        document.getElementById('deploy-run-meta').textContent = '';
        document.getElementById('deploy-run-clock').textContent = '';
        paintRun(currentRun, [], true);

        pollRun(runId);
        runTimer = setInterval(function () { pollRun(runId); }, RUN_POLL_MS);
        // Twice a second beats every five seconds, so the slower watch stands
        // down while this console is open.
        syncRunWatch();
        // The header clock ticks on its own so a slow poll does not freeze it.
        runClockTimer = setInterval(paintClock, 1000);

        var cancel = document.getElementById('deploy-run-cancel');
        cancel.onclick = function () { cancelRun(runId, cancel); };
        return undefined;
    }

    function cancelRun(runId, btn) {
        btn.disabled = true;
        window.api('/api/deploy/runs/' + encodeURIComponent(runId) + '/cancel', { method: 'POST' })
            .then(function (r) { return readJson(r, 'run cancel'); })
            .then(function (data) {
                btn.disabled = false;
                if (!data || !data.success) {
                    consoleNote(tr('deploy_run_cancel_failed',
                        'That deployment had already finished.'));
                }
                return undefined;
            })
            .catch(function (e) {
                btn.disabled = false;
                console.error('[Deploy] cancel failed:', e);
            });
    }

    function runRow(run) {
        var btn = el('button', 'dep-listrow');
        btn.type = 'button';
        var main = el('div', 'dep-listrow-main');
        main.appendChild(el('span', 'dep-listrow-name', run.projectName || run.projectId));
        main.appendChild(el('span', 'dep-listrow-sub',
            [run.sha ? run.sha.slice(0, 8) : '', run.branch, triggerLabel(run.trigger),
                ago(run.startedAt)].filter(Boolean).join(' · ')));
        // Why it ended, on the row: a refusal at 0.0 s used to read as a bare
        // "Failed", and the reason was only in a console that said nothing.
        if (run.status !== 'running' && run.status !== 'ready' && run.error && DEPLOY_ERRORS[run.error]) {
            var why = DEPLOY_ERRORS[run.error];
            main.appendChild(el('span', 'dep-listrow-sub',
                why[2] ? tr(why[2], why[3]) : tr(why[0], why[1])));
        }
        btn.appendChild(main);
        btn.appendChild(pill(runStateOf(run), runStateLabel(run)));
        if (run.endedAt) {
            btn.appendChild(el('span', 'dep-stage-time', clock(run.endedAt - run.startedAt)));
        }
        btn.addEventListener('click', function () { goTo('console/' + run.id); });
        return btn;
    }

    /**
     * The history pane, and the difference between empty and unreadable.
     *
     * `(data && data.runs) || []` treated every answer as a list, so a refusal
     * from the host opt-in gate, an expired session and a backend that threw all
     * came out as "nothing has been deployed on this install yet" -- a sentence
     * about the install, made from a request that never got an answer, sitting
     * over a disk that holds sixty runs. The catch was worse: it left the pane
     * exactly as it was and said nothing at all.
     *
     * So the two states are told apart, and the pane says which one it is in.
     * The key moves with the text because core's `applyTranslations` repaints
     * every [data-i18n] node on a language switch, and a node left carrying the
     * other state's key would snap back to it.
     */
    function saysRuns(empty, key, fallback) {
        empty.hidden = false;
        empty.setAttribute('data-i18n', key);
        empty.textContent = tr(key, fallback);
    }

    var RUNS_UNREADABLE = ['deploy_runs_unreadable',
        'Aegis could not read the deployment history. This says nothing about what is deployed: reload the page, and check the backend is up.'];

    function loadRuns() {
        var box = document.getElementById('deploy-run-list');
        var empty = document.getElementById('deploy-runs-empty');
        return window.api('/api/deploy/runs')
            .then(function (r) { return readJson(r, 'runs'); })
            .then(function (data) {
                box.textContent = '';
                if (!data || !data.success) {
                    saysRuns(empty, RUNS_UNREADABLE[0], RUNS_UNREADABLE[1]);
                    console.error('[Deploy] runs refused:', (data && data.error) || 'no payload');
                    return undefined;
                }
                var list = data.runs || [];
                saysRuns(empty, 'deploy_runs_empty',
                    'Nothing has been deployed on this install yet.');
                empty.hidden = !!list.length;
                list.forEach(function (run) { box.appendChild(runRow(run)); });
                reconcileRunning(list);
                return undefined;
            })
            .catch(function (e) {
                box.textContent = '';
                saysRuns(empty, RUNS_UNREADABLE[0], RUNS_UNREADABLE[1]);
                console.error('[Deploy] runs failed:', e);
            });
    }

    /**
     * Replaces what this page believes is running with what the backend says.
     *
     * The console poll is the only thing that used to move that set, so it was
     * only ever right while a console was open on the page. Leave the console
     * mid-build and the pill kept its count after the build ended; come back to
     * a page reloaded while a deployment was going and the pill showed nothing.
     * The backend already answers the question on `/api/deploy/runs`, so this
     * takes the answer instead of accumulating one.
     */
    function reconcileRunning(list) {
        runningRuns = {};
        (list || []).forEach(function (run) {
            if (run.status === 'running') runningRuns[run.id] = run.projectId || '';
        });
        paintRunningCount();
    }

    /** How often the pill checks itself when no console is open on the page. */
    var RUN_WATCH_MS = 5000;
    var runWatchTimer = null;

    /**
     * Watches the runs the page believes are going, when nothing else is.
     *
     * Only while the pill has something on it and no console is polling: an
     * operator who left the build console is the case this covers, and a page
     * with nothing running asks nothing. Started and stopped by
     * `paintRunningCount`, which is the one function that knows the count moved.
     */
    function syncRunWatch() {
        var wanted = !runTimer && Object.keys(runningRuns).length > 0;
        if (wanted && !runWatchTimer) {
            runWatchTimer = setInterval(refreshRunning, RUN_WATCH_MS);
        } else if (!wanted && runWatchTimer) {
            clearInterval(runWatchTimer);
            runWatchTimer = null;
        }
    }

    // One request at a time, like the console poll: a backend that takes longer
    // than a tick to answer used to get a new request every tick on top of the
    // ones it had not answered yet.
    var refreshingRunning = false;
    function refreshRunning() {
        if (refreshingRunning) return Promise.resolve();
        refreshingRunning = true;
        return window.api('/api/deploy/runs')
            .then(function (r) { refreshingRunning = false; return readJson(r, 'runs'); }, function (e) {
                refreshingRunning = false;
                throw e;
            })
            .then(function (data) {
                if (!data || !data.success) return undefined;
                var before = Object.keys(runningRuns).length;
                reconcileRunning(data.runs);
                // A build that ended somewhere else changed what the cards say.
                if (before !== Object.keys(runningRuns).length) loadProjects();
                return undefined;
            })
            // A blip must not empty the pill: the next tick asks again.
            .catch(function (e) { console.error('[Deploy] running count refresh failed:', e); });
    }

    // --- One project --------------------------------------------------------

    var HISTORY_STATE = { ready: 'published', failed: 'failed', cancelled: 'cancelled' };

    /**
     * The label on a history row's pill.
     *
     * "Published", not "Live": every row but the top one is a version that has
     * since been replaced, and a list of five rows all reading Live says the
     * site is serving five things at once. The refusal code goes in the line
     * underneath, where the pill's uppercase styling cannot mangle it.
     */
    function historyLabel(status) {
        if (status === 'ready') return tr('deploy_run_ready', 'Published');
        if (status === 'cancelled') return tr('deploy_run_cancelled', 'Cancelled');
        return tr('deploy_run_failed', 'Failed');
    }

    /**
     * One project: what it serves, what it did, and the way back.
     *
     * The history comes from the project record, which survives a restart, and
     * the console list comes from memory, which does not. Both are shown: the
     * record says whether a deployment worked, the run says why it did not.
     */
    // --- The project page --------------------------------------------------

    /**
     * The project page is tabbed, and the tab is in the hash.
     *
     * One long page with six panels stacked on it was readable while there were
     * two. It is not the shape of the thing being managed: a project has an
     * overview somebody opens twenty times a day and settings they touch once,
     * and those do not belong in the same scroll. `#project/<id>/<tab>` also
     * means a colleague can be sent straight to the variables.
     */
    // One entry per tab: id is the hash segment, labelKey/labelFallback go
    // through tr() at the render site below, render is the panel builder,
    // hiddenForPreview marks tabs a preview project may not show. Used to be
    // three separate lists (tab id/label, the preview exclusion check, the
    // renderDetail dispatch) that had to be kept in sync by hand; this is the
    // one place that knowledge lives now.
    var PROJECT_TABS = [
        { id: 'overview', labelKey: 'deploy_tab_overview', labelFallback: 'Overview', render: overviewTab, hiddenForPreview: false },
        { id: 'deployments', labelKey: 'deploy_tab_deployments', labelFallback: 'Deployments', render: deploymentsTab, hiddenForPreview: false },
        // A preview is not measured.
        { id: 'performance', labelKey: 'deploy_nav_performance', labelFallback: 'Performance', render: performanceTab, hiddenForPreview: true },
        { id: 'previews', labelKey: 'deploy_tab_previews', labelFallback: 'Previews', render: previewsPanel, hiddenForPreview: true },
        { id: 'env', labelKey: 'deploy_tab_env', labelFallback: 'Variables', render: envPanel, hiddenForPreview: false },
        // Shown on a preview too: a preview writes its own data folder, under
        // its own id, and looking at what a branch wrote is most of why anyone
        // deploys one.
        { id: 'data', labelKey: 'deploy_tab_data', labelFallback: 'Data', render: dataTab, hiddenForPreview: false },
        { id: 'domains', labelKey: 'deploy_tab_domains', labelFallback: 'Domains', render: domainsTab, hiddenForPreview: true },
        // Shown on a preview too: a preview is its own project record with its
        // own auth, and a branch under review is exactly what somebody wants to
        // put behind a login.
        { id: 'authentification', labelKey: 'deploy_tab_auth', labelFallback: 'Authentication', render: authTab, hiddenForPreview: false },
        { id: 'settings', labelKey: 'deploy_tab_settings', labelFallback: 'Settings', render: settingsTab, hiddenForPreview: false }
    ];

    function tabById(id) {
        for (var i = 0; i < PROJECT_TABS.length; i++) {
            if (PROJECT_TABS[i].id === id) return PROJECT_TABS[i];
        }
        return null;
    }

    function projectTabName(raw) {
        return tabById(raw) ? raw : 'overview';
    }

    function projectTabBar(project, current) {
        var bar = el('nav', 'dep-tabs');
        bar.setAttribute('aria-label', tr('deploy_tabs_label', 'This project'));
        PROJECT_TABS.forEach(function (tab) {
            // A preview has no previews of its own and cannot take a host name,
            // so it is shown neither tab rather than two that refuse.
            if (project.parentId && tab.hiddenForPreview) return;
            var link = el('a', 'dep-tab' + (tab.id === current ? ' is-current' : ''), tr(tab.labelKey, tab.labelFallback));
            link.href = '#project/' + encodeURIComponent(project.id) + '/' + tab.id;
            if (tab.id === current) link.setAttribute('aria-current', 'page');
            bar.appendChild(link);
        });
        return bar;
    }

    function renderDetail(projectId, tab) {
        var p = projectById(projectId);
        var body = document.getElementById('deploy-detail-body');
        var tools = document.getElementById('deploy-detail-tools');
        var storage = window.DeployStorage;

        // The storage page holds a form somebody is halfway through, and this
        // function runs again whenever the project list is refetched: after a
        // deployment, after a switch. Rebuilding the page then would empty the
        // form under their hands, so a page already drawn for this project is
        // left where it is and only the header is repainted.
        var keep = !!p && !!storage && tab === 'storage' && body.getAttribute('data-storage') === p.id;
        // The charts too: redrawing them would put the period somebody chose
        // back to 30 days each time the list is refetched.
        var keepCharts = !!p && tab === 'performance' && body.getAttribute('data-charts') === p.id;
        if (!keep && !keepCharts) {
            body.textContent = '';
            body.removeAttribute('data-storage');
            body.removeAttribute('data-charts');
        }
        if (tools) tools.textContent = '';

        if (!p) {
            document.getElementById('deploy-detail-name').textContent = '';
            document.getElementById('deploy-detail-status').textContent = '';
            document.getElementById('deploy-detail-url').textContent = '';
            body.appendChild(el('p', 'dep-empty',
                tr('deploy_detail_gone', 'That project is not in the list. Reload the page.')));
            return;
        }

        document.getElementById('deploy-detail-name').textContent = p.name;
        var state = projectState(p);
        setPill(document.getElementById('deploy-detail-status'), state, stateLabel(state));

        var urlEl = document.getElementById('deploy-detail-url');
        urlEl.textContent = p.lastSha ? p.url : '';
        urlEl.href = p.url || '#';

        // Where the project keeps its data (deploy-storage.js). The gear draws
        // itself once the backend says this project can use it, and its page
        // is a sub-page rather than a tab: it is visited to move the data and
        // not to read anything.
        if (storage && tools) storage.gear(p, tools);
        if (storage && tab === 'storage') {
            if (!keep) {
                body.setAttribute('data-storage', p.id);
                body.appendChild(storage.page(p));
            }
            return;
        }

        if (keepCharts) return;
        var at = projectTabName(tab);
        if (at === 'performance') body.setAttribute('data-charts', p.id);
        body.appendChild(projectTabBar(p, at));
        body.appendChild(tabById(at).render(p));
    }

    /** This site's own history, the charts the Performance pane opens on a row. */
    function performanceTab(project) {
        var box = el('div', 'dep-block');
        if (window.DeployPerformance) window.DeployPerformance.site(box, performanceDeps(), project);
        return box;
    }

    /**
     * What is live, and how to change it.
     *
     * The four facts an operator opens a project for -- the address, the state,
     * the commit, when -- above everything they might do about it. The
     * thumbnail is generated from the name rather than being a screenshot of the
     * site: taking one means loading a page from a repository in a headless
     * browser on the audit server, which is a lot of machinery for a picture.
     */
    function overviewTab(project) {
        var wrap = el('div', 'dep-block');

        var head = el('div', 'dep-prod-head');
        head.appendChild(el('h2', 'dep-subtitle', project.parentId
            ? tr('deploy_prod_preview', 'Preview deployment')
            : tr('deploy_prod_title', 'Production deployment')));

        var actions = el('div', 'dep-card-actions');
        if (project.lastSha && project.url) {
            var visit = el('a', 'dep-btn dep-btn-small', tr('deploy_prod_visit', 'Visit'));
            visit.href = project.url;
            visit.target = '_blank';
            visit.rel = 'noopener noreferrer';
            actions.appendChild(visit);
        }
        var rollNote = el('p', 'dep-note', '');
        rollNote.hidden = true;
        var releases = project.releases || [];
        if (releases.length) {
            var back = el('button', 'dep-btn dep-btn-ghost dep-btn-small',
                tr('deploy_prod_rollback', 'Instant rollback'));
            back.type = 'button';
            back.disabled = !isAdmin;
            back.addEventListener('click', function () {
                promote(project, releases[0].sha, back, rollNote);
            });
            actions.appendChild(back);
        }
        var again = el('button', 'dep-btn dep-btn-ghost dep-btn-small',
            tr('deploy_redeploy_cta', 'Deploy latest commit'));
        again.type = 'button';
        again.disabled = !isAdmin;
        again.addEventListener('click', function () { redeploy(project.id, again, null); });
        actions.appendChild(again);
        head.appendChild(actions);
        wrap.appendChild(head);

        var card = el('div', 'dep-prod');
        card.appendChild(artFor(project));

        var facts = el('div', 'dep-prod-facts');

        if (project.lastSha && project.url) {
            var link = el('a', 'dep-mono dep-detail-url', project.url);
            link.href = project.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            metaRow(facts, 'dep-prod-fact', tr('deploy_prod_address', 'Address'), link);
        } else {
            metaRow(facts, 'dep-prod-fact', tr('deploy_prod_address', 'Address'),
                tr('deploy_prod_nothing', 'nothing published yet'));
        }

        if (project.hostUrl) {
            var host = el('a', 'dep-mono dep-detail-url', project.hostUrl);
            host.href = project.hostUrl;
            host.target = '_blank';
            host.rel = 'noopener noreferrer';
            metaRow(facts, 'dep-prod-fact', tr('deploy_tab_domains', 'Domains'), host);
        } else if (!project.parentId) {
            var add = el('a', 'dep-meta-value', tr('deploy_prod_add_domain', 'add a host name'));
            add.href = '#project/' + encodeURIComponent(project.id) + '/domains';
            metaRow(facts, 'dep-prod-fact', tr('deploy_tab_domains', 'Domains'), add);
        }

        metaRow(facts, 'dep-prod-fact', tr('deploy_prod_status', 'Status'),
            pill(projectState(project), stateLabel(projectState(project))));
        metaRow(facts, 'dep-prod-fact', tr('deploy_prod_created', 'Published'), deployedLabel(project));
        metaRow(facts, 'dep-prod-fact', tr('deploy_prod_source', 'Source'),
            [project.branch, project.lastSha ? project.lastSha.slice(0, 8) : ''].filter(Boolean).join(' · '));
        metaRow(facts, 'dep-prod-fact', tr('deploy_meta_repo', 'Repository'), project.repoFullName);
        if (project.runtime === 'node') {
            metaRow(facts, 'dep-prod-fact', tr('deploy_meta_process', 'Process'), project.running
                ? tr('deploy_meta_process_up', 'answering')
                : tr('deploy_meta_process_down', 'not running'));
        }
        card.appendChild(facts);
        wrap.appendChild(card);
        wrap.appendChild(rollNote);

        if (project.lastError) {
            var entry = DEPLOY_ERRORS[project.lastError];
            wrap.appendChild(el('p', 'dep-card-error',
                entry ? tr(entry[0], entry[1]) : project.lastError));
        }
        if (project.needs) wrap.appendChild(needsQuestion(project.id, project.name, project.needs));

        // Active branches, the way the overview shows them: what else is
        // deployed from this repository, with a link into the tab that manages
        // them.
        if (!project.parentId) {
            var previews = project.previews || [];
            wrap.appendChild(el('h2', 'dep-subtitle', tr('deploy_prod_branches', 'Active branches')));
            if (!previews.length) {
                var none = el('p', 'dep-hint', tr('deploy_prod_branches_none',
                    'Only the production branch is deployed. Another branch can be, on a port of its own.'));
                wrap.appendChild(none);
            } else {
                var rows = el('div', 'dep-rows');
                previews.forEach(function (preview) {
                    var line = el('div', 'dep-listrow');
                    var main = el('div', 'dep-listrow-main');
                    main.appendChild(el('code', 'dep-code', preview.branch));
                    main.appendChild(el('span', 'dep-listrow-sub',
                        [preview.lastSha ? preview.lastSha.slice(0, 8) : null,
                        preview.deployedAt ? ago(preview.deployedAt) : null]
                            .filter(Boolean).join(' · ')));
                    line.appendChild(main);
                    var pstate = projectState(preview);
                    line.appendChild(pill(pstate, stateLabel(pstate)));
                    var open = el('a', 'dep-btn dep-btn-ghost dep-btn-small',
                        tr('deploy_previews_open', 'Open'));
                    open.href = '#project/' + encodeURIComponent(preview.id) + '/overview';
                    line.appendChild(open);
                    rows.appendChild(line);
                });
                wrap.appendChild(rows);
            }
            var manage = el('a', 'dep-btn dep-btn-ghost dep-btn-small',
                tr('deploy_prod_manage_branches', 'Deploy another branch'));
            manage.href = '#project/' + encodeURIComponent(project.id) + '/previews';
            wrap.appendChild(manage);
        }

        return wrap;
    }

    /** What this project has published, and what it can be put back to. */
    function deploymentsTab(project) {
        var wrap = el('div', 'dep-block');

        wrap.appendChild(el('h2', 'dep-subtitle', tr('deploy_detail_history', 'Deployments')));
        var history = project.history || [];
        if (!history.length) {
            wrap.appendChild(el('p', 'dep-empty',
                tr('deploy_hist_empty', 'Nothing recorded yet for this project.')));
        } else {
            var rows = el('div', 'dep-rows');
            history.forEach(function (h) {
                var line = el('div', 'dep-listrow');
                var main = el('div', 'dep-listrow-main');
                main.appendChild(el('span', 'dep-listrow-name',
                    h.sha ? h.sha.slice(0, 8) : tr('deploy_hist_nosha', 'no commit')));
                main.appendChild(el('span', 'dep-listrow-sub',
                    [triggerLabel(h.trigger), h.actor, h.error, ago(h.at)]
                        .filter(Boolean).join(' · ')));
                line.appendChild(main);
                line.appendChild(pill(HISTORY_STATE[h.status] || 'failed', historyLabel(h.status)));
                rows.appendChild(line);
            });
            wrap.appendChild(rows);
        }

        var consoles = el('a', 'dep-btn dep-btn-ghost dep-btn-small',
            tr('deploy_hist_consoles', 'Open the build consoles'));
        consoles.href = '#runs';
        wrap.appendChild(consoles);

        wrap.appendChild(el('h2', 'dep-subtitle', tr('deploy_releases_title', 'Versions kept on disk')));
        var releases = project.releases || [];
        if (!releases.length) {
            wrap.appendChild(el('p', 'dep-hint', tr('deploy_rollback_none',
                'Nothing to go back to. This project has published one version at most.')));
            return wrap;
        }

        wrap.appendChild(el('p', 'dep-hint', tr('deploy_releases_body',
            'Each publish keeps the version it replaced, five at a time. Putting one back is a folder swap: no clone, no build, and the site keeps its port.')));
        var note = el('p', 'dep-note', '');
        note.hidden = true;
        var rrows = el('div', 'dep-rows');
        releases.forEach(function (release) {
            var line = el('div', 'dep-listrow');
            var main = el('div', 'dep-listrow-main');
            main.appendChild(el('code', 'dep-code', release.sha.slice(0, 8)));
            main.appendChild(el('span', 'dep-listrow-sub', ago(release.at)));
            line.appendChild(main);
            var put = el('button', 'dep-btn dep-btn-ghost dep-btn-small',
                tr('deploy_release_cta', 'Serve this'));
            put.type = 'button';
            put.disabled = !isAdmin;
            put.addEventListener('click', function () { promote(project, release.sha, put, note); });
            line.appendChild(put);
            rrows.appendChild(line);
        });
        wrap.appendChild(rrows);
        wrap.appendChild(note);
        return wrap;
    }

    /** The host part of a URL, or '' when it does not parse. */
    function hostOf(url) {
        try { return new URL(url).hostname; } catch (_) { return ''; }
    }

    /**
     * What a saved host name still needs, as a numbered list: the shared
     * listener (on or off, read from the project), then name resolution, which
     * Aegis cannot see and so always lists.
     */
    function hostnameSteps(project) {
        var box = el('div', 'dep-hostname-steps');
        var nameUrl = project.hostUrl || ('http://' + project.hostname + '/');
        box.appendChild(el('p', 'dep-hint', tr('deploy_hostname_steps_title',
            'For $1 to open this site, two things are needed, both outside this page:').replace('$1', nameUrl)));
        var list = el('ol', 'dep-manual-steps');
        list.appendChild(el('li', '', project.routerPort
            ? tr('deploy_hostname_step_router_on', 'Shared listener: on, port $1.').replace('$1', String(project.routerPort))
            : tr('deploy_hostname_step_router_off',
                'Shared listener: off. An administrator of this server adds AEGIS_SITES_ROUTER_PORT=80 to the Aegis service environment, opens that port in this server\'s firewall, then restarts the Aegis service.')));
        list.appendChild(el('li', '', tr('deploy_hostname_step_dns',
            'Name resolution: a DNS record (type A) points $1 at this server, $2. On one test machine, a line in its hosts file does the same.')
            .replace('$1', project.hostname).replace('$2', hostOf(project.url) || '-')));
        box.appendChild(list);
        box.appendChild(el('p', 'dep-hint', tr('deploy_hostname_step_result', 'Then $1 opens this site. Until then, it answers on $2.')
            .replace('$1', nameUrl).replace('$2', project.url || '-')));
        return box;
    }

    /** The name this site answers to, beside the port it always answers on. */
    function domainsTab(project) {
        var wrap = el('div', 'dep-block');
        wrap.appendChild(el('h2', 'dep-subtitle', tr('deploy_hostname_title', 'Host name')));
        // With a name saved, the page says what is still missing for it to
        // work, step by step: a one-line hint naming an environment variable
        // left the operator unsure whether Save had done anything at all.
        if (project.hostname) {
            wrap.appendChild(hostnameSteps(project));
        } else {
            wrap.appendChild(el('p', 'dep-hint', project.routerPort
                ? tr('deploy_hostname_body',
                    'The shared listener answers on port $1 for the name you give here. The site keeps its own port either way, and the name starts working once a DNS record or a hosts entry points at this server.')
                    .replace('$1', String(project.routerPort))
                : tr('deploy_hostname_off',
                    'The shared listener is off on this install. Set AEGIS_SITES_ROUTER_PORT on the host to answer by name. The site keeps its own port either way.')));
        }

        var field = el('input', 'dep-input');
        field.type = 'text';
        field.autocomplete = 'off';
        field.spellcheck = false;
        field.value = project.hostname || '';
        field.placeholder = 'intranet.example.local';
        field.disabled = !isAdmin;
        field.setAttribute('aria-label', tr('deploy_hostname_label', 'Host name'));
        wrap.appendChild(field);

        var save = el('button', 'dep-btn dep-btn-small', tr('deploy_hostname_save', 'Save'));
        save.type = 'button';
        save.disabled = !isAdmin;
        wrap.appendChild(save);

        var note = el('p', 'dep-note', '');
        note.hidden = true;
        wrap.appendChild(note);
        save.addEventListener('click', function () { saveHostname(project, field, save, note); });
        field.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' && !e.isComposing && isAdmin) saveHostname(project, field, save, note);
        });

        var rows = el('div', 'dep-rows');
        [[tr('deploy_domains_port', 'Always answers on'), project.url || '-'],
        [tr('deploy_domains_name', 'Answers by name on'), project.hostUrl ||
            (project.hostname
                ? tr('deploy_domains_name_waiting', '$1, not answering yet: shared listener off').replace('$1', project.hostname)
                : tr('deploy_domains_none', 'no name set'))]]
            .forEach(function (pair) {
                var line = el('div', 'dep-listrow');
                var main = el('div', 'dep-listrow-main');
                main.appendChild(el('span', 'dep-listrow-name', pair[0]));
                main.appendChild(el('span', 'dep-listrow-sub dep-mono', pair[1]));
                line.appendChild(main);
                rows.appendChild(line);
            });
        wrap.appendChild(rows);
        return wrap;
    }

    /** Everything about this project that is a decision rather than a fact. */
    function settingsTab(project) {
        var wrap = el('div', 'dep-block');

        // How this site answers a path with no file behind it. A built single
        // page application has one file and many routes, so a refresh on
        // /dashboard is a 404 unless something says otherwise.
        wrap.appendChild(el('h2', 'dep-subtitle', tr('deploy_serving_title', 'Unknown paths')));
        wrap.appendChild(el('p', 'dep-hint', tr('deploy_serving_body',
            'A path with no file behind it answers 404. A single-page build needs index.html instead, or a refresh on one of its routes fails. A vercel.json rewrite in the repository does the same thing and wins nothing over this switch.')));

        var check = el('label', 'dep-check');
        var box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = !!project.spaFallback;
        box.disabled = !isAdmin;
        check.appendChild(box);
        check.appendChild(el('span', '', tr('deploy_serving_spa',
            'Answer with index.html rather than 404')));
        wrap.appendChild(check);

        var spaNote = el('p', 'dep-note', '');
        spaNote.hidden = true;
        wrap.appendChild(spaNote);
        box.addEventListener('change', function () { saveSpaFallback(project, box, spaNote); });

        // What the site says to its visitors (deploy-notices.js).
        if (window.DeployNotices) wrap.appendChild(window.DeployNotices.section(project));
        // The tokens a program uses instead of the sign-in form (deploy-site-tokens.js).
        if (window.DeploySiteTokens) wrap.appendChild(window.DeploySiteTokens.section(project));

        wrap.appendChild(el('h2', 'dep-subtitle', tr('deploy_branch_title', 'Tracked branch')));
        if (project.parentId) {
            // A preview is its branch: the id was derived from it and the
            // parent lists it by it. Changing it here would leave a folder
            // named after a branch it no longer follows.
            wrap.appendChild(el('p', 'dep-hint', tr('deploy_branch_preview_fixed',
                'A preview is its branch. Remove it and deploy the other branch as a new preview.')));
        } else if (project.sourceVisible === false) {
            wrap.appendChild(el('p', 'dep-hint', tr('deploy_source_private',
                'The repository and its branches are visible only to the person who connected this project.')));
        } else {
            wrap.appendChild(el('p', 'dep-hint', tr('deploy_branch_body',
                'This site serves $1 and republishes it on every push. Pointing it at another branch clones that one now, publishes it on the same port and moves the polling with it. What is on the port stays there until the new branch is accepted.')
                .replace('$1', project.branch)));

            var bform = el('div', 'dep-branch-form');
            var bin = el('input', 'dep-input');
            bin.type = 'text';
            bin.autocomplete = 'off';
            bin.spellcheck = false;
            bin.value = project.branch;
            bin.disabled = !isAdmin;
            bin.setAttribute('aria-label', tr('deploy_branch_title', 'Tracked branch'));
            bform.appendChild(bin);

            var bgo = el('button', 'dep-btn dep-btn-small',
                tr('deploy_branch_cta', 'Change and deploy'));
            bgo.type = 'button';
            bgo.disabled = !isAdmin;
            bform.appendChild(bgo);
            wrap.appendChild(bform);
            // Under the row, for the reason the previews form puts it there.
            wrap.appendChild(branchSuggestions(bin, project.repoFullName));

            var bnote = el('p', 'dep-note', '');
            bnote.hidden = true;
            wrap.appendChild(bnote);

            bgo.addEventListener('click', function () { changeBranch(project, bin, bgo, bnote); });
            bin.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' && !e.isComposing && isAdmin) changeBranch(project, bin, bgo, bnote);
            });
        }

        if (!project.parentId) wrap.appendChild(egressSection(project));

        wrap.appendChild(el('h2', 'dep-subtitle', tr('deploy_settings_build', 'Build and deployment')));

        // What this project is, rather than what it runs: none of it is typed,
        // all of it is read back from the last deployment.
        var meta = el('aside', 'dep-meta');
        metaRow(meta, 'dep-meta-row', tr('deploy_meta_repo', 'Repository'), project.repoFullName);
        if (project.runtime === 'node') {
            metaRow(meta, 'dep-meta-row', tr('deploy_meta_process', 'Process'), project.running
                ? tr('deploy_meta_process_up', 'answering')
                : tr('deploy_meta_process_down', 'not running'));
        }
        metaRow(meta, 'dep-meta-row', tr('deploy_meta_port', 'Port'), project.port ? String(project.port) : '');
        metaRow(meta, 'dep-meta-row', tr('deploy_meta_commit', 'Commit'), project.lastSha ? project.lastSha.slice(0, 8) : '');
        metaRow(meta, 'dep-meta-row', tr('deploy_meta_published', 'Published'), project.deployedAt ? ago(project.deployedAt) : '');
        wrap.appendChild(meta);

        if (project.parentId) {
            // A preview is built the way its parent is built, and the route
            // refuses it here. Shown rather than hidden: the operator still has
            // to be able to read what this branch is being built with.
            var pmeta = el('aside', 'dep-meta');
            metaRow(pmeta, 'dep-meta-row', tr('deploy_meta_root', 'Subfolder'), project.rootDir);
            metaRow(pmeta, 'dep-meta-row', tr('deploy_meta_install', 'Install command'), project.installCmd);
            metaRow(pmeta, 'dep-meta-row', tr('deploy_meta_build', 'Build command'), project.buildCmd);
            metaRow(pmeta, 'dep-meta-row', tr('deploy_meta_output', 'Output directory'), project.outputDir);
            metaRow(pmeta, 'dep-meta-row', tr('deploy_meta_start', 'Start command'), project.startCmd);
            wrap.appendChild(pmeta);
            wrap.appendChild(el('p', 'dep-hint', tr('deploy_settings_preview_fixed',
                'A preview is built the way the project it branches from is built. Change these on that project.')));
        } else {
            wrap.appendChild(el('p', 'dep-hint', tr('deploy_settings_body',
                'Read on every deployment, so a correction here takes effect on the next one and nothing has to be recreated. An aegis.deploy.json in the branch fills the build fields the same way; a start command declared there is reported and set here, where the consequence is visible.')));

            // The grid the directory form already uses: seven fields in one
            // column scroll past their own Save button.
            var form = el('div', 'dep-fields');
            var fields = {};
            fields.rootDir = settingsField(form, 'deploy-settings-root',
                tr('deploy_meta_root', 'Subfolder'), project.rootDir);
            fields.installCmd = settingsField(form, 'deploy-settings-install',
                tr('deploy_meta_install', 'Install command'), project.installCmd);
            fields.buildCmd = settingsField(form, 'deploy-settings-build',
                tr('deploy_meta_build', 'Build command'), project.buildCmd);
            fields.outputDir = settingsField(form, 'deploy-settings-output',
                tr('deploy_meta_output', 'Output directory'), project.outputDir);
            fields.startCmd = settingsField(form, 'deploy-settings-startcmd',
                tr('deploy_meta_start', 'Start command'), project.startCmd);
            fields.dbFile = settingsField(form, 'deploy-settings-dbfile',
                tr('deploy_meta_db', 'Database file'), project.dbFile);
            fields.migrationsDir = settingsField(form, 'deploy-settings-migrations',
                tr('deploy_meta_migrations', 'Migrations folder'), project.migrationsDir);
            wrap.appendChild(form);
            if (project.sourceVisible === false) {
                // The route refuses them too: a build command or an output
                // directory decides what of the clone ends up served.
                ['rootDir', 'installCmd', 'buildCmd', 'outputDir', 'startCmd'].forEach(function (key) {
                    fields[key].disabled = true;
                });
                wrap.appendChild(el('p', 'dep-hint', tr('deploy_build_private',
                    'The subfolder, the commands and the output directory are read from the repository, so only the person who connected this project changes them.')));
            }

            // Said before the click and not after the refusal: emptying the
            // start command is how a process becomes a static site again, and
            // that is not obvious from an empty field.
            wrap.appendChild(el('p', 'dep-hint', tr('deploy_settings_start_note',
                'A start command makes this project a process. Emptying it serves the files as they are, and stops the process on the next deployment.')));

            var srow = el('div', 'dep-branch-form');
            var ssave = el('button', 'dep-btn dep-btn-small', tr('deploy_settings_save', 'Save'));
            ssave.type = 'button';
            ssave.id = 'deploy-settings-save';
            ssave.disabled = !isAdmin;
            srow.appendChild(ssave);
            wrap.appendChild(srow);

            var snote = el('p', 'dep-note', '');
            snote.id = 'deploy-settings-note';
            snote.hidden = true;
            wrap.appendChild(snote);

            ssave.addEventListener('click', function () {
                saveProjectSettings(project, fields, ssave, snote);
            });

            goalSettings(wrap, project);
        }

        wrap.appendChild(el('h2', 'dep-subtitle', tr('deploy_nav_auth', 'Authentication')));
        wrap.appendChild(el('p', 'dep-hint', project.protected
            ? tr('deploy_settings_protected',
                'This site asks for a directory login before it serves anything.')
            : tr('deploy_settings_open',
                'Anyone who can reach the port can read this site.')));
        var protect = el('a', 'dep-btn dep-btn-ghost dep-btn-small',
            tr('deploy_settings_protect', 'Who may open it'));
        protect.href = '#project/' + encodeURIComponent(project.id) + '/authentification';
        wrap.appendChild(protect);

        wrap.appendChild(el('h2', 'dep-subtitle dep-danger-title', tr('deploy_settings_danger', 'Remove')));
        wrap.appendChild(el('p', 'dep-hint', tr('deploy_settings_danger_body',
            'The files on this server, the port, every session open on the site and every preview of it. The repository on GitHub is not touched.')));
        var drop = el('button', 'dep-btn dep-btn-ghost dep-btn-small dep-btn-danger');
        drop.type = 'button';
        drop.disabled = !isAdmin;
        drop.appendChild(binIcon());
        drop.appendChild(el('span', '', tr('deploy_delete_cta', 'Remove')));
        drop.addEventListener('click', function () {
            removeProject(project, drop, document.getElementById('deploy-detail-body'));
        });
        wrap.appendChild(drop);

        return wrap;
    }

    /**
     * Puts one kept version back on the port.
     *
     * The confirmation names the commit rather than the project: on this panel
     * every button belongs to the same project and the version is the thing the
     * operator could get wrong.
     */
    function promote(project, sha, btn, note) {
        var short = sha.slice(0, 8);
        var question = tr('deploy_release_confirm',
            'Serve $1 again? The version on the port now becomes one you can go back to.')
            .replace('$1', short);
        if (!window.confirm(question)) return;

        btn.disabled = true;
        note.hidden = false;
        note.textContent = tr('deploy_auth_working', 'Saving.');
        window.api('/api/deploy/projects/' + encodeURIComponent(project.id) + '/promote', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sha: sha })
        })
            .then(function (r) { return readJson(r, 'promote'); })
            .then(function (data) {
                btn.disabled = !isAdmin;
                if (data && data.success) {
                    note.textContent = tr('deploy_release_done', '$1 is on the port.').replace('$1', short);
                    // Said in a toast too: the redraw below replaces the note.
                    if (typeof window.showToast === 'function') window.showToast(note.textContent, { variant: 'success' });
                    return loadProjects().then(function () { renderDetail(project.id, readHash().sub); });
                }
                var reason = data && data.error;
                if (reason === 'busy') {
                    note.textContent = tr('deploy_delete_busy',
                        'That project is deploying. Try again in a moment.');
                } else if (reason === 'unknown_release' || reason === 'bad_release') {
                    note.textContent = tr('deploy_release_gone',
                        'That version is no longer on disk. Reload the page.');
                } else {
                    note.textContent = tr('deploy_rollback_failed',
                        'Aegis could not swap the two versions. The backend log has the detail.');
                }
                return undefined;
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                note.textContent = tr('deploy_auth_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.');
                console.error('[Deploy] promote failed:', e);
            });
    }


    /**
     * One labelled field of the build form.
     *
     * The id is what the label points at and what the tests look for, so it is
     * passed in rather than derived: a field renamed here without its test
     * renamed with it would leave the test asserting on a field that no longer
     * exists, and passing.
     */
    function settingsField(container, id, label, value) {
        var row = el('label', 'dep-field');
        row.setAttribute('for', id);
        row.appendChild(el('span', 'dep-label', label));
        var input = el('input', 'dep-input');
        input.type = 'text';
        input.id = id;
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.value = value == null ? '' : String(value);
        input.disabled = !isAdmin;
        row.appendChild(input);
        container.appendChild(row);
        return input;
    }

    /**
     * The journey end step: the request that means a visitor finished what the
     * site is for. Saved on its own button and sent alone, so it never resends
     * the build fields above. An empty path clears it, and the card then shows
     * no journeys.
     */
    function goalSettings(wrap, project) {
        wrap.appendChild(el('h2', 'dep-subtitle', tr('deploy_perf_goal_title', 'Visitor journey')));
        wrap.appendChild(el('p', 'dep-hint', tr('deploy_perf_goal_help',
            'The page or call that means a visitor finished. End with * to match a prefix.')));

        var form = el('div', 'dep-fields');
        var mrow = el('label', 'dep-field');
        mrow.setAttribute('for', 'deploy-goal-method');
        mrow.appendChild(el('span', 'dep-label', tr('deploy_perf_goal_method', 'Method')));
        var method = el('select', 'dep-input');
        method.id = 'deploy-goal-method';
        ['GET', 'POST'].forEach(function (m) {
            var o = el('option', '', m);
            o.value = m;
            method.appendChild(o);
        });
        method.value = (project.goal && project.goal.method) || 'GET';
        method.disabled = !isAdmin;
        mrow.appendChild(method);
        form.appendChild(mrow);
        var path = settingsField(form, 'deploy-goal-path', tr('deploy_perf_goal_path', 'Path'),
            project.goal ? project.goal.path : '');
        path.placeholder = '/done';
        wrap.appendChild(form);

        var row = el('div', 'dep-branch-form');
        var save = el('button', 'dep-btn dep-btn-small', tr('deploy_settings_save', 'Save'));
        save.type = 'button';
        save.id = 'deploy-goal-save';
        save.disabled = !isAdmin;
        row.appendChild(save);
        wrap.appendChild(row);

        var note = el('p', 'dep-note', '');
        note.id = 'deploy-goal-note';
        note.hidden = true;
        wrap.appendChild(note);

        save.addEventListener('click', function () {
            var p = path.value.trim();
            var goal = p ? { method: method.value, path: p } : null;
            save.disabled = true;
            note.hidden = false;
            note.textContent = tr('deploy_auth_working', 'Saving.');
            window.api('/api/deploy/projects/' + encodeURIComponent(project.id) + '/settings', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ goal: goal })
            })
                .then(function (r) { return readJson(r, 'settings'); })
                .then(function (data) {
                    save.disabled = !isAdmin;
                    if (!(data && data.success)) {
                        note.textContent = data && data.error === 'bad_goal'
                            ? tr('deploy_perf_goal_bad', 'That is not a path. It starts with /, and * may only end it.')
                            : settingsRefusal(data && data.error);
                        return;
                    }
                    project.goal = goal;
                    note.textContent = tr('deploy_perf_goal_saved', 'Saved. Journeys count from now on.');
                })
                .catch(function (e) {
                    save.disabled = !isAdmin;
                    note.textContent = tr('deploy_auth_unreachable',
                        'Aegis did not answer. Check the backend is running, then reload this page.');
                    console.error('[Deploy] goal failed:', e);
                });
        });
    }

    /** What the settings route refused, in the words the rest of the page uses. */
    function settingsRefusal(reason) {
        if (reason === 'runtime_disabled') {
            if (setupWaitsOnRestart()) return tr(SETUP_RESTART[0], SETUP_RESTART[1]);
            return tr('deploy_settings_runtime_off',
                'Deploy setup is not finished on this server, so a start command cannot run yet. An administrator opens Extensions, clicks "Finish setup on this host" on the Deploy card, then restarts the Aegis service.');
        }
        if (reason === 'bad_db_file') {
            return tr('deploy_settings_bad_db',
                'That is not a database file name. One name, no folder, ending in .db or .sqlite.');
        }
        if (reason === 'bad_migrations_dir') {
            return tr('deploy_settings_bad_migrations',
                'That is not a folder inside the repository. One relative path, no ..');
        }
        if (reason === 'private_to_owner') {
            return tr('deploy_build_private',
                'The subfolder, the commands and the output directory are read from the repository, so only the person who connected this project changes them.');
        }
        if (reason === 'preview_settings_fixed') {
            return tr('deploy_settings_preview_fixed',
                'A preview is built the way the project it branches from is built. Change these on that project.');
        }
        if (reason === 'tls_required_by_auth') {
            return tr('deploy_settings_tls_required',
                'This site is behind a login served over its host name, so the name cannot be removed. Switch the protection off first, or turn HTTPS on for the site itself.');
        }
        return tr('deploy_settings_failed', 'Aegis could not save those settings.');
    }

    /**
     * Sends the fields that changed, and nothing else.
     *
     * The difference and not the whole form, because the record can move under
     * an open page: a manifest in the branch writes the build keys onto it at
     * every deployment, and a form that posted all seven would put back what
     * the page read before that happened.
     */
    function saveProjectSettings(project, fields, btn, note) {
        var patch = {};
        var keys = Object.keys(fields);
        for (var i = 0; i < keys.length; i++) {
            var key = keys[i];
            var was = project[key] == null ? '' : String(project[key]);
            var now = fields[key].value.trim();
            if (now !== was) patch[key] = now;
        }

        note.hidden = false;
        if (!Object.keys(patch).length) {
            note.textContent = tr('deploy_settings_nochange', 'Nothing to save.');
            return;
        }

        btn.disabled = true;
        note.textContent = tr('deploy_auth_working', 'Saving.');
        window.api('/api/deploy/projects/' + encodeURIComponent(project.id) + '/settings', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch)
        })
            .then(function (r) { return readJson(r, 'settings'); })
            .then(function (data) {
                btn.disabled = !isAdmin;
                if (!(data && data.success)) {
                    note.textContent = settingsRefusal(data && data.error);
                    return;
                }
                // The record this page holds, brought level with the one on
                // disk. Without it a second click sends the same field again as
                // if it had just been typed.
                Object.keys(patch).forEach(function (key) {
                    project[key] = patch[key] || null;
                });
                if ('startCmd' in patch) {
                    project.runtime = patch.startCmd ? 'node' : 'static';
                }
                note.textContent = tr('deploy_settings_saved',
                    'Saved. The next deployment uses them.');
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                note.textContent = tr('deploy_auth_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.');
                console.error('[Deploy] settings failed:', e);
            });
    }

    /**
     * Saves the fallback switch, straight from the checkbox.
     *
     * No Save button: one boolean with a button beside it is a form for the sake
     * of having one, and the note under it says what happened. A refusal puts
     * the box back where it was, because a checkbox that stays ticked after the
     * server said no is a lie.
     */
    function saveSpaFallback(project, box, note) {
        var wanted = !!box.checked;
        box.disabled = true;
        note.hidden = false;
        note.textContent = tr('deploy_auth_working', 'Saving.');
        window.api('/api/deploy/projects/' + encodeURIComponent(project.id) + '/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ spaFallback: wanted })
        })
            .then(function (r) { return readJson(r, 'settings'); })
            .then(function (data) {
                box.disabled = !isAdmin;
                if (data && data.success) {
                    box.checked = !!data.spaFallback;
                    project.spaFallback = !!data.spaFallback;
                    note.textContent = data.spaFallback
                        ? tr('deploy_serving_on', 'An unknown path now answers with index.html.')
                        : tr('deploy_serving_off', 'An unknown path now answers 404.');
                    return;
                }
                box.checked = !wanted;
                note.textContent = tr('deploy_serving_failed',
                    'Aegis could not save that. The backend log has the detail.');
            })
            .catch(function (e) {
                box.disabled = !isAdmin;
                box.checked = !wanted;
                note.textContent = tr('deploy_auth_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.');
                console.error('[Deploy] settings save failed:', e);
            });
    }


    /**
     * Saves the host name, or clears it when the field is emptied.
     *
     * Emptying it is a real action and not a no-op: the router stops answering
     * for that name, which frees it for another project. So an empty field is
     * sent rather than skipped.
     */
    function saveHostname(project, field, btn, note) {
        var wanted = field.value.trim();
        btn.disabled = true;
        note.hidden = false;
        note.textContent = tr('deploy_auth_working', 'Saving.');
        window.api('/api/deploy/projects/' + encodeURIComponent(project.id) + '/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ hostname: wanted })
        })
            .then(function (r) { return readJson(r, 'settings'); })
            .then(function (data) {
                btn.disabled = !isAdmin;
                if (data && data.success) {
                    // A toast and not the note: the redraw below replaces the
                    // whole tab, note included, so "Saved." used to vanish the
                    // instant it was written and Save looked like it did nothing.
                    note.hidden = true;
                    var saved = data.hostname || '';
                    if (typeof window.showToast === 'function') {
                        if (!saved) {
                            window.showToast(tr('deploy_hostname_toast_cleared', 'Name removed. The site answers on its port only.'), { variant: 'success' });
                        } else if (project.routerPort) {
                            window.showToast(tr('deploy_hostname_toast_on', 'Saved. $1 opens this site once a DNS record points it at this server.')
                                .replace('$1', saved), { variant: 'success', duration: 8000 });
                        } else {
                            window.showToast(tr('deploy_hostname_toast_off', 'Saved. $1 is kept for this site and starts answering once the shared listener is on: the steps are under Host name.')
                                .replace('$1', saved), { variant: 'warning', duration: 10000 });
                        }
                    }
                    return loadProjects().then(function () { renderDetail(project.id, readHash().sub); });
                }
                var reason = data && data.error;
                if (reason === 'bad_hostname') {
                    note.textContent = tr('deploy_hostname_bad',
                        'That is not a host name. Letters, digits, hyphens and dots, with no scheme and no port.');
                } else if (reason === 'hostname_taken') {
                    note.textContent = tr('deploy_hostname_taken',
                        'Another project on this server already answers for that name.');
                } else {
                    note.textContent = tr('deploy_serving_failed',
                        'Aegis could not save that. The backend log has the detail.');
                }
                return undefined;
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                note.textContent = tr('deploy_auth_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.');
                console.error('[Deploy] hostname save failed:', e);
            });
    }

    // --- Preview deployments ------------------------------------------------

    /**
     * The other branches of this repository, deployed alongside the live one.
     *
     * A preview is the same site from another branch, on its own port, polled
     * and republished on every push like the project itself. It inherits the
     * repository, the commands and the protection, and it expires: seven days
     * with no commit and no visitor and its port goes back, because the range is
     * a hundred wide and a busy repository would eat it.
     */
    function previewsPanel(project) {
        var block = el('div', 'dep-env');
        block.appendChild(el('h2', 'dep-subtitle', tr('deploy_previews_title', 'Preview deployments')));
        if (project.sourceVisible === false) {
            block.appendChild(el('p', 'dep-hint', tr('deploy_source_private',
                'The repository and its branches are visible only to the person who connected this project.')));
            return block;
        }
        block.appendChild(el('p', 'dep-hint', tr('deploy_previews_body',
            'Another branch of the same repository, on its own port, republished on every push. It inherits the build commands and the protection of this project, and reads only the environment variables marked for previews. Seven days with no commit and no visitor and it is removed.')));

        // Declared before the list that references it: `var` would hoist it
        // anyway and the closure only reads it on a click, but a reader should
        // not have to know that to follow the function.
        var note = el('p', 'dep-note', '');
        note.hidden = true;

        var rows = el('div', 'dep-rows');
        var list = project.previews || [];
        if (!list.length) {
            block.appendChild(el('p', 'dep-empty', tr('deploy_previews_none',
                'No branch is deployed alongside this one.')));
        } else {
            list.forEach(function (preview) {
                var line = el('div', 'dep-listrow');
                var main = el('div', 'dep-listrow-main');
                main.appendChild(el('code', 'dep-code', preview.branch));
                main.appendChild(el('span', 'dep-listrow-sub',
                    [preview.lastSha ? preview.lastSha.slice(0, 8) : null,
                    preview.deployedAt ? ago(preview.deployedAt) : null,
                    preview.port ? ':' + preview.port : null]
                        .filter(Boolean).join(' · ')));
                line.appendChild(main);

                var state = projectState(preview);
                line.appendChild(pill(state, stateLabel(state)));

                if (preview.url && preview.lastSha) {
                    var open = el('a', 'dep-btn dep-btn-ghost dep-btn-small',
                        tr('deploy_previews_open', 'Open'));
                    open.href = preview.url;
                    open.target = '_blank';
                    open.rel = 'noopener noreferrer';
                    line.appendChild(open);
                }

                var drop = el('button', 'dep-btn dep-btn-ghost dep-btn-small dep-btn-danger');
                drop.type = 'button';
                drop.disabled = !isAdmin;
                drop.appendChild(binIcon());
                drop.setAttribute('aria-label',
                    tr('deploy_previews_remove', 'Remove the $1 preview').replace('$1', preview.branch));
                drop.addEventListener('click', function () { removePreview(project, preview, drop, note); });
                line.appendChild(drop);
                rows.appendChild(line);
            });
            block.appendChild(rows);
        }

        var form = el('div', 'dep-env-form dep-env-form-pair');
        var branchIn = el('input', 'dep-input');
        branchIn.type = 'text';
        branchIn.autocomplete = 'off';
        branchIn.spellcheck = false;
        branchIn.placeholder = tr('deploy_previews_branch', 'Branch');
        branchIn.setAttribute('aria-label', tr('deploy_previews_branch', 'Branch'));
        branchIn.disabled = !isAdmin;

        var add = el('button', 'dep-btn dep-btn-small', tr('deploy_previews_add', 'Deploy this branch'));
        add.type = 'button';
        add.disabled = !isAdmin;

        form.appendChild(branchIn);
        form.appendChild(add);
        block.appendChild(form);
        // Under the row rather than inside it: the branch buttons wrap onto
        // their own lines, and the form is one line of input and button.
        block.appendChild(branchSuggestions(branchIn, project.repoFullName));
        block.appendChild(note);

        function create() {
            var branch = branchIn.value.trim();
            if (!branch) {
                note.hidden = false;
                note.textContent = tr('deploy_previews_no_branch', 'Name the branch to deploy.');
                branchIn.focus();
                return;
            }
            stopWatching();
            add.disabled = true;

            deployAction({
                url: '/api/deploy/projects/' + encodeURIComponent(project.id) + '/previews',
                body: { branch: branch },
                label: 'preview',
                errorFor: previewError,
                report: consoleNote
            })
                .then(function (res) {
                    add.disabled = !isAdmin;
                    if (res.data && res.data.success) return loadProjects();
                    return undefined;
                })
                .catch(function (e) {
                    add.disabled = !isAdmin;
                    console.error('[Deploy] preview failed:', e);
                });
        }

        add.addEventListener('click', create);
        branchIn.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' && !e.isComposing && isAdmin) create();
        });

        return block;
    }

    /**
     * Suggestions for a branch field whose repository is already known.
     *
     * Returns a box to append after the field. It holds three things: the
     * datalist the field autocompletes from, the branches as buttons, and one
     * line of state. Loaded on first reach rather than on render, for the same
     * reason the repository rows do it: a project page must not spend a call to
     * GitHub on a field nobody opened.
     *
     * The buttons are the point. A datalist is invisible until someone types,
     * so a field backed by one alone reads as a box you have to guess the
     * answer to, which is what an operator reported it as. Clicking a name
     * fills the field.
     *
     * A datalist and not a select here too. The field has to keep accepting a
     * branch that GitHub refuses to list, which is what a repository the App
     * lost access to looks like, and a select would leave that operator with no
     * way to type the name they know is right. That case is also the one the
     * state line is for: a call that failed says so and points at the GitHub
     * connection, rather than leaving an empty field that looks like a
     * repository with no branches.
     */
    var branchListSeq = 0;

    /** Past this, the buttons stop being a picker and start being a wall. */
    var BRANCH_BUTTONS_MAX = 8;

    function branchSuggestions(input, repoFullName) {
        var box = el('div', 'dep-branch-suggest');
        var list = el('datalist', '');
        branchListSeq += 1;
        list.id = 'deploy-branches-' + branchListSeq;
        input.setAttribute('list', list.id);
        box.appendChild(list);

        var picks = el('div', 'dep-branch-picks');
        picks.hidden = true;
        box.appendChild(picks);

        var note = el('p', 'dep-hint');
        note.hidden = true;
        box.appendChild(note);

        function show(names, defaultBranch) {
            list.textContent = '';
            picks.textContent = '';
            names.forEach(function (n) {
                var opt = el('option', '', '');
                opt.value = n;
                list.appendChild(opt);
            });
            // The default first: it is the branch the operator means most of
            // the time, and scrolling past it to find it reads as an oversight.
            var ordered = names.toSorted(function (a, b) {
                if (a === defaultBranch) return -1;
                if (b === defaultBranch) return 1;
                return 0;
            });
            ordered.slice(0, BRANCH_BUTTONS_MAX).forEach(function (n) {
                var pick = el('button', 'dep-chip dep-chip-pick', n);
                pick.type = 'button';
                pick.disabled = input.disabled;
                pick.addEventListener('click', function () {
                    input.value = n;
                    input.focus();
                });
                picks.appendChild(pick);
            });
            picks.hidden = !picks.childNodes.length;
            note.hidden = false;
            note.textContent = names.length > BRANCH_BUTTONS_MAX
                ? tr('deploy_branch_more', 'and $1 more, type to filter')
                    .replace('$1', names.length - BRANCH_BUTTONS_MAX)
                : tr('deploy_branch_count', '$1 branches on GitHub').replace('$1', names.length);
        }

        function fail(code) {
            picks.hidden = true;
            var entry = DEPLOY_ERRORS[code];
            note.textContent = (entry ? tr(entry[0], entry[1]) : tr('deploy_branch_list_failed',
                'Aegis could not read the branches of this repository. Try again, or check the App still has it.')) + ' ';
            var link = el('a', 'dep-card-link', tr('deploy_branch_fix_link', 'Check the GitHub connection'));
            link.href = '#github';
            note.appendChild(link);
            note.hidden = false;
        }

        var state = repoFullName ? 'idle' : 'loaded';
        function load() {
            if (state !== 'idle') return;
            state = 'loading';
            note.hidden = false;
            note.textContent = tr('deploy_branch_loading', 'Reading the branches.');
            window.api('/api/deploy/github/branches?repo=' + encodeURIComponent(repoFullName))
                .then(function (r) { return readJson(r, '/api/deploy/github/branches'); })
                .then(function (d) {
                    if (!(d && d.success)) {
                        // Back to idle so focusing again retries: GitHub
                        // refusing once is not a verdict on the repository.
                        state = 'idle';
                        fail(d && d.error);
                        return;
                    }
                    state = 'loaded';
                    show((d.branches || []).map(function (b) { return b.name; }), d.defaultBranch);
                })
                .catch(function (e) {
                    state = 'idle';
                    fail(null);
                    console.error('[Deploy] branches failed:', e);
                });
        }
        input.addEventListener('mouseenter', load);
        input.addEventListener('focus', load);
        return box;
    }

    /** The refusals only this form can produce, then the shared table. */
    function previewError(code) {
        var own = {
            branch_is_production: ['deploy_previews_is_prod',
                'That is the branch this project already serves.'],
            preview_exists: ['deploy_previews_exists', 'That branch is already deployed here.'],
            already_preview: ['deploy_previews_nested', 'A preview cannot have previews of its own.'],
            no_free_port: ['deploy_previews_no_port',
                'Every site port is taken. Delete a project or a preview, or widen the range with AEGIS_SITES_PORT_BASE.']
        }[code];
        return own || DEPLOY_ERRORS[code] ||
            ['deploy_previews_failed', 'Aegis could not deploy that branch.'];
    }

    /**
     * Moves a project to another branch and watches the deployment that follows.
     *
     * Confirmed, and the question names both branches: the cost of getting this
     * wrong is not the clone, which is seconds, it is that pushes to the branch
     * the operator thought was live stop being deployed and nothing on the page
     * says so until someone notices the commit has gone old.
     *
     * The console opens on the run `deployAction` mints, same as a redeploy,
     * because this is a deployment and it fails like one.
     */
    function changeBranch(project, input, btn, note) {
        var branch = input.value.trim();
        function say(msg) {
            note.hidden = false;
            note.textContent = msg;
        }
        if (!branch) {
            say(tr('deploy_branch_empty', 'Name the branch to serve.'));
            input.focus();
            return;
        }
        if (branch === project.branch) {
            say(tr('deploy_branch_same', 'That is the branch this project already serves.'));
            return;
        }
        var question = tr('deploy_branch_confirm',
            'Serve $1 instead of $2? Aegis clones it now and publishes it on this port, and pushes to $2 stop being deployed.')
            .split('$1').join(branch).split('$2').join(project.branch);
        if (!window.confirm(question)) return;

        stopWatching();
        btn.disabled = true;
        say(tr('deploy_branch_working', 'Cloning the new branch.'));

        deployAction({
            url: '/api/deploy/projects/' + encodeURIComponent(project.id) + '/branch',
            body: { branch: branch },
            label: 'branch',
            errorFor: branchError,
            report: consoleNote
        })
            .then(function (res) {
                btn.disabled = !isAdmin;
                if (res.data && res.data.success) return loadProjects();
                return undefined;
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                console.error('[Deploy] branch change failed:', e);
            });
    }

    /**
     * What the application wrote, read-only.
     *
     * Every folder a project owns is rebuilt by a deployment except `data/`, so
     * that is the one an application keeps anything in and the only one this
     * panel looks at. Three levels, each replacing the one below it rather than
     * stacking panes: the files, then one file's tables, then a page of rows.
     *
     * Nothing here writes. That is said on the panel and not only meant: the
     * backend opens the file read-only and builds every statement itself from a
     * table name and a column name, so there is no path from this page to a
     * change even if this page were wrong.
     *
     * State lives on the panel rather than in the hash. A table and a page
     * number are where somebody got to while reading, not a place to send a
     * colleague, and putting them in the URL would make every sort a history
     * entry to press Back through.
     */
    /** The Data tab: the databases, then the files (deploy-data-files.js). */
    function dataTab(project) {
        var node = dataPanel(project);
        if (window.DeployDataFiles && node) node.appendChild(window.DeployDataFiles.section(project));
        return node;
    }

    function dataPanel(project) {
        // A project whose data moved to a database has no file to open here.
        // It gets the summary and the link to the database's own console.
        if (window.DeployStorage && project.storageMode === 'postgres') {
            return window.DeployStorage.dataSummary(project);
        }

        var wrap = el('div', 'dep-block');
        wrap.appendChild(el('h2', 'dep-subtitle', tr('deploy_data_title', 'Data')));
        wrap.appendChild(el('p', 'dep-hint', tr('deploy_data_body',
            'The one folder a deployment does not touch. Everything else a project owns is rebuilt by the next push; this is where an application keeps what it has to remember. Read-only here: Aegis opens these files without write access.')));

        var note = el('p', 'dep-note', '');
        note.hidden = true;
        var body = el('div', 'dep-data-body');
        wrap.appendChild(note);
        wrap.appendChild(body);

        function say(msg) {
            note.hidden = !msg;
            note.textContent = msg || '';
        }

        function fail(e) {
            var entry = DATA_ERRORS[(e && e.code) || ''] ||
                ['deploy_data_failed', 'Aegis could not read this folder.'];
            say(tr(entry[0], entry[1]));
        }

        function get(url) {
            return window.api(url)
                .then(function (r) { return readJson(r, url); })
                .then(function (d) {
                    if (!(d && d.success)) {
                        throw Object.assign(new Error('refused'), { code: d && d.error });
                    }
                    return d;
                });
        }

        var base = '/api/deploy/projects/' + encodeURIComponent(project.id) + '/data';

        // --- level 1: the files -------------------------------------------

        function showFiles() {
            say('');
            body.textContent = '';
            body.appendChild(el('p', 'dep-empty', tr('deploy_data_loading', 'Reading the folder.')));

            get(base).then(function (d) {
                body.textContent = '';
                var files = d.files || [];
                if (!files.length) {
                    body.appendChild(el('p', 'dep-empty', d.writable
                        ? tr('deploy_data_none',
                            'Nothing here yet. The application is given the folder as $1; a database it creates there survives every deployment.')
                            .replace('$1', d.variable || 'AEGIS_DATA_DIR')
                        : tr('deploy_data_static',
                            'This project serves files and runs no process, so nothing on this server can write here. A project served by a process is given the folder as $1.')
                            .replace('$1', d.variable || 'AEGIS_DATA_DIR')));
                    appendDataDir(d.dataDir);
                    return;
                }

                var rows = el('div', 'dep-rows');
                files.forEach(function (f) {
                    var line = el('div', 'dep-listrow');
                    var main = el('div', 'dep-listrow-main');
                    main.appendChild(el('span', 'dep-listrow-name', f.name));
                    main.appendChild(el('span', 'dep-listrow-sub',
                        [f.bytes === null ? null : bytes(f.bytes),
                        f.modified ? ago(f.modified) : null]
                            .filter(Boolean).join(' · ')));
                    line.appendChild(main);

                    if (f.isDatabase) {
                        var open = el('button', 'dep-btn dep-btn-ghost dep-btn-small',
                            tr('deploy_data_open', 'Open'));
                        open.type = 'button';
                        open.addEventListener('click', function () { showTables(f.name); });
                        line.appendChild(open);
                    } else {
                        // Listed rather than hidden: an operator hunting for a
                        // table they cannot find learns more from seeing that
                        // the application wrote app.db.tmp than from an empty
                        // pane that says nothing at all.
                        line.appendChild(el('span', 'dep-listrow-sub',
                            tr('deploy_data_not_db', 'not a database')));
                    }
                    rows.appendChild(line);
                });
                body.appendChild(rows);
                appendDataDir(d.dataDir);
            }).catch(fail);
        }

        /**
         * The absolute path, shown to a tenant admin and nobody else. Without
         * it nobody can grant a scheduled task's account write access to this
         * folder, or point one at it: the path carries the tenant slug and
         * this project's id, and no other page shows either.
         */
        function appendDataDir(dataDir) {
            if (!dataDir) return;
            var line = el('p', 'dep-note');
            line.appendChild(document.createTextNode(
                tr('deploy_data_path', 'Folder on the server:') + ' '));
            line.appendChild(el('code', 'dep-code', dataDir));
            body.appendChild(line);
        }

        // --- level 2: one file's tables -----------------------------------

        function showTables(file) {
            say('');
            body.textContent = '';
            body.appendChild(crumbs([[tr('deploy_data_crumb_files', 'Files'), showFiles]], file));
            body.appendChild(el('p', 'dep-empty', tr('deploy_data_loading', 'Reading the folder.')));

            get(base + '/' + encodeURIComponent(file)).then(function (d) {
                body.textContent = '';
                body.appendChild(crumbs([[tr('deploy_data_crumb_files', 'Files'), showFiles]], file));

                var tables = d.tables || [];
                if (!tables.length) {
                    body.appendChild(el('p', 'dep-empty',
                        tr('deploy_data_no_tables', 'This database has no tables yet.')));
                    return;
                }
                var rows = el('div', 'dep-rows');
                tables.forEach(function (t) {
                    var line = el('div', 'dep-listrow');
                    var main = el('div', 'dep-listrow-main');
                    main.appendChild(el('span', 'dep-listrow-name', t.name));
                    main.appendChild(el('span', 'dep-listrow-sub',
                        [t.type === 'view' ? tr('deploy_data_view', 'view') : null,
                        t.rows === null ? null : tr('deploy_data_rows', '$1 rows')
                            .replace('$1', String(t.rows)),
                        (t.columns || []).map(function (c) { return c.name; }).join(', ')]
                            .filter(Boolean).join(' · ')));
                    line.appendChild(main);

                    var open = el('button', 'dep-btn dep-btn-ghost dep-btn-small',
                        tr('deploy_data_open', 'Open'));
                    open.type = 'button';
                    open.addEventListener('click', function () {
                        showRows(file, t.name, { offset: 0, order: '', dir: 'asc' });
                    });
                    line.appendChild(open);
                    rows.appendChild(line);
                });
                body.appendChild(rows);
            }).catch(fail);
        }

        // --- level 3: a page of rows --------------------------------------

        function showRows(file, table, view) {
            say('');
            var url = base + '/' + encodeURIComponent(file) + '/rows' +
                '?table=' + encodeURIComponent(table) +
                '&offset=' + encodeURIComponent(view.offset) +
                (view.order ? '&order=' + encodeURIComponent(view.order) +
                    '&dir=' + encodeURIComponent(view.dir) : '');

            get(url).then(function (d) {
                body.textContent = '';
                body.appendChild(crumbs([
                    [tr('deploy_data_crumb_files', 'Files'), showFiles],
                    [file, function () { showTables(file); }]
                ], table));

                // `rowids` is null for exactly the situations where the
                // backend has already decided editing makes no sense here: a
                // view, a WITHOUT ROWID table, or a table that already has a
                // column named _aegis_rowid. The page does not re-derive that
                // decision, it just shows the reason for it.
                var rowids = d.rowids || null;
                if (rowids === null) {
                    body.appendChild(el('p', 'dep-note',
                        d.type === 'view'
                            ? tr('deploy_data_readonly_view',
                                'A view is read, not written. Change the table it queries instead.')
                            : tr('deploy_data_readonly_norowid',
                                'Aegis has no stable identity for a row in this table, so it is shown here but not editable.')));
                }

                if (!d.rows.length) {
                    body.appendChild(el('p', 'dep-empty',
                        tr('deploy_data_empty_table', 'This table has no rows.')));
                    return;
                }

                // One PATCH per cell, closed over the rowid and column it
                // belongs to. Resolves once the server has confirmed the
                // write; the cell that called it decides what to show while
                // waiting and if it comes back refused.
                function saveCell(rowIndex, colName) {
                    return function (next) {
                        return window.api(base + '/' + encodeURIComponent(file) + '/rows', {
                            method: 'PATCH',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                table: table, rowid: rowids[rowIndex], column: colName, value: next
                            })
                        })
                            .then(function (r) { return readJson(r, 'PATCH rows'); })
                            .then(function (dd) {
                                if (!(dd && dd.success)) {
                                    throw Object.assign(new Error('refused'), { code: dd && dd.error });
                                }
                            });
                    };
                }

                var scroll = el('div', 'dep-data-scroll');
                var t = el('table', 'dep-data-table');
                var head = el('tr', '');
                d.columns.forEach(function (name) {
                    var th = el('th', '');
                    var sort = el('button', 'dep-data-sort', name);
                    sort.type = 'button';
                    if (view.order === name) {
                        th.className = 'is-sorted';
                        sort.appendChild(el('span', 'dep-data-dir',
                            view.dir === 'desc' ? '▾' : '▴'));
                    }
                    sort.addEventListener('click', function () {
                        // Clicking the column already sorted reverses it, which
                        // is the one thing every table in the world does.
                        showRows(file, table, {
                            offset: 0,
                            order: name,
                            dir: view.order === name && view.dir === 'asc' ? 'desc' : 'asc'
                        });
                    });
                    th.appendChild(sort);
                    head.appendChild(th);
                });
                t.appendChild(el('thead', '')).appendChild(head);

                var tbody = el('tbody', '');
                d.rows.forEach(function (row, rowIndex) {
                    var tr_ = el('tr', '');
                    row.forEach(function (value, colIndex) {
                        tr_.appendChild(dataCell(value,
                            rowids === null ? null : saveCell(rowIndex, d.columns[colIndex])));
                    });
                    tbody.appendChild(tr_);
                });
                t.appendChild(tbody);
                scroll.appendChild(t);
                body.appendChild(scroll);

                body.appendChild(pager(d, function (offset) {
                    showRows(file, table, { offset: offset, order: view.order, dir: view.dir });
                }));
            }).catch(fail);
        }

        showFiles();
        return wrap;
    }

    /** A trail back up the three levels, the last one being where you are. */
    function crumbs(steps, here) {
        var nav = el('nav', 'dep-data-crumbs');
        steps.forEach(function (step) {
            var b = el('button', 'dep-data-crumb', step[0]);
            b.type = 'button';
            b.addEventListener('click', step[1]);
            nav.appendChild(b);
            nav.appendChild(el('span', 'dep-data-sep', '›'));
        });
        nav.appendChild(el('span', 'dep-data-here', here));
        return nav;
    }

    /**
     * One cell.
     *
     * The backend sends a plain value for anything it could send whole, and a
     * tagged object for the two it could not: a BLOB, which would be a wall of
     * mojibake, and text past its cap. Tagged rather than turned into a
     * sentence server-side, because a column of real text could otherwise hold
     * something indistinguishable from the sentence.
     *
     * `null` gets its own token. In a table of data the difference between no
     * value and the empty string is usually the thing being looked for.
     *
     * `save`, when given, is what makes the cell editable: a function taking
     * the text typed in and returning a promise that resolves once the server
     * has confirmed the write, or rejects on refusal. It is null for every
     * cell in a table `showRows` already knows has no row identity, and for a
     * BLOB or truncated-text cell even in a table that does: writing back a
     * value's own label would replace the real data with that label, so those
     * stay locked with the reason on hover regardless of `save`.
     */
    function dataCell(value, save) {
        var td = el('td', '');
        var isObject = value !== null && typeof value === 'object';

        if (value === null) {
            td.appendChild(el('span', 'dep-data-null', 'null'));
        } else if (isObject && value.aegis === 'blob') {
            td.appendChild(el('span', 'dep-data-blob',
                tr('deploy_data_blob', 'binary, $1').replace('$1', bytes(value.bytes))));
        } else if (isObject && value.aegis === 'text') {
            td.textContent = value.shown;
            td.appendChild(el('span', 'dep-data-cut',
                tr('deploy_data_cut', ' cut, $1 characters in all')
                    .replace('$1', String(value.length))));
        } else {
            td.textContent = String(value);
        }

        if (!save) return td;

        if (isObject) {
            td.classList.add('dep-data-locked');
            td.title = tr('deploy_data_locked',
                'A binary or truncated value cannot be edited from this page.');
            return td;
        }

        makeEditableCell(td, value, save);
        return td;
    }

    /**
     * Turns an already-rendered cell into one that opens an inline editor on
     * click or on Enter, and swaps in the new value only once `save` confirms
     * the write. Showing it sooner would display data a constraint may have
     * refused a moment later, which is the console's version of a deploy that
     * says "published" without publishing.
     *
     * Escape cancels and restores what was there. Losing focus behaves like
     * Escape, since a value left half-typed and unconfirmed is not a save.
     */
    function makeEditableCell(td, value, save) {
        td.classList.add('dep-data-editable');
        td.tabIndex = 0;

        function open() {
            if (td.querySelector('input')) return;
            var shown = value === null ? '' : String(value);
            var input = el('input', 'dep-data-input');
            input.type = 'text';
            input.value = shown;
            td.textContent = '';
            td.appendChild(input);
            input.focus();
            input.select();

            var settled = false;
            function close(text, isNull) {
                if (settled) return;
                settled = true;
                td.textContent = '';
                if (isNull) {
                    td.appendChild(el('span', 'dep-data-null', 'null'));
                } else {
                    td.textContent = text;
                }
            }

            function cancel() { close(shown, value === null); }

            input.addEventListener('keydown', function (ev) {
                if (ev.key === 'Escape') { ev.preventDefault(); cancel(); return; }
                if (ev.key !== 'Enter') return;
                ev.preventDefault();

                var next = input.value;
                td.classList.add('dep-data-saving');
                save(next).then(function () {
                    td.classList.remove('dep-data-saving');
                    value = next;
                    close(next, false);
                }).catch(function () {
                    td.classList.remove('dep-data-saving');
                    cancel();
                });
            });

            input.addEventListener('blur', cancel);
        }

        td.addEventListener('click', open);
        td.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); open(); }
        });
    }

    /** Previous, where you are, next. Hidden when one page is the whole table. */
    function pager(d, go) {
        var box = el('div', 'dep-data-pager');
        var last = d.total === null ? null : Math.max(Math.ceil(d.total / d.limit), 1);
        var here = Math.floor(d.offset / d.limit) + 1;

        var back = el('button', 'dep-btn dep-btn-ghost dep-btn-small',
            tr('deploy_data_prev', 'Previous'));
        back.type = 'button';
        back.disabled = d.offset <= 0;
        back.addEventListener('click', function () { go(Math.max(d.offset - d.limit, 0)); });

        var on = el('button', 'dep-btn dep-btn-ghost dep-btn-small',
            tr('deploy_data_next', 'Next'));
        on.type = 'button';
        on.disabled = d.total !== null && d.offset + d.limit >= d.total;
        on.addEventListener('click', function () { go(d.offset + d.limit); });

        box.appendChild(back);
        box.appendChild(el('span', 'dep-data-count', last === null
            ? tr('deploy_data_page', 'Page $1').replace('$1', String(here))
            : tr('deploy_data_page_of', 'Page $1 of $2, $3 rows')
                .replace('$1', String(here)).replace('$2', String(last))
                .replace('$3', String(d.total))));
        box.appendChild(on);
        return box;
    }

    /** A size somebody reads, not a number of bytes they have to count. */
    function bytes(n) {
        if (n === null || n === undefined) return '';
        if (n < 1024) return n + ' B';
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' kB';
        return (n / (1024 * 1024)).toFixed(1) + ' MB';
    }

    /** What the data routes refuse, and why. */
    var DATA_ERRORS = {
        bad_file: ['deploy_data_bad_file', 'That is not a file name Aegis will open in this folder.'],
        unknown_file: ['deploy_data_gone', 'That file is no longer in the folder. Go back and read it again.'],
        not_a_database: ['deploy_data_not_sqlite', 'SQLite will not open that file. It is not a database, or it was caught half written.'],
        unknown_table: ['deploy_data_no_table', 'That table is not in this database any more.'],
        bad_order: ['deploy_data_bad_order', 'That column is not in this table.'],
        db_busy: ['deploy_data_busy', 'The application is holding the database. Try again in a moment.'],
        reader_unavailable: ['deploy_data_no_reader', 'This server cannot read databases. Its Aegis core is older than the Deploy extension.'],
        unknown_project: ['deploy_err_unknown_project', 'That site no longer exists. Reload the page.'],
        db_read_failed: ['deploy_data_failed', 'Aegis could not read this folder.']
    };

    /** The refusals only the branch change can produce, then the shared table. */
    function branchError(code) {
        var own = {
            branch_unchanged: ['deploy_branch_same', 'That is the branch this project already serves.'],
            branch_is_preview: ['deploy_branch_is_preview',
                'A preview of this project already deploys that branch. Remove the preview first, or pick another branch.'],
            preview_branch_fixed: ['deploy_branch_preview_fixed',
                'A preview is its branch. Remove it and deploy the other branch as a new preview.'],
            // Distinct from the shared `branch_gone`, which is the poller saying
            // a branch that used to be there went away. Here the branch was
            // typed a moment ago and GitHub has never had it.
            branch_gone: ['deploy_branch_missing', 'GitHub has no such branch on this repository.'],
            settings_write_failed: ['deploy_branch_write_failed',
                'The project record could not be written, so the branch was not changed.']
        }[code];
        return own || DEPLOY_ERRORS[code] ||
            ['deploy_branch_failed', 'Aegis could not move this project to that branch.'];
    }

    function removePreview(project, preview, btn, note) {
        var question = tr('deploy_previews_remove_confirm',
            'Remove the $1 preview? Its files on this server, its port and every session open on it go with it. The branch on GitHub is not touched.')
            .replace('$1', preview.branch);
        if (!window.confirm(question)) return;

        btn.disabled = true;
        note.hidden = false;
        note.textContent = tr('deploy_auth_working', 'Saving.');
        window.api('/api/deploy/projects/' + encodeURIComponent(preview.id), { method: 'DELETE' })
            .then(function (r) { return readJson(r, 'preview delete'); })
            .then(function (data) {
                btn.disabled = !isAdmin;
                if (data && data.success) {
                    return loadProjects().then(function () { renderDetail(project.id, readHash().sub); });
                }
                note.textContent = deleteRefusal(data && data.error,
                    tr('deploy_previews_failed', 'Aegis could not deploy that branch.'));
                return undefined;
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                note.textContent = tr('deploy_auth_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.');
                console.error('[Deploy] preview delete failed:', e);
            });
    }

    // --- Environment variables ---------------------------------------------

    /**
     * The variables the install and build commands will read.
     *
     * Write-only, and the panel says so rather than showing a masked field that
     * looks like it could be revealed. The backend never sends a value back:
     * one is replaced by typing a new one, which is also what an operator does
     * with a value they cannot remember.
     *
     * Saved values change nothing until the next build reads them, so the note
     * after a save says that out loud. Getting this wrong looks like a variable
     * that did not save.
     */
    var ENV_TARGETS = [
        ['all', 'deploy_env_target_all', 'Every deployment'],
        ['production', 'deploy_env_target_prod', 'Production'],
        ['preview', 'deploy_env_target_preview', 'Previews'],
        // For a credential to a system outside the sandbox: the install and
        // the build run code the branch chose, the live process is the only
        // reader that needs it.
        ['runtime', 'deploy_env_target_runtime', 'Live site only, never the build']
    ];

    var ENV_ERRORS = {
        bad_env_key: ['deploy_env_err_key',
            'A name takes letters, digits and underscore, and does not start with a digit.'],
        reserved_env_key: ['deploy_env_err_reserved',
            'That name is set by Aegis or by the build sandbox, so a project cannot take it.'],
        env_value_too_long: ['deploy_env_err_long', 'That value is longer than 4096 characters.'],
        env_too_many: ['deploy_env_err_many', 'A project holds at most 50 variables.'],
        bad_env_target: ['deploy_env_err_target', 'Pick where the variable applies.'],
        no_entries: ['deploy_env_err_empty', 'Fill in a name before saving.'],
        unknown_env_key: ['deploy_env_err_gone', 'That variable is already gone. Reload the page.'],
        secrets_unavailable: ['deploy_env_err_secrets', 'The secrets store of this server is not protected, so the variable was not saved. An administrator finds the cause in the server log.'],
        env_write_failed: ['deploy_env_err_write',
            'Aegis could not write the project record. The backend log has the detail.']
    };

    function envErrorText(code) {
        var known = ENV_ERRORS[code];
        return known ? tr(known[0], known[1])
            : tr('deploy_env_failed', 'Aegis refused that. The backend log has the detail.');
    }

    function targetLabel(target) {
        for (var i = 0; i < ENV_TARGETS.length; i++) {
            if (ENV_TARGETS[i][0] === target) return tr(ENV_TARGETS[i][1], ENV_TARGETS[i][2]);
        }
        return target || '';
    }

    function envPanel(project) {
        var block = el('div', 'dep-env');
        block.appendChild(el('h2', 'dep-subtitle', tr('deploy_env_title', 'Environment variables')));
        block.appendChild(el('p', 'dep-hint', tr('deploy_env_body',
            'Read by the install and build commands, never by the site. Aegis keeps each value encrypted and no page reads one back, so a value nobody remembers is replaced rather than shown.')));
        // Where the two questions that follow a secret are answered: who reads
        // it, and how the site reaches the server it unlocks.
        block.appendChild(el('p', 'dep-hint', tr('deploy_env_runtime_hint',
            'A password or a key for another server: choose "Live site only, never the build". The site\'s process reads it, the install and the build never do, and neither does a preview. To let the site reach a server on the internal network, open it in Settings, Internal network access.')));

        var rows = el('div', 'dep-rows');
        block.appendChild(rows);
        var empty = el('p', 'dep-empty', tr('deploy_env_none', 'No variable on this project.'));
        empty.hidden = true;
        block.appendChild(empty);

        var note = el('p', 'dep-note', '');
        note.hidden = true;

        var form = el('div', 'dep-env-form');
        var keyIn = el('input', 'dep-input dep-env-key');
        keyIn.type = 'text';
        keyIn.autocomplete = 'off';
        keyIn.spellcheck = false;
        keyIn.placeholder = tr('deploy_env_key', 'Name');
        keyIn.setAttribute('aria-label', tr('deploy_env_key', 'Name'));

        var valueIn = el('input', 'dep-input dep-env-value');
        valueIn.type = 'text';
        valueIn.autocomplete = 'off';
        valueIn.spellcheck = false;
        valueIn.placeholder = tr('deploy_env_value', 'Value');
        valueIn.setAttribute('aria-label', tr('deploy_env_value', 'Value'));

        var targetIn = el('select', 'dep-select dep-env-target');
        targetIn.setAttribute('aria-label', tr('deploy_env_target', 'Applies to'));
        ENV_TARGETS.forEach(function (entry) {
            var option = el('option', '', tr(entry[1], entry[2]));
            option.value = entry[0];
            targetIn.appendChild(option);
        });

        var add = el('button', 'dep-btn dep-btn-small', tr('deploy_env_add', 'Add'));
        add.type = 'button';
        add.disabled = !isAdmin;

        form.appendChild(keyIn);
        form.appendChild(valueIn);
        form.appendChild(targetIn);
        form.appendChild(add);
        block.appendChild(form);
        block.appendChild(note);

        var state = { builds: !!project.buildCmd };

        function paint(list) {
            rows.textContent = '';
            empty.hidden = !!(list && list.length);
            (list || []).forEach(function (entry) {
                var line = el('div', 'dep-listrow');
                var main = el('div', 'dep-listrow-main');
                main.appendChild(el('code', 'dep-code', entry.key));
                main.appendChild(el('span', 'dep-listrow-sub',
                    [targetLabel(entry.target), ago(entry.updatedAt)].filter(Boolean).join(' · ')));
                line.appendChild(main);

                var drop = el('button', 'dep-btn dep-btn-ghost dep-btn-small dep-btn-danger');
                drop.type = 'button';
                drop.disabled = !isAdmin;
                drop.appendChild(binIcon());
                drop.setAttribute('aria-label',
                    tr('deploy_env_remove', 'Remove $1').replace('$1', entry.key));
                drop.addEventListener('click', function () { removeVar(entry.key, drop); });
                line.appendChild(drop);
                rows.appendChild(line);
            });
        }

        function say(text) {
            note.hidden = false;
            note.textContent = text;
        }

        function savedText() {
            return state.builds
                ? tr('deploy_env_saved',
                    'Saved. The next build reads it, so deploy the latest commit to apply it now.')
                : tr('deploy_env_saved_nobuild',
                    'Saved. This project runs no build command, so nothing reads it yet.');
        }

        function unreachable() {
            return tr('deploy_auth_unreachable',
                'Aegis did not answer. Check the backend is running, then reload this page.');
        }

        function load() {
            window.api('/api/deploy/projects/' + encodeURIComponent(project.id) + '/env')
                .then(function (r) { return readJson(r, 'env'); })
                .then(function (data) {
                    if (!data || !data.success) return;
                    state.builds = !!data.builds;
                    paint(data.env);
                })
                .catch(function (e) {
                    say(unreachable());
                    console.error('[Deploy] env load failed:', e);
                });
        }

        function saveVar() {
            var key = keyIn.value.trim();
            if (!key) {
                say(envErrorText('no_entries'));
                keyIn.focus();
                return;
            }
            add.disabled = true;
            say(tr('deploy_auth_working', 'Saving.'));
            var answered = slowSaveNote(say);
            window.api('/api/deploy/projects/' + encodeURIComponent(project.id) + '/env', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    entries: [{ key: key, value: valueIn.value, target: targetIn.value }]
                })
            })
                .then(function (r) { answered(); return readJson(r, 'env save'); })
                .then(function (data) {
                    add.disabled = !isAdmin;
                    if (!data || !data.success) {
                        say(envErrorText(data && data.error));
                        return;
                    }
                    paint(data.env);
                    // Cleared on success only: a refused entry keeps its value
                    // in the field, so a typo in the name does not cost the
                    // paste.
                    keyIn.value = '';
                    valueIn.value = '';
                    say(savedText());
                })
                .catch(function (e) {
                    answered();
                    add.disabled = !isAdmin;
                    say(unreachable());
                    console.error('[Deploy] env save failed:', e);
                });
        }

        function removeVar(key, btn) {
            var question = tr('deploy_env_remove_confirm',
                'Remove $1 from this project? The next build runs without it.').replace('$1', key);
            if (!window.confirm(question)) return;

            btn.disabled = true;
            say(tr('deploy_auth_working', 'Saving.'));
            window.api('/api/deploy/projects/' + encodeURIComponent(project.id) +
                '/env/' + encodeURIComponent(key), { method: 'DELETE' })
                .then(function (r) { return readJson(r, 'env remove'); })
                .then(function (data) {
                    if (!data || !data.success) {
                        btn.disabled = !isAdmin;
                        say(envErrorText(data && data.error));
                        return;
                    }
                    paint(data.env);
                    say(savedText());
                })
                .catch(function (e) {
                    btn.disabled = !isAdmin;
                    say(unreachable());
                    console.error('[Deploy] env remove failed:', e);
                });
        }

        add.addEventListener('click', saveVar);
        // Enter in either field saves. Three fields and a button read as a form,
        // and behaving like one costs two listeners.
        [keyIn, valueIn].forEach(function (field) {
            field.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' && !e.isComposing && isAdmin) saveVar();
            });
        });

        load();
        return block;
    }

    // --- Internal network access -------------------------------------------

    var EGRESS_ERRORS = {
        bad_egress_host: ['deploy_egress_err_host', 'Type an IPv4 address such as 10.0.0.25, with no name and no port.'],
        bad_egress_port: ['deploy_egress_err_port', 'The port is a number from 1 to 65535.'],
        preview_egress: ['deploy_egress_err_preview', 'A preview never reaches the internal network.'],
        no_egress: ['deploy_egress_err_none', 'Nothing is open for this project. Reload the page.'],
        settings_write_failed: ['deploy_egress_err_write',
            'Aegis could not write the project record. The backend log has the detail.']
    };

    var EGRESS_APPLIED = {
        restarted: ['deploy_egress_restarted', 'Done. The site restarted with the new access.'],
        next_start: ['deploy_egress_next', 'Saved. It applies at the next deployment or start of the site.'],
        restarting: ['deploy_egress_restarting',
            'Saved. The site is restarting with the new access; the previous version serves until the new one answers.'],
        restart_failed: ['deploy_egress_restart_failed',
            'Saved, but the site did not restart: the previous version is still serving. Redeploy to apply it.']
    };

    /**
     * The one server on the internal network the site's process may reach.
     *
     * On the Settings tab, under the branch, because it is a property of the
     * site like its branch is, and that is where an administrator looks for
     * what the site is allowed to do. The Variables tab points here, since the
     * password for that server is typed there.
     *
     * An address this server has never opened is refused once by the backend.
     * The panel then asks the administrator to confirm, and sends the request
     * again with the approval: nobody is sent to run a command on the server.
     * The command is shown only when Aegis could not record the approval.
     */
    function egressSection(project) {
        var block = el('div', 'dep-egress');
        block.appendChild(el('h2', 'dep-subtitle', tr('deploy_egress_title', 'Internal network access')));
        block.appendChild(el('p', 'dep-hint', tr('deploy_egress_body',
            'The site runs under an account that cannot reach the internal network. Open one server here, by address and port, when the site needs it: a business database, an internal API. Only that port of that machine opens, for the live site only. It is separate from where the site keeps its data: a site on an external database can hold one too. An address opened for the first time asks you to confirm.')));

        var current = el('p', 'dep-listrow-sub', '');
        block.appendChild(current);

        var form = el('div', 'dep-branch-form');
        var hostIn = el('input', 'dep-input dep-egress-host');
        hostIn.type = 'text';
        hostIn.autocomplete = 'off';
        hostIn.spellcheck = false;
        hostIn.placeholder = tr('deploy_egress_host', 'Address, e.g. 10.0.0.25');
        hostIn.setAttribute('aria-label', tr('deploy_egress_host_label', 'Server address'));
        hostIn.disabled = !isAdmin;

        var portIn = el('input', 'dep-input dep-egress-port');
        portIn.type = 'number';
        portIn.min = '1';
        portIn.max = '65535';
        portIn.placeholder = tr('deploy_egress_port', 'Port');
        portIn.setAttribute('aria-label', tr('deploy_egress_port', 'Port'));
        portIn.disabled = !isAdmin;

        var open = el('button', 'dep-btn dep-btn-small', tr('deploy_egress_open', 'Open'));
        open.type = 'button';
        open.disabled = !isAdmin;

        var close = el('button', 'dep-btn dep-btn-ghost dep-btn-small dep-btn-danger', tr('deploy_egress_close', 'Close'));
        close.type = 'button';
        close.disabled = !isAdmin;

        form.appendChild(hostIn);
        form.appendChild(portIn);
        form.appendChild(open);
        form.appendChild(close);
        block.appendChild(form);

        var note = el('p', 'dep-note', '');
        note.hidden = true;
        block.appendChild(note);
        var command = el('code', 'dep-code', '');
        command.hidden = true;
        block.appendChild(command);

        function say(text) {
            note.hidden = !text;
            note.textContent = text || '';
        }

        function paint(egress) {
            close.hidden = !egress;
            if (!egress) {
                current.textContent = tr('deploy_egress_none', 'Nothing open. The site reaches the internet only.');
                return;
            }
            hostIn.value = egress.host;
            portIn.value = String(egress.port);
            var parts = [tr('deploy_egress_current', 'Open: $1').replace('$1', egress.host + ':' + egress.port)];
            if (!egress.approved) {
                parts.push(tr('deploy_egress_unapproved', 'no longer approved on the server, so closed'));
            }
            if (egress.setBy) parts.push(egress.setBy);
            if (egress.setAt) parts.push(ago(egress.setAt));
            current.textContent = parts.join(' · ');
        }

        function errorText(code) {
            var known = EGRESS_ERRORS[code];
            return known ? tr(known[0], known[1])
                : tr('deploy_env_failed', 'Aegis refused that. The backend log has the detail.');
        }

        function appliedText(code) {
            var known = EGRESS_APPLIED[code] || EGRESS_APPLIED.next_start;
            return tr(known[0], known[1]);
        }

        function send(method, body, btn) {
            btn.disabled = true;
            command.hidden = true;
            say(tr('deploy_auth_working', 'Saving.'));
            var answered = slowSaveNote(say);
            var init = { method: method };
            if (body) {
                init.headers = { 'Content-Type': 'application/json' };
                init.body = JSON.stringify(body);
            }
            window.api('/api/deploy/projects/' + encodeURIComponent(project.id) + '/egress', init)
                .then(function (r) { answered(); return readJson(r, 'egress'); })
                .then(function (data) {
                    btn.disabled = !isAdmin;
                    if (data && data.success) {
                        project.egress = data.egress;
                        paint(data.egress);
                        say(appliedText(data.applied));
                        return;
                    }
                    if (data && data.error === 'egress_not_approved' && body && !body.approve) {
                        var question = tr('deploy_egress_approve_confirm',
                            'No site on this server has reached $1 before. Approve this address and open it for this site? Your name is recorded with the approval.')
                            .replace('$1', body.host + ':' + body.port);
                        if (!window.confirm(question)) {
                            say(tr('deploy_egress_approve_declined', 'Nothing was opened.'));
                            return;
                        }
                        send(method, { host: body.host, port: body.port, approve: true }, btn);
                        return;
                    }
                    if (data && data.error === 'egress_approval_failed') {
                        say(tr('deploy_egress_err_approval',
                            'Aegis could not record the approval on this server. An administrator of that machine runs the line below in PowerShell, then clicks Open again.'));
                        command.textContent = data.approveCommand || '';
                        command.hidden = !data.approveCommand;
                        return;
                    }
                    say(errorText(data && data.error));
                })
                .catch(function (e) {
                    answered();
                    btn.disabled = !isAdmin;
                    say(tr('deploy_auth_unreachable',
                        'Aegis did not answer. Check the backend is running, then reload this page.'));
                    console.error('[Deploy] egress ' + method + ' failed:', e);
                });
        }

        open.addEventListener('click', function () {
            send('POST', { host: hostIn.value.trim(), port: Number(portIn.value) }, open);
        });
        close.addEventListener('click', function () {
            var question = tr('deploy_egress_close_confirm',
                'Close the access to $1? The site restarts without it.')
                .replace('$1', project.egress ? project.egress.host + ':' + project.egress.port : '');
            if (!window.confirm(question)) return;
            send('DELETE', null, close);
        });
        [hostIn, portIn].forEach(function (field) {
            field.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' && !e.isComposing && isAdmin) open.click();
            });
        });

        paint(project.egress || null);
        return block;
    }

    // --- The three install-wide panes --------------------------------------

    /**
     * Every project's variables, on one page.
     *
     * Vercel keeps shared variables at the team level and per-project ones on
     * the project. Aegis has only the second kind -- a variable belongs to the
     * build of one project -- so this pane is that list grouped rather than a
     * second store with its own rules. The panel it draws per project is the
     * same one the project page uses, so there is one implementation of "add a
     * variable" and not two.
     */
    function renderEnvPane() {
        var box = document.getElementById('deploy-env-pane');
        if (!box) return;
        box.textContent = '';

        var live = projects.filter(function (p) { return !p.parentId; });
        if (!live.length) {
            box.appendChild(el('p', 'dep-empty', tr('deploy_env_pane_none',
                'No project yet. Variables belong to a project and its build.')));
            return;
        }

        live.forEach(function (project) {
            var group = el('section', 'dep-card-block');
            var head = el('div', 'dep-block-head');
            var name = el('a', 'dep-subtitle', project.name);
            name.href = '#project/' + encodeURIComponent(project.id) + '/env';
            head.appendChild(name);
            head.appendChild(el('span', 'dep-listrow-sub',
                project.buildCmd
                    ? tr('deploy_env_pane_builds', 'read by its build')
                    : tr('deploy_env_pane_nobuild', 'no build command, nothing reads them yet')));
            group.appendChild(head);
            group.appendChild(envPanel(project));
            box.appendChild(group);
        });
    }

    /**
     * Where every deployed site answers, by port and by name.
     *
     * The port column is the one that always works, and saying so on the same
     * row as the name is the point: a name only resolves once somebody has added
     * the DNS record, and this page cannot know whether they have.
     */
    /**
     * Whether a site is reachable from anywhere but this machine, and from where.
     *
     * First thing in the Domains pane, because it is the first question asked by
     * whoever opens it. A site that binds its port and is dropped by the host
     * firewall looks exactly like a site that is down: the browser reports a
     * timeout, not a refusal, so nothing in it points at the firewall. Naming
     * the state here is the difference between reading one line and spending an
     * afternoon in an application that was working the whole time.
     */
    function renderNetworkBlock(box) {
        // Not read: the status is for administrators. Saying nothing beats
        // reading an unknown as "this machine only".
        if (!networkInfo) return;
        var net = networkInfo;
        var block = el('div', 'dep-net');
        block.appendChild(el('h2', 'dep-auth-site-sub', tr('deploy_net_title', 'Reachability')));

        if (net.supported === false) {
            // No local firewall to drive. True behind a reverse proxy or a load
            // balancer, where whatever sits in front decides and Aegis does not.
            block.appendChild(el('p', 'dep-hint', tr('deploy_net_unsupported',
                'This host has no firewall Aegis drives. A site answers as soon as whatever sits in front of it allows the port.')));
            box.appendChild(block);
            return;
        }

        if (!net.managed) {
            var off = el('p', 'dep-net-warn', tr('deploy_net_off',
                'Sites answer on this machine only. From another machine the port is dropped, which a browser reports as a timeout and reads as the site being down.'));
            block.appendChild(off);
            block.appendChild(el('p', 'dep-hint', setupWaitsOnRestart()
                ? tr(SETUP_RESTART[0], SETUP_RESTART[1])
                : tr('deploy_net_off_fix',
                    'To open it, go to the extension store and use "Finish setup on this host" on the Deploy card. It is a decision taken on the host, not from here.')));
            box.appendChild(block);
            return;
        }

        var line = el('p', 'dep-net-on', tr('deploy_net_on', 'Sites are reachable from $1.')
            .replace('$1', net.scope || 'LocalSubnet'));
        block.appendChild(line);

        var label = el('label', 'dep-label', tr('deploy_net_scope', 'Networks allowed'));
        label.setAttribute('data-i18n', 'deploy_net_scope');
        var input = document.createElement('input');
        input.type = 'text';
        input.className = 'dep-input';
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.value = net.scope || 'LocalSubnet';
        input.id = 'deploy-net-scope';
        label.htmlFor = input.id;
        // Pinned in the service environment beats anything written here, so the
        // field is shown and disabled rather than hidden: an operator has to be
        // able to see the value that is winning.
        input.disabled = !isAdmin || !!net.pinned;
        block.appendChild(label);
        block.appendChild(input);

        if (net.pinned) {
            block.appendChild(el('p', 'dep-hint', tr('deploy_net_pinned',
                'Set in the service environment by AEGIS_DEPLOY_FIREWALL_SCOPE, so this field cannot change it.')));
            box.appendChild(block);
            return;
        }

        // What this machine is actually on. Without it, widening the scope is a
        // guess, and the guess that always works is the one nobody should make.
        var seen = (net.interfaces || []).map(function (i) { return i.cidr; });
        block.appendChild(el('p', 'dep-hint', seen.length
            ? tr('deploy_net_hint', 'LocalSubnet means the networks this machine is on: $1. Widen it for a domain that spans subnets, for example 192.168.0.0/16. Comma separated.')
                .replace('$1', seen.join(', '))
            : tr('deploy_net_hint_bare',
                'LocalSubnet means the networks this machine is on. Widen it for a domain that spans subnets, for example 192.168.0.0/16. Comma separated.')));

        var save = el('button', 'dep-btn dep-btn-ghost dep-btn-small', tr('deploy_net_save', 'Apply'));
        save.type = 'button';
        save.disabled = !isAdmin;
        var note = el('p', 'dep-auth-site-note', '');
        note.hidden = true;

        save.addEventListener('click', function () {
            save.disabled = true;
            note.hidden = false;
            note.textContent = tr('deploy_auth_working', 'Saving.');
            var code = 0;
            window.api('/api/deploy/network', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ scope: input.value })
            })
                .then(function (r) { code = r.status; return readJson(r, 'site network'); })
                .then(function (data) {
                    save.disabled = !isAdmin;
                    if (data && data.success) {
                        networkInfo = Object.assign({}, networkInfo, data.network || {});
                        note.textContent = tr('deploy_net_applied',
                            'Saved. Every open port was rewritten to match.');
                        line.textContent = tr('deploy_net_on', 'Sites are reachable from $1.')
                            .replace('$1', networkInfo.scope);
                        return undefined;
                    }
                    note.textContent = (data && data.error === 'bad_network')
                        ? tr('deploy_net_bad', 'That is not a network. Use LocalSubnet, an address, a CIDR block or a range, separated by commas.')
                        : tr('deploy_net_failed', 'Aegis refused the change ($1).').replace('$1', String((data && data.error) || code));
                    return undefined;
                })
                .catch(function (e) {
                    save.disabled = !isAdmin;
                    note.textContent = tr('deploy_auth_unreachable',
                        'Aegis did not answer. Check the backend is running, then reload this page.');
                    console.error('[Deploy] site network failed:', e);
                });
        });

        block.appendChild(save);
        block.appendChild(note);
        box.appendChild(block);
    }

    function renderDomainsPane() {
        var box = document.getElementById('deploy-domains-pane');
        if (!box) return;
        box.textContent = '';

        renderNetworkBlock(box);

        var all = [];
        projects.forEach(function (project) {
            all.push(project);
            (project.previews || []).forEach(function (preview) { all.push(preview); });
        });

        var router = all.length ? all[0].routerPort : null;
        box.appendChild(el('p', 'dep-hint', router
            ? tr('deploy_domains_router_on',
                'The shared listener answers on port $1.').replace('$1', String(router))
            : tr('deploy_domains_router_off',
                'The shared listener is off. Set AEGIS_SITES_ROUTER_PORT on the host for names to answer at all.')));

        if (!all.length) {
            box.appendChild(el('p', 'dep-empty', tr('deploy_domains_pane_none', 'Nothing is deployed yet.')));
            return;
        }

        var rows = el('div', 'dep-rows');
        all.forEach(function (project) {
            var line = el('div', 'dep-listrow');
            var main = el('div', 'dep-listrow-main');
            var name = el('a', 'dep-listrow-name', project.name);
            name.href = '#project/' + encodeURIComponent(project.id) +
                (project.parentId ? '/overview' : '/domains');
            main.appendChild(name);
            main.appendChild(el('span', 'dep-listrow-sub dep-mono',
                [project.url, project.hostUrl].filter(Boolean).join('  ·  ') ||
                tr('deploy_domains_none', 'no name set')));
            line.appendChild(main);
            if (project.hostname) line.appendChild(el('code', 'dep-code', project.hostname));
            else line.appendChild(el('span', 'dep-listrow-sub', tr('deploy_domains_none', 'no name set')));
            rows.appendChild(line);
        });
        box.appendChild(rows);
    }

    /**
     * What the install is holding, and which of it runs out.
     *
     * Counted from the project list the page already has rather than from a new
     * route: everything here is one field per project, and a second source for
     * it is a second thing to keep true.
     */
    /**
     * The Performance pane, drawn by deploy-performance.js. A refresh of the
     * project list redraws the overview but leaves an open site's charts alone:
     * pulling the reader back to the list on every refresh would make the
     * charts unreadable.
     */
    function renderPerformancePane(force) {
        var box = document.getElementById('deploy-performance-pane');
        if (!box || !window.DeployPerformance) return;
        if (!force && box.querySelector('.dep-perf-periods')) return;
        window.DeployPerformance.render(box, performanceDeps());
    }

    function performanceDeps() {
        return { tr: tr, el: el, readJson: readJson, projects: function () { return projects; } };
    }

    function renderUsagePane() {
        var box = document.getElementById('deploy-usage-pane');
        if (!box) return;
        box.textContent = '';

        var live = projects.filter(function (p) { return !p.parentId; });
        var previews = [];
        var releases = 0;
        var variables = 0;
        var processes = 0;
        projects.forEach(function (project) {
            (project.previews || []).forEach(function (preview) { previews.push(preview); });
        });
        live.concat(previews).forEach(function (project) {
            releases += (project.releases || []).length;
            variables += project.envCount || 0;
            if (project.runtime === 'node') processes += 1;
        });

        var ports = live.length + previews.length;
        var tiles = [
            [tr('deploy_usage_projects', 'Projects'), String(live.length), ''],
            [tr('deploy_usage_previews', 'Previews'), String(previews.length),
                tr('deploy_usage_previews_note', 'removed after seven days unused')],
            [tr('deploy_usage_ports', 'Ports taken'), ports + ' / 100',
                tr('deploy_usage_ports_note', 'one per site, the range is a hundred wide')],
            [tr('deploy_usage_releases', 'Versions on disk'), String(releases),
                tr('deploy_usage_releases_note', 'five kept per site')],
            [tr('deploy_usage_variables', 'Variables'), String(variables), ''],
            [tr('deploy_usage_processes', 'Projects with a process'), String(processes),
                tr('deploy_usage_processes_note', 'one runtime account each')]
        ];

        var grid = el('div', 'dep-usage');
        tiles.forEach(function (tile) {
            var cell = el('div', 'dep-usage-tile');
            cell.appendChild(el('span', 'dep-meta-key', tile[0]));
            cell.appendChild(el('span', 'dep-usage-value', tile[1]));
            if (tile[2]) cell.appendChild(el('span', 'dep-listrow-sub', tile[2]));
            grid.appendChild(cell);
        });
        box.appendChild(grid);
    }

    // --- Refusal codes ------------------------------------------------------

    /**
     * Which refusals the reference lists, and in what order.
     *
     * Both sentences come from DEPLOY_ERRORS, so a code cannot mean one thing
     * here and another on a card. What this array carries is the part that is
     * not a fact about the code: which of them an operator is sent here to look
     * up, ordered from what they typed towards what the host could not do. The
     * codes DEPLOY_ERRORS holds but this omits are ones no operator reads out
     * of a failed deployment, so listing them would pad the page.
     *
     * A code named here without a short label in DEPLOY_ERRORS is skipped
     * rather than drawn half-empty.
     */
    var REFUSAL_ORDER = [
        'bad_repo_url', 'needs_install', 'repo_not_found', 'bad_branch', 'needs_build',
        'no_index', 'not_a_site', 'no_root_dir', 'bad_root_dir', 'unsafe_symlink', 'bad_site_config',
        'bad_deploy_manifest',
        'no_free_port', 'deploy_failed', 'build_failed', 'build_account_unconfigured', 'sandbox_unavailable',
        'tool_missing', 'runtime_missing', 'needs_dependencies', 'migration_failed', 'migrations_unsupported',
        'github_auth_failed', 'github_unreachable', 'busy', 'branch_gone'
    ];

    var refusalsPainted = false;

    function renderRefusals() {
        if (refusalsPainted) return;
        var box = document.getElementById('deploy-refusal-list');
        if (!box) return;
        box.textContent = '';
        REFUSAL_ORDER.forEach(function (code) {
            var entry = DEPLOY_ERRORS[code];
            if (!entry || !entry[2]) return;
            var wrap = el('div', 'dep-listrow');
            wrap.appendChild(el('code', 'dep-code', code));
            var main = el('div', 'dep-listrow-main');
            main.appendChild(el('span', 'dep-listrow-name', tr(entry[2], entry[3])));
            main.appendChild(el('span', 'dep-listrow-sub', tr(entry[0], entry[1])));
            wrap.appendChild(main);
            box.appendChild(wrap);
        });
        refusalsPainted = true;
    }

    // --- Directory authentication -----------------------------------------

    /**
     * The directory settings panel, opened from the gear menu.
     *
     * A deployed site is served in the clear on its own port, so this is the
     * only place in the extension that decides who may read one. It is two
     * halves: the directory itself, configured once, and one row per deployed
     * site saying whether that site asks for a login and which groups pass.
     *
     * The bind password never comes back from the server. When one is stored the
     * field shows a mask, and the mask is never sent: the field is only put in
     * the payload once the operator has typed in it. The backend also treats the
     * mask as "keep the existing one", but relying on that alone would mean a
     * saved password rides across the wire on every unrelated edit.
     */
    var PASSWORD_MASK = '••••••••';

    /**
     * Example certificate paths, shown as placeholders and never sent.
     *
     * Windows paths because that is where Aegis is installed, and absolute
     * because the route refuses anything else: a relative path would resolve
     * against the backend's working directory rather than where the operator
     * thinks they are pointing.
     */
    var CERT_PLACEHOLDER = 'C:\\ProgramData\\Aegis\\certs\\site.crt';
    var KEY_PLACEHOLDER = 'C:\\ProgramData\\Aegis\\certs\\site.key';

    var authLoaded = false;
    var bindPasswordTouched = false;

    /**
     * What a save on a project's Authentication tab said, kept for the card the
     * save is about to rebuild.
     *
     * Every save reloads the project list, and that repaints the open tab from
     * scratch, so the "Saved." the operator is waiting for would disappear with
     * the card it was written in. Keyed `<id>/auth` and `<id>/tls`, read once.
     */
    var siteAuthFlash = {};

    function showFlash(note, key) {
        var text = siteAuthFlash[key];
        delete siteAuthFlash[key];
        if (!text) return;
        note.textContent = text;
        note.hidden = false;
    }

    // One code, one thing to change. A directory that refuses the service
    // account and a directory that cannot be reached at all need different
    // moves from the operator, and "authentication failed" would cover both.
    /**
     * The authentication methods this page can label, and the key each label
     * lives under.
     *
     * The backend sends the vocabulary it can serve; this table says how to
     * name each entry. A method the backend offers and this table has no row
     * for is still listed, under its own identifier, rather than dropped: a
     * selector that hides an option the server accepts is a selector the
     * operator cannot use to undo what somebody else set.
     */
    var AUTH_METHOD_LABELS = {
        none: ['deploy_auth_method_none', 'None. Serve this site to anyone who can reach it'],
        ldap: ['deploy_auth_method_ldap', 'Directory login (LDAP / Active Directory)']
    };

    /** Every method the backend last said it could serve. */
    var authMethods = ['none', 'ldap'];

    function authMethodLabel(method) {
        var entry = AUTH_METHOD_LABELS[method];
        return entry ? tr(entry[0], entry[1]) : method;
    }

    var AUTH_ERRORS = {
        auth_requires_tls: ['deploy_auth_err_requires_tls', 'A site behind a login must be served over HTTPS. Turn HTTPS on for this site first, or give it a host name served by the HTTPS host router, then protect it.'],
        tls_required_by_auth: ['deploy_tls_err_required_by_auth', 'This site is behind a login, which needs HTTPS. Switch the protection off first, then turn HTTPS off.'],
        tls_generate_failed: ['deploy_tls_err_generate_failed', 'Aegis could not create a certificate for this site. The backend log has the reason.'],
        bad_auth_method: ['deploy_auth_err_bad_method', 'Aegis does not know that authentication method. Reload the page and pick one from the list.'],
        ldap_not_configured: ['deploy_auth_err_not_configured', 'No directory is configured yet. Fill in the address and the search base, then save.'],
        bad_ldap_url: ['deploy_auth_err_bad_url', 'The directory address must start with ldap:// or ldaps://, for example ldaps://dc01.corp.local:636.'],
        bad_base_dn: ['deploy_auth_err_bad_base', 'The search base is empty or holds a character the directory will not accept. It looks like DC=corp,DC=local.'],
        bad_user_filter: ['deploy_auth_err_bad_filter', 'The user filter must contain {username} and have balanced parentheses.'],
        bad_allowed_groups: ['deploy_auth_err_bad_groups', 'That is too many groups, or one of them is too long. Keep it to 64 entries of 512 characters each.'],
        unknown_project: ['deploy_err_unknown_project', 'That site no longer exists. Reload the page.'],
        ldap_unreachable: ['deploy_auth_err_unreachable', 'Aegis could not reach the directory. Check the address and the port, and that this server may open that connection.'],
        ldap_timeout: ['deploy_auth_err_timeout', 'The directory did not answer in time. It may be down, or a firewall may be dropping the connection instead of refusing it.'],
        ldap_tls_failed: ['deploy_auth_err_tls', 'The encrypted connection to the directory could not be established. Check that the port really speaks LDAPS, and that nothing between this server and the controller is intercepting the connection.'],
        ldap_tls_untrusted: ['deploy_auth_err_tls_untrusted', 'The controller presented a certificate from an authority this server does not know. Its details are below: check the fingerprint against your own certificate authority, then trust it.'],
        ldap_tls_name_mismatch: ['deploy_auth_err_tls_name', 'The certificate is valid, but it was issued for another name than the address above. The name it carries is below.'],
        ldap_tls_expired: ['deploy_auth_err_tls_expired', 'The controller certificate is expired or not yet valid. Renew it on the controller, or check this server clock. Nothing on this page can repair it.'],
        ldap_not_tls: ['deploy_auth_err_not_tls', 'This directory is configured without encryption, so there is no certificate to look at. Switch the address to ldaps:// or tick StartTLS.'],
        ldap_requires_tls: ['deploy_auth_err_requires_tls_ldap', 'The directory password is never sent in clear. Use an ldaps:// address, or keep ldap:// and tick StartTLS.'],
        ldap_requires_validation: ['deploy_auth_err_requires_validation', 'The directory certificate is always checked. If the controller uses a certificate Aegis does not know, use "Trust this authority" on the certificate shown after the test, then save again.'],
        bad_fingerprint: ['deploy_auth_err_bad_fingerprint', 'That fingerprint is not readable. Reload the page and look at the certificate again.'],
        certificate_changed: ['deploy_auth_err_cert_changed', 'The controller is now presenting a different certificate than the one shown, so nothing was trusted. Look at it again before deciding.'],
        bad_certificate: ['deploy_auth_err_bad_cert', 'Aegis could not read that certificate and stored nothing.'],
        ldap_bind_refused: ['deploy_auth_err_bind_refused', 'The directory refused the service account. Check the bind DN and its password.'],
        ldap_search_denied: ['deploy_auth_err_search_denied', 'The directory refused to be searched. Searching needs a service account with read access: fill in the service account and its password under Authentication in the side menu. Without one people can still sign in, because that binds as themselves, but Aegis can look nobody up.'],
        ldap_user_not_found: ['deploy_auth_err_user_not_found', 'The directory has no account matching that name under the search base. Check the base and the user filter.'],
        ldap_invalid_credentials: ['deploy_auth_err_bad_credentials', 'The directory refused that account and password.'],
        ldap_ambiguous_user: ['deploy_auth_err_ambiguous', 'That name matches more than one account. Narrow the user filter so it can only ever match one.'],
        ldap_protocol_error: ['deploy_auth_err_protocol', 'The directory answered something Aegis could not read. Check that the address really points at an LDAP service.'],
        ldap_bad_config: ['deploy_auth_err_bad_config', 'The stored directory settings are incomplete. Fill in the address and the search base, then save.'],
        deploy_not_enabled: ['deploy_auth_err_not_enabled', 'Deploy is switched off on this server, so there is nothing to protect yet.'],
        bad_revalidate_minutes: ['deploy_auth_bad_revalidate', 'The re-check interval has to be a whole number of minutes between 0 and 1440.'],
        bad_cert_path: ['deploy_tls_bad_cert_path', 'The certificate path has to be a full path on the Aegis host.'],
        bad_key_path: ['deploy_tls_bad_key_path', 'The private key path has to be a full path on the Aegis host.'],
        tls_cert_unreadable: ['deploy_tls_cert_unreadable', 'Aegis could not read the certificate or the key, so the site is stopped. Check both paths and that the Aegis service may read them.']
    };

    function authNote(msg) {
        var note = document.getElementById('deploy-auth-note');
        if (!note) return;
        note.textContent = msg;
        note.hidden = !msg;
    }

    /** The sentence for a refusal, falling back on the status when the code is new. */
    function authRefusal(data, status) {
        var entry = AUTH_ERRORS[data && data.error];
        if (entry) return tr(entry[0], entry[1]);
        if (status === 403) {
            return tr('deploy_auth_admin_only',
                'Only an administrator can change the authentication settings.');
        }
        return tr('deploy_auth_refused',
            'Aegis refused this change for a reason this page does not know: $1. The backend log has the detail.')
            .replace('$1', (data && data.error) || status);
    }

    function authField(id) { return document.getElementById(id); }

    /**
     * The chip beside the title: configured or not, and whether the last check
     * reached the directory.
     *
     * A form with eight fields and a Save button never said whether any of it
     * worked. The operator saved, read "Directory settings saved", and found out
     * at the next login attempt on a deployed site. One word at the top of the
     * pane answers the question the page is actually about.
     */
    function authState(state) {
        var chip = document.getElementById('deploy-auth-state');
        if (!chip) return;
        var LABELS = {
            none: ['deploy_auth_state_none', 'Not configured', 'idle'],
            untested: ['deploy_auth_state_untested', 'Saved, not checked', 'idle'],
            checking: ['deploy_auth_state_checking', 'Checking', 'running'],
            ok: ['deploy_auth_state_ok', 'Connected', 'live'],
            failed: ['deploy_auth_state_failed', 'Not reachable', 'failed']
        };
        authShown = LABELS[state] ? state : 'none';
        var row = LABELS[authShown];
        // No data-i18n on the slot: applyTranslations would set its textContent
        // and wipe the glyph. onLanguageChange repaints it from authShown.
        setPill(chip, row[2], tr(row[0], row[1]));
    }
    var authShown = null;

    /**
     * The authorities this directory trusts on top of the machine store.
     *
     * Always on screen once something is pinned, not only after a failure. A
     * trust decision that becomes invisible the moment it works is a trust
     * decision nobody can review or undo, and this one was made in a hurry to
     * get a login working.
     */
    function renderPinned(list) {
        var box = document.getElementById('deploy-auth-pinned');
        if (!box) return;
        box.textContent = '';
        var pinned = list || [];
        box.hidden = !pinned.length;
        if (!pinned.length) return;

        box.appendChild(el('h4', 'dep-cert-title',
            tr('deploy_auth_pinned_title', 'Authorities trusted for this directory')));
        box.appendChild(el('p', 'dep-cert-body', tr('deploy_auth_pinned_body',
            'Validation of the controller certificate stays on, and these are accepted alongside the ones Windows already trusts on this server.')));

        pinned.forEach(function (cert) {
            var name = cert.subject || tr('deploy_auth_pinned_unreadable', 'Unreadable certificate');
            box.appendChild(el('div', 'dep-meta-value', name));
            if (cert.fingerprint256) box.appendChild(el('code', 'dep-cert-print', cert.fingerprint256));
            if (cert.expired) {
                box.appendChild(el('p', 'dep-cert-body', tr('deploy_auth_pinned_expired',
                    'This authority has expired. Trust the new one, then remove this.')));
            }
        });

        var drop = el('button', 'dep-btn dep-btn-ghost dep-btn-small',
            tr('deploy_auth_pinned_drop', 'Stop trusting these'));
        drop.type = 'button';
        drop.disabled = !isAdmin;
        drop.addEventListener('click', function () { unpinAuthorities(drop); });
        box.appendChild(drop);
    }

    /** Hides the certificate panel. Called whenever the answer stops being about one. */
    function hideCertificate() {
        var box = document.getElementById('deploy-auth-cert');
        if (box) { box.textContent = ''; box.hidden = true; }
    }

    function fillAuthForm(ldap) {
        var cfg = ldap || {};
        authField('deploy-auth-url').value = cfg.url || '';
        authField('deploy-auth-starttls').checked = !!cfg.startTls;
        authField('deploy-auth-binddn').value = cfg.bindDn || '';
        authField('deploy-auth-basedn').value = cfg.baseDn || '';
        authField('deploy-auth-filter').value = cfg.userFilter || '';
        authField('deploy-auth-dntemplate').value = cfg.userDnTemplate || '';
        authField('deploy-auth-groupattr').value = cfg.groupAttribute || '';
        authField('deploy-auth-nested').checked = !!cfg.nestedGroups;
        // A stored 0 means "never re-check" and has to survive the round trip;
        // `|| ''` would turn it into an empty field, which the server then reads
        // as "not sent" and answers with the default of ten.
        authField('deploy-auth-revalidate').value =
            (cfg.revalidateMinutes === undefined || cfg.revalidateMinutes === null)
                ? '' : String(cfg.revalidateMinutes);

        var pw = authField('deploy-auth-bindpw');
        pw.value = cfg.hasPassword ? PASSWORD_MASK : '';
        bindPasswordTouched = false;

        renderPinned(cfg.trustedCa);
        authState(cfg.configured ? 'untested' : 'none');
        // The search base is required and is the one advanced field that cannot
        // always be guessed. Unfolding the section when it is empty is the
        // difference between a refusal pointing at a field and a refusal
        // pointing at a field nobody can see.
        if (!cfg.baseDn) openAdvanced();
    }

    /** Unfolds the advanced block, so a refusal can never name a hidden field. */
    function openAdvanced() {
        var more = document.getElementById('deploy-auth-advanced');
        if (more) more.open = true;
    }

    /** The refusals that are about a field the advanced block holds. */
    var ADVANCED_ERRORS = [
        'bad_base_dn', 'bad_user_filter', 'bad_user_dn_template',
        'bad_group_attribute', 'bad_revalidate_minutes', 'ldap_requires_tls'
    ];

    function showTestGroups(groups) {
        var box = document.getElementById('deploy-auth-groups');
        var title = document.getElementById('deploy-auth-groups-title');
        if (!box || !title) return;
        box.textContent = '';
        var list = groups || [];
        title.hidden = !list.length;
        for (var i = 0; i < list.length; i++) {
            box.appendChild(el('code', 'dep-row-fix', list[i]));
        }
    }

    /**
     * One site's protection, as a card.
     *
     * Rendered by that project's Authentication tab; the directory it checks a
     * login against is connected once, for every site, on #auth.
     *
     * Protection is per site rather than global because the two sites an install
     * runs are rarely the same audience: an internal dashboard and a public
     * landing page live side by side on the same server.
     *
     * `canSearch` says whether a service account is on file, which decides
     * whether the people picker is a field or an explanation. It is read from
     * the payload this card was built from rather than probed, so opening a tab
     * costs no directory round trip.
     */
    function buildSiteAuthCard(site, canSearch, writeRecheck) {
        var wrap = el('div', 'dep-auth-site');

        // The method, chosen rather than switched on. A checkbox could only
        // ever say "the default one or nothing", which is what sent the
        // operator to a login form they had not picked.
        var methodLabel = el('label', 'dep-label', tr('deploy_auth_method', 'Authentication'));
        methodLabel.setAttribute('data-i18n', 'deploy_auth_method');
        methodLabel.htmlFor = 'deploy-auth-method-' + site.id;
        var methodSelect = document.createElement('select');
        methodSelect.className = 'dep-input';
        methodSelect.id = methodLabel.htmlFor;
        methodSelect.disabled = !isAdmin;

        var current = site.method || (site.protected ? 'ldap' : 'none');
        var offered = authMethods.slice();
        // A stored method this build no longer offers still has to appear,
        // or the selector would show the site as something it is not and
        // rewrite it that way on the next Apply.
        if (offered.indexOf(current) < 0) offered.push(current);
        offered.forEach(function (m) {
            var opt = document.createElement('option');
            opt.value = m;
            opt.textContent = authMethodLabel(m);
            // data-i18n as well as the text: the text paints it now, and
            // the attribute lets applyTranslations repaint it when the
            // language switches. A method with no label key carries its own
            // identifier, which is the same in every language.
            if (AUTH_METHOD_LABELS[m]) opt.setAttribute('data-i18n', AUTH_METHOD_LABELS[m][0]);
            if (m === current) opt.selected = true;
            methodSelect.appendChild(opt);
        });
        wrap.appendChild(methodLabel);
        wrap.appendChild(methodSelect);

        // Who gets in, asked before the two lists that answer it. An
        // operator reads this row top to bottom, and "only the people
        // below" has to be a visible choice rather than something inferred
        // from having typed in a field further down.
        var audienceLabel = el('label', 'dep-label', tr('deploy_auth_audience', 'Who may sign in'));
        audienceLabel.setAttribute('data-i18n', 'deploy_auth_audience');
        var audienceSelect = document.createElement('select');
        audienceSelect.className = 'dep-input';
        audienceSelect.id = 'deploy-auth-audience-' + site.id;
        audienceLabel.htmlFor = audienceSelect.id;
        audienceSelect.disabled = !isAdmin;
        [['directory', 'deploy_auth_audience_directory', 'Anyone the directory authenticates'],
         ['listed', 'deploy_auth_audience_listed', 'Only the groups and people listed below']
        ].forEach(function (row) {
            var opt = document.createElement('option');
            opt.value = row[0];
            opt.textContent = tr(row[1], row[2]);
            opt.setAttribute('data-i18n', row[1]);
            if (row[0] === (site.audience || 'directory')) opt.selected = true;
            audienceSelect.appendChild(opt);
        });

        // Short label, sentence underneath: .dep-label is uppercase and
        // letter-spaced, which a whole sentence would be unreadable in.
        var groupsBlock = el('div', 'dep-auth-site-groups');
        var label = el('label', 'dep-label', tr('deploy_auth_allowed', 'Allowed groups'));
        label.setAttribute('data-i18n', 'deploy_auth_allowed');
        var groups = document.createElement('input');
        groups.type = 'text';
        groups.className = 'dep-input';
        groups.autocomplete = 'off';
        groups.spellcheck = false;
        groups.value = (site.allowedGroups || []).join(', ');
        groups.disabled = !isAdmin;
        label.htmlFor = 'deploy-auth-groups-' + site.id;
        groups.id = label.htmlFor;
        groupsBlock.appendChild(label);
        groupsBlock.appendChild(groups);
        var hint = el('p', 'dep-hint', tr('deploy_auth_allowed_hint',
            'Separated by commas.'));
        hint.setAttribute('data-i18n', 'deploy_auth_allowed_hint');
        groupsBlock.appendChild(hint);

        // The access section reads who is ticked Administrator from this block,
        // so it is told when the list changes. `access` exists only once the
        // section below is built; the first paint happens before that.
        var access = null;
        var peopleBlock = buildPeopleBlock(site, canSearch, {
            onChange: function () { if (access) access.repaint(); }
        });

        // The resources the deployed commit declares. Nothing is drawn for a
        // site that declares none, which is every site until one carries an
        // aegis.access.json.
        access = buildAccessSection(site, canSearch, function () {
            return peopleBlock.value().filter(function (p) { return p.admin === true; });
        });
        var grantsBlock = access.root;

        wrap.appendChild(audienceLabel);
        wrap.appendChild(audienceSelect);
        wrap.appendChild(groupsBlock);
        wrap.appendChild(peopleBlock.root);
        wrap.appendChild(grantsBlock);

        // Groups belong to the directory and mean nothing under any other
        // method. Hidden rather than removed: the value stays typed, so
        // switching away and back does not cost the operator the list.
        function paintGroups() {
            var ldap = methodSelect.value === 'ldap';
            audienceLabel.hidden = !ldap;
            audienceSelect.hidden = !ldap;
            groupsBlock.hidden = !ldap;
            peopleBlock.root.hidden = !ldap;
            // A rule is enforced by the gate, and the gate only runs under a
            // method that authenticates somebody. Under any other method these
            // bindings decide nothing, so they are not shown deciding anything.
            grantsBlock.hidden = !ldap;
        }
        paintGroups();
        methodSelect.addEventListener('change', paintGroups);

        var apply = el('button', 'dep-btn dep-btn-ghost dep-btn-small', tr('deploy_auth_apply', 'Apply'));
        apply.setAttribute('data-i18n', 'deploy_auth_apply');
        apply.type = 'button';
        apply.disabled = !isAdmin;
        var note = el('p', 'dep-auth-site-note', '');
        note.hidden = true;
        showFlash(note, site.id + '/auth');
        apply.addEventListener('click', function () {
            saveSiteAuth(site, {
                method: methodSelect,
                groups: groups,
                audience: audienceSelect,
                people: peopleBlock.value,
                grants: access.value
            }, apply, note);
        });
        wrap.appendChild(apply);
        wrap.appendChild(note);

        // Saved state, not the form: sessions exist only once a login method
        // has been applied, and only an administrator may read them.
        if (isAdmin && current !== 'none') wrap.appendChild(buildSessionsBlock(site));

        // A directory a write cannot be rechecked against: settings the
        // directory client refuses before asking anything (a bind DN without
        // its password, or neither a DN template nor a base DN and filter).
        // The guard lets writes through there rather than refuse them all,
        // and this line is where that is said.
        if (current !== 'none' && writeRecheck === false) {
            var noRecheck = el('p', 'dep-auth-site-warn', tr('deploy_sessions_no_recheck',
                'Writes are not rechecked against the group: the directory settings cannot be searched. Either the service account has no saved password, or the base DN or user filter is missing and the logon template is not a DN with {username}. Fix the directory settings.'));
            noRecheck.setAttribute('data-i18n', 'deploy_sessions_no_recheck');
            wrap.appendChild(noRecheck);
        }

        appendTlsBlock(wrap, site, methodSelect);
        return wrap;
    }

    /**
     * Who is signed in to this site right now, and the door to close them.
     *
     * The guard keeps sessions in memory, so this list is the only place they
     * can be seen. Closing one sends that person to the login form at their
     * next request; it does not change who may sign in, which is the block
     * above. The previews of the site share its list.
     */
    function buildSessionsBlock(site) {
        var base = '/api/deploy/projects/' + encodeURIComponent(site.id) + '/sessions';
        var block = el('div', 'dep-auth-sessions');
        // The same sub-heading as the HTTPS block below: a rule, then a title.
        var title = el('h5', 'dep-auth-site-sub', tr('deploy_sessions_title', 'Signed in now'));
        title.setAttribute('data-i18n', 'deploy_sessions_title');
        block.appendChild(title);

        var rows = el('div', 'dep-rows');
        var empty = el('p', 'dep-empty', tr('deploy_sessions_none', 'Nobody is signed in to this site.'));
        empty.hidden = true;
        var closeAll = el('button', 'dep-btn dep-btn-ghost dep-btn-small dep-btn-danger',
            tr('deploy_sessions_close_all', 'Close sessions'));
        closeAll.type = 'button';
        closeAll.hidden = true;
        var note = el('p', 'dep-note', '');
        note.hidden = true;
        block.appendChild(rows);
        block.appendChild(empty);
        block.appendChild(closeAll);
        block.appendChild(note);

        function paint(list) {
            rows.textContent = '';
            empty.hidden = list.length > 0;
            closeAll.hidden = list.length === 0;
            list.forEach(function (s) {
                var line = el('div', 'dep-listrow');
                var main = el('div', 'dep-listrow-main');
                main.appendChild(el('span', 'dep-listrow-name', s.username));
                main.appendChild(el('span', 'dep-listrow-sub', [
                    s.projectId && s.projectId !== site.id ? s.projectId : null,
                    s.loginAt ? tr('deploy_sessions_login', 'signed in $1').replace('$1', ago(s.loginAt)) : null,
                    s.ip || null,
                    s.lastSeen ? tr('deploy_sessions_seen', 'last seen $1').replace('$1', ago(s.lastSeen)) : null
                ].filter(Boolean).join(' · ')));
                line.appendChild(main);
                var drop = el('button', 'dep-btn dep-btn-ghost dep-btn-small dep-btn-danger',
                    tr('deploy_sessions_close', 'Close'));
                drop.type = 'button';
                drop.setAttribute('aria-label',
                    tr('deploy_sessions_close_user', 'Close the sessions of $1').replace('$1', s.username));
                drop.addEventListener('click', function () { close(s.username, drop); });
                line.appendChild(drop);
                rows.appendChild(line);
            });
        }

        function failed(e) {
            note.textContent = tr('deploy_sessions_failed', 'Could not read or close the sessions of this site.');
            note.hidden = false;
            console.error('[Deploy] site sessions failed:', e);
        }

        function load() {
            return window.api(base)
                .then(function (r) { return readJson(r, base); })
                .then(function (data) {
                    if (!data || !data.success || !Array.isArray(data.sessions)) throw new Error('sessions payload not usable');
                    paint(data.sessions);
                })
                .catch(failed);
        }

        function close(username, btn) {
            if (!username && !window.confirm(tr('deploy_sessions_confirm',
                'Close every session on this site? Whoever is signed in gets the login form at their next request.'))) return;
            btn.disabled = true;
            note.hidden = true;
            var url = base + (username ? '?username=' + encodeURIComponent(username) : '');
            window.api(url, { method: 'DELETE' })
                .then(function (r) { return readJson(r, base); })
                .then(function (data) {
                    btn.disabled = false;
                    if (!data || !data.success) throw new Error((data && data.error) || 'close refused');
                    note.textContent = tr('deploy_sessions_closed', '$1 session(s) closed.').replace('$1', data.closed);
                    note.hidden = false;
                    return load();
                })
                .catch(function (e) { btn.disabled = false; failed(e); });
        }

        closeAll.addEventListener('click', function () { close(null, closeAll); });
        load();
        return block;
    }

    /**
     * A project's Authentication tab: its card, read from the payload the
     * directory pane also uses.
     *
     * Fetched on every render rather than held, because the save that just
     * happened is what triggered this render, and the card shows saved state.
     *
     * The directory is not configured here. With none connected the card still
     * renders, because None and HTTPS are answers that need no directory, and a
     * line above it says where the connection is made.
     */
    function authTab(project) {
        var wrap = el('div', 'dep-block dep-auth-tab');
        wrap.appendChild(el('h2', 'dep-subtitle', tr('deploy_tab_auth', 'Authentication')));
        wrap.appendChild(el('p', 'dep-hint', tr('deploy_auth_tab_body',
            'Who may open this site, and whether it is served over HTTPS. The directory these logins are checked against is connected once, for every site, under Authentication in the side menu.')));

        var nodir = el('p', 'dep-hint dep-auth-tab-nodir', '');
        nodir.hidden = true;
        var note = el('p', 'dep-note', '');
        note.hidden = true;
        var box = el('div', '');
        wrap.appendChild(nodir);
        wrap.appendChild(note);
        wrap.appendChild(box);

        window.api('/api/deploy/auth')
            .then(function (r) { return readJson(r, '/api/deploy/auth'); })
            .then(function (data) {
                if (!data || !data.success) throw new Error('auth payload not usable');
                // Before the card is built, so its selector offers what this
                // backend accepts rather than the built-in pair.
                if (Array.isArray(data.methods) && data.methods.length) authMethods = data.methods;

                if (!(data.ldap && data.ldap.configured)) {
                    nodir.appendChild(document.createTextNode(tr('deploy_auth_tab_no_directory',
                        'No directory is connected yet, so a directory login has nobody to check.') + ' '));
                    var link = el('a', '', tr('deploy_auth_tab_connect', 'Connect the directory'));
                    link.href = '#auth';
                    nodir.appendChild(link);
                    nodir.hidden = false;
                }

                var site = (data.sites || []).filter(function (s) { return s.id === project.id; })[0];
                if (!site) {
                    note.textContent = tr('deploy_detail_gone',
                        'That project is not in the list. Reload the page.');
                    note.hidden = false;
                    return;
                }
                // Whether naming a person is possible at all, decided here and
                // not inside the field. A directory with no service account
                // can authenticate a login, because that binds as the person
                // signing in, and can answer no search whatsoever. Both facts
                // are already in this payload, so the card knows before it is
                // drawn rather than after somebody has typed into it.
                var canSearch = !!(data.ldap && data.ldap.configured
                    && data.ldap.bindDn && data.ldap.hasPassword);
                box.appendChild(buildSiteAuthCard(site, canSearch, data.writeRecheck !== false));
            })
            .catch(function (e) {
                note.textContent = tr('deploy_auth_load_failed',
                    'Could not load the authentication settings.');
                note.hidden = false;
                console.error('[Deploy] auth tab load failed:', e);
            });

        return wrap;
    }

    /**
     * A status chip of the design system: a line glyph plus the word, no dot.
     * Only the glyph carries colour (`is-on` success, otherwise muted).
     */
    var ACCESS_GLYPHS = { on: 'M3 8.5l3 3 7-7', off: 'M3 8h10', admin: 'M3 8.5l3 3 7-7' };
    function accessChip(kind, word) {
        var chip = el('span', 'dep-access-chip is-' + kind);
        var svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', '0 0 16 16');
        svg.setAttribute('width', '12');
        svg.setAttribute('height', '12');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        var path = document.createElementNS(NS, 'path');
        path.setAttribute('d', ACCESS_GLYPHS[kind] || ACCESS_GLYPHS.off);
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', 'currentColor');
        path.setAttribute('stroke-width', '2');
        path.setAttribute('stroke-linecap', 'round');
        path.setAttribute('stroke-linejoin', 'round');
        svg.appendChild(path);
        chip.appendChild(svg);
        chip.appendChild(document.createTextNode(word));
        return chip;
    }

    function splitGroups(text) {
        return String(text || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    }

    /**
     * Access inside the site: who opens which resource, then one card per
     * resource to change it.
     *
     * The matrix comes first because it is the question an operator arrives
     * with ("can Mandy open Comptabilité?"), and it is answered from the form as
     * it stands, so a change shows its effect before Apply. The cards below are
     * where the answer is changed. The administrators ticked above appear in
     * both, marked as automatic: the gate lets them through every resource, so
     * listing them as missing would be the one wrong thing this screen could say.
     *
     * `admins()` returns the people currently ticked Administrator.
     */
    function buildAccessSection(site, canSearch, admins) {
        // `dep-auth-grants` kept beside the new class: it is the name the
        // section has always had, and what the frontend tests look for.
        var root = el('section', 'dep-access dep-auth-grants');
        var names = site.resources || [];
        if (!names.length) {
            return { root: root, value: function () { return {}; }, repaint: function () {} };
        }
        var en = OWN_STRINGS.en;

        var head = el('div', 'dep-access-head');
        head.appendChild(el('h4', 'dep-access-title', tr('deploy_access_title', en.deploy_access_title)));
        head.appendChild(el('span', 'dep-access-meta',
            tr('deploy_access_meta', en.deploy_access_meta).replace('{n}', names.length)));
        head.appendChild(el('span', 'dep-access-rule'));
        root.appendChild(head);
        root.appendChild(el('p', 'dep-access-lead', tr('deploy_access_lead', en.deploy_access_lead)));

        // Who opens what.
        var matrix = el('div', 'dep-access-matrix');
        var matrixHead = el('div', 'dep-access-matrix-head');
        matrixHead.appendChild(el('h5', 'dep-access-subtitle', tr('deploy_access_matrix', en.deploy_access_matrix)));
        matrixHead.appendChild(el('span', 'dep-access-meta', tr('deploy_access_matrix_note', en.deploy_access_matrix_note)));
        matrix.appendChild(matrixHead);
        var tableWrap = el('div', 'dep-access-table-wrap');
        matrix.appendChild(tableWrap);
        root.appendChild(matrix);

        var cards = el('div', 'dep-access-cards');
        root.appendChild(cards);

        var rows = names.map(function (name) {
            var row = buildGrantRow(site, name, (site.grants || {})[name], canSearch, repaint);
            cards.appendChild(row.root);
            return { name: name, row: row };
        });

        function current() {
            var out = {};
            rows.forEach(function (g) { out[g.name] = g.row.value(); });
            return out;
        }

        function repaint() {
            var grants = current();
            var adminList = admins();
            var adminSids = {};
            adminList.forEach(function (p) { adminSids[String(p.sid).toUpperCase()] = true; });

            // One line per administrator, then per person, then per group, each
            // once even when named under several resources.
            var lines = [];
            adminList.forEach(function (p) {
                lines.push({ kind: 'admin', label: p.name || p.login || p.sid, sub: p.login || '' });
            });
            var people = {};
            var groups = {};
            names.forEach(function (name) {
                (grants[name].users || []).forEach(function (u) {
                    var key = String(u.sid).toUpperCase();
                    if (adminSids[key]) return;
                    if (!people[key]) {
                        people[key] = { kind: 'person', label: u.name || u.login || u.sid, sub: u.login || '', has: {} };
                        lines.push(people[key]);
                    }
                    people[key].has[name] = true;
                });
                (grants[name].groups || []).forEach(function (g) {
                    var key = g.toLowerCase();
                    if (!groups[key]) {
                        groups[key] = { kind: 'group', label: g, sub: '', has: {} };
                        lines.push(groups[key]);
                    }
                    groups[key].has[name] = true;
                });
            });

            tableWrap.textContent = '';
            var table = el('table', 'dep-access-table');
            var thead = el('thead');
            var tr0 = el('tr');
            tr0.appendChild(el('th', '', tr('deploy_access_col_who', en.deploy_access_col_who)));
            names.forEach(function (name) { tr0.appendChild(el('th', '', name)); });
            thead.appendChild(tr0);
            table.appendChild(thead);
            var tbody = el('tbody');
            lines.forEach(function (line) {
                var r = el('tr', 'is-' + line.kind);
                var who = el('th', '');
                who.scope = 'row';
                who.appendChild(el('span', line.kind === 'group' ? 'dep-access-who is-mono' : 'dep-access-who', line.label));
                var subText = line.kind === 'admin' ? tr('deploy_access_row_admin', en.deploy_access_row_admin)
                    : line.kind === 'group' ? tr('deploy_access_row_group', en.deploy_access_row_group)
                    : tr('deploy_access_row_person', en.deploy_access_row_person);
                who.appendChild(el('span', 'dep-access-who-sub', subText + (line.sub ? ' · ' + line.sub : '')));
                r.appendChild(who);
                if (line.kind === 'admin') {
                    // One cell across every column: an administrator is not
                    // granted resource by resource, and repeating the same chip
                    // in each column made the exception look like the rule.
                    var all = el('td', 'dep-access-all');
                    all.colSpan = names.length;
                    all.appendChild(accessChip('admin', tr('deploy_access_admin_cell', en.deploy_access_admin_cell)));
                    r.appendChild(all);
                    tbody.appendChild(r);
                    return;
                }
                names.forEach(function (name) {
                    var cell = el('td', '');
                    if (line.has[name]) {
                        cell.appendChild(accessChip('on', tr('deploy_access_yes', en.deploy_access_yes)));
                    } else {
                        cell.appendChild(el('span', 'dep-access-no', tr('deploy_access_no', en.deploy_access_no)));
                    }
                    r.appendChild(cell);
                });
                tbody.appendChild(r);
            });
            table.appendChild(tbody);
            tableWrap.appendChild(table);
            if (!lines.some(function (l) { return l.kind !== 'admin'; })) {
                tableWrap.appendChild(el('p', 'dep-access-empty', tr('deploy_access_none', en.deploy_access_none)));
            }

            rows.forEach(function (g) { g.row.paintStatus(grants[g.name], adminList); });
        }

        repaint();
        return { root: root, value: current, repaint: repaint };
    }

    /**
     * One resource the deployed commit declares, and who holds it, as a card.
     *
     * Drawn from `site.resources`, which the backend reads out of the manifest
     * in the commit that is live. A resource the site stopped declaring is
     * therefore no longer offered, and a binding left pointing at it grants
     * nothing: the safe direction, and the one a rollback needs.
     *
     * The name is the title. `aegis.access.json` carries no display text, so
     * what the operator reads here is exactly the string the site wrote, which
     * is also the string the refusal page names.
     */
    function buildGrantRow(site, resource, grant, canSearch, onChange) {
        var en = OWN_STRINGS.en;
        var card = el('div', 'dep-auth-grant');
        card.setAttribute('data-resource', resource);

        var head = el('div', 'dep-access-card-head');
        head.appendChild(el('h5', 'dep-access-card-title', resource));
        var statusBox = el('div', 'dep-access-card-status');
        head.appendChild(statusBox);
        card.appendChild(head);

        // The administrators, read-only: they are ticked in the list above and
        // hold this resource because of that tick, not because of this card.
        var adminsBox = el('div', 'dep-access-field');
        adminsBox.appendChild(el('span', 'dep-access-label', tr('deploy_access_admins', en.deploy_access_admins)));
        var adminsLine = el('p', 'dep-access-admins');
        adminsBox.appendChild(adminsLine);
        card.appendChild(adminsBox);

        var groupsBox = el('div', 'dep-access-field');
        var label = el('label', 'dep-access-label', tr('deploy_access_groups', en.deploy_access_groups));
        var groups = document.createElement('input');
        groups.type = 'text';
        groups.className = 'dep-input';
        groups.autocomplete = 'off';
        groups.spellcheck = false;
        groups.value = ((grant && grant.groups) || []).join(', ');
        groups.disabled = !isAdmin;
        groups.id = 'deploy-grant-groups-' + site.id + '-' + resource;
        label.htmlFor = groups.id;
        groupsBox.appendChild(label);
        groupsBox.appendChild(groups);
        groupsBox.appendChild(el('p', 'dep-access-help', tr('deploy_access_groups_help', en.deploy_access_groups_help)));
        card.appendChild(groupsBox);
        groups.addEventListener('input', function () { if (onChange) onChange(); });

        var picker = buildPeopleBlock(site, canSearch, {
            slot: 'grant-' + resource,
            chosen: (grant && grant.users) || [],
            withAdmin: false,
            label: tr('deploy_access_people', en.deploy_access_people),
            onChange: function () { if (onChange && picker) onChange(); }
        });
        card.appendChild(picker.root);

        function value() {
            return {
                groups: splitGroups(groups.value),
                users: picker.value().map(function (u) {
                    return { sid: u.sid, login: u.login, name: u.name };
                })
            };
        }

        function paintStatus(v, adminList) {
            statusBox.textContent = '';
            var nPeople = v.users.length;
            var nGroups = v.groups.length;
            if (nPeople || nGroups) {
                statusBox.appendChild(accessChip('on', tr('deploy_access_open', en.deploy_access_open)));
                var parts = [];
                if (nPeople) parts.push(counted(nPeople, 'deploy_access_person_one', 'deploy_access_person_many'));
                if (nGroups) parts.push(counted(nGroups, 'deploy_access_group_one', 'deploy_access_group_many'));
                statusBox.appendChild(el('span', 'dep-access-meta', parts.join(', ')));
            } else {
                statusBox.appendChild(accessChip('off', adminList.length
                    ? tr('deploy_access_admins_only', en.deploy_access_admins_only)
                    : tr('deploy_access_closed', en.deploy_access_closed)));
            }
            adminsLine.textContent = '';
            if (!adminList.length) {
                adminsLine.appendChild(el('span', 'dep-access-help', tr('deploy_access_admins_none', en.deploy_access_admins_none)));
                return;
            }
            adminList.forEach(function (p) {
                adminsLine.appendChild(accessChip('admin', p.name || p.login || p.sid));
            });
            adminsLine.appendChild(el('span', 'dep-access-help', tr('deploy_access_admins_auto', en.deploy_access_admins_auto)));
        }

        return { root: card, value: value, paintStatus: paintStatus };
    }

    /**
     * The people named on one site, and which of them administers it.
     *
     * A search field over the directory rather than a text box, because a SID
     * is what gets stored and nobody types one. A list drawn here and not a
     * `<datalist>`: the browser opens that one on a keystroke, and a directory
     * answers after the keystroke, so the options arrived into a popup that was
     * already closed and the next character threw them away. The field looked
     * broken because it was. What the datalist gave for free is what this has
     * to earn back: arrow keys, Enter, Escape, and a row a screen reader can
     * announce, hence the combobox roles below.
     *
     * `admin` is a per-person tick and not a separate field, because "who may
     * enter" and "who runs the place" are answered about the same row. It is
     * the only thing Aegis says about roles: the application behind the site
     * reads `/__aegis/whoami`, sees `admin`, and builds its own console. That
     * is the whole point of stopping here -- an access panel per deployed
     * application would live in Aegis and be edited in Aegis every time an
     * application changed its mind about roles.
     */
    function buildPeopleBlock(site, canSearch, opts) {
        // One picker, two callers. The site's own list carries the Administrator
        // tick; a resource binding does not, because "who runs the place" is
        // asked once about a site and never about one room inside it. Parameters
        // rather than a second copy: the keyboard handling, the debounce and the
        // mousedown handler below are failures already paid for once.
        var o = opts || {};
        var slot = o.slot || 'people';
        var withAdmin = o.withAdmin !== false;

        var root = el('div', 'dep-auth-site-people');
        var label = el('label', 'dep-label', o.label || tr('deploy_auth_people', 'Allowed people'));
        if (!o.label) label.setAttribute('data-i18n', 'deploy_auth_people');

        var listId = 'deploy-auth-' + slot + '-list-' + site.id;
        var field = el('div', 'dep-auth-people-field');
        var search = document.createElement('input');
        search.type = 'text';
        search.className = 'dep-input';
        search.autocomplete = 'off';
        search.spellcheck = false;
        search.id = 'deploy-auth-' + slot + '-' + site.id;
        search.placeholder = tr('deploy_auth_people_search', 'Initials, name or mail');
        search.setAttribute('data-i18n-placeholder', 'deploy_auth_people_search');
        search.setAttribute('role', 'combobox');
        search.setAttribute('aria-autocomplete', 'list');
        search.setAttribute('aria-expanded', 'false');
        search.setAttribute('aria-controls', listId);
        search.disabled = !isAdmin;
        label.htmlFor = search.id;

        var list = el('ul', 'dep-auth-suggest');
        list.id = listId;
        list.setAttribute('role', 'listbox');
        list.hidden = true;
        field.appendChild(search);
        field.appendChild(list);

        // Why a search answered nothing is a sentence, not an empty list: an
        // unconfigured directory and a name nobody carries look identical from
        // the field, and only one of them is the operator's mistake.
        var status = el('p', 'dep-hint dep-auth-suggest-status', '');
        status.setAttribute('aria-live', 'polite');
        status.hidden = true;

        var chips = el('div', 'dep-auth-people-list');
        // The sentence explains the Administrator tick, so it belongs only where
        // that tick is drawn. A resource binding has no tick to explain.
        var hint = el('p', 'dep-hint', tr('deploy_auth_people_hint',
            'Tick Administrator to let someone manage access inside the application itself.'));
        hint.setAttribute('data-i18n', 'deploy_auth_people_hint');
        if (!withAdmin) hint.hidden = true;

        // Without a service account this field cannot answer, so it is not
        // offered. A control that takes input and then refuses to act on it
        // teaches the operator that the input was wrong, which is the one
        // reading that sends them to check a name that was never the problem.
        // The sentence that replaces it carries the link to where the
        // prerequisite is filled in, because "set up a service account" is
        // only useful next to the page that has the fields.
        var gate = el('p', 'dep-hint dep-auth-people-gate', '');
        gate.hidden = true;
        if (!canSearch) {
            field.hidden = true;
            gate.appendChild(document.createTextNode(tr('deploy_auth_people_gate',
                'Naming a person means searching the directory, and that needs a service account with read access. People can already sign in without one, because that binds as themselves.') + ' '));
            var gateLink = el('a', '', tr('deploy_auth_people_gate_link',
                'Set up the service account'));
            gateLink.href = '#auth';
            gate.appendChild(gateLink);
            gate.hidden = false;
        }

        root.appendChild(label);
        root.appendChild(field);
        root.appendChild(gate);
        root.appendChild(status);
        root.appendChild(chips);
        root.appendChild(hint);

        // The chosen people, the rows currently on offer, and which of those
        // Enter would take. The rows carry text and the person has to leave
        // with their SID, so the answer is kept here rather than read back off
        // the DOM.
        var chosen = (o.chosen || site.allowedUsers || []).map(function (u) {
            return { sid: u.sid, login: u.login || '', name: u.name || '', admin: u.admin === true };
        });
        var results = [];
        var active = -1;

        // Told after every change of the list or of a tick, so a summary drawn
        // elsewhere (the access matrix) follows the form before it is applied.
        function changed() { if (typeof o.onChange === 'function') o.onChange(); }

        function paint() {
            chips.textContent = '';
            changed();
            // The tick is explained where it can be ticked. With no way to name
            // anybody and nobody named, it describes a control that is not on
            // screen, and the gate above has already said why.
            hint.hidden = !withAdmin || (!canSearch && !chosen.length);
            if (!chosen.length) {
                // "Nobody named yet" answers why the list is empty. When the
                // gate is up it has answered that already, and two sentences
                // for one fact read as two faults.
                if (canSearch) {
                    var none = el('p', 'dep-hint', tr('deploy_auth_people_none', 'Nobody named yet.'));
                    none.setAttribute('data-i18n', 'deploy_auth_people_none');
                    chips.appendChild(none);
                }
                return;
            }
            chosen.forEach(function (person, index) {
                var row = el('div', 'dep-auth-person');
                row.appendChild(el('span', 'dep-auth-person-name',
                    person.name || person.login || person.sid));
                if (person.login && person.name) {
                    row.appendChild(el('span', 'dep-auth-person-login', person.login));
                }

                if (withAdmin) {
                    var adminWrap = el('label', 'dep-check dep-auth-person-admin');
                    var adminBox = document.createElement('input');
                    adminBox.type = 'checkbox';
                    adminBox.checked = person.admin === true;
                    adminBox.disabled = !isAdmin;
                    adminBox.addEventListener('change', function () {
                        chosen[index].admin = adminBox.checked;
                        changed();
                    });
                    adminWrap.appendChild(adminBox);
                    adminWrap.appendChild(el('span', '', tr('deploy_auth_person_admin', 'Administrator')));
                    row.appendChild(adminWrap);
                }

                var drop = el('button', 'dep-btn dep-btn-ghost dep-btn-small', tr('deploy_auth_person_remove', 'Remove'));
                drop.type = 'button';
                drop.disabled = !isAdmin;
                drop.addEventListener('click', function () {
                    chosen.splice(index, 1);
                    paint();
                });
                row.appendChild(drop);
                chips.appendChild(row);
            });
        }

        function isChosen(sid) {
            return chosen.some(function (p) {
                return String(p.sid).toUpperCase() === String(sid).toUpperCase();
            });
        }

        function add(person) {
            if (isChosen(person.sid)) return;
            chosen.push({ sid: person.sid, login: person.login || '', name: person.name || '', admin: false });
            paint();
        }

        function say(text) {
            status.textContent = text || '';
            status.hidden = !text;
        }

        function closeList() {
            list.hidden = true;
            list.textContent = '';
            results = [];
            active = -1;
            search.setAttribute('aria-expanded', 'false');
            search.removeAttribute('aria-activedescendant');
        }

        function highlight(index) {
            active = index;
            for (var i = 0; i < list.children.length; i++) {
                var item = list.children[i];
                var on = i === index;
                item.classList.toggle('is-highlighted', on);
                item.setAttribute('aria-selected', on ? 'true' : 'false');
                if (on) {
                    search.setAttribute('aria-activedescendant', item.id);
                    item.scrollIntoView({ block: 'nearest' });
                }
            }
        }

        function pick(index) {
            var person = results[index];
            if (!person) return;
            add(person);
            search.value = '';
            closeList();
            say('');
            search.focus();
        }

        function openList(users) {
            list.textContent = '';
            // Somebody already on the site is not an answer: picking them again
            // would do nothing while looking like it did something.
            results = users.filter(function (u) { return !isChosen(u.sid); });
            if (!results.length) {
                closeList();
                say(users.length
                    ? tr('deploy_auth_people_all_added', 'Everyone who matches is already on the list.')
                    : tr('deploy_auth_people_no_match', 'Nobody in the directory matches that.'));
                return;
            }
            say('');
            results.forEach(function (u, i) {
                var item = el('li', 'dep-auth-suggest-item');
                item.id = listId + '-' + i;
                item.setAttribute('role', 'option');
                item.appendChild(el('span', 'dep-auth-person-name', u.name || u.login));
                if (u.login) item.appendChild(el('span', 'dep-auth-person-login', u.login));
                if (u.mail) item.appendChild(el('span', 'dep-auth-suggest-mail', u.mail));
                // mousedown and not click: the field's own blur closes the list
                // before a click would land on it. preventDefault keeps the
                // focus in the field, so the next name can be typed straight
                // after this one.
                item.addEventListener('mousedown', function (e) {
                    e.preventDefault();
                    pick(i);
                });
                item.addEventListener('mousemove', function () {
                    if (active !== i) highlight(i);
                });
                list.appendChild(item);
            });
            list.hidden = false;
            search.setAttribute('aria-expanded', 'true');
            // The first row, because the directory was asked to put the exact
            // login there: typing initials and pressing Enter is the whole
            // point of the field.
            highlight(0);
        }

        // One timer, restarted on every keystroke. Without it the field fires a
        // directory search per character, and the answers race: the reply to
        // "AB" can land after the reply to "A" and repaint the shorter list.
        var timer = null;
        var seq = 0;
        function schedule() {
            if (timer) window.clearTimeout(timer);
            timer = window.setTimeout(run, 250);
        }
        function run() {
            var q = search.value.trim();
            if (q.length < 2) { closeList(); say(''); return; }
            var mine = ++seq;
            var code = 0;
            window.api('/api/deploy/auth/users?q=' + encodeURIComponent(q))
                .then(function (r) { code = r.status; return readJson(r, 'directory users'); })
                .then(function (data) {
                    // A stale answer repaints nothing.
                    if (mine !== seq) return;
                    if (!data || !data.success) {
                        closeList();
                        say(data && data.error === 'ldap_not_configured'
                            ? tr('deploy_auth_people_no_directory',
                                'Connect the directory first, under Authentication in the side menu.')
                            : authRefusal(data, code));
                        return;
                    }
                    openList(data.users || []);
                })
                .catch(function (e) {
                    if (mine !== seq) return;
                    closeList();
                    say(tr('deploy_auth_people_failed',
                        'The directory did not answer. Try again in a moment.'));
                    console.error('[Deploy] directory search failed:', e);
                });
        }

        search.addEventListener('input', schedule);

        search.addEventListener('keydown', function (e) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                if (list.hidden || !results.length) return;
                e.preventDefault();
                var n = results.length;
                highlight(e.key === 'ArrowDown' ? (active + 1) % n : (active - 1 + n) % n);
            } else if (e.key === 'Enter' && !e.isComposing) {
                // Only when a row is on offer. Enter in a field that is not
                // offering anything belongs to whatever else is listening.
                if (!list.hidden && active >= 0) {
                    e.preventDefault();
                    pick(active);
                }
            } else if (e.key === 'Escape') {
                if (!list.hidden) {
                    e.preventDefault();
                    closeList();
                }
            }
        });

        search.addEventListener('blur', closeList);

        paint();
        return {
            root: root,
            value: function () { return chosen.slice(); }
        };
    }

    /**
     * The HTTPS half of a site's row.
     *
     * One box. Ticking it turns HTTPS on at once: Aegis creates a certificate,
     * stores it, restarts the site and the block then says where the files are
     * and offers the certificate for client machines. A login turns HTTPS on by
     * itself (backend), so the box is mostly a read-out. An operator who has a
     * certificate of their own opens "Use my own certificate" and names it.
     */
    function appendTlsBlock(wrap, site, methodSelect) {
        var tls = site.tls || {};

        var title = el('h5', 'dep-auth-site-sub', tr('deploy_tls_title', 'HTTPS'));
        title.setAttribute('data-i18n', 'deploy_tls_title');
        wrap.appendChild(title);

        var check = el('label', 'dep-check');
        var tlsBox = document.createElement('input');
        tlsBox.type = 'checkbox';
        tlsBox.checked = !!tls.enabled;
        tlsBox.disabled = !isAdmin;
        check.appendChild(tlsBox);
        var tlsText = el('span', '', tr('deploy_tls_enable', 'Serve this site over HTTPS'));
        tlsText.setAttribute('data-i18n', 'deploy_tls_enable');
        check.appendChild(tlsText);
        wrap.appendChild(check);

        var auto = el('p', 'dep-hint', tr('deploy_tls_auto_note',
            'A login turns HTTPS on by itself, with a certificate Aegis creates.'));
        wrap.appendChild(auto);
        function paintAuto() {
            auto.hidden = !(methodSelect.value !== 'none' && !tlsBox.checked);
        }
        paintAuto();
        methodSelect.addEventListener('change', paintAuto);

        if (tls.enabled && tls.certFile) {
            var where = el('p', 'dep-hint', tls.generated
                ? tr('deploy_tls_generated_at', 'Certificate created by Aegis and renewed automatically:')
                : tr('deploy_tls_own_at', 'Your certificate:'));
            where.appendChild(document.createTextNode(' '));
            where.appendChild(el('code', '', tls.certFile));
            wrap.appendChild(where);

            var download = el('button', 'dep-btn dep-btn-ghost dep-btn-small', tls.generated
                ? tr('deploy_tls_download_ca', 'Download the Aegis authority')
                : tr('deploy_tls_download', 'Download the certificate'));
            download.type = 'button';
            download.disabled = !isAdmin;
            download.addEventListener('click', function () { downloadSiteCert(site); });
            wrap.appendChild(download);

            if (tls.generated) {
                wrap.appendChild(el('p', 'dep-hint', tr('deploy_tls_trust_hint',
                    'Browsers warn until the Aegis authority is trusted on each computer. Install the downloaded file once under Trusted Root Certification Authorities, by group policy for a whole domain: it covers every site this tenant serves and every renewal.')));
                if (isAdmin) appendTrustBlock(wrap);
            }
        }

        var own = document.createElement('details');
        own.className = 'dep-tls-own';
        own.open = !!(tls.certFile && !tls.generated);
        own.appendChild(el('summary', '', tr('deploy_tls_own', 'Use my own certificate')));

        var certLabel = el('label', 'dep-label', tr('deploy_tls_cert', 'Certificate file'));
        certLabel.setAttribute('data-i18n', 'deploy_tls_cert');
        certLabel.htmlFor = 'deploy-tls-cert-' + site.id;
        var cert = document.createElement('input');
        cert.type = 'text';
        cert.className = 'dep-input';
        cert.autocomplete = 'off';
        cert.spellcheck = false;
        cert.id = certLabel.htmlFor;
        cert.value = tls.generated ? '' : (tls.certFile || '');
        cert.placeholder = CERT_PLACEHOLDER;
        cert.disabled = !isAdmin;
        own.appendChild(certLabel);
        own.appendChild(cert);

        var keyLabel = el('label', 'dep-label', tr('deploy_tls_key', 'Private key file'));
        keyLabel.setAttribute('data-i18n', 'deploy_tls_key');
        keyLabel.htmlFor = 'deploy-tls-key-' + site.id;
        var key = document.createElement('input');
        key.type = 'text';
        key.className = 'dep-input';
        key.autocomplete = 'off';
        key.spellcheck = false;
        key.id = keyLabel.htmlFor;
        key.value = tls.generated ? '' : (tls.keyFile || '');
        key.placeholder = KEY_PLACEHOLDER;
        key.disabled = !isAdmin;
        own.appendChild(keyLabel);
        own.appendChild(key);

        own.appendChild(el('p', 'dep-hint', tr('deploy_tls_own_hint',
            'Full paths on the Aegis host. The site restarts on Apply and keeps its port. Clear both fields and apply to go back to a certificate Aegis creates.')));

        var apply = el('button', 'dep-btn dep-btn-ghost dep-btn-small', tr('deploy_auth_apply', 'Apply'));
        apply.setAttribute('data-i18n', 'deploy_auth_apply');
        apply.type = 'button';
        apply.disabled = !isAdmin;
        own.appendChild(apply);
        wrap.appendChild(own);

        var note = el('p', 'dep-auth-site-note', '');
        note.hidden = true;
        showFlash(note, site.id + '/tls');
        wrap.appendChild(note);

        // Ticking or unticking saves at once: there is nothing else to fill in.
        tlsBox.addEventListener('change', function () {
            saveSiteTls(site, tlsBox, cert, key, tlsBox, note);
        });
        apply.addEventListener('click', function () {
            tlsBox.checked = true;
            saveSiteTls(site, tlsBox, cert, key, apply, note);
        });
    }

    /**
     * The tenant's authority on domain computers: distribution by group policy
     * and the rotation. One authority per tenant, so every site's block shows
     * the same panel; it loads when opened.
     */
    function appendTrustBlock(wrap) {
        var box = document.createElement('details');
        box.className = 'dep-tls-own';
        box.appendChild(el('summary', '', tr('deploy_ca_title', 'Trust on domain computers')));
        var body = el('div', '');
        box.appendChild(body);
        wrap.appendChild(box);
        var loaded = false;
        box.addEventListener('toggle', function () {
            if (box.open && !loaded) { loaded = true; load(); }
        });

        function fill(text, vars) {
            return String(text).replace(/\{(\w+)\}/g, function (m, k) { return vars && vars[k] != null ? vars[k] : m; });
        }
        function day(iso) {
            try { return new Date(iso).toLocaleDateString(); } catch (_) { return iso; }
        }
        function refusal(data) {
            var code = data && data.error;
            var known = { password_refused: 1, no_next: 1, gpo_unavailable: 1 };
            return known[code] ? tr('deploy_ca_err_' + code, code) : tr('deploy_ca_err_generic', 'That did not work. The backend log has the reason.');
        }
        function post(path, payload, note) {
            note.hidden = false;
            note.textContent = tr('deploy_auth_working', 'Saving.');
            return window.api(path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            })
                .then(function (r) { return readJson(r, 'deploy ca'); })
                .then(function (data) {
                    if (data && data.success) { render(data.ca); return; }
                    note.textContent = refusal(data);
                })
                .catch(function () { note.textContent = tr('deploy_ca_err_generic', 'That did not work. The backend log has the reason.'); });
        }
        function load() {
            body.textContent = '';
            window.api('/api/deploy/ca')
                .then(function (r) { return readJson(r, 'deploy ca'); })
                .then(function (data) {
                    if (data && data.success) render(data.ca);
                    else body.textContent = tr('deploy_ca_err_generic', 'That did not work. The backend log has the reason.');
                })
                .catch(function () { body.textContent = tr('deploy_ca_err_generic', 'That did not work. The backend log has the reason.'); });
        }

        function render(ca) {
            body.textContent = '';
            body.appendChild(el('p', 'dep-hint', tr('deploy_ca_intro',
                'Aegis can put its authority on every computer of the domain by group policy.')));
            var vars = { gpo: ca.gpoName, host: ca.host || '', at: ca.publishedAt ? day(ca.publishedAt) : '', message: ca.message || '' };
            if (!ca.available) {
                body.appendChild(el('p', 'dep-hint', tr('deploy_ca_unavailable', 'This version of Aegis cannot write group policy for an extension.')));
            } else {
                body.appendChild(el('p', '', fill(ca.enabled ? tr('deploy_ca_on', 'On: {gpo}') : tr('deploy_ca_off', 'Off. {gpo}'), vars)));
                if (ca.enabled && ca.status) {
                    body.appendChild(el('p', 'dep-hint', fill(tr('deploy_ca_status_' + ca.status, ca.status), vars)));
                }
            }

            var list = el('ul', 'dep-hint');
            (ca.authorities || []).forEach(function (a) {
                var li = el('li', '', tr('deploy_ca_role_' + a.role, a.role) + ' · ' + fill(tr('deploy_ca_until', 'until {date}'), { date: day(a.notAfter) }) + ' · ');
                li.appendChild(el('code', '', a.thumbprint));
                list.appendChild(li);
            });
            body.appendChild(list);

            var note = el('p', 'dep-auth-site-note', '');
            note.hidden = true;

            if (ca.available) {
                var pwLabel = el('label', 'dep-label', tr('deploy_ca_password', 'Your Aegis password'));
                var pw = document.createElement('input');
                pw.type = 'password';
                pw.className = 'dep-input';
                pw.autocomplete = 'current-password';
                pw.id = 'deploy-ca-password-' + Math.random().toString(36).slice(2);
                pwLabel.htmlFor = pw.id;
                body.appendChild(pwLabel);
                body.appendChild(pw);

                var toggle = el('button', 'dep-btn dep-btn-ghost dep-btn-small', ca.enabled
                    ? tr('deploy_ca_disable', 'Stop distributing')
                    : tr('deploy_ca_enable', 'Distribute by group policy'));
                toggle.type = 'button';
                toggle.addEventListener('click', function () {
                    post('/api/deploy/ca/distribution', { enabled: !ca.enabled, password: pw.value }, note);
                    pw.value = '';
                });
                body.appendChild(toggle);
                if (ca.enabled) body.appendChild(el('p', 'dep-hint', tr('deploy_ca_disable_hint', 'Stopping leaves the GPO as it is.')));

                body.appendChild(el('h6', 'dep-auth-site-sub', tr('deploy_ca_rotation', 'Replace the authority')));
                body.appendChild(el('p', 'dep-hint', tr('deploy_ca_rotation_hint', 'Aegis does this alone.')));
                var hasNext = (ca.authorities || []).some(function (a) { return a.role === 'next'; });
                var prepare = el('button', 'dep-btn dep-btn-ghost dep-btn-small', tr('deploy_ca_prepare', 'Prepare a successor'));
                prepare.type = 'button';
                prepare.disabled = hasNext;
                prepare.addEventListener('click', function () {
                    post('/api/deploy/ca/rotate', { action: 'prepare', password: pw.value }, note);
                    pw.value = '';
                });
                var sw = el('button', 'dep-btn dep-btn-ghost dep-btn-small', tr('deploy_ca_switch', 'Switch to the successor'));
                sw.type = 'button';
                sw.disabled = !hasNext;
                sw.addEventListener('click', function () {
                    if (!window.confirm(tr('deploy_ca_switch_confirm', 'Switch now?'))) return;
                    post('/api/deploy/ca/rotate', { action: 'switch', password: pw.value }, note);
                    pw.value = '';
                });
                body.appendChild(prepare);
                body.appendChild(sw);
            }
            body.appendChild(note);
        }
    }

    /** Fetches the site's certificate through the session and saves it as a file. */
    function downloadSiteCert(site) {
        window.api('/api/deploy/projects/' + encodeURIComponent(site.id) + '/tls/certificate')
            .then(function (r) {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return r.blob();
            })
            .then(function (blob) {
                var a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = (site.tls && site.tls.generated) ? 'aegis-deploy-ca.crt' : site.id + '.crt';
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
            })
            .catch(function (e) { console.error('[Deploy] certificate download failed:', e); });
    }

    function saveSiteTls(site, checkbox, certInput, keyInput, btn, note) {
        var wanted = !!checkbox.checked;
        btn.disabled = true;
        note.hidden = false;
        note.textContent = wanted
            ? tr('deploy_tls_working', 'Turning HTTPS on and restarting the site.')
            : tr('deploy_auth_working', 'Saving.');
        var status = 0;
        window.api('/api/deploy/projects/' + encodeURIComponent(site.id) + '/tls', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                enabled: wanted,
                certFile: certInput.value.trim(),
                keyFile: keyInput.value.trim()
            })
        })
            .then(function (r) { status = r.status; return readJson(r, 'project tls'); })
            .then(function (data) {
                btn.disabled = !isAdmin;
                if (data && data.success) {
                    site.tls = (data.project && data.project.tls) || site.tls;
                    note.textContent = tr('deploy_tls_applied',
                        'Saved. The site restarted on its new scheme.');
                    siteAuthFlash[site.id + '/tls'] = note.textContent;
                    // The card in the list prints the URL, and its scheme just
                    // changed.
                    return loadProjects();
                }
                // Nothing changed: the box goes back to what is really served.
                checkbox.checked = !!(site.tls && site.tls.enabled);
                // The site is stopped in this one case, which is worth saying
                // rather than the generic refusal: nothing serves until it is
                // fixed.
                if (data && data.error === 'tls_cert_unreadable') {
                    site.tls = data.tls || site.tls;
                    note.textContent = tr('deploy_tls_cert_unreadable',
                        'Aegis could not read the certificate or the key, so the site is stopped. Check both paths and that the Aegis service may read them.');
                    siteAuthFlash[site.id + '/tls'] = note.textContent;
                    return loadProjects();
                }
                note.textContent = authRefusal(data, status);
                return undefined;
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                checkbox.checked = !!(site.tls && site.tls.enabled);
                note.textContent = tr('deploy_auth_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.');
                console.error('[Deploy] project tls failed:', e);
            });
    }

    function saveSiteAuth(site, controls, btn, note) {
        var methodSelect = controls.method;
        var groupsInput = controls.groups;
        var method = methodSelect.value;
        // The list is only meaningful to the directory, and sending a stale one
        // under another method would store an allow list nothing reads and the
        // page would then show back.
        var allowed = method === 'ldap'
            ? groupsInput.value.split(',')
                .map(function (s) { return s.trim(); })
                .filter(function (s) { return !!s; })
            : [];

        var people = method === 'ldap' ? controls.people() : [];
        // Same reason as the allow list above: a rule is enforced by the gate,
        // and the gate only runs under a method that authenticates somebody.
        // Sending bindings under any other method would store grants nothing
        // reads and show them back as though they decided something.
        var grants = method === 'ldap' && controls.grants ? controls.grants() : {};
        var audience = method === 'ldap' ? controls.audience.value : 'directory';

        btn.disabled = true;
        note.hidden = false;
        note.textContent = tr('deploy_auth_working', 'Saving.');
        var status = 0;
        window.api('/api/deploy/projects/' + encodeURIComponent(site.id) + '/auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // Both fields, on purpose. A backend carrying the selector reads
            // `method` and ignores the mirror; one that predates it has no idea
            // what `method` is and would refuse the body outright with
            // `bad_enabled`, which is what a page updated ahead of its backend
            // used to hit. The mirror degrades in the safe direction: an older
            // backend reads any method other than none as the directory, so it
            // asks for a login rather than publishing the site.
            body: JSON.stringify({
                method: method,
                enabled: method !== 'none',
                allowedGroups: allowed,
                allowedUsers: people,
                audience: audience,
                grants: grants
            })
        })
            .then(function (r) { status = r.status; return readJson(r, 'project auth'); })
            .then(function (data) {
                btn.disabled = !isAdmin;
                if (data && data.success) {
                    site.protected = !!(data.project && data.project.protected);
                    site.method = (data.project && data.project.method) || method;
                    site.allowedGroups = (data.project && data.project.allowedGroups) || allowed;
                    site.allowedUsers = (data.project && data.project.allowedUsers) || people;
                    site.audience = (data.project && data.project.audience) || audience;
                    site.grants = (data.project && data.project.grants) || grants;
                    // A login may just have turned HTTPS on by itself.
                    if (data.project && data.project.tls) site.tls = data.project.tls;
                    note.textContent = tr('deploy_auth_applied', 'Saved.');
                    siteAuthFlash[site.id + '/auth'] = note.textContent;
                    // The card in the project list carries the badge, so it has
                    // to hear about this too.
                    return loadProjects();
                }
                note.textContent = authRefusal(data, status);
                return undefined;
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                note.textContent = tr('deploy_auth_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.');
                console.error('[Deploy] project auth failed:', e);
            });
    }

    /**
     * The four fields a domain name is enough to fill, and the input each one
     * goes into. Order is the order the form asks for them.
     */
    var AUTH_HINT_FIELDS = [
        ['url', 'deploy-auth-url'],
        ['baseDn', 'deploy-auth-basedn'],
        ['userFilter', 'deploy-auth-filter'],
        ['userDnTemplate', 'deploy-auth-dntemplate'],
        ['groupAttribute', 'deploy-auth-groupattr']
    ];

    /**
     * Fills the fields still empty, and returns how many it filled.
     *
     * Empty only. A value on screen was either typed by the operator or read
     * back from what is saved, and a guess is worth less than both.
     */
    function applyAuthHint(fields) {
        var filled = 0;
        for (var i = 0; i < AUTH_HINT_FIELDS.length; i++) {
            var input = authField(AUTH_HINT_FIELDS[i][1]);
            var value = fields[AUTH_HINT_FIELDS[i][0]];
            if (!input || !value || input.value.trim()) continue;
            input.value = value;
            filled++;
        }
        return filled;
    }

    /**
     * Asks what Aegis already knows and puts it in the blanks.
     *
     * Nothing is saved: the operator reads the suggestion, corrects the bits
     * that are wrong, and presses Save. That is also why a scan that filled
     * nothing says so instead of looking like it worked.
     */
    function scanAuth(btn) {
        btn.disabled = true;
        authNote(tr('deploy_auth_scanning', 'Looking for what Aegis already knows...'));
        var status = 0;
        window.api('/api/deploy/auth/suggest')
            .then(function (r) { status = r.status; return readJson(r, 'auth suggest'); })
            .then(function (data) {
                btn.disabled = !isAdmin;
                if (!data || !data.success) return authNote(authRefusal(data, status));
                if (!data.suggest) {
                    authNote(tr('deploy_auth_scan_nothing',
                        'Aegis has nothing to go on yet: no audit has named a domain and this '
                        + 'server is not joined to one. Type the address and the search base.'));
                    return;
                }
                var filled = applyAuthHint(data.suggest.fields);
                var from = data.suggest.source === 'audit'
                    ? tr('deploy_auth_scan_from_audit', 'the last audit')
                    : tr('deploy_auth_scan_from_host', 'the domain this server is joined to');
                if (!filled) {
                    authNote(tr('deploy_auth_scan_full',
                        'Every field is already filled, so nothing was changed. $1 names $2.')
                        .replace('$1', from).replace('$2', data.suggest.domain));
                    return;
                }
                authNote(tr('deploy_auth_scan_done',
                    'Filled $1 empty field(s) from $2, which names $3. Check them, add the '
                    + 'service account, then Save. LDAPS is suggested because a password '
                    + 'crosses this connection; switch to ldap:// only if the controller has '
                    + 'no certificate.')
                    .replace('$1', String(filled)).replace('$2', from)
                    .replace('$3', data.suggest.domain));
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                authNote(tr('deploy_auth_scan_failed',
                    'Aegis could not work out the directory settings. Type them in.'));
                console.error('[Deploy] auth suggest failed:', e);
            });
    }

    function loadAuth() {
        return window.api('/api/deploy/auth')
            .then(function (r) { return readJson(r, '/api/deploy/auth'); })
            .then(function (data) {
                if (!data || !data.success) throw new Error('auth payload not usable');
                authLoaded = true;
                // Before the rows are built, so the selector offers what this
                // backend actually accepts. An older backend sends no list and
                // the built-in pair stands.
                if (Array.isArray(data.methods) && data.methods.length) authMethods = data.methods;
                fillAuthForm(data.ldap);
                // Read by the browser tests as "this pane has painted", and by
                // nothing else. The sites are no longer drawn here: each one is
                // configured on its own project page.
                document.getElementById('deploy-auth').setAttribute('data-loaded', 'true');
                // A first visit lands on an empty form, and the domain is
                // already known from the audit. Filling it here rather than
                // waiting for the Scan button means the operator reads a
                // proposal instead of a blank page; nothing is saved until
                // they press Save.
                var scan = document.getElementById('deploy-auth-scan');
                if (scan && isAdmin && !(data.ldap && data.ldap.configured)) scanAuth(scan);
            })
            .catch(function (e) {
                authNote(tr('deploy_auth_load_failed',
                    'Could not load the authentication settings.'));
                console.error('[Deploy] auth load failed:', e);
            });
    }

    function saveAuth(btn) {
        var payload = {
            url: authField('deploy-auth-url').value.trim(),
            startTls: authField('deploy-auth-starttls').checked,
            bindDn: authField('deploy-auth-binddn').value.trim(),
            baseDn: authField('deploy-auth-basedn').value.trim(),
            userFilter: authField('deploy-auth-filter').value.trim(),
            userDnTemplate: authField('deploy-auth-dntemplate').value.trim(),
            groupAttribute: authField('deploy-auth-groupattr').value.trim(),
            nestedGroups: authField('deploy-auth-nested').checked
        };
        // Left blank means "use the default", which is what omitting the key
        // tells the server. Sending an empty string would be a value it has to
        // decide about, and 0 is a real setting that must not be swallowed here.
        var reval = authField('deploy-auth-revalidate').value.trim();
        if (reval !== '') payload.revalidateMinutes = Number(reval);
        // Only sent once the operator has typed in the field. An untouched mask
        // is not a password, and an untouched empty field on an install with a
        // stored password is not an instruction to erase it.
        var pw = authField('deploy-auth-bindpw');
        if (bindPasswordTouched && pw.value !== PASSWORD_MASK) payload.bindPassword = pw.value;

        btn.disabled = true;
        authNote(tr('deploy_auth_working', 'Saving.'));
        var status = 0;
        // Returned so the repairs that save on the operator's behalf, such as
        // correcting the address to the name on the certificate, can wait for
        // the check that follows instead of racing it.
        return window.api('/api/deploy/auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        })
            .then(function (r) { status = r.status; return readJson(r, 'auth'); })
            .then(function (data) {
                if (data && data.success) {
                    fillAuthForm(data.ldap);
                    // Saving used to end here, on "Directory settings saved",
                    // which says nothing about whether the directory answers.
                    // The operator found out at the next login on a deployed
                    // site. Checking is one round trip and it is the answer they
                    // came for, so it is not a second button any more.
                    return runTest(btn, {});
                }
                btn.disabled = !isAdmin;
                if (ADVANCED_ERRORS.indexOf(data && data.error) >= 0) openAdvanced();
                authNote(authRefusal(data, status));
                authState('failed');
                return undefined;
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                authNote(tr('deploy_auth_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.'));
                console.error('[Deploy] auth save failed:', e);
            });
    }

    /**
     * Checks the saved settings against the real directory.
     *
     * With no account named it binds the service account and stops there, which
     * is the question "can Aegis talk to this directory at all". With one, it
     * authenticates that account and lists its groups, which is the question
     * "what do I put in the allowed groups field". The password typed here is
     * sent once and never stored, on either side.
     */
    function testAuth(btn) { return runTest(btn, { withUser: true }); }

    /**
     * The three TLS refusals the page can put a button under, and what that
     * button does.
     *
     * Splitting them apart is the point. They used to arrive as one code and
     * one paragraph -- install the authority in Windows, restart Aegis, or stop
     * validating -- which was the right advice for one of the three and useless
     * for the other two.
     */
    var TLS_REPAIRABLE = ['ldap_tls_untrusted', 'ldap_tls_name_mismatch', 'ldap_tls_expired'];

    /**
     * Checks the saved settings against the real directory.
     *
     * With `withUser` it sends the account typed in the test fields and lists
     * the groups the directory returns, which is the question "what do I put in
     * a site's allowed groups". Without it, it binds the service account and
     * stops, which is the question "does any of this work" -- and is what
     * saving now asks on the operator's behalf.
     *
     * A TLS refusal does not end here. The page goes and looks at the
     * certificate and offers the repair that matches, because the alternative
     * was a paragraph of instructions about a certificate nobody could see.
     */
    function runTest(btn, opts) {
        var withUser = !!(opts && opts.withUser);
        var user = withUser ? authField('deploy-auth-testuser').value.trim() : '';
        var body = {};
        if (user) { body.username = user; body.password = authField('deploy-auth-testpass').value; }

        btn.disabled = true;
        showTestGroups([]);
        hideCertificate();
        authState('checking');
        authNote(tr('deploy_auth_testing', 'Contacting the directory.'));
        var status = 0;
        return window.api('/api/deploy/auth/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        })
            .then(function (r) { status = r.status; return readJson(r, 'auth/test'); })
            .then(function (data) {
                btn.disabled = !isAdmin;
                if (!data || !data.success) {
                    authState('failed');
                    authNote(authRefusal(data, status));
                    if (TLS_REPAIRABLE.indexOf(data && data.error) >= 0) {
                        return showCertificate(data.error);
                    }
                    return undefined;
                }
                // The password is a credential and there is no reason to leave
                // it on screen once the answer is in.
                authField('deploy-auth-testpass').value = '';
                authState('ok');
                if (data.user) {
                    showTestGroups(data.user.groups);
                    return authNote(tr('deploy_auth_test_user_ok',
                        'The directory accepted $1. Its groups are listed below.').replace('$1', user));
                }
                // A bind that cannot read is reported as what it is. Active
                // Directory accepts an anonymous bind and answers SUCCESS to
                // it, so "the service account bound" was true and useless: the
                // people picker on every site found nobody and blamed the
                // name being typed into it.
                if (data.searchable === false) {
                    // A write on a protected site re-checks the directory
                    // first, and gets 503 while that search is refused.
                    return authNote(tr('deploy_auth_test_unsearchable',
                        'The directory answered, and it will not let Aegis read it. People can sign in, because that binds as themselves, but no site can look anybody up: the Allowed people field will find nobody. Fill in the service account and its password above.')
                        + ' ' + tr('deploy_auth_test_writes_refused',
                            'Until the directory can be searched, writes on protected sites are refused with 503.'));
                }
                return authNote(tr('deploy_auth_test_ok',
                    'The directory answered and the service account bound.'));
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                authState('failed');
                authNote(tr('deploy_auth_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.'));
                console.error('[Deploy] auth test failed:', e);
            });
    }

    /** One labelled line in the certificate panel. */
    function certRow(box, labelKey, fallback, value) {
        if (!value) return;
        var row = el('div', 'dep-meta-row');
        row.appendChild(el('span', 'dep-meta-key', tr(labelKey, fallback)));
        row.appendChild(el('span', 'dep-meta-value', value));
        box.appendChild(row);
    }

    /**
     * Fetches the certificate the controller presented and draws the repair.
     *
     * `reason` is the refusal that got us here and decides what the panel
     * offers: trusting the authority, correcting the address to the name on the
     * certificate, or nothing at all when it has expired, because no button on
     * this page renews a certificate and pretending otherwise wastes a click.
     */
    function showCertificate(reason) {
        var box = document.getElementById('deploy-auth-cert');
        if (!box) return undefined;
        box.hidden = false;
        box.textContent = '';
        box.appendChild(el('p', 'dep-cert-body',
            tr('deploy_auth_cert_loading', 'Reading the certificate the controller presented.')));

        var status = 0;
        return window.api('/api/deploy/auth/certificate', { method: 'POST' })
            .then(function (r) { status = r.status; return readJson(r, 'auth/certificate'); })
            .then(function (data) {
                box.textContent = '';
                if (!data || !data.success) {
                    box.appendChild(el('p', 'dep-cert-body', authRefusal(data, status)));
                    return undefined;
                }
                paintCertificate(box, data.certificate, reason);
                return undefined;
            })
            .catch(function (e) {
                box.textContent = '';
                box.appendChild(el('p', 'dep-cert-body', tr('deploy_auth_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.')));
                console.error('[Deploy] certificate probe failed:', e);
            });
    }

    function paintCertificate(box, cert, reason) {
        var anchor = cert.anchor || {};
        var leaf = cert.leaf || {};

        box.appendChild(el('h4', 'dep-cert-title',
            tr('deploy_auth_cert_title', 'The certificate this controller presented')));

        certRow(box, 'deploy_auth_cert_host', 'Reached at', cert.host + ':' + cert.port);
        certRow(box, 'deploy_auth_cert_issued_to', 'Issued to', leaf.subject);
        certRow(box, 'deploy_auth_cert_authority', 'Authority', anchor.subject || anchor.issuer);
        certRow(box, 'deploy_auth_cert_valid', 'Valid',
            (leaf.validFrom || '') + (leaf.validTo ? ' \u2192 ' + leaf.validTo : ''));

        if (reason === 'ldap_tls_untrusted') {
            box.appendChild(el('p', 'dep-cert-body', tr('deploy_auth_cert_trust_body',
                'Compare this fingerprint with the one on your certificate authority. If they match, trust it: certificate validation stays on and only this authority is added, for this directory.')));
            box.appendChild(el('code', 'dep-cert-print', anchor.fingerprint256 || ''));

            var trust = el('button', 'dep-btn', tr('deploy_auth_cert_trust', 'Trust this authority'));
            trust.type = 'button';
            trust.disabled = !isAdmin || !anchor.fingerprint256;
            trust.addEventListener('click', function () {
                trustCertificate(anchor.fingerprint256, trust);
            });
            box.appendChild(trust);
            return;
        }

        if (reason === 'ldap_tls_name_mismatch') {
            var names = cert.names || [];
            box.appendChild(el('p', 'dep-cert-body', names.length
                ? tr('deploy_auth_cert_name_body',
                    'This certificate is issued for $1. The address above names something else, so the check fails on the name and not on the authority.').replace('$1', names.join(', '))
                : tr('deploy_auth_cert_name_none',
                    'This certificate carries no name that matches the address above, and none that can be used instead. Correct the address by hand.')));

            if (names.length) {
                var fix = el('button', 'dep-btn',
                    tr('deploy_auth_cert_use_name', 'Use $1 instead').replace('$1', names[0]));
                fix.type = 'button';
                fix.disabled = !isAdmin;
                fix.addEventListener('click', function () { useCertificateName(names[0], fix); });
                box.appendChild(fix);
            }
            return;
        }

        // Expired, or anything else that got this far: the panel is evidence,
        // not a repair. Naming the dates is the whole contribution.
        box.appendChild(el('p', 'dep-cert-body', tr('deploy_auth_cert_no_fix',
            'Nothing on this page can repair this. The certificate has to be renewed on the controller.')));
    }

    /**
     * Trusts the authority on screen, then re-checks.
     *
     * Only the fingerprint is sent. The backend re-opens the connection and
     * pins what it reads there, so a controller swapped in since the panel was
     * drawn is refused rather than trusted on the strength of a value that came
     * back through the browser.
     */
    function trustCertificate(fingerprint, btn) {
        btn.disabled = true;
        authNote(tr('deploy_auth_cert_trusting', 'Trusting this authority.'));
        var status = 0;
        return window.api('/api/deploy/auth/trust', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fingerprint256: fingerprint })
        })
            .then(function (r) { status = r.status; return readJson(r, 'auth/trust'); })
            .then(function (data) {
                if (!data || !data.success) {
                    btn.disabled = !isAdmin;
                    return authNote(authRefusal(data, status));
                }
                fillAuthForm(data.ldap);
                hideCertificate();
                // Straight back into the check the operator was in the middle
                // of. Trusting an authority and then being told to press Test
                // again is the same dead end in a smaller form.
                var test = document.getElementById('deploy-auth-test');
                return runTest(test || btn, {});
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                authNote(tr('deploy_auth_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.'));
                console.error('[Deploy] trust failed:', e);
            });
    }

    /**
     * Rewrites the address to the name the certificate carries, saves, re-checks.
     *
     * Host only: the port, the scheme and everything else the operator chose
     * are theirs and stay. This is a correction of one field, made from
     * evidence, not a rewrite of the configuration.
     */
    function useCertificateName(name, btn) {
        var field = authField('deploy-auth-url');
        if (!field) return undefined;
        var current = field.value.trim();
        var parsed;
        try { parsed = new URL(current); } catch (_) { parsed = null; }
        field.value = parsed
            ? parsed.protocol + '//' + name + (parsed.port ? ':' + parsed.port : '')
            : 'ldaps://' + name + ':636';
        hideCertificate();
        var save = document.getElementById('deploy-auth-save');
        return saveAuth(save || btn);
    }

    /** Removes every pinned authority, then re-checks so the effect is visible. */
    function unpinAuthorities(btn) {
        var question = tr('deploy_auth_pinned_drop_confirm',
            'Stop trusting these authorities? If the controller certificate depends on one of them, the directory stops answering until it is trusted again or installed on this server.');
        if (!window.confirm(question)) return undefined;

        btn.disabled = true;
        var status = 0;
        return window.api('/api/deploy/auth/trust', { method: 'DELETE' })
            .then(function (r) { status = r.status; return readJson(r, 'auth/trust delete'); })
            .then(function (data) {
                if (!data || !data.success) {
                    btn.disabled = !isAdmin;
                    return authNote(authRefusal(data, status));
                }
                fillAuthForm(data.ldap);
                var test = document.getElementById('deploy-auth-test');
                return runTest(test || btn, {});
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                authNote(tr('deploy_auth_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.'));
                console.error('[Deploy] un-pin failed:', e);
            });
    }

    function clearAuth(btn) {
        var question = tr('deploy_auth_clear_confirm',
            'Forget the directory settings? Every protected site stops being served until a directory is configured again.');
        if (!window.confirm(question)) return;

        btn.disabled = true;
        var status = 0;
        window.api('/api/deploy/auth', { method: 'DELETE' })
            .then(function (r) { status = r.status; return readJson(r, 'auth delete'); })
            .then(function (data) {
                btn.disabled = !isAdmin;
                if (data && data.success) {
                    fillAuthForm(null);
                    showTestGroups([]);
                    hideCertificate();
                    authState('none');
                    return authNote(tr('deploy_auth_cleared', 'Directory settings removed.'));
                }
                return authNote(authRefusal(data, status));
            })
            .catch(function (e) {
                btn.disabled = !isAdmin;
                authNote(tr('deploy_auth_unreachable',
                    'Aegis did not answer. Check the backend is running, then reload this page.'));
                console.error('[Deploy] auth delete failed:', e);
            });
    }

    // --- Loading and wiring -------------------------------------------------

    // --- What a push became ---------------------------------------------------

    /**
     * Says, in a toast, when a pushed commit starts waiting and when a new
     * commit goes live.
     *
     * A push that waits for the previous version to stop looks, on a card
     * nobody re-reads, exactly like a push that did nothing. So while the page
     * is on screen it asks for the project list every QUEUE_WATCH_MS, the
     * period the backend polls branches at, and compares the commits with the
     * last answer: a new `pendingSha` is said once, a `lastSha` that moved is
     * said once. The first answer says nothing, it has nothing to compare with.
     * The cards repaint only when a commit moved, so a form open in a project
     * pane is not redrawn under the operator every 20 seconds.
     *
     * A closed page hears nothing: Deploy keeps no notification on the server.
     */
    var QUEUE_WATCH_MS = 20000;
    var queueWatchTimer = null;
    var seenCommits = null;

    function commitsOf(list) {
        var out = {};
        (list || []).forEach(function (p) {
            out[p.id] = { pending: p.pendingSha || null, last: p.lastSha || null };
        });
        return out;
    }

    function sameCommits(a, b) {
        return JSON.stringify(a) === JSON.stringify(b);
    }

    function announceCommits(list) {
        var before = seenCommits;
        seenCommits = commitsOf(list);
        if (!before || typeof window.showToast !== 'function') return;
        (list || []).forEach(function (p) {
            var was = before[p.id];
            if (!was) return;
            var name = p.name || p.id;
            if (p.lastSha && was.last && p.lastSha !== was.last) {
                window.showToast(tr('deploy_toast_live', '$1: $2 is live.')
                    .replace('$1', name).replace('$2', p.lastSha.slice(0, 7)), { variant: 'success' });
            } else if (p.pendingSha && p.pendingSha !== was.pending) {
                window.showToast(tr('deploy_toast_queued', '$1: $2 waits until the previous version stops serving its visitors.')
                    .replace('$1', name).replace('$2', p.pendingSha.slice(0, 7)), { variant: 'info', duration: 8000 });
            }
        });
    }

    var watchingCommits = false;
    function watchCommits() {
        // Hidden tab, or the operator left the Deploy page: nothing to tell.
        if (document.hidden || !document.getElementById('deploy-projects')) return;
        // The previous tick has not been answered: asking again only adds to
        // what a busy backend has to get through.
        if (watchingCommits) return;
        watchingCommits = true;
        window.api('/api/deploy/projects')
            .then(function (r) { watchingCommits = false; return readJson(r, '/api/deploy/projects'); }, function (e) {
                watchingCommits = false;
                throw e;
            })
            .then(function (p) {
                var list = (p && p.projects) || [];
                if (!sameCommits(commitsOf(list), seenCommits)) return loadProjects();
                return undefined;
            })
            // A blip must not stop the watch: the next tick asks again.
            .catch(function (e) { console.error('[Deploy] commit watch failed:', e); });
    }

    function syncCommitWatch() {
        if (!queueWatchTimer && projects.length) {
            queueWatchTimer = setInterval(watchCommits, QUEUE_WATCH_MS);
        } else if (queueWatchTimer && !projects.length) {
            clearInterval(queueWatchTimer);
            queueWatchTimer = null;
        }
    }

    /** Set by loadProjects when the host answered deploy_not_enabled. */
    var deployOff = false;

    function loadProjects() {
        return window.api('/api/deploy/projects')
            .then(function (r) { return readJson(r, '/api/deploy/projects'); })
            .then(function (p) {
                // A member never reads /status, so this answer is where they
                // learn that the host switched Deploy off (503).
                deployOff = !!(p && p.error === 'deploy_not_enabled');
                projects = (p && p.projects) || [];
                announceCommits(projects);
                syncCommitWatch();
                renderProjects();
                // The detail pane is built from this list, so it repaints with it
                // rather than holding the version from before a redeploy.
                var at = readHash();
                if (at.name === 'project') renderDetail(at.arg, at.sub);
                // The three install-wide panes are drawn from this list too, so
                // a redeploy or a deletion is reflected on whichever of them is
                // open rather than at the next navigation.
                else if (at.name === 'env') renderEnvPane();
                else if (at.name === 'domains') renderDomainsPane();
                else if (at.name === 'usage') renderUsagePane();
                else if (at.name === 'performance') renderPerformancePane(false);
                return undefined;
            });
    }

    function load() {
        return window.api('/api/deploy/status')
            .then(function (r) {
                // Refused to a member: the status names the server's
                // interfaces and build accounts. Decided on the answer rather
                // than on isAdmin, which reads false when /auth/me fails.
                return r.status === 403 ? null : readJson(r, '/api/deploy/status');
            })
            .then(function (data) {
                // What a member reads needs none of it: the projects they may
                // see, without the setup steps only an administrator can take.
                if (data === null) return loadProjects();
                if (!data || !data.success) throw new Error('status payload not usable');
                if (!renderReadiness(data)) {
                    // The host has not opted in. Nothing else on this page can do
                    // anything, so the readiness list is what the reader gets.
                    goTo('github');
                    return null;
                }
                appInfo = data.github || null;
                networkInfo = data.network || null;
                // A process running application code on this server is a host
                // decision, so the field only exists where the answer is yes.
                var runtimeRow = document.getElementById('deploy-new-runtime-row');
                if (runtimeRow) {
                    runtimeRow.hidden = !(data.capabilities && data.capabilities.runtimes);
                }
                paintRegistered(data.github);
                paintLegacy(data.legacyGitHub, !!(data.github && data.github.connected));
                if (data.github && data.github.connected) {
                    return loadProjects().then(loadGithub);
                }
                document.getElementById('deploy-connect').hidden = false;
                document.getElementById('deploy-manual').hidden = false;
                var ownerIn = document.getElementById('deploy-connect-owner');
                if (ownerIn) {
                    ownerIn.placeholder = tr('deploy_connect_owner_ph',
                        'leave empty for your own account');
                }
                // A public repository deploys with no App, so this install can
                // still have projects.
                loadProjects();
                // The button used to be disabled here whenever GitHub could not
                // reach this server, on the belief that the manifest flow needed
                // a public address. It does not: GitHub checks the hook address
                // is public, never that it is ours, and it is the operator's own
                // browser that follows the redirect home. One-click registration
                // is the normal path on a LAN install, and the manual form below
                // is the fallback rather than the only door.
                return null;
            })
            .catch(showError);
    }

    /**
     * Whether this session may deploy.
     *
     * The backend is the check: every mutating route carries
     * `requireRole('admin')`. This only decides whether a button looks usable,
     * because a button that fails on click reads as broken.
     */
    function loadMe() {
        return window.api('/auth/me')
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
                isAdmin = !!(d && d.role === 'admin');
                paintSideUser(d);
            })
            .catch(function () { isAdmin = false; });
    }

    /** The rail's footer: who is signed in, and on which tenant. */
    function paintSideUser(me) {
        var tenantEl = document.getElementById('deploy-side-tenant');
        if (tenantEl) {
            try {
                tenantEl.textContent = window.tenantSlug();
            } catch (e) {
                tenantEl.textContent = '';
            }
        }

        var foot = document.getElementById('deploy-side-user');
        if (!foot || !me) return;
        var who = me.name || me.email || '';
        if (!who) return;
        foot.textContent = '';
        foot.appendChild(el('span', 'dep-side-avatar', who.slice(0, 2).toUpperCase()));
        // Name then role on two lines: the role is what decides which controls
        // on this page answer, so it gets its own line rather than trailing the
        // address where it reads as part of it.
        var box = el('span', 'dep-side-who');
        box.appendChild(el('span', 'dep-side-who-name', who));
        if (me.role) box.appendChild(el('span', 'dep-side-who-role', me.role));
        foot.appendChild(box);
    }

    /**
     * The "N running" pill on the Deployments rail entry.
     *
     * Counts the runs the poller currently has open, and hides the pill at
     * zero: a badge that always reads "0 running" stops being read at all.
     */
    function paintRunningCount() {
        var pill = document.getElementById('deploy-runs-count');
        // The watch is decided here rather than at each call site: this is the
        // one function every path that changes the set already goes through.
        syncRunWatch();
        if (!pill) return;
        var n = Object.keys(runningRuns).length;
        pill.hidden = n === 0;
        if (n === 0) return;
        pill.textContent = tr('deploy_nav_running', '{n} running').replace('{n}', n);
    }

    function init() {
        readinessEl = document.getElementById('deploy-readiness');
        listEl = document.getElementById('deploy-project-list');
        errorEl = document.getElementById('deploy-error');
        if (!readinessEl) return;

        var btn = document.getElementById('deploy-connect-btn');
        if (btn) btn.addEventListener('click', function () { startConnect(btn); });

        var rbtn = document.getElementById('deploy-reuse-btn');
        if (rbtn) rbtn.addEventListener('click', function () { startReuse(rbtn); });

        var mbtn = document.getElementById('deploy-manual-btn');
        if (mbtn) mbtn.addEventListener('click', function () { submitManual(mbtn); });

        var nbtn = document.getElementById('deploy-new-btn');
        if (nbtn) nbtn.addEventListener('click', function () { submitDeploy(nbtn); });

        // The plan sidecar restates the form, so it follows every change in it
        // rather than waiting for a submit that may never come. Listened to on
        // the form and not field by field: the list of ids left out the start
        // command, so a pasted one never reached the plan, and `change` as well
        // as `input` so autofill and a picked suggestion count too.
        var newForm = document.getElementById('deploy-new-url');
        newForm = newForm && newForm.closest('.dep-form');
        if (newForm) {
            newForm.addEventListener('input', renderPlan);
            newForm.addEventListener('change', renderPlan);
        }

        // On `change` and not on `input`: the branch list is a call to GitHub,
        // and a URL is not a repository until the operator stops typing it.
        var urlField = document.getElementById('deploy-new-url');
        if (urlField) {
            urlField.addEventListener('change', loadFormBranches);
            urlField.addEventListener('blur', loadFormBranches);
        }

        var psearch = document.getElementById('deploy-project-search');
        if (psearch) {
            psearch.placeholder = tr('deploy_projects_search', 'Search a project');
            psearch.addEventListener('input', renderProjects);
        }

        var rsearch = document.getElementById('deploy-repo-search');
        if (rsearch) {
            rsearch.placeholder = tr('deploy_repos_search', 'Search a repository');
            rsearch.addEventListener('input', renderRepos);
        }

        var asave = document.getElementById('deploy-auth-save');
        if (asave) asave.addEventListener('click', function () { saveAuth(asave); });

        var ascan = document.getElementById('deploy-auth-scan');
        if (ascan) ascan.addEventListener('click', function () { scanAuth(ascan); });

        var atest = document.getElementById('deploy-auth-test');
        if (atest) atest.addEventListener('click', function () { testAuth(atest); });

        var aclear = document.getElementById('deploy-auth-clear');
        if (aclear) aclear.addEventListener('click', function () { clearAuth(aclear); });

        var apw = document.getElementById('deploy-auth-bindpw');
        if (apw) apw.addEventListener('input', function () { bindPasswordTouched = true; });

        // This page loads no app.js, so nothing else calls applyTranslations
        // and every static data-i18n on it stayed English next to a French
        // navbar. Same fix as extensions.js: once, up front, before any request
        // has answered. Text built in JS goes through tr() instead, because
        // applyTranslations only walks nodes that already exist.
        if (typeof applyTranslations === 'function') applyTranslations();

        window.addEventListener('hashchange', route);

        // The core language switcher calls this after applyTranslations. Text
        // this file builds with tr() is not in the DOM as a data-i18n node, so
        // without it a card stays in the language it was rendered in.
        window.onLanguageChange = function () {
            renderPlan();
            renderProjects();
            renderRepos();
            refusalsPainted = false;
            renderRefusals();
            var at = readHash();
            if (at.name === 'project') renderDetail(at.arg, at.sub);
            if (at.name === 'runs') loadRuns();
            if (at.name === 'env') renderEnvPane();
            if (at.name === 'domains') renderDomainsPane();
            if (at.name === 'usage') renderUsagePane();
            if (at.name === 'performance') renderPerformancePane(false);
            if (authShown) authState(authShown);
        };

        renderPlan();
        reportCallback();

        // The pane is revealed at once, so a reader is not looking at an empty
        // page while /auth/me is in flight. Nothing inside it is *rendered*
        // until the role is known: several panes build their controls once,
        // from isAdmin, and each keeps whatever it was built with. Routing
        // before the answer arrived meant an administrator landing on a pane by
        // URL got it read-only. #auth is where that showed: every Apply
        // disabled and the directory form never proposed, while clicking to the
        // same tab from inside the page worked, because by then loadMe had
        // resolved.
        showPane(readHash().name);
        loadMe().then(function () {
            route();
            return load();
        });
    }

    /**
     * What `deploy-storage.js` borrows from this file.
     *
     * Everything above is private to this closure, and the storage page is a
     * file of its own because this one is long enough. It needs the same row,
     * the same chip and the same translated text as the rest of the page, and
     * copies of them would drift, so they are lent rather than rewritten.
     * `isAdmin` is a function because the role is learned after this line runs.
     */
    window.DeployKit = {
        tr: tr, el: el, icon: icon, row: row, pill: pill, readJson: readJson, ago: ago,
        isAdmin: function () { return isAdmin; },
        reload: function () { return loadProjects(); }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
