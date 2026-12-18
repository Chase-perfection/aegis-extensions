/**
 * The Settings section where a tenant administrator issues the access tokens a
 * program uses to reach a protected site (`backend/siteTokens.js`).
 *
 * The secret is in the answer to the create call and nowhere else. This file
 * shows it once, in a panel the administrator dismisses, and keeps it in no
 * variable that outlives that panel: not in the list, not in storage.
 *
 * Loaded after `deploy.js`, which lends its helpers as `window.DeployKit` and
 * calls `window.DeploySiteTokens.section(project)` from the Settings tab. A
 * user who is not a tenant administrator gets no section: the routes refuse
 * them anyway.
 */

(function () {
    'use strict';

    var K = window.DeployKit;
    if (!K) return;
    var el = K.el;

    var STRINGS = {
        en: {
            deploy_tokens_title: 'Program access',
            deploy_tokens_body: 'A program with no person in front of it (an agent on a workstation, a script) cannot use the sign-in form. Give it a token instead. It sends Authorization: Bearer <token>, over HTTPS only, and reaches only the path prefixes listed here. The site receives its name in the X-Aegis-Client header. Tokens apply while the site is protected.',
            deploy_tokens_name: 'Name, e.g. label-agent-1',
            deploy_tokens_prefixes: 'Path prefixes, comma separated, e.g. /api/agent/',
            deploy_tokens_expiry: 'Expiry (optional)',
            deploy_tokens_create: 'Create token',
            deploy_tokens_none: 'No token yet.',
            deploy_tokens_once: 'Copy this token now. It cannot be shown again.',
            deploy_tokens_copy: 'Copy',
            deploy_tokens_copied: 'Copied',
            deploy_tokens_done: 'Done',
            deploy_tokens_revoke: 'Revoke',
            deploy_tokens_revoke_confirm: 'Revoke the token "$1"? The program using it is refused from its next request.',
            deploy_tokens_revoked: 'revoked',
            deploy_tokens_expired: 'expired',
            deploy_tokens_expires: 'expires $1',
            deploy_tokens_used: 'last used $1 from $2',
            deploy_tokens_never: 'never used',
            deploy_tokens_load_failed: 'Could not load the tokens.',
            deploy_tokens_revoke_failed: 'Could not revoke the token.',
            deploy_tokens_err_bad_token_name: 'Give the token a name of 80 characters at most.',
            deploy_tokens_err_bad_token_prefixes: 'List one to 20 path prefixes, each starting with /, without .., // or /__aegis.',
            deploy_tokens_err_bad_token_expiry: 'The expiry must be a date in the future.',
            deploy_tokens_err_token_name_taken: 'An active token already has this name.',
            deploy_tokens_err_too_many_tokens: 'This site already has 100 active tokens.',
            deploy_tokens_err_other: 'Could not create the token.'
        },
        fr: {
            deploy_tokens_title: 'Accès des programmes',
            deploy_tokens_body: 'Un programme sans personne devant lui (un agent sur un poste, un script) ne peut pas utiliser le formulaire de connexion. Donnez-lui un jeton. Il envoie Authorization: Bearer <jeton>, en HTTPS uniquement, et n\'atteint que les préfixes de chemin listés ici. Le site reçoit son nom dans l\'en-tête X-Aegis-Client. Les jetons s\'appliquent tant que le site est protégé.',
            deploy_tokens_name: 'Nom, par ex. agent-etiquettes-1',
            deploy_tokens_prefixes: 'Préfixes de chemin, séparés par des virgules, par ex. /api/agent/',
            deploy_tokens_expiry: 'Expiration (facultative)',
            deploy_tokens_create: 'Créer le jeton',
            deploy_tokens_none: 'Aucun jeton pour l\'instant.',
            deploy_tokens_once: 'Copiez ce jeton maintenant. Il ne pourra plus être affiché.',
            deploy_tokens_copy: 'Copier',
            deploy_tokens_copied: 'Copié',
            deploy_tokens_done: 'Terminé',
            deploy_tokens_revoke: 'Révoquer',
            deploy_tokens_revoke_confirm: 'Révoquer le jeton « $1 » ? Le programme qui l\'utilise est refusé dès sa prochaine requête.',
            deploy_tokens_revoked: 'révoqué',
            deploy_tokens_expired: 'expiré',
            deploy_tokens_expires: 'expire le $1',
            deploy_tokens_used: 'dernier usage $1 depuis $2',
            deploy_tokens_never: 'jamais utilisé',
            deploy_tokens_load_failed: 'Impossible de charger les jetons.',
            deploy_tokens_revoke_failed: 'Impossible de révoquer le jeton.',
            deploy_tokens_err_bad_token_name: 'Donnez au jeton un nom de 80 caractères au plus.',
            deploy_tokens_err_bad_token_prefixes: 'Listez de 1 à 20 préfixes de chemin, chacun commençant par /, sans .., // ni /__aegis.',
            deploy_tokens_err_bad_token_expiry: 'L\'expiration doit être une date future.',
            deploy_tokens_err_token_name_taken: 'Un jeton actif porte déjà ce nom.',
            deploy_tokens_err_too_many_tokens: 'Ce site a déjà 100 jetons actifs.',
            deploy_tokens_err_other: 'Impossible de créer le jeton.'
        }
    };
    (function mergeStrings() {
        var table = window.translations;
        if (!table) return;
        Object.keys(STRINGS).forEach(function (lang) {
            var target = table[lang] || (table[lang] = {});
            Object.keys(STRINGS[lang]).forEach(function (k) {
                if (!(k in target)) target[k] = STRINGS[lang][k];
            });
        });
    })();

    function T(key) { return K.tr(key, STRINGS.en[key]); }

    function input(type, placeholder, max) {
        var node = el('input', 'dep-input');
        node.type = type;
        node.autocomplete = 'off';
        node.spellcheck = false;
        if (placeholder) { node.placeholder = placeholder; node.setAttribute('aria-label', placeholder); }
        if (max) node.maxLength = max;
        return node;
    }

    function button(text, cls) {
        var node = el('button', 'dep-btn dep-btn-small' + (cls ? ' ' + cls : ''), text);
        node.type = 'button';
        return node;
    }

    function describe(item) {
        var parts = [item.prefixes.join(', ')];
        var now = Date.now();
        if (item.revokedAt) parts.push(T('deploy_tokens_revoked'));
        else if (item.expiresAt && Date.parse(item.expiresAt) <= now) parts.push(T('deploy_tokens_expired'));
        else if (item.expiresAt) parts.push(T('deploy_tokens_expires').replace('$1', new Date(item.expiresAt).toLocaleDateString()));
        parts.push(item.lastUsedAt
            ? T('deploy_tokens_used').replace('$1', K.ago(Date.parse(item.lastUsedAt))).replace('$2', item.lastUsedAddress || '?')
            : T('deploy_tokens_never'));
        return parts.join(' · ');
    }

    function section(project) {
        var block = el('div', 'dep-site-tokens');
        if (!K.isAdmin()) return block;
        block.appendChild(el('h2', 'dep-subtitle', T('deploy_tokens_title')));
        block.appendChild(el('p', 'dep-hint', T('deploy_tokens_body')));

        var url = '/api/deploy/projects/' + encodeURIComponent(project.id) + '/access-tokens';
        var form = el('div', 'dep-inline-form');
        var name = input('text', T('deploy_tokens_name'), 80);
        var prefixes = input('text', T('deploy_tokens_prefixes'), 2000);
        var expiry = input('date', '', 0);
        expiry.setAttribute('aria-label', T('deploy_tokens_expiry'));
        expiry.title = T('deploy_tokens_expiry');
        var create = button(T('deploy_tokens_create'));
        form.appendChild(name);
        form.appendChild(prefixes);
        form.appendChild(expiry);
        form.appendChild(create);
        block.appendChild(form);

        var note = el('p', 'dep-note', '');
        note.hidden = true;
        block.appendChild(note);
        var reveal = el('div', 'dep-note');
        reveal.hidden = true;
        block.appendChild(reveal);
        var list = el('div', 'dep-rows');
        block.appendChild(list);

        function say(text) { note.hidden = !text; note.textContent = text || ''; }

        function showSecret(secret) {
            reveal.textContent = '';
            reveal.appendChild(el('p', '', T('deploy_tokens_once')));
            var code = el('code', 'dep-code', secret);
            reveal.appendChild(code);
            var copy = button(T('deploy_tokens_copy'), 'dep-btn-ghost');
            copy.addEventListener('click', function () {
                // Core's copyText (common.js), which falls back when the page is not a secure context.
                if (typeof copyText !== 'function') return;
                /* eslint-disable-next-line no-undef */
                copyText(code.textContent).then(function (ok) { if (ok !== false) copy.textContent = T('deploy_tokens_copied'); });
            });
            var done = button(T('deploy_tokens_done'), 'dep-btn-ghost');
            done.addEventListener('click', function () { reveal.textContent = ''; reveal.hidden = true; });
            reveal.appendChild(copy);
            reveal.appendChild(done);
            reveal.hidden = false;
        }

        function paint(tokens) {
            list.textContent = '';
            if (!tokens.length) { list.appendChild(el('p', 'dep-listrow-sub', T('deploy_tokens_none'))); return; }
            tokens.slice().reverse().forEach(function (item) {
                var row = el('div', 'dep-listrow');
                var text = el('div', '');
                text.appendChild(el('div', 'dep-listrow-name', item.name));
                text.appendChild(el('div', 'dep-listrow-sub', describe(item)));
                row.appendChild(text);
                if (!item.revokedAt) {
                    var revoke = button(T('deploy_tokens_revoke'), 'dep-btn-ghost dep-btn-danger');
                    revoke.addEventListener('click', function () {
                        if (!window.confirm(T('deploy_tokens_revoke_confirm').replace('$1', item.name))) return;
                        revoke.disabled = true;
                        window.api(url + '/' + encodeURIComponent(item.id), { method: 'DELETE' })
                            .then(function (r) { return K.readJson(r, 'revoke token'); })
                            .then(function (data) { if (!data.success) throw new Error(data.error); say(''); load(); })
                            .catch(function () { revoke.disabled = false; say(T('deploy_tokens_revoke_failed')); });
                    });
                    row.appendChild(revoke);
                }
                list.appendChild(row);
            });
        }

        function load() {
            window.api(url)
                .then(function (r) { return K.readJson(r, 'list tokens'); })
                .then(function (data) { if (!data.success) throw new Error(data.error); paint(data.tokens || []); })
                .catch(function () { say(T('deploy_tokens_load_failed')); });
        }

        create.addEventListener('click', function () {
            var wanted = prefixes.value.split(',').map(function (v) { return v.trim(); }).filter(Boolean);
            // The end of the chosen day, in the administrator's time zone.
            var expiresAt = expiry.value ? new Date(expiry.value + 'T23:59:59').toISOString() : null;
            create.disabled = true;
            say('');
            window.api(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: name.value, prefixes: wanted, expiresAt: expiresAt })
            })
                .then(function (r) { return K.readJson(r, 'create token'); })
                .then(function (data) {
                    if (!data.success) {
                        say(K.tr('deploy_tokens_err_' + data.error, STRINGS.en['deploy_tokens_err_' + data.error] || T('deploy_tokens_err_other')));
                        return;
                    }
                    showSecret(data.token.secret);
                    name.value = ''; prefixes.value = ''; expiry.value = '';
                    load();
                })
                .catch(function () { say(T('deploy_tokens_err_other')); })
                .finally(function () { create.disabled = false; });
        });

        load();
        return block;
    }

    window.DeploySiteTokens = { section: section };
})();
