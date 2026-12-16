/**
 * The Performance pane: which published sites still earn their place.
 *
 * Overview: every project, the dead weight first (Unused, then Declining),
 * from the `usage` summary the project list already carries, so it costs no
 * request. A row opens that site's history over 30, 90 or 365 days, drawn from
 * its day records as plain SVG: there is no chart library in Deploy and no
 * build step to bring one.
 *
 * One measure per chart, one axis each. Days with no record are gaps, not
 * zeros: a site that was not measured did not have zero visitors. Every mark
 * carries a native tooltip, and a table under the charts gives every figure as
 * text for anyone the colours fail.
 *
 * `deploy.js` owns the page: it calls `render` for the pane and `site` for the
 * Performance tab of one project.
 */
(function () {
    'use strict';

    var NS = 'http://www.w3.org/2000/svg';
    var RANK = { unused: 0, declining: 1, active: 2, 'new': 3 };
    var PERIODS = [30, 90, 365];
    var W = 360;
    var H = 170;
    var PAD = { top: 12, right: 8, bottom: 20, left: 40 };

    function svgEl(tag, attrs) {
        var n = document.createElementNS(NS, tag);
        Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
        return n;
    }

    function tip(node, text) {
        var t = svgEl('title');
        t.textContent = text;
        node.appendChild(t);
        return node;
    }

    function fmt(n, suffix) {
        if (n === null || n === undefined || isNaN(n)) return '-';
        var lang = document.documentElement.lang || undefined;
        return Number(n).toLocaleString(lang, { maximumFractionDigits: 1 }) + (suffix || '');
    }

    function addDays(date, n) {
        var d = new Date(date + 'T00:00:00Z');
        d.setUTCDate(d.getUTCDate() + n);
        return d.toISOString().slice(0, 10);
    }

    function localToday() {
        var d = new Date();
        function pad(n) { return (n < 10 ? '0' : '') + n; }
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    }

    /** Every date of the period, oldest first, each with its record or null. */
    function series(days, period) {
        var byDate = {};
        days.forEach(function (d) { byDate[d.date] = d; });
        var today = localToday();
        var out = [];
        for (var i = period - 1; i >= 0; i--) {
            var date = addDays(today, -i);
            out.push({ date: date, rec: byDate[date] || null });
        }
        return out;
    }

    function has(pt, s) {
        var v = pt && pt.rec ? s.get(pt.rec) : null;
        return v !== null && v !== undefined;
    }

    function niceMax(v) {
        if (v <= 0) return 1;
        var p = Math.pow(10, Math.floor(Math.log10(v)));
        var m = v / p;
        return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
    }

    /**
     * One chart. `lines` or `bars` (bars may stack). Each series is
     * `{ label, cls, get(rec) -> number|null }`.
     */
    function chart(spec, points) {
        var plotW = W - PAD.left - PAD.right;
        var plotH = H - PAD.top - PAD.bottom;
        var n = points.length;
        var values = [];
        points.forEach(function (pt) {
            if (!pt.rec) return;
            if (spec.kind === 'stack') {
                var total = 0;
                spec.series.forEach(function (s) { total += s.get(pt.rec) || 0; });
                values.push(total);
            } else {
                spec.series.forEach(function (s) { var v = s.get(pt.rec); if (v !== null) values.push(v); });
            }
        });
        var yMax = spec.yMax || niceMax(Math.max.apply(null, values.concat([0])));
        var yMin = spec.yMin !== undefined ? Math.min(spec.yMin, Math.floor(Math.min.apply(null, values.concat([yMax])))) : 0;
        var y = function (v) { return PAD.top + plotH - (v - yMin) / ((yMax - yMin) || 1) * plotH; };
        var step = plotW / n;
        var x = function (i) { return PAD.left + i * step + step / 2; };

        var svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': spec.title });
        svg.appendChild(svgEl('line', { x1: PAD.left, x2: W - PAD.right, y1: y(yMin), y2: y(yMin), class: 'dep-perf-axis' }));
        svg.appendChild(svgEl('line', { x1: PAD.left, x2: W - PAD.right, y1: y(yMax), y2: y(yMax), class: 'dep-perf-grid' }));
        [[yMax, y(yMax) + 4], [yMin, y(yMin)]].forEach(function (lab) {
            var t = svgEl('text', { x: PAD.left - 6, y: lab[1], 'text-anchor': 'end', class: 'dep-perf-tick' });
            t.textContent = fmt(lab[0], spec.unit);
            svg.appendChild(t);
        });
        [[0, 'start'], [n - 1, 'end']].forEach(function (lab) {
            var t = svgEl('text', { x: lab[1] === 'start' ? PAD.left : W - PAD.right, y: H - 4, 'text-anchor': lab[1], class: 'dep-perf-tick' });
            t.textContent = points[lab[0]].date;
            svg.appendChild(t);
        });

        if (spec.kind === 'line') {
            spec.series.forEach(function (s) {
                var d = '';
                var pen = false;
                points.forEach(function (pt, i) {
                    var v = pt.rec ? s.get(pt.rec) : null;
                    if (v === null || v === undefined) { pen = false; return; }
                    d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1);
                    pen = true;
                    // Past a month the markers would touch: the line alone shows,
                    // and an invisible target keeps the tooltip on every day. A day
                    // with no neighbour has no line, so it always gets its marker.
                    var alone = !has(points[i - 1], s) && !has(points[i + 1], s);
                    var mark = n <= 31 || alone;
                    svg.appendChild(tip(svgEl('circle', { cx: x(i), cy: y(v), r: alone || !mark ? 4 : 2.5,
                        class: (mark ? 'dep-perf-dot ' : 'dep-perf-hit ') + s.cls }),
                        pt.date + ' · ' + s.label + ' ' + fmt(v, spec.unit)));
                });
                if (d) svg.insertBefore(svgEl('path', { d: d, class: 'dep-perf-line ' + s.cls }), svg.firstChild.nextSibling);
            });
        } else {
            var bw = Math.max(1, step - 2);
            points.forEach(function (pt, i) {
                if (!pt.rec) return;
                var base = yMin;
                spec.series.forEach(function (s) {
                    var v = s.get(pt.rec) || 0;
                    if (!v) return;
                    var top = y(base + v);
                    var bottom = y(base);
                    var gap = base > yMin ? 1 : 0;
                    svg.appendChild(tip(svgEl('rect', {
                        x: (x(i) - bw / 2).toFixed(1), y: top.toFixed(1), width: bw.toFixed(1),
                        height: Math.max(0, bottom - top - gap).toFixed(1), class: 'dep-perf-bar ' + s.cls
                    }), pt.date + ' · ' + s.label + ' ' + fmt(v, spec.unit)));
                    base += v;
                });
            });
        }

        var fig = document.createElement('figure');
        fig.className = 'dep-perf-chart';
        var cap = document.createElement('figcaption');
        cap.className = 'dep-perf-caption';
        cap.textContent = spec.title;
        if (spec.series.length > 1) {
            spec.series.forEach(function (s) {
                var key = document.createElement('span');
                key.className = 'dep-perf-key ' + s.cls;
                key.textContent = s.label;
                cap.appendChild(key);
            });
        }
        fig.appendChild(cap);
        fig.appendChild(svg);
        return fig;
    }

    function pct(n, d) { return d ? Math.round(n / d * 1000) / 10 : null; }
    function availability(r) { return pct(r.probes ? r.probes.ok : 0, r.probes ? r.probes.ok + r.probes.fail : 0); }

    function table(points, tr) {
        var details = document.createElement('details');
        details.className = 'dep-perf-details';
        var sum = document.createElement('summary');
        sum.textContent = tr('deploy_perf_table', 'Figures by day');
        details.appendChild(sum);
        var t = document.createElement('table');
        t.className = 'dep-perf-table';
        var cols = [
            [tr('deploy_perf_col_date', 'Day'), function (r, d) { return d; }],
            [tr('deploy_perf_col_visitors', 'Visitors'), function (r) { return fmt(r.visitors); }],
            [tr('deploy_perf_col_returning', 'Returning'), function (r) { return fmt(r.returningVisitors); }],
            [tr('deploy_perf_col_bounce', 'Bounce'), function (r) { return fmt(pct(r.bounces, r.visits), ' %'); }],
            [tr('deploy_perf_col_journeys', 'Journeys'), function (r) { return fmt(r.goalVisits); }],
            [tr('deploy_perf_col_up', 'Availability'), function (r) { return fmt(availability(r), ' %'); }],
            ['p50 / p95', function (r) { return fmt(r.latencyMs && r.latencyMs.p50) + ' / ' + fmt(r.latencyMs && r.latencyMs.p95, ' ms'); }],
            ['5xx', function (r) { return fmt(r.errors5xx); }]
        ];
        var head = t.createTHead().insertRow();
        cols.forEach(function (c) { var th = document.createElement('th'); th.textContent = c[0]; head.appendChild(th); });
        var body = t.createTBody();
        points.slice().reverse().forEach(function (pt) {
            if (!pt.rec) return;
            var row = body.insertRow();
            cols.forEach(function (c) { row.insertCell().textContent = c[1](pt.rec, pt.date); });
        });
        details.appendChild(t);
        return details;
    }

    function charts(box, points, tr) {
        var S1 = 'is-s1';
        var S2 = 'is-s2';
        var specs = [
            { title: tr('deploy_perf_chart_visitors', 'Visitors per day'), kind: 'stack', series: [
                { label: tr('deploy_perf_returning_short', 'Returning'), cls: S1, get: function (r) { return r.returningVisitors; } },
                { label: tr('deploy_perf_new_short', 'New'), cls: S2, get: function (r) { return r.newVisitors; } }
            ] },
            { title: tr('deploy_perf_chart_bounce', 'Bounce rate'), kind: 'line', unit: ' %', yMax: 100, series: [
                { label: tr('deploy_perf_col_bounce', 'Bounce'), cls: S1, get: function (r) { return pct(r.bounces, r.visits); } }
            ] },
            { title: tr('deploy_perf_chart_journeys', 'Finished journeys'), kind: 'bars', series: [
                { label: tr('deploy_perf_col_journeys', 'Journeys'), cls: S1, get: function (r) { return r.goalVisits; } }
            ] },
            { title: tr('deploy_perf_chart_up', 'Availability'), kind: 'line', unit: ' %', yMax: 100, yMin: 90, series: [
                { label: tr('deploy_perf_col_up', 'Availability'), cls: S1, get: availability }
            ] },
            { title: tr('deploy_perf_chart_latency', 'Response time'), kind: 'line', unit: ' ms', series: [
                { label: 'p50', cls: S1, get: function (r) { return r.probes && r.probes.ok ? r.latencyMs.p50 : null; } },
                { label: 'p95', cls: S2, get: function (r) { return r.probes && r.probes.ok ? r.latencyMs.p95 : null; } }
            ] },
            { title: tr('deploy_perf_chart_errors', 'Server errors (5xx)'), kind: 'bars', series: [
                { label: '5xx', cls: S1, get: function (r) { return r.errors5xx; } }
            ] }
        ];
        var grid = document.createElement('div');
        grid.className = 'dep-perf-grid-charts';
        specs.forEach(function (s) { grid.appendChild(chart(s, points)); });
        box.appendChild(grid);
        box.appendChild(table(points, tr));
    }

    /** `alone` is the project page's own tab: its header already names the site. */
    function projectView(box, project, deps, period, alone) {
        box.textContent = '';
        if (!alone) heading(box, project, deps);
        periods(box, project, deps, period, alone);
    }

    function heading(box, project, deps) {
        var tr = deps.tr;
        var back = deps.el('button', 'dep-btn dep-btn-ghost dep-btn-small', tr('deploy_perf_back', 'All sites'));
        back.type = 'button';
        back.addEventListener('click', function () { overview(box, deps); });
        box.appendChild(back);
        box.appendChild(deps.el('h2', 'dep-subtitle', project.name));
    }

    function periods(box, project, deps, period, alone) {
        var tr = deps.tr;
        var bar = deps.el('div', 'dep-perf-periods', '');
        PERIODS.forEach(function (p) {
            var b = deps.el('button', 'dep-btn dep-btn-small' + (p === period ? '' : ' dep-btn-ghost'), tr('deploy_perf_days', '$1 days').replace('$1', p));
            b.type = 'button';
            b.setAttribute('data-days', String(p));
            b.setAttribute('aria-pressed', p === period ? 'true' : 'false');
            b.addEventListener('click', function () { projectView(box, project, deps, p, alone); });
            bar.appendChild(b);
        });
        box.appendChild(bar);

        var body = deps.el('div', 'dep-perf-body', tr('deploy_auth_working', 'Loading.'));
        box.appendChild(body);
        var url = '/api/deploy/projects/' + encodeURIComponent(project.id) + '/stats?days=' + period;
        window.api(url)
            .then(function (r) { return deps.readJson(r, url); })
            .then(function (data) {
                body.textContent = '';
                var days = (data && data.days) || [];
                if (!days.length) {
                    body.appendChild(deps.el('p', 'dep-hint dep-perf-empty',
                        tr('deploy_perf_empty', 'No data yet. Figures appear after the first visits.')));
                    return;
                }
                charts(body, series(days, period), tr);
            })
            .catch(function (e) {
                body.textContent = tr('deploy_auth_unreachable', 'Aegis did not answer. Check the backend is running, then reload this page.');
                console.error('[Deploy] stats failed:', e);
            });
    }

    function overview(box, deps) {
        var tr = deps.tr;
        box.textContent = '';
        var rows = deps.projects().filter(function (p) { return !p.parentId; }).slice();
        rows.sort(function (a, b) {
            var ra = a.usage ? RANK[a.usage.verdict] : 4;
            var rb = b.usage ? RANK[b.usage.verdict] : 4;
            if (ra !== rb) return ra - rb;
            return (a.usage ? a.usage.visitors30 : 0) - (b.usage ? b.usage.visitors30 : 0);
        });
        var verdicts = {
            unused: tr('deploy_perf_verdict_unused', 'Unused'),
            declining: tr('deploy_perf_verdict_declining', 'Declining'),
            active: tr('deploy_perf_verdict_active', 'Active'),
            'new': tr('deploy_perf_verdict_new', 'New')
        };
        var t = document.createElement('table');
        t.className = 'dep-perf-table dep-perf-overview';
        var head = t.createTHead().insertRow();
        [tr('deploy_perf_col_project', 'Site'), tr('deploy_perf_col_verdict', 'Verdict'),
            tr('deploy_perf_col_visitors30', 'Visitors, 30 days'), tr('deploy_perf_col_returning', 'Returning'),
            tr('deploy_perf_col_bounce', 'Bounce'), tr('deploy_perf_col_journeys', 'Journeys'),
            tr('deploy_perf_col_up', 'Availability'), tr('deploy_perf_col_disk', 'Disk')
        ].forEach(function (label) { var th = document.createElement('th'); th.textContent = label; head.appendChild(th); });
        var body = t.createTBody();
        rows.forEach(function (p) {
            var u = p.usage || {};
            var row = body.insertRow();
            row.setAttribute('data-project-id', p.id);
            row.tabIndex = 0;
            row.className = 'dep-perf-row' + (u.verdict ? ' is-' + u.verdict : '');
            [p.name, u.verdict ? verdicts[u.verdict] : '-', fmt(u.visitors30), fmt(u.returningPct, ' %'),
                fmt(u.bouncePct30, ' %'), fmt(u.goalVisits30), fmt(u.availability30, ' %'), fmt(u.diskMb, tr('deploy_perf_mb', ' MB'))
            ].forEach(function (v) { row.insertCell().textContent = v; });
            function open() { projectView(box, p, deps, PERIODS[0]); }
            row.addEventListener('click', open);
            row.addEventListener('keydown', function (e) { if (e.key === 'Enter') open(); });
        });
        if (!rows.length) {
            box.appendChild(deps.el('p', 'dep-hint dep-perf-empty', tr('deploy_perf_empty', 'No data yet. Figures appear after the first visits.')));
            return;
        }
        box.appendChild(t);
    }

    window.DeployPerformance = {
        render: overview,
        site: function (box, deps, project) { projectView(box, project, deps, PERIODS[0], true); }
    };
})();
