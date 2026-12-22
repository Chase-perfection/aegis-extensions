/**
 * The Files section of a project's Data tab: browse the data folder, upload a
 * file into a subfolder, download or delete one (`backend/projectFiles.js`).
 *
 * For a tenant administrator only; anyone else gets an empty block, and the
 * routes refuse them anyway. A download is a plain link, so a large file goes
 * to disk without passing through the page's memory. An upload sends the file
 * as the request body; replacing a file that exists asks first.
 *
 * Loaded after `deploy.js`, which lends its helpers as `window.DeployKit` and
 * calls `window.DeployDataFiles.section(project)` from the Data tab.
 */

(function () {
    'use strict';

    var K = window.DeployKit;
    if (!K) return;
    var el = K.el;

    var STRINGS = {
        en: {
            deploy_files_title: 'Files',
            deploy_files_body: 'Put a file the site needs and that is not in its repository into this folder: an executable it offers for download, a seed file, a certificate it reads. The running site sees it at once, it survives deployments, rollbacks and promotions, and every upload, replacement and deletion goes to the activity log with a SHA-256.',
            deploy_files_root: 'data',
            deploy_files_empty: 'This folder is empty.',
            deploy_files_folder: 'Subfolder (optional), e.g. agent',
            deploy_files_pick: 'File to upload',
            deploy_files_upload: 'Upload',
            deploy_files_uploading: 'Uploading $1.',
            deploy_files_uploaded: '$1 uploaded ($2, SHA-256 $3).',
            deploy_files_replace_confirm: '$1 already exists. Replace it?',
            deploy_files_download: 'Download',
            deploy_files_delete: 'Delete',
            deploy_files_delete_confirm: 'Delete $1? The site loses it at once, and only a new upload brings it back.',
            deploy_files_link: 'link, not followed',
            deploy_files_limit: 'Upload limit for this tenant: $1 MB.',
            deploy_files_limit_label: 'Upload limit in MB',
            deploy_files_limit_save: 'Save limit',
            deploy_files_limit_saved: 'Limit saved.',
            deploy_files_running: 'The site is running: its database file cannot be replaced or deleted now.',
            deploy_files_err_bad_path: 'This name or path is not allowed: letters, digits, spaces and . _ - ( ) +, no .. and no leading dot.',
            deploy_files_err_too_large: 'This file is over the tenant\'s upload limit.',
            deploy_files_err_db_in_use: 'The site is running and holds its database file open. Stop it first.',
            deploy_files_err_not_a_file: 'A folder has this name.',
            deploy_files_err_unknown_path: 'This file or folder is no longer there.',
            deploy_files_err_file_busy: 'The site holds this file open. Stop it, or try again later.',
            deploy_files_err_disk_full: 'The server\'s disk is full. Nothing was written.',
            deploy_files_err_bad_upload_limit: 'The limit is a whole number of MB from 1 to 4096.',
            deploy_files_err_other: 'Aegis could not complete this. Try again.'
        },
        fr: {
            deploy_files_title: 'Fichiers',
            deploy_files_body: 'Déposez ici un fichier dont le site a besoin et qui n\'est pas dans son dépôt : un exécutable qu\'il propose au téléchargement, un fichier d\'amorçage, un certificat qu\'il lit. Le site en cours le voit aussitôt, il survit aux déploiements, retours arrière et promotions, et chaque dépôt, remplacement et suppression est inscrit au journal d\'activité avec un SHA-256.',
            deploy_files_root: 'data',
            deploy_files_empty: 'Ce dossier est vide.',
            deploy_files_folder: 'Sous-dossier (facultatif), par ex. agent',
            deploy_files_pick: 'Fichier à déposer',
            deploy_files_upload: 'Déposer',
            deploy_files_uploading: 'Envoi de $1.',
            deploy_files_uploaded: '$1 déposé ($2, SHA-256 $3).',
            deploy_files_replace_confirm: '$1 existe déjà. Le remplacer ?',
            deploy_files_download: 'Télécharger',
            deploy_files_delete: 'Supprimer',
            deploy_files_delete_confirm: 'Supprimer $1 ? Le site le perd aussitôt, et seul un nouveau dépôt le rétablit.',
            deploy_files_link: 'lien, non suivi',
            deploy_files_limit: 'Taille maximale d\'un dépôt pour ce locataire : $1 Mo.',
            deploy_files_limit_label: 'Taille maximale en Mo',
            deploy_files_limit_save: 'Enregistrer la limite',
            deploy_files_limit_saved: 'Limite enregistrée.',
            deploy_files_running: 'Le site tourne : son fichier de base de données ne peut être ni remplacé ni supprimé maintenant.',
            deploy_files_err_bad_path: 'Ce nom ou ce chemin n\'est pas permis : lettres, chiffres, espaces et . _ - ( ) +, sans .. ni point initial.',
            deploy_files_err_too_large: 'Ce fichier dépasse la taille maximale du locataire.',
            deploy_files_err_db_in_use: 'Le site tourne et garde son fichier de base de données ouvert. Arrêtez-le d\'abord.',
            deploy_files_err_not_a_file: 'Un dossier porte ce nom.',
            deploy_files_err_unknown_path: 'Ce fichier ou ce dossier n\'existe plus.',
            deploy_files_err_file_busy: 'Le site garde ce fichier ouvert. Arrêtez-le, ou réessayez plus tard.',
            deploy_files_err_disk_full: 'Le disque du serveur est plein. Rien n\'a été écrit.',
            deploy_files_err_bad_upload_limit: 'La limite est un nombre entier de Mo, de 1 à 4096.',
            deploy_files_err_other: 'Aegis n\'a pas pu terminer. Réessayez.'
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
    function errText(code) {
        var key = 'deploy_files_err_' + code;
        return STRINGS.en[key] ? T(key) : T('deploy_files_err_other');
    }

    function size(n) {
        if (n === null || n === undefined) return '';
        if (n < 1024) return n + ' B';
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
        if (n < 1024 * 1024 * 1024) return (n / 1048576).toFixed(1) + ' MB';
        return (n / 1073741824).toFixed(2) + ' GB';
    }

    function button(text, cls) {
        var node = el('button', 'dep-btn dep-btn-small' + (cls ? ' ' + cls : ''), text);
        node.type = 'button';
        return node;
    }

    function join(dir, name) { return dir ? dir + '/' + name : name; }

    function section(project) {
        var block = el('div', 'dep-data-files');
        if (!K.isAdmin()) return block;
        block.appendChild(el('h2', 'dep-subtitle', T('deploy_files_title')));
        block.appendChild(el('p', 'dep-hint', T('deploy_files_body')));

        var base = '/api/deploy/projects/' + encodeURIComponent(project.id) + '/files';
        var cwd = '';

        var crumbs = el('div', 'dep-files-crumbs');
        block.appendChild(crumbs);
        var running = el('p', 'dep-listrow-sub', T('deploy_files_running'));
        running.hidden = true;
        block.appendChild(running);
        var list = el('div', 'dep-rows');
        block.appendChild(list);

        var form = el('div', 'dep-inline-form');
        var folder = el('input', 'dep-input');
        folder.type = 'text';
        folder.autocomplete = 'off';
        folder.spellcheck = false;
        folder.placeholder = T('deploy_files_folder');
        folder.setAttribute('aria-label', T('deploy_files_folder'));
        var pick = el('input', 'dep-input');
        pick.type = 'file';
        pick.setAttribute('aria-label', T('deploy_files_pick'));
        var upload = button(T('deploy_files_upload'));
        form.appendChild(folder);
        form.appendChild(pick);
        form.appendChild(upload);
        block.appendChild(form);

        var note = el('p', 'dep-note', '');
        note.hidden = true;
        block.appendChild(note);
        function say(text) { note.hidden = !text; note.textContent = text || ''; }

        var limitLine = el('p', 'dep-listrow-sub', '');
        block.appendChild(limitLine);
        var limitForm = el('div', 'dep-inline-form');
        var limitIn = el('input', 'dep-input');
        limitIn.type = 'number';
        limitIn.min = '1';
        limitIn.max = '4096';
        limitIn.setAttribute('aria-label', T('deploy_files_limit_label'));
        var limitSave = button(T('deploy_files_limit_save'), 'dep-btn-ghost');
        limitForm.appendChild(limitIn);
        limitForm.appendChild(limitSave);
        block.appendChild(limitForm);

        function json(r, what) {
            return K.readJson(r, what).then(function (d) {
                if (!d || !d.success) throw Object.assign(new Error('refused'), { code: d && d.error });
                return d;
            });
        }

        function paintCrumbs() {
            crumbs.textContent = '';
            var parts = cwd ? cwd.split('/') : [];
            var go = function (target) { return function () { cwd = target; load(); }; };
            var root = button(T('deploy_files_root'), 'dep-btn-ghost');
            root.addEventListener('click', go(''));
            crumbs.appendChild(root);
            parts.forEach(function (part, i) {
                crumbs.appendChild(el('span', 'dep-listrow-sub', '/'));
                var b = button(part, 'dep-btn-ghost');
                b.addEventListener('click', go(parts.slice(0, i + 1).join('/')));
                crumbs.appendChild(b);
            });
        }

        function paint(d) {
            running.hidden = !d.running;
            list.textContent = '';
            if (!d.entries.length) { list.appendChild(el('p', 'dep-empty', T('deploy_files_empty'))); return; }
            d.entries.forEach(function (entry) {
                var row = el('div', 'dep-listrow');
                var text = el('div', '');
                var rel = join(cwd, entry.name);
                if (entry.type === 'folder') {
                    var open = button(entry.name + '/', 'dep-btn-ghost');
                    open.addEventListener('click', function () { cwd = rel; load(); });
                    text.appendChild(open);
                } else {
                    text.appendChild(el('div', 'dep-listrow-name', entry.name));
                }
                var sub = entry.type === 'link' ? T('deploy_files_link')
                    : [size(entry.bytes), entry.modified ? K.ago(entry.modified) : ''].filter(Boolean).join(' · ');
                if (sub) text.appendChild(el('div', 'dep-listrow-sub', sub));
                row.appendChild(text);
                if (entry.type === 'file') {
                    var down = el('a', 'dep-btn dep-btn-small dep-btn-ghost', T('deploy_files_download'));
                    down.href = window.tenantPrefix() + base + '/download?path=' + encodeURIComponent(rel);
                    down.setAttribute('download', entry.name);
                    row.appendChild(down);
                    var del = button(T('deploy_files_delete'), 'dep-btn-ghost dep-btn-danger');
                    del.addEventListener('click', function () {
                        if (!window.confirm(T('deploy_files_delete_confirm').replace('$1', rel))) return;
                        del.disabled = true;
                        window.api(base + '?path=' + encodeURIComponent(rel), { method: 'DELETE' })
                            .then(function (r) { return json(r, 'delete file'); })
                            .then(function () { say(''); load(); })
                            .catch(function (e) { del.disabled = false; say(errText(e.code)); });
                    });
                    row.appendChild(del);
                }
                list.appendChild(row);
            });
        }

        function load() {
            paintCrumbs();
            window.api(base + (cwd ? '?path=' + encodeURIComponent(cwd) : ''))
                .then(function (r) { return json(r, 'list files'); })
                .then(paint)
                .catch(function (e) {
                    if (e.code === 'unknown_path' && cwd) { cwd = ''; return load(); }
                    say(errText(e.code));
                    return undefined;
                });
        }

        function send(file, rel, replace) {
            return window.api(base + '?path=' + encodeURIComponent(rel) + (replace ? '&replace=1' : ''), {
                method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: file
            }).then(function (r) { return K.readJson(r, 'upload file'); });
        }

        upload.addEventListener('click', function () {
            var file = pick.files && pick.files[0];
            if (!file) return;
            var sub = folder.value.trim().replace(/^\/+|\/+$/g, '');
            var dir = sub ? join(cwd, sub) : cwd;
            var rel = join(dir, file.name);
            upload.disabled = true;
            say(T('deploy_files_uploading').replace('$1', rel));
            send(file, rel, false)
                .then(function (d) {
                    if (d && !d.success && d.error === 'file_exists') {
                        if (!window.confirm(T('deploy_files_replace_confirm').replace('$1', rel))) { say(''); return null; }
                        return send(file, rel, true);
                    }
                    return d;
                })
                .then(function (d) {
                    if (!d) return;
                    if (!d.success) { say(errText(d.error)); return; }
                    say(T('deploy_files_uploaded').replace('$1', d.file.path).replace('$2', size(d.file.bytes))
                        .replace('$3', d.file.sha256.slice(0, 16) + '…'));
                    pick.value = '';
                    folder.value = '';
                    cwd = dir;
                    load();
                })
                .catch(function () { say(T('deploy_files_err_other')); })
                .finally(function () { upload.disabled = false; });
        });

        function loadLimit() {
            window.api('/api/deploy/files/settings')
                .then(function (r) { return json(r, 'files settings'); })
                .then(function (d) {
                    limitLine.textContent = T('deploy_files_limit').replace('$1', d.uploadLimitMb);
                    limitIn.value = String(d.uploadLimitMb);
                })
                .catch(function () { /* the line stays empty; the upload still says when it is too large */ });
        }

        limitSave.addEventListener('click', function () {
            limitSave.disabled = true;
            window.api('/api/deploy/files/settings', {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ uploadLimitMb: Number(limitIn.value) })
            })
                .then(function (r) { return json(r, 'save files settings'); })
                .then(function () { say(T('deploy_files_limit_saved')); loadLimit(); })
                .catch(function (e) { say(errText(e.code)); })
                .finally(function () { limitSave.disabled = false; });
        });

        load();
        loadLimit();
        return block;
    }

    window.DeployDataFiles = { section: section };
})();
