# Deploy: santé et utilité des sites publiés

Date: 2026-12-15. Taille: projet. Approuvé le 2026-12-15.

## Pourquoi

Un client qui ouvre la page Projets doit voir d'un coup d'œil deux choses:

1. **Le site fonctionne-t-il?** Le badge « Live » ne le dit pas: il signifie
   « publié et port ouvert » (`projectState()`, `frontend/src/js/deploy.js:618`,
   `isServing()` = l'écouteur est dans la Map `servers`). Un site qui renvoie
   des 500 reste « Live ».
2. **Le site sert-il encore à quelque chose?** Un site que personne ne visite,
   que les gens quittent dès la première page, ou dont personne ne termine le
   parcours est un poids mort sur l'infra. Il faut le repérer pour le retirer.

Le temps passé sur le site a été écarté: mesuré côté serveur il est faux,
mesuré par un script injecté il modifie les pages du client. Il est remplacé
par des signaux d'utilité que Deploy mesure exactement.

## Objectifs

- Un voyant de santé réel sur chaque carte, issu d'une sonde périodique.
- Une ligne de signaux d'utilité sur chaque carte: visiteurs sur 7 jours et
  tendance, taux de retour, parcours complétés, disponibilité sur 7 jours.
- Un verdict par site: Actif, En baisse, Inutilisé.
- Un onglet **Performance** qui montre ces données sur la durée (jusqu'à 13
  mois) et ce que chaque site coûte à l'infra.
- Le client déclare, dans les réglages de son projet, l'étape d'arrivée de son
  parcours.

## Non-objectifs

- Analytics par page, référents, géographie, appareils, temps réel.
- Alertes (mail, notification) sur un site en erreur. Suite possible, pas ici.
- Plusieurs parcours par projet. Un seul objectif par projet.
- Statistiques des déploiements de prévisualisation: seuls les projets en
  production sont mesurés, soit `!isPreview(p)` (`previews.js:39`) et déjà
  publiés (`lastSha`). Les ports de prévisualisation sont recyclés.

## Anti-objectifs (échec même si ça marche)

- Le code de mesure modifie le contenu des pages servies (aucun script
  injecté, aucun en-tête `Set-Cookie` ajouté). L'injection existante des
  notices par `proxyTo` (`siteServer.js`, `addNotices`) n'est pas concernée.
- Une IP ou un user-agent en clair écrit sur disque.
- Une écriture disque ou un calcul lourd sur le chemin de chaque requête. Le
  comptage est O(1) en mémoire; l'écriture est périodique.
- Une donnée envoyée hors de la machine (aucun service tiers).
- Un chiffre affiché comme exact alors qu'il est estimé.

## Contraintes

- Le code vit dans `4.6-Aegis.extensions/extensions/deploy`, pas dans core.
  Core ne connaît pas l'extension (ADR 0001, décision 2).
- Une extension ne peut pas charger `sqlite3` (`runStore.js`, en-tête). Le
  serveur de sites est `node:http` pur.
- Stockage sous la racine du tenant, par les mêmes helpers que
  `projectStore.js` (`storeFile`). Jamais de chemin en dur.
- Les chaînes visibles vont dans les traductions de core
  (`frontend/src/js/translations.js`, clés `deploy_perf_*`), avec une table de
  repli en anglais dans l'extension, sur le modèle de
  `deploy-storage-text.js`. L'extension peut donc sortir avant la release de
  core: sur un Aegis sans ces clés, la page s'affiche en anglais.
- Pas de couleur, d'espacement ou de police en dur: variables CSS existantes.
  Pas d'emoji: icônes SVG en ligne. Pas d'animation en boucle. Pas de tiret
  cadratin dans un texte affiché.
- Règles visuelles de la carte testées à 1280, 768 et 390 px (spec
  2026-11-25-deploy-no-regression).

## Approches considérées

1. **Fichier d'agrégats par jour et par projet** (retenue par Paul). Compteurs
   en mémoire, écrits chaque minute. Aucune dépendance, même schéma que
   `runStore`. Limite: pas de requête libre, seulement les calculs codés.
2. **`node:sqlite`**. Vraies requêtes, un fichier unique. Écartée: module
   encore marqué expérimental (avertissement au démarrage), premier usage dans
   le projet.
3. **Postgres externe déjà géré par Deploy**. Écartée: n'existe que si le
   tenant l'a configuré, donc pas universel.

## Design

### 1. Sonde de santé

- Toutes les 60 s, pour chaque projet de production servi, Deploy envoie
  `GET /` à son propre écouteur (`127.0.0.1:<port>`, HTTPS accepté sans
  vérification de certificat, puisque c'est sa propre CA). Délai max 5 s.
- Résultat: **Répond** si statut < 500 dans le délai. Un 302 ou 401 d'un site
  protégé compte comme Répond: le serveur est vivant. **En erreur** sinon
  (5xx, délai dépassé, connexion refusée). Un site Node arrêté donne 502 côté
  proxy, donc En erreur.
- La requête de sonde porte un en-tête secret tiré au démarrage. `handle()`
  le teste en tout premier, avant `touchSite` (`siteServer.js:655`), et la
  sonde n'est jamais comptée comme visite. Elle passe ensuite par
  `siteAuth.gate` comme une requête normale: un site protégé répond 302/401,
  donc Répond.
- Pas de sonde pendant un build ou un drain du processus (une exécution
  `pending` ou `running` dans `runs.listForProject`, ou `runtime.isDraining`):
  la page d'attente servie à ce moment ne compte ni pour ni contre la
  disponibilité.
- On garde la latence de chaque sonde réussie.

Choix du builder (non tranché avec Paul): la sonde vise `/` et non un chemin
de santé configurable. À ajouter si un site a une racine coûteuse.

### 2. Comptage des visites

Point d'accroche: `handle()` (`backend/siteServer.js:654`), qui reçoit toutes
les requêtes, sites statiques et Node, écouteur par port et routeur par Host.
On compte à `res.on('finish')`, pour connaître le statut. Le routeur par Host
(`siteServer.js:1100-1150`) appelle `handle()` lui-même et ne relaie pas vers
l'écouteur du port: une requête n'est comptée qu'une fois. Le test « page »
réutilise `wantsPage` s'il convient.

- **Page vue**: requête `GET`, réponse 200, `Content-Type` `text/html`. Les
  fichiers (images, CSS, JS, polices) ne comptent pas.
- **Robot**: user-agent vide ou qui contient `bot`, `crawl`, `spider`,
  `slurp`, `curl`, `wget`, `python-requests`, `headless`, `monitor`. Ignoré.
- **Visiteur**: `sha256(sel ‖ ip ‖ user-agent)`, tronqué à 16 octets. L'IP vient
  de `req.socket.remoteAddress` (pas de `X-Forwarded-For`: Deploy est le bord).
  Limite assumée et documentée dans l'aide: derrière un autre proxy inverse,
  tous les visiteurs partageant un navigateur identique se confondent.
- **Visite**: suite de pages vues d'un même visiteur sans trou de plus de
  30 min. **Rebond**: visite d'une seule page vue.
- **Parcours complété**: visite qui contient au moins une requête qui
  correspond à l'objectif du projet (voir 4). Comptée une fois par visite.
  Pour un objectif `POST`, la requête compte si son statut est < 400, quel que
  soit le type de réponse.
- **Visiteur qui revient**: visiteur du jour déjà vu un des 28 jours
  précédents.
- **Erreurs servies**: nombre de réponses 5xx du jour, toutes requêtes.

### 3. Sel et confidentialité

- Le sel est un secret aléatoire de 32 octets, sous la racine du tenant,
  jamais affiché ni exporté. Il change tous les 35 jours.
- Pour ne pas casser le taux de retour à la rotation, l'ancien sel est gardé
  28 jours de plus. Pendant cette fenêtre, un visiteur inconnu sous le
  nouveau sel est aussi haché avec l'ancien pour chercher s'il revient. Puis
  l'ancien sel est effacé.
- Les empreintes de visiteurs sont conservées 35 jours, puis supprimées. Les
  agrégats du jour (des nombres, sans empreinte) sont conservés 13 mois.

### 4. Réglage du parcours (projet)

Dans les réglages du projet, un champ « Étape d'arrivée du parcours »:

- méthode: `GET` ou `POST`;
- chemin: commence par `/`, comparaison exacte ou par préfixe si le chemin
  finit par `*` (ex. `/commande/merci`, `/api/commande*`).

Stocké dans `projects.json` sous `goal: { method, path }`. Vide par défaut;
sans objectif, la carte n'affiche pas de parcours. Valider côté serveur:
méthode dans la liste, chemin ≤ 200 caractères, commence par `/`, pas de
caractère de contrôle.

### 5. Stockage

```
<tenant>/deploy/sites/<projectId>/stats/
  days/<AAAA-MM-JJ>.json     agrégats du jour, 13 mois
  visitors/<AAAA-MM-JJ>.json empreintes vues ce jour-là, 35 jours
<tenant>/deploy/stats-salt.json  sel courant, ancien sel et dates
```

Fichier jour:

```json
{
  "date": "2026-12-15",
  "pageViews": 0, "visitors": 0, "newVisitors": 0, "returningVisitors": 0,
  "visits": 0, "bounces": 0, "goalVisits": 0, "errors5xx": 0,
  "probes": { "ok": 0, "fail": 0 },
  "latencyMs": { "p50": 0, "p95": 0, "buckets": [] },
  "diskMb": 0
}
```

- Écriture toutes les 60 s et à l'arrêt propre: fichier temporaire puis
  `rename`. Au démarrage, l'état du jour est relu depuis le fichier. Une coupure
  sèche perd au plus une minute.
- Visites en cours (30 min) gardées en mémoire. Au redémarrage elles sont
  perdues: une visite coupée par un redémarrage peut compter deux fois.
  Accepté.
- Purge quotidienne des fichiers au-delà des durées de conservation.
- `diskMb`: taille de `sites/<id>` hors `stats/`, calculée une fois par jour.
- Mémoire des sites Node: reportée. En mode bac à sable, le PID connu
  (`runtime._running`) est celui d'une enveloppe pwsh, pas du processus node,
  et lire la mémoire d'un arbre de processus demande de lancer PowerShell
  depuis node, ce que l'antivirus des postes bloque. À reprendre avec une
  mesure fiable.
- Suppression d'un projet: les statistiques vivent sous `sites/<id>/`, que
  `deleteProject` (`projectStore.js:198`) efface déjà. `previews.remove`
  (`previews.js:91`) oublie aussi l'état en mémoire. Obligatoire: un id est
  réutilisé par le prochain projet du même nom (`previews.js:85-90`).

### 6. Verdict

Calculé sur les fichiers jour, jamais stocké:

- **Nouveau**: moins de 7 jours de données. Pas de verdict.
- **Inutilisé**: 0 visiteur sur les 30 derniers jours et site publié depuis
  plus de 30 jours.
- **En baisse**: visiteurs des 7 derniers jours < 50 % des 7 précédents, et au
  moins 10 visiteurs sur les 7 précédents (évite le bruit des petits sites).
- **Actif**: sinon.

### 7. Carte projet

```
┌──────────────────────────────────────────────┐
│ [aperçu]                          ● Répond   │
│ api-soap                         Protected   │
│ https://192.168.1.103:3083/                  │
│ Chase-perfection/API_SOAP · main · 9d2e9398  │
│ Published 2 h ago                    Actif   │
│ [p] 142 [↗] +18 %  ·  41 % reviennent        │
│ 23 parcours  ·  99,9 % dispo                 │
│ [Open] [Deploy latest commit]          [x]   │
└──────────────────────────────────────────────┘
```

- Le voyant remplace « Live »: Répond (vert), En erreur (rouge), puis les états
  existants (en cours de build, Port fermé, Échec, Non publié). Avant la
  première sonde: état actuel.
- Flèche en zigzag: verte vers le haut si +5 % ou plus, rouge vers le bas si
  -5 % ou moins, grise à plat entre les deux. Infobulle: « 142 visiteurs du
  8 au 14 déc., 120 la semaine précédente ».
- Parcours: masqué sans objectif. Valeur absente: `·` remplacé par « - ».
- Tous les chiffres en chiffres tabulaires.

### 8. Onglet Performance

Nouvelle entrée du menu de gauche, après « Usage », nouveau `data-view` de
`deploy.html`. Le volet « Usage » existant (`renderUsagePane`) reste tel quel.
Deux vues:

- **Vue d'ensemble**: un tableau de tous les projets, trié pour mettre les
  poids morts en premier (Inutilisé, puis En baisse). Colonnes: projet,
  verdict, visiteurs 30 j, taux de retour, taux de rebond, parcours, dispo
  30 j, disque.
- **Vue projet** (clic sur une ligne): période 30 j, 90 j, 12 mois. Graphiques:
  visiteurs par jour (nouveaux et qui reviennent), taux de rebond, parcours
  complétés, disponibilité et temps de réponse (p50, p95), erreurs servies.
  SVG à la main (aucune bibliothèque de graphiques dans Deploy), avec le skill
  `dataviz`.

### 9. API

Dans `backend/routes.js`, sous les mêmes droits que la liste des projets:

- La liste des projets (`GET /projects`, `routes.js:1238`) ajoute à chaque
  projet `health` (dernier état de sonde) et `usage` (résumé 7 j de la carte et
  verdict). Ce résumé est recalculé à chaque tick d'une minute et mis en cache
  en mémoire: la liste ne lit aucun fichier jour.
- `GET .../projects/:id/stats?days=30|90|365`: les fichiers jour de la période.
- `goal` passe par `PATCH /api/deploy/projects/:id/settings`
  (`routes.js:2147`), où une clé absente veut dire « inchangé ».

## Tests

- Comptage: page vue, fichier ignoré, robot ignoré, visite à 30 min, rebond,
  parcours GET et POST, visiteur qui revient, sonde jamais comptée.
- Rotation du sel: un visiteur vu sous l'ancien sel compte comme revenant.
- Écriture et relecture du fichier jour, purge des empreintes à 35 jours.
- Verdict: chaque seuil.
- Validation de `goal`.
- Navigateur: carte à 1280, 768, 390 px, sans débordement ni retour à la ligne
  des boutons; onglet Performance s'affiche avec et sans données.

## Laissé au builder

- Découpage en modules (un `usageStats.js` et un `healthProbe.js` sont la
  pente naturelle).
- Forme exacte des réponses de l'API, dans le style de `routes.js`.
- Bornes des seaux de latence.
- Bibliothèque de graphiques: aucune n'est imposée; rester sans build.
