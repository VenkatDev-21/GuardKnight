document.addEventListener("DOMContentLoaded", () => {
    const root = document.querySelector("[data-dashboard]");
    if (!root) return;

    const one = (selector) => root.querySelector(selector);
    const alertBox = one("[data-dashboard-alert]");
    const rangeSelect = one("[data-dashboard-range]");
    const refreshButton = one("[data-dashboard-refresh]");
    const bucketSelect = one("[data-activity-bucket]");
    const state = {
        globalSearchTimer: null,
        refreshing: false,
        chartSeries: null,
        summary: null,
        activity: null,
        rangeTouched: false,
        rangeResolved: false,
    };

    const NARROW_RANGES = ["15m", "1h", "24h", "7d"];
    const FALLBACK_RANGE = "30d";

    const seriesInfo = {
        emails: { label: "Emails", color: "#8b5cf6" },
        phishing_emails: { label: "Phishing-risk emails", color: "#ff5d6c" },
        files: { label: "Files", color: "#4d9dff" },
        malicious_files: { label: "Malicious files", color: "#ff8a4c" },
        urls: { label: "URLs", color: "#2dd4a7" },
        malicious_urls: { label: "Phishing URLs", color: "#f5b83d" },
    };

    // Static inline icons keep the table rows identifiable without an icon font.
    const icons = {
        mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5.5" width="18" height="13" rx="2.4"/><path d="m3.8 7.4 8.2 5.6 8.2-5.6"/></svg>',
        link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10.2 13.8a4.6 4.6 0 0 0 6.9.5l2-2a4.6 4.6 0 0 0-6.5-6.5l-1.1 1.1"/><path d="M13.8 10.2a4.6 4.6 0 0 0-6.9-.5l-2 2a4.6 4.6 0 0 0 6.5 6.5l1.1-1.1"/></svg>',
        file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3.2V8h4.8"/><path d="M18.8 8.4V19a2 2 0 0 1-2 2H7.2a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6.4z"/></svg>',
        pulse: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12.4h3.6l2.2-6 3.4 11 2.4-5h6.4"/></svg>',
    };

    const kpiMeta = {
        emails: {
            label: "Emails analyzed", color: "#8b5cf6", tint: "rgba(139, 92, 246, .16)",
            glow: "rgba(139, 92, 246, .26)", flagged: "phishing_emails", icon: "mail", unit: "email scans",
        },
        urls: {
            label: "URLs scanned", color: "#2dd4a7", tint: "rgba(45, 212, 167, .14)",
            glow: "rgba(45, 212, 167, .22)", flagged: "malicious_urls", icon: "link", unit: "URL scans",
        },
        files: {
            label: "Files scanned", color: "#4d9dff", tint: "rgba(77, 157, 255, .14)",
            glow: "rgba(77, 157, 255, .22)", flagged: "malicious_files", icon: "file", unit: "file scans",
        },
        events: {
            label: "Recorded events", color: "#ff6bb5", tint: "rgba(255, 107, 181, .14)",
            glow: "rgba(255, 107, 181, .22)", flagged: null, icon: "pulse", unit: "recorded events",
        },
    };

    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function clear(node) {
        node.replaceChildren();
    }

    function formatNumber(value) {
        const number = Number(value);
        return Number.isFinite(number) ? number.toLocaleString() : "—";
    }

    function formatDate(value) {
        if (!value) return "—";
        const parsed = new Date(String(value).replace(" ", "T"));
        return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString();
    }

    function shortDate(value) {
        const parsed = new Date(String(value || "").replace(" ", "T"));
        return Number.isNaN(parsed.getTime())
            ? String(value || "")
            : parsed.toLocaleDateString(undefined, { day: "numeric", month: "short" });
    }

    // The activity feed exposes per-module counts only; "events" is their sum.
    function bucketValues(key, points) {
        return points.map((point) => key === "events"
            ? Number(point.emails || 0) + Number(point.files || 0) + Number(point.urls || 0)
            : Number(point[key] || 0));
    }

    function formatBytes(value) {
        let bytes = Number(value);
        if (!Number.isFinite(bytes)) return "—";
        if (bytes < 1024) return `${bytes} B`;
        const units = ["KB", "MB", "GB", "TB"];
        bytes /= 1024;
        let unit = 0;
        while (bytes >= 1024 && unit < units.length - 1) {
            bytes /= 1024;
            unit += 1;
        }
        return `${bytes.toFixed(1)} ${units[unit]}`;
    }

    function showError(message, success) {
        alertBox.textContent = message;
        alertBox.hidden = false;
        alertBox.classList.toggle("soc-alert-success", Boolean(success));
        alertBox.classList.toggle("soc-alert-error", !success);
    }

    function clearError() {
        alertBox.textContent = "";
        alertBox.hidden = true;
        alertBox.classList.remove("soc-alert-success", "soc-alert-error");
    }

    function queryParams(extra) {
        const params = new URLSearchParams();
        const selected = rangeSelect.value;
        params.set("range", selected);
        if (selected === "custom") {
            const start = one("[data-range-start]").value;
            const end = one("[data-range-end]").value;
            if (start) params.set("start", start);
            if (end) params.set("end", end);
        }
        Object.entries(extra || {}).forEach(([key, value]) => {
            if (value !== undefined && value !== null && value !== "") {
                params.set(key, value);
            }
        });
        return params;
    }

    async function getJson(path, extra) {
        const response = await fetch(`${path}?${queryParams(extra).toString()}`, {
            headers: { Accept: "application/json" },
        });
        const payload = await response.json();
        if (!response.ok) {
            throw new Error(payload.error || `Request failed (${response.status}).`);
        }
        return payload;
    }

    function eventTotal(summary) {
        const card = (summary.kpis || []).find((item) => item.key === "events");
        return card ? Number(card.value) || 0 : 0;
    }

    // Stored scans are usually older than the default window, so widen the range
    // once on the first load instead of opening on an empty console. Any range
    // the visitor picks afterwards is left alone.
    async function resolveStartingRange() {
        if (state.rangeTouched || !NARROW_RANGES.includes(rangeSelect.value)) return;
        try {
            if (eventTotal(await getJson("/api/dashboard/summary")) > 0) return;
            const wider = await getJson("/api/dashboard/summary", { range: FALLBACK_RANGE });
            if (eventTotal(wider) > 0) rangeSelect.value = FALLBACK_RANGE;
        } catch (error) {
            // Keep the default window when the probe fails.
        }
    }

    async function loadAll() {
        if (state.refreshing) return;
        state.refreshing = true;
        refreshButton.disabled = true;
        clearError();
        if (!state.rangeResolved) {
            state.rangeResolved = true;
            await resolveStartingRange();
        }
        const requests = [
            ["summary", "/api/dashboard/summary"],
            ["activity", "/api/dashboard/activity", { bucket: bucketSelect.value }],
            ["distribution", "/api/dashboard/threat-distribution"],
            ["email", "/api/dashboard/email-statistics"],
            ["url", "/api/dashboard/url-statistics"],
            ["file", "/api/dashboard/file-statistics"],
            ["indicators", "/api/dashboard/top-indicators"],
        ];
        const results = await Promise.all(requests.map(async ([key, path, extra]) => {
            try {
                return [key, await getJson(path, extra), null];
            } catch (error) {
                return [key, null, error];
            }
        }));

        const failed = [];
        results.forEach(([key, data, error]) => {
            if (error) {
                failed.push(`${key}: ${error.message}`);
                return;
            }
            try {
                renderers[key](data);
            } catch (renderError) {
                failed.push(`${key}: could not render response (${renderError.message})`);
            }
        });
        const updated = one("[data-last-updated]");
        updated.textContent = new Date().toLocaleTimeString();
        if (failed.length) showError(`Some dashboard data could not be loaded. ${failed.join(" · ")}`);
        state.refreshing = false;
        refreshButton.disabled = false;
        if (one("[data-global-search]").value.trim().length >= 2) globalSearch();
    }

    // Each bar is one stored time bucket; the tooltip and the axis below the chart
    // name the day so the spikes are readable instead of decorative.
    function miniChart(key, color, points, values) {
        const svg = svgNode("svg", { viewBox: "0 0 120 36", preserveAspectRatio: "none", "aria-hidden": "true", focusable: "false" });
        const gradientId = `kpi-fill-${key}`;
        const defs = svgNode("defs", {});
        const gradient = svgNode("linearGradient", { id: gradientId, x1: "0", y1: "0", x2: "0", y2: "1" });
        gradient.append(
            svgNode("stop", { offset: "0%", "stop-color": color, "stop-opacity": ".95" }),
            svgNode("stop", { offset: "100%", "stop-color": color, "stop-opacity": ".25" })
        );
        defs.append(gradient);
        svg.append(defs);
        svg.append(svgNode("line", {
            x1: 0, y1: 16.5, x2: 120, y2: 16.5,
            stroke: "rgba(255,255,255,.06)", "stroke-dasharray": "2 5",
        }));
        svg.append(svgNode("line", {
            x1: 0, y1: 33.5, x2: 120, y2: 33.5,
            stroke: "rgba(255,255,255,.13)", "stroke-dasharray": "3 4",
        }));
        if (!values.some(Boolean)) return svg;
        const max = Math.max(...values);
        const slot = 120 / values.length;
        const barWidth = Math.max(1.6, Math.min(7, slot * 0.56));
        values.forEach((value, index) => {
            if (!value) return;
            const height = Math.max(2, (value / max) * 30);
            const bar = svgNode("rect", {
                x: index * slot + (slot - barWidth) / 2,
                y: 33.5 - height,
                width: barWidth,
                height,
                rx: 1.5,
                fill: `url(#${gradientId})`,
            });
            const tip = svgNode("title", {});
            tip.textContent = `${shortDate(points[index].timestamp)} · ${formatNumber(value)} ${kpiMeta[key].unit}`;
            bar.append(tip);
            svg.append(bar);
        });
        return svg;
    }

    function miniAxis(points) {
        const axis = element("div", "soc-kpi-axis");
        if (!points.length) {
            axis.append(element("span", "", "—"));
            return axis;
        }
        const indices = Array.from(new Set([0, Math.floor((points.length - 1) / 2), points.length - 1]));
        indices.forEach((index) => axis.append(element("span", "", shortDate(points[index].timestamp))));
        return axis;
    }

    function renderGauge(data) {
        const host = one("[data-risk-gauge]");
        if (!host) return;
        const valueOf = (key) => Number((data.kpis || []).find((item) => item.key === key)?.value || 0);
        const total = valueOf("emails") + valueOf("urls") + valueOf("files");
        const flagged = valueOf("phishing_emails") + valueOf("malicious_urls") + valueOf("malicious_files");
        const score = total ? Math.min(100, Math.round((flagged / total) * 100)) : 0;

        const cx = 110;
        const cy = 102;
        const radius = 86;
        const tickCount = 34;
        const activeTicks = Math.round((score / 100) * tickCount);
        // The band is a reading aid only; the number above it stays the measured share.
        const tone = !total
            ? { level: "flat", from: "#5b6478", to: "#3a4150", glow: "rgba(255, 255, 255, .04)" }
            : score >= 60
                ? { level: "high", from: "#ff5d6c", to: "#ff9f6b", glow: "rgba(255, 93, 108, .20)" }
                : score >= 25
                    ? { level: "mid", from: "#f5b83d", to: "#ff8a4c", glow: "rgba(245, 184, 61, .18)" }
                    : { level: "low", from: "#16c784", to: "#22d3ee", glow: "rgba(22, 199, 132, .16)" };
        const svg = svgNode("svg", { viewBox: "0 0 220 166", "aria-hidden": "true", focusable: "false" });
        const defs = svgNode("defs", {});
        const gradient = svgNode("linearGradient", { id: "risk-gauge-fill", x1: "0", y1: "0", x2: "1", y2: "0" });
        gradient.append(
            svgNode("stop", { offset: "0%", "stop-color": tone.from }),
            svgNode("stop", { offset: "100%", "stop-color": tone.to })
        );
        defs.append(gradient);
        svg.append(defs);
        const panel = host.closest(".risk-panel");
        if (panel) panel.style.setProperty("--risk-glow", tone.glow);

        for (let index = 0; index < tickCount; index += 1) {
            const angle = (150 + (240 * index) / (tickCount - 1)) * (Math.PI / 180);
            const active = index < activeTicks;
            svg.append(svgNode("line", {
                x1: (cx + (radius - 15) * Math.cos(angle)).toFixed(2),
                y1: (cy + (radius - 15) * Math.sin(angle)).toFixed(2),
                x2: (cx + radius * Math.cos(angle)).toFixed(2),
                y2: (cy + radius * Math.sin(angle)).toFixed(2),
                class: active ? "risk-gauge-tick is-on" : "risk-gauge-tick",
                style: active ? "stroke:url(#risk-gauge-fill)" : "",
            }));
        }

        const scoreText = svgNode("text", {
            x: cx, y: cy + 3, "text-anchor": "middle", class: `risk-gauge-score is-${tone.level}`,
        });
        scoreText.textContent = `${score}%`;
        const label = svgNode("text", { x: cx, y: cy + 21, "text-anchor": "middle", class: "risk-gauge-label" });
        label.textContent = total ? "FLAGGED" : "NO SCANS";
        svg.append(scoreText, label);

        [["0", cx - radius + 4], ["100", cx + radius - 5]].forEach(([text, x]) => {
            const node = svgNode("text", { x, y: cy + 56, "text-anchor": "middle", class: "risk-gauge-min" });
            node.textContent = text;
            svg.append(node);
        });

        host.replaceChildren(svg);
        host.setAttribute(
            "aria-label",
            total ? `${score}% of scans flagged (${flagged} of ${total})` : "No completed scans in this range"
        );
    }

    function renderKpis(data) {
        const grid = one("[data-kpis]");
        const byKey = new Map((data.kpis || []).map((item) => [item.key, item]));
        clear(grid);
        Object.entries(kpiMeta).forEach(([key, meta]) => {
            const item = byKey.get(key);
            if (!item) return;
            const card = element("article", "soc-kpi panel");
            card.style.setProperty("--kpi-color", meta.color);
            card.style.setProperty("--kpi-tint", meta.tint);
            card.style.setProperty("--kpi-glow", meta.glow);

            const top = element("div", "soc-kpi-top");
            const mark = element("span", "soc-kpi-icon");
            mark.innerHTML = icons[meta.icon];
            const copy = element("div", "soc-kpi-copy");
            copy.append(
                element("span", "soc-kpi-label", meta.label),
                element("strong", "soc-kpi-value", formatNumber(item.value))
            );
            const hasChange = item.change_percent !== null && item.change_percent !== undefined;
            const change = Number(item.change_percent);
            const delta = element(
                "span",
                "soc-kpi-change",
                hasChange ? `${change > 0 ? "+" : ""}${item.change_percent}%` : "NEW"
            );
            delta.classList.add(!hasChange ? "is-new" : change < 0 ? "is-down" : change > 0 ? "is-up" : "is-flat");
            delta.title = hasChange ? "Change versus the previous period" : "Nothing recorded in the previous period";
            top.append(mark, copy, delta);

            // Cards only fit the last day of buckets, so the axis under the chart
            // labels the window and the footer names the busiest bucket.
            const points = ((state.activity && state.activity.points) || []).slice(-24);
            const values = bucketValues(key, points);

            const chart = element("div", "soc-kpi-chart");
            chart.append(miniChart(key, meta.color, points, values));

            const foot = element("div", "soc-kpi-foot");
            const flaggedItem = meta.flagged ? byKey.get(meta.flagged) : null;
            const flagged = element("span", "soc-kpi-flag");
            if (flaggedItem) {
                const count = Number(flaggedItem.value) || 0;
                flagged.append(
                    document.createTextNode("Flagged "),
                    element("b", count ? "is-hot" : "", formatNumber(count))
                );
            } else {
                flagged.append(element("b", "", "All modules"));
            }
            const peak = values.length ? Math.max(...values) : 0;
            const peakNode = element("span", "soc-kpi-peak");
            if (peak) {
                peakNode.append(
                    document.createTextNode("Peak "),
                    element("b", "", formatNumber(peak)),
                    document.createTextNode(` · ${shortDate(points[values.indexOf(peak)].timestamp)}`)
                );
            } else {
                peakNode.textContent = "No scans yet";
            }
            foot.append(flagged, peakNode);

            card.append(top, chart, miniAxis(points), foot);
            grid.append(card);
        });
        renderGauge(data);
    }

    function renderChartLegend(series) {
        const legend = one("[data-chart-legend]");
        clear(legend);
        if (state.chartSeries === null) state.chartSeries = new Set(series || []);
        (series || []).forEach((key) => {
            const info = seriesInfo[key];
            if (!info) return;
            const label = element("label", "soc-series-toggle");
            label.style.setProperty("--series-color", info.color);
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.checked = state.chartSeries.has(key);
            checkbox.addEventListener("change", () => {
                if (checkbox.checked) state.chartSeries.add(key);
                else state.chartSeries.delete(key);
                drawChart(window.dashboardActivity || { points: [], series: [] });
            });
            label.append(checkbox, element("span", "soc-series-swatch"), element("span", "", info.label));
            legend.append(label);
        });
    }

    function svgNode(name, attributes) {
        const node = document.createElementNS("http://www.w3.org/2000/svg", name);
        Object.entries(attributes || {}).forEach(([key, value]) => node.setAttribute(key, value));
        return node;
    }

    function drawChart(data) {
        const svg = one("[data-activity-chart]");
        const empty = one("[data-activity-empty]");
        const tooltip = one("[data-chart-tooltip]");
        clear(svg);
        const points = data.points || [];
        if (!points.length) {
            svg.setAttribute("hidden", "");
            empty.hidden = false;
            tooltip.textContent = "";
            return;
        }
        svg.removeAttribute("hidden");
        empty.hidden = true;
        const width = 1000;
        const height = 280;
        const padding = { top: 16, right: 24, bottom: 38, left: 34 };
        const plotWidth = width - padding.left - padding.right;
        const plotHeight = height - padding.top - padding.bottom;
        const activeSeries = state.chartSeries === null
            ? (data.series || [])
            : Array.from(state.chartSeries);
        const maxValue = Math.max(1, ...points.flatMap((point) =>
            activeSeries.map((key) => Number(point[key] || 0))
        ));
        [0, 0.5, 1].forEach((fraction) => {
            const y = padding.top + plotHeight * fraction;
            svg.append(svgNode("line", {
                x1: padding.left, y1: y, x2: width - padding.right, y2: y,
                class: "soc-chart-gridline",
            }));
            const label = svgNode("text", {
                x: padding.left - 8, y: y + 3, "text-anchor": "end",
                class: "soc-chart-label",
            });
            label.textContent = String(Math.round(maxValue * (1 - fraction)));
            svg.append(label);
        });
        const xFor = (index) => points.length === 1
            ? padding.left + plotWidth / 2
            : padding.left + index * plotWidth / (points.length - 1);
        const yFor = (value) => padding.top + plotHeight - (Number(value || 0) / maxValue) * plotHeight;
        const baseline = padding.top + plotHeight;
        const defs = svgNode("defs", {});
        svg.append(defs);
        activeSeries.forEach((key) => {
            const info = seriesInfo[key];
            if (!info) return;
            const gradient = svgNode("linearGradient", { id: `chart-area-${key}`, x1: "0", y1: "0", x2: "0", y2: "1" });
            gradient.append(
                svgNode("stop", { offset: "0%", "stop-color": info.color, "stop-opacity": ".13" }),
                svgNode("stop", { offset: "100%", "stop-color": info.color, "stop-opacity": "0" })
            );
            defs.append(gradient);
        });
        activeSeries.forEach((key) => {
            const info = seriesInfo[key];
            if (!info) return;
            const path = points.map((point, index) =>
                `${index ? "L" : "M"} ${xFor(index)} ${yFor(point[key])}`
            ).join(" ");
            // A soft fill under each line keeps overlapping series readable.
            svg.append(svgNode("path", {
                d: `${path} L ${xFor(points.length - 1)} ${baseline} L ${xFor(0)} ${baseline} Z`,
                class: "soc-chart-area",
                fill: `url(#chart-area-${key})`,
            }));
            svg.append(svgNode("path", {
                d: path,
                class: "soc-chart-path",
                style: `--series-color:${info.color}`,
            }));
            points.forEach((point, index) => {
                const circle = svgNode("circle", {
                    cx: xFor(index), cy: yFor(point[key]), r: 3,
                    class: "soc-chart-point",
                    style: `--series-color:${info.color}`,
                });
                circle.addEventListener("mouseenter", () => {
                    tooltip.textContent = `${formatDate(point.timestamp)} · ${info.label}: ${formatNumber(point[key])}`;
                });
                circle.addEventListener("focus", () => {
                    tooltip.textContent = `${formatDate(point.timestamp)} · ${info.label}: ${formatNumber(point[key])}`;
                });
                svg.append(circle);
            });
        });
        const labelCount = Math.min(points.length, 6);
        for (let index = 0; index < labelCount; index += 1) {
            const pointIndex = Math.round(index * (points.length - 1) / Math.max(1, labelCount - 1));
            const label = svgNode("text", {
                x: xFor(pointIndex), y: height - 11, "text-anchor": "middle",
                class: "soc-chart-label",
            });
            label.textContent = String(points[pointIndex].timestamp || "").slice(5, 16);
            svg.append(label);
        }
        tooltip.textContent = `${formatDate(points[points.length - 1].timestamp)} · ${points.length} recorded time buckets`;
    }

    function renderLegendList(target, values, palette) {
        const list = typeof target === "string" ? one(target) : target;
        clear(list);
        const entries = Object.entries(values || {}).filter(([, value]) => value !== null && value !== undefined);
        const isSeverity = list.matches("[data-legend='severity']");
        if (!entries.length) {
            list.append(element("div", "soc-empty", "No recorded results."));
            if (isSeverity) {
                const donut = one("[data-donut='severity']");
                donut.style.background = "conic-gradient(#2a2a30 0% 100%)";
                donut.dataset.total = "0";
            }
            return;
        }
        const total = entries.reduce((sum, [, value]) => sum + Number(value || 0), 0);
        entries.forEach(([label, value], index) => {
            const row = element("div", "soc-legend-row");
            const color = palette[index % palette.length];
            const description = label.replaceAll("_", " ");
            row.append(element("span", "soc-legend-dot"));
            row.lastElementChild.style.setProperty("--legend-color", color);
            row.append(element("span", "", description), element("strong", "", formatNumber(value)));
            list.append(row);
        });
        if (isSeverity) {
            const donut = one("[data-donut='severity']");
            const stops = [];
            let offset = 0;
            entries.forEach(([label, value], index) => {
                const fraction = total ? Number(value) / total * 100 : 0;
                stops.push(`${palette[index % palette.length]} ${offset}% ${offset + fraction}%`);
                offset += fraction;
            });
            donut.style.background = total
                ? `conic-gradient(${stops.join(",")})`
                : "conic-gradient(#2a2a30 0% 100%)";
            donut.dataset.total = formatNumber(total);
        }
    }

    function renderCategories(items) {
        const list = one("[data-category-distribution]");
        clear(list);
        const rows = items || [];
        if (!rows.length) {
            list.append(element("div", "soc-empty", "No recorded categories."));
            return;
        }
        const max = Math.max(1, ...rows.map((row) => Number(row.value || 0)));
        const colors = ["#8b5cf6", "#22d3ee", "#2dd4a7", "#f5b83d", "#ff6bb5", "#4d9dff"];
        rows.forEach((item, index) => {
            const row = element("div", "soc-category-row");
            row.append(element("span", "", item.label || "Uncategorized"));
            const bar = element("span", "soc-category-bar");
            bar.style.setProperty("--category-color", colors[index % colors.length]);
            const fill = document.createElement("span");
            fill.style.width = `${Math.max(0, Math.min(100, Number(item.value || 0) / max * 100))}%`;
            bar.append(fill);
            row.append(bar, element("strong", "", formatNumber(item.value)));
            list.append(row);
        });
    }

    function setEmpty(selector, visible, message) {
        const node = one(selector);
        if (message) node.textContent = message;
        node.hidden = !visible;
    }

    function appendCell(row, value, className) {
        const cell = element("td", className || "", value);
        row.append(cell);
        return cell;
    }

    function addLink(cell, href, text, className) {
        const link = element("a", className || "", text);
        link.href = href || "#";
        cell.replaceChildren(link);
        return link;
    }

    function renderMetrics(selector, items) {
        const box = one(selector);
        clear(box);
        items.forEach(([label, value]) => {
            const metric = element("div", "soc-mini-metric");
            metric.append(element("span", "", label), element("strong", "", value));
            box.append(metric);
        });
    }

    function verdictClass(text) {
        const value = String(text || "").toLowerCase();
        if (/(critical|high|phishing|malicious|threat)/.test(value)) return "is-danger";
        if (/(suspicious|elevated|medium|warn|review|inconclusive)/.test(value)) return "is-warn";
        if (/(low|safe|clean|legit|no detection)/.test(value)) return "is-ok";
        return "is-muted";
    }

    function pill(text, styleClass) {
        const node = element("span", "soc-pill", text || "Unknown");
        node.classList.add(styleClass || verdictClass(text));
        return node;
    }

    function scoreBar(value, suffix) {
        const wrap = element("span", "soc-score");
        const bars = element("span", "soc-score-bars");
        const number = Number(value);
        const valid = value !== null && value !== undefined && value !== "" && Number.isFinite(number);
        const segments = 14;
        const filled = valid ? Math.round((Math.max(0, Math.min(100, number)) / 100) * segments) : 0;
        for (let index = 0; index < segments; index += 1) {
            const segment = document.createElement("i");
            if (index < filled) segment.className = "is-on";
            bars.append(segment);
        }
        const tone = !valid ? "#4b4b53" : number >= 70 ? "#f87171" : number >= 40 ? "#e9b949" : "#5fd39a";
        bars.style.setProperty("--score-color", tone);
        wrap.append(bars, element("b", "", valid ? `${Math.round(number)}${suffix || ""}` : "—"));
        return wrap;
    }

    function cellBlock(primary, secondary, icon, href) {
        const wrap = element(href ? "a" : "div", "soc-cell");
        if (href) wrap.href = href;
        const mark = element("span", "soc-cell-mark");
        mark.innerHTML = icons[icon] || icons.pulse;
        const copy = element("span", "soc-cell-copy");
        copy.append(element("strong", "", primary));
        if (secondary) copy.append(element("small", "", secondary));
        wrap.append(mark, copy);
        return wrap;
    }

    function renderEmail(data) {
        renderMetrics("[data-email-metrics]", [
            ["Messages", formatNumber(data.total)],
            ["High risk", formatNumber(data.phishing)],
            ["Suspicious", formatNumber(data.suspicious)],
            ["Low signal", formatNumber(data.low_signal)],
            ["SPF failures", formatNumber(data.spf_failures)],
            ["Sender spoofing", formatNumber(data.sender_spoofing)],
            ["URLs observed", formatNumber(data.url_count)],
            ["Attachments", formatNumber(data.attachment_count)],
        ]);
        const body = one("[data-email-rows]");
        clear(body);
        (data.records || []).forEach((record) => {
            const row = document.createElement("tr");
            const senderCell = appendCell(row, "");
            senderCell.append(cellBlock(
                record.sender || "(unknown sender)",
                record.domain,
                "mail",
                record.investigation_url
            ));
            appendCell(row, record.recipient);
            appendCell(row, record.subject || "(no subject)");
            appendCell(row, formatNumber(record.attachment_count));
            appendCell(row, formatNumber(record.url_count));
            const riskCell = appendCell(row, "");
            riskCell.append(scoreBar(record.risk_score, "/100"));
            const verdictCell = appendCell(row, "");
            verdictCell.append(pill(record.verdict));
            body.append(row);
        });
        setEmpty("[data-email-empty]", !(data.records || []).length);
    }

    function renderUrls(data) {
        renderMetrics("[data-url-metrics]", [
            ["Scans", formatNumber(data.total)],
            ["Phishing", formatNumber(data.phishing)],
            ["Legitimate predictions", formatNumber(data.legitimate)],
            ["IP-based", formatNumber(data.ip_based)],
            ["Punycode", formatNumber(data.punycode)],
            ["Shortened", formatNumber(data.shortened)],
            ["Avg. phishing probability", data.average_phishing_probability === null
                ? "—" : `${data.average_phishing_probability}%`],
        ]);
        const body = one("[data-url-rows]");
        clear(body);
        (data.records || []).forEach((record) => {
            const row = document.createElement("tr");
            const urlCell = appendCell(row, "");
            urlCell.append(cellBlock(record.url, record.host || "Host unavailable", "link", record.investigation_url));
            const resultCell = appendCell(row, "");
            const isPhishing = String(record.result || "").toUpperCase() === "PHISHING";
            resultCell.append(pill(record.result, isPhishing ? "is-danger" : "is-ok"));
            const probabilityCell = appendCell(row, "");
            probabilityCell.append(record.probability === null || record.probability === undefined
                ? "—"
                : scoreBar(record.probability, "%"));
            appendCell(row, formatDate(record.timestamp), "soc-nowrap");
            addLink(appendCell(row, ""), record.investigation_url, "Open →", "soc-open-link");
            body.append(row);
        });
        setEmpty("[data-url-empty]", !(data.records || []).length);
    }

    function renderFiles(data) {
        const classification = data.classification || {};
        renderMetrics("[data-file-metrics]", [
            ["Scans", formatNumber(data.total)],
            ["Completed", formatNumber(data.completed)],
            ["Malicious detections", formatNumber(classification.malicious)],
            ["No detections", formatNumber(classification.clean)],
            ["Unknown", formatNumber(classification.unknown)],
            ["Pending", formatNumber(data.pending)],
            ["Failed", formatNumber(data.failed)],
        ]);
        const body = one("[data-file-rows]");
        clear(body);
        (data.records || []).forEach((record) => {
            const row = document.createElement("tr");
            const fileCell = appendCell(row, "");
            const block = cellBlock(
                record.filename,
                record.file_type || "Type unavailable",
                "file",
                record.investigation_url
            );
            if (record.sha256) block.title = `SHA-256 ${record.sha256}`;
            fileCell.append(block);
            appendCell(row, formatBytes(record.file_size), "soc-nowrap");
            const enginesCell = appendCell(row, "");
            const engines = (record.engines || []).map((engine) =>
                `${engine.provider || engine.name || "Scanner"}: ${engine.status || "unknown"}`
            );
            enginesCell.textContent = engines.length ? engines.join(" · ") : "No engine details";
            enginesCell.title = record.sha256 ? `SHA-256 ${record.sha256}` : enginesCell.textContent;
            const statusCell = appendCell(row, "");
            statusCell.append(pill(record.status));
            addLink(appendCell(row, ""), record.investigation_url, "Open →", "soc-open-link");
            body.append(row);
        });
        setEmpty("[data-file-empty]", !(data.records || []).length);
    }

    function renderIndicators(data) {
        const target = one("[data-top-indicators]");
        clear(target);
        const groups = [
            ["Sender domains", data.sender_domains],
            ["Phishing URL hosts", data.suspicious_urls],
            ["Detected file hashes", data.file_hashes],
            ["High-risk subjects", data.phishing_subjects],
            ["Finding categories", data.categories],
        ];
        groups.forEach(([title, items]) => {
            const section = element("div", "soc-indicator-group");
            section.append(element("h3", "", title));
            const values = items || [];
            if (!values.length) {
                section.append(element("div", "soc-indicator-item", "No recorded indicators"));
            } else {
                values.forEach((item) => {
                    const row = element("div", "soc-indicator-item");
                    row.append(element("span", "", item.label || "Unavailable"), element("strong", "", formatNumber(item.count)));
                    section.append(row);
                });
            }
            target.append(section);
        });
    }

    const renderers = {
        summary: (data) => {
            state.summary = data;
            renderKpis(data);
        },
        activity: (data) => {
            window.dashboardActivity = data;
            state.activity = data;
            renderChartLegend(data.series);
            drawChart(data);
            if (state.summary) renderKpis(state.summary);
        },
        distribution: (data) => {
            const colors = ["#ff5d6c", "#ff8a4c", "#f5b83d", "#2dd4a7", "#4d9dff"];
            const severity = {};
            ["Critical", "High", "Medium", "Low", "Informational"].forEach((key) => {
                if (data.severity && data.severity[key]) severity[key] = data.severity[key];
            });
            renderLegendList("[data-legend='severity']", severity, colors);
            renderCategories(data.categories);
            renderLegendList("[data-legend='files']", data.files, ["#ff5d6c", "#2dd4a7", "#f5b83d", "#68718a"]);
            renderLegendList("[data-legend='urls']", data.urls, ["#ff5d6c", "#2dd4a7", "#f5b83d", "#68718a"]);
        },
        email: renderEmail,
        url: renderUrls,
        file: renderFiles,
        indicators: renderIndicators,
    };

    async function globalSearch() {
        const input = one("[data-global-search]");
        const resultsBox = one("[data-global-search-results]");
        const query = input.value.trim();
        clear(resultsBox);
        if (query.length < 2) {
            resultsBox.hidden = true;
            return;
        }
        try {
            const data = await getJson("/api/dashboard/search", { q: query });
            clear(resultsBox);
            if (!data.results.length) {
                resultsBox.append(element("div", "soc-search-empty", "No matching scans or incidents in this time range."));
            } else {
                data.results.forEach((result) => {
                    const row = element("a", "soc-search-result");
                    row.href = result.url;
                    row.append(
                        element("span", "soc-search-kind", result.kind),
                        element("strong", "", result.label || "No label"),
                        element("small", "", `${result.detail || ""} · ${formatDate(result.timestamp)}`)
                    );
                    resultsBox.append(row);
                });
            }
            resultsBox.hidden = false;
        } catch (error) {
            resultsBox.append(element("div", "soc-search-empty", error.message));
            resultsBox.hidden = false;
        }
    }

    function setCustomRangeVisibility() {
        const custom = rangeSelect.value === "custom";
        one("[data-custom-range]").hidden = !custom;
    }

    rangeSelect.addEventListener("change", () => {
        state.rangeTouched = true;
        setCustomRangeVisibility();
        if (rangeSelect.value !== "custom") loadAll();
    });
    one("[data-apply-range]").addEventListener("click", () => {
        const start = one("[data-range-start]").value;
        const end = one("[data-range-end]").value;
        if (!start || !end || start >= end) {
            showError("Choose a valid custom range with a start earlier than its end.");
            return;
        }
        state.rangeTouched = true;
        loadAll();
    });
    refreshButton.addEventListener("click", () => loadAll());
    bucketSelect.addEventListener("change", () => {
        getJson("/api/dashboard/activity", { bucket: bucketSelect.value })
            .then(renderers.activity)
            .catch((error) => showError(`Could not load activity chart: ${error.message}`));
    });
    one("[data-global-search]").addEventListener("input", () => {
        window.clearTimeout(state.globalSearchTimer);
        state.globalSearchTimer = window.setTimeout(globalSearch, 250);
    });
    document.addEventListener("click", (event) => {
        if (!event.target.closest(".soc-global-search") && !event.target.closest("[data-global-search-results]")) {
            one("[data-global-search-results]").hidden = true;
        }
    });
    const refreshSeconds = Number(root.dataset.refreshSeconds);
    if (Number.isFinite(refreshSeconds) && refreshSeconds > 0) {
        window.setInterval(() => {
            if (!document.hidden) loadAll();
        }, refreshSeconds * 1000);
    }
    setCustomRangeVisibility();
    loadAll();
});
