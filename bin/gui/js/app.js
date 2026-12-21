/* TERA Toolbox — new UI (dev build)
 * Talks to bin/loader-gui.js over the same IPC messages as the old UI,
 * plus a few new ones for window controls, saving the log and the packet inspector.
 */
"use strict";

const { ipcRenderer } = require("electron");
let LanguageNames = { en: "English" };
try { ({ LanguageNames } = require("tera-toolbox-mui")); } catch (_) { /* keep English only */ }

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function el(tag, props = {}, ...children) {
	const node = document.createElement(tag);
	for (const [k, v] of Object.entries(props)) {
		if (v === undefined || v === null || v === false) continue;
		if (k === "class") node.className = v;
		else if (k === "text") node.textContent = v;
		else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
		else if (k in node && typeof v !== "string") node[k] = v;
		else node.setAttribute(k, v === true ? "" : v);
	}
	for (const child of children.flat()) {
		if (child === null || child === undefined || child === false) continue;
		node.append(child instanceof Node ? child : document.createTextNode(String(child)));
	}
	return node;
}

const pad = (n, w = 2) => String(n).padStart(w, "0");
const clock = d => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

function displayName(mod) {
	if (mod.options) {
		if (mod.options.guiName) return mod.options.guiName;
		if (mod.options.cliName) return mod.options.cliName;
	}
	return mod.rawName || mod.name;
}

// ===================================================================
// State
// ===================================================================
const state = {
	config: null,
	build: { dev: false, version: "" },
	proxy: "stopped",            // stopped | starting | running | stopping
	proxyStartedAt: 0,
	updateAvailable: false,
	isAdmin: false,
	clients: 0,
	mods: [],
	modIssues: new Map(),        // mod name (lowercase) -> { warn, error }
	faulted: new Set(),          // mods turned off this session because they kept crashing
	installable: null,
	installing: false,
	modAction: false,
	warnCount: 0,
	errorCount: 0,
	view: "console"
};

// ===================================================================
// Modal + menu
// ===================================================================
let modalResolve = null;
function showModal(text, { confirm = false, okLabel = "OK" } = {}) {
	$("#modal-text").textContent = text;
	$("#modal-ok").textContent = okLabel;
	$("#modal-cancel").hidden = !confirm;
	$("#modal").hidden = false;
	$("#modal-ok").focus();
	return new Promise(resolve => { modalResolve = resolve; });
}
function closeModal(result) {
	$("#modal").hidden = true;
	if (modalResolve) { modalResolve(result); modalResolve = null; }
}
$("#modal-ok").addEventListener("click", () => closeModal(true));
$("#modal-cancel").addEventListener("click", () => closeModal(false));
$("#modal").addEventListener("click", e => { if (e.target.id === "modal") closeModal(false); });

const menu = $("#mod-menu");
function openMenu(anchor, items) {
	menu.replaceChildren(...items.map(item => el("button", {
		class: item.danger ? "danger" : "",
		text: item.label,
		onclick: () => { closeMenu(); item.action(); }
	})));
	menu.hidden = false;
	const r = anchor.getBoundingClientRect();
	const mw = menu.offsetWidth, mh = menu.offsetHeight;
	menu.style.left = `${Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8))}px`;
	menu.style.top = `${r.bottom + mh + 8 > window.innerHeight ? r.top - mh - 4 : r.bottom + 4}px`;
}
function closeMenu() { menu.hidden = true; }
document.addEventListener("mousedown", e => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); });
document.addEventListener("keydown", e => {
	if (e.key !== "Escape") return;
	if (!menu.hidden) closeMenu();
	else if (!$("#modal").hidden) closeModal(false);
});

// ===================================================================
// Window + navigation
// ===================================================================
$("#btn-min").addEventListener("click", () => ipcRenderer.send("window minimize"));
ipcRenderer.on("window focus", (_, focused) => document.body.classList.toggle("blurred", !focused));
$("#btn-max").addEventListener("click", () => ipcRenderer.send("window maximize"));
ipcRenderer.on("window maximized", (_, maximized, resizable) => {
	document.body.classList.toggle("maximized", !!maximized);
	$("#max-icon").style.display = maximized ? "none" : "";
	$("#restore-icon").style.display = maximized ? "" : "none";
	$("#btn-max").setAttribute("aria-label", maximized ? "Restore" : "Maximize");
	$("#btn-max").title = maximized ? "Restore" : "Maximize";
	if (resizable === false) $("#btn-max").hidden = true;
	pk.layout();
});
$("#btn-close").addEventListener("click", () => ipcRenderer.send("window close"));
$("#btn-support").addEventListener("click", () => {
	const url = state.build.repository ? `https://github.com/${state.build.repository}` : state.build.supportUrl;
	if (url) ipcRenderer.send("open external", url);
});

function showView(view) {
	state.view = view;
	$$(".nav").forEach(b => b.classList.toggle("active", b.dataset.view === view));
	$$(".view").forEach(v => v.classList.toggle("active", v.dataset.view === view));
	closeMenu();
	if (view === "mods") ipcRenderer.send("get mods");
	if (view === "getmods") { ipcRenderer.send("get installable mods"); if (!state.installable) renderInstallable(); }
	if (view === "settings") ipcRenderer.send("get config");
	if (view === "packets") { ipcRenderer.send("packets status"); pk.layout(); }
	if (view === "perf") ipcRenderer.send("perf get");
	if (view === "console") scrollLogToEnd(true);
}
$$(".nav").forEach(b => b.addEventListener("click", () => showView(b.dataset.view)));
// Don't let middle-click open links in new windows
document.addEventListener("auxclick", e => { if (e.button === 1) e.preventDefault(); });

// ===================================================================
// Proxy control + status
// ===================================================================
function renderProxy() {
	const s = state.proxy;
	const running = s === "running";
	const busy = s === "starting" || s === "stopping";
	const labels = { stopped: "Proxy stopped", starting: "Starting…", running: "Proxy running", stopping: "Stopping…" };

	for (const dot of [$("#proxy-dot"), $("#title-status .dot")]) {
		dot.classList.toggle("running", running);
		dot.classList.toggle("busy", busy);
	}
	$("#proxy-title").textContent = labels[s];
	$("#title-status-text").textContent = state.updateAvailable ? "Update available, restart" : ({ stopped: "Stopped", starting: "Starting", running: "Running", stopping: "Stopping" })[s];

	const btn = $("#btn-proxy");
	btn.disabled = busy;
	btn.classList.toggle("primary", s === "stopped");
	$("#btn-proxy-label").textContent = running || s === "stopping" ? "Stop" : "Start";
	$("#btn-proxy-icon").className = running || s === "stopping" ? "stop" : "play";

	$("#gm-running-note").hidden = !(running || s === "starting");
	renderProxySub();
}

function renderProxySub() {
	const sub = $("#proxy-sub");
	if (state.proxy !== "running") {
		sub.textContent = state.proxy === "stopped" ? "Start the proxy, then launch the game" : "";
		return;
	}
	const enabled = state.mods.filter(m => !m.disabled).length;
	const secs = Math.floor((Date.now() - state.proxyStartedAt) / 1000);
	const up = `${pad(Math.floor(secs / 3600))}:${pad(Math.floor(secs / 60) % 60)}:${pad(secs % 60)}`;
	const parts = [`${state.clients} ${state.clients === 1 ? "connection" : "connections"}`];
	if (state.mods.length) parts.push(`${enabled} mods`);
	parts.push(up);
	sub.textContent = parts.join(" · ");
}
setInterval(() => { if (state.proxy === "running") renderProxySub(); }, 1000);

$("#btn-proxy").addEventListener("click", () => {
	if (state.proxy === "stopped") {
		state.proxy = "starting";
		if (state.config && state.config.gui && state.config.gui.cleanstart) clearLog();
		ipcRenderer.send("start proxy");
		showView("console");
	} else if (state.proxy === "running") {
		state.proxy = "stopping";
		ipcRenderer.send("stop proxy");
	}
	renderProxy();
});

ipcRenderer.on("proxy starting", () => { state.proxy = "starting"; renderProxy(); });
ipcRenderer.on("proxy running", (_, running) => {
	state.proxy = running ? "running" : "stopped";
	if (running) { state.proxyStartedAt = Date.now(); state.faulted.clear(); }
	renderProxy();
	ipcRenderer.send("get mods");
});
ipcRenderer.on("update available", () => { state.updateAvailable = true; renderProxy(); });
ipcRenderer.on("is admin", (_, isAdmin) => {
	state.isAdmin = !!isAdmin;
	const foot = $("#foot-admin");
	foot.textContent = isAdmin ? "Running as admin" : "Not running as admin";
	foot.className = isAdmin ? "muted" : "warn";
});
ipcRenderer.on("build info", (_, info) => {
	state.build = info || state.build;
	$("#dev-badge").hidden = !state.build.dev;
	$("#nav-packets").hidden = !state.build.dev;
	$("#nav-perf").hidden = !state.build.dev;
	$("#foot-version").textContent = `Toolbox ${state.build.version || ""}`.trim();
	$("#hint-selfupdate").hidden = !state.build.lockSelfUpdate;
	$("#set-version").textContent = state.build.version || "";
	$("#row-uninstall").hidden = !state.build.canUninstall;
	if (state.config) renderSettings();
});
ipcRenderer.on("error", (_, error) => showModal(String(error)));

// ===================================================================
// Log
// ===================================================================
const LOG_MAX = 3000;
const logBox = $("#log");
const logEntries = [];
let logFilter = "all";
let logSearch = "";

// "[mod-name] WARNING: text" -> { src: "mod-name", msg: "text" }
const TAG_RE = /^\[([^\]\n]{1,48})\]\s*(?:(?:WARNING|ERROR):\s*)?/;

function parseLogLine(raw, type) {
	let msg = raw.replace(/\u001b\[[0-9;]*m/g, "").replace(/\s+$/, "");
	let src = "";
	const m = TAG_RE.exec(msg);
	if (m) { src = m[1]; msg = msg.slice(m[0].length); }
	return { time: new Date(), type: type === "warn" || type === "error" ? type : "log", src, msg };
}

function isModSource(src) {
	const key = src.toLowerCase();
	return state.mods.some(m => m.name === key || (m.rawName || "").toLowerCase() === key);
}

function logRow(entry) {
	const showTime = !state.config || !state.config.gui || state.config.gui.logtimes !== false;
	const row = el("div", { class: `ln ${entry.type === "log" ? "" : entry.type}${showTime ? "" : " notime"}` },
		showTime ? el("span", { class: "t", text: clock(entry.time) }) : null,
		el("span", { class: `src${entry.src && isModSource(entry.src) ? " mod" : ""}`, text: entry.src || "toolbox", title: entry.src || "toolbox" }),
		el("span", { class: "msg", text: entry.msg })
	);
	return row;
}

function logMatches(entry) {
	if (logFilter !== "all" && entry.type !== logFilter) return false;
	if (logSearch && !(`${entry.src} ${entry.msg}`.toLowerCase().includes(logSearch))) return false;
	return true;
}

function nearBottom(box) { return box.scrollHeight - box.scrollTop - box.clientHeight < 40; }
function scrollLogToEnd(force) { if (force || nearBottom(logBox)) logBox.scrollTop = logBox.scrollHeight; }

function rerenderLog() {
	const frag = document.createDocumentFragment();
	logEntries.filter(logMatches).forEach(e => frag.append(logRow(e)));
	logBox.replaceChildren(frag);
	scrollLogToEnd(true);
}

function addLog(raw, type) {
	if (!raw) return;
	const text = raw.toString();
	if (!text.trim()) return;
	const stick = nearBottom(logBox);
	for (const line of text.replace(/\r/g, "").split("\n")) {
		if (!line.trim()) continue;
		const entry = parseLogLine(line, type);
		logEntries.push(entry);
		if (entry.type !== "log") {
			if (entry.type === "warn") state.warnCount++; else state.errorCount++;
			if (entry.src) {
				const key = entry.src.toLowerCase();
				const issue = state.modIssues.get(key) || { warn: 0, error: 0, last: "" };
				issue[entry.type]++;
				issue.last = entry.msg;
				state.modIssues.set(key, issue);
			}
		}
		if (logMatches(entry)) logBox.append(logRow(entry));
	}
	while (logEntries.length > LOG_MAX) logEntries.shift();
	while (logBox.childElementCount > LOG_MAX) logBox.firstElementChild.remove();
	if (stick) logBox.scrollTop = logBox.scrollHeight;
	renderIssueCounts();
}

function renderIssueCounts() {
	const total = state.warnCount + state.errorCount;
	const w = $("#proxy-warn");
	w.hidden = total === 0;
	w.style.color = state.errorCount ? "var(--error)" : "";
	w.textContent = state.errorCount
		? `${state.errorCount} error${state.errorCount > 1 ? "s" : ""}${state.warnCount ? `, ${state.warnCount} warning${state.warnCount > 1 ? "s" : ""}` : ""}`
		: `${state.warnCount} warning${state.warnCount > 1 ? "s" : ""}`;
	const nav = $("#nav-warn");
	nav.hidden = total === 0;
	nav.textContent = total;
}
$("#proxy-warn").addEventListener("click", () => setLogFilter(state.errorCount ? "error" : "warn"));

function clearLog() {
	logEntries.length = 0;
	logBox.replaceChildren();
	state.warnCount = 0; state.errorCount = 0;
	state.modIssues.clear();
	renderIssueCounts();
	if (state.view === "mods") renderMods();
}

function setLogFilter(f) {
	logFilter = f;
	$$("[data-logfilter]").forEach(b => b.classList.toggle("on", b.dataset.logfilter === f));
	rerenderLog();
}
$$("[data-logfilter]").forEach(b => b.addEventListener("click", () => setLogFilter(b.dataset.logfilter)));
let logSearchTimer = null;
$("#log-search").addEventListener("input", e => {
	clearTimeout(logSearchTimer);
	logSearchTimer = setTimeout(() => { logSearch = e.target.value.trim().toLowerCase(); rerenderLog(); }, 120);
});
$("#btn-log-clear").addEventListener("click", clearLog);
$("#btn-log-save").addEventListener("click", () => {
	const text = logEntries.map(e => `[${clock(e.time)}] ${e.type === "log" ? "" : e.type.toUpperCase() + " "}[${e.src || "toolbox"}] ${e.msg}`).join("\n");
	ipcRenderer.send("save log", text);
});

ipcRenderer.on("log", (_, data, type) => addLog(data, type));

// ===================================================================
// Mods
// ===================================================================
let modsSearch = "";

function modMatches(mod, q) {
	if (!q) return true;
	return [displayName(mod), mod.name, mod.author, mod.description].some(v => v && String(v).toLowerCase().includes(q));
}

function renderMods() {
	const list = $("#mods-list");
	const mods = state.mods;
	$("#mods-count").textContent = mods.length ? `${mods.length} installed` : "";
	$("#nav-mods").textContent = mods.length || "";

	if (!mods.length) {
		list.replaceChildren(el("div", { class: "empty", text: "No mods installed yet." }));
		return;
	}

	const q = modsSearch;
	const normal = mods.filter(m => !m.isCoreModule && modMatches(m, q));
	const core = mods.filter(m => m.isCoreModule && modMatches(m, q));
	const rows = [el("div", { class: "mrow header" }, el("span", { text: "Mod" }), el("span", { text: "On" }), el("span", { text: "Update" }), el("span"))];

	for (const mod of normal) {
		const issue = state.modIssues.get((mod.name || "").toLowerCase());
		const compatible = mod.compatibility === undefined || mod.compatibility === "compatible";
		const meta = [mod.version ? `v${mod.version}` : null, mod.author].filter(Boolean).join(" · ");
		const nameEl = el("div", { class: "nm" }, displayName(mod), meta ? el("span", { class: "au", text: meta }) : null);

		const faulted = state.faulted.has(mod.name);
		let badge = null;
		if (faulted) {
			badge = el("div", { class: "badge off", title: issue ? issue.last : "" }, "Turned off: it kept crashing. It loads again next time you connect.");
		} else if (issue && (issue.warn || issue.error)) {
			const n = issue.warn + issue.error;
			badge = el("div", { class: "badge warn", title: issue.last, style: issue.error ? "color: var(--error)" : "" },
				`${n} ${issue.error ? (n > 1 ? "problems" : "problem") : (n > 1 ? "warnings" : "warning")} this session`);
		} else if (!compatible) {
			badge = el("div", { class: "badge legacy", text: "Legacy mod, can't be managed here" });
		}

		const onSw = el("input", { type: "checkbox", class: "sw", checked: !mod.disabled, disabled: !compatible, "aria-label": `Enable ${displayName(mod)}` });
		onSw.addEventListener("change", () => modAction("toggle mod load", mod, onSw));
		const upSw = el("input", { type: "checkbox", class: "sw", checked: !mod.disableAutoUpdate, disabled: !compatible, "aria-label": `Auto-update ${displayName(mod)}` });
		upSw.addEventListener("change", () => modAction("toggle mod autoupdate", mod, upSw));

		const more = el("button", { class: "more", "aria-label": `More for ${displayName(mod)}`, text: "•••" });
		more.addEventListener("click", e => { e.stopPropagation(); openModMenu(more, mod); });

		rows.push(el("div", { class: `mrow${faulted ? " faulted" : (badge && issue ? " has-warn" : "")}${mod.disabled ? " off" : ""}` },
			el("div", { style: "min-width:0" }, nameEl, mod.description ? el("div", { class: "ds", text: mod.description }) : null, badge),
			onSw, upSw, more));
	}

	if (!normal.length && q) rows.push(el("div", { class: "empty", text: "No mods match your search." }));

	if (core.length) {
		rows.push(el("div", { class: "section-label", text: "Core · always on" }));
		rows.push(el("div", { class: "core-chips" }, core.map(m => el("span", { class: "core-chip", text: displayName(m), title: m.description || "" }))));
	}
	list.replaceChildren(...rows);
}

function modAction(channel, mod, input) {
	if (state.modAction) { input.checked = !input.checked; return; }
	state.modAction = true;
	ipcRenderer.send(channel, mod);
}

function openModMenu(anchor, mod) {
	const items = [];
	if (mod.readmePath) items.push({ label: "Open readme", action: () => ipcRenderer.send("open in notepad", mod.readmePath) });
	if (mod.supportUrl) items.push({ label: "Support page", action: () => ipcRenderer.send("open external", mod.supportUrl) });
	if (mod.donationUrl) items.push({ label: "Donate", action: () => ipcRenderer.send("open external", mod.donationUrl) });
	const issue = state.modIssues.get((mod.name || "").toLowerCase());
	if (issue) items.push({ label: "Show in log", action: () => { $("#log-search").value = mod.name; logSearch = mod.name.toLowerCase(); setLogFilter("all"); showView("console"); } });
	items.push({
		label: "Uninstall…", danger: true, action: async () => {
			if (state.proxy !== "stopped") return showModal("Stop the proxy before uninstalling mods.");
			if (await showModal(`Uninstall ${displayName(mod)}? Its folder will be deleted.`, { confirm: true, okLabel: "Uninstall" })) {
				state.modAction = true;
				ipcRenderer.send("uninstall mod", mod);
			}
		}
	});
	openMenu(anchor, items);
}

ipcRenderer.on("mod faulted", (_, name, turnedOff) => {
	if (turnedOff) state.faulted.add(name);
	renderMods();
	if (state.view === "perf") ipcRenderer.send("perf get");
});

ipcRenderer.on("set mods", (_, mods) => {
	state.modAction = false;
	state.mods = (mods || []).slice().sort((a, b) => displayName(a).localeCompare(displayName(b)));
	renderMods();
	renderProxySub();
	if (logEntries.length) rerenderLog();
});

$("#mods-search").addEventListener("input", e => { modsSearch = e.target.value.trim().toLowerCase(); renderMods(); });
$("#btn-mods-folder").addEventListener("click", () => ipcRenderer.send("show mods folder"));
$("#btn-goto-getmods").addEventListener("click", () => showView("getmods"));

// ===================================================================
// Get mods
// ===================================================================
const gmFilter = { q: "", network: true, client: true };

function gmMatches(mod) {
	const kw = mod.keywords || [];
	if (!gmFilter.network && kw.includes("network")) return false;
	if (!gmFilter.client && kw.includes("client")) return false;
	return modMatches(mod, gmFilter.q) || kw.some(k => gmFilter.q && k.includes(gmFilter.q));
}

function renderInstallable() {
	const list = $("#gm-list");
	if (!state.installable) { list.replaceChildren(el("div", { class: "empty", text: "Loading mod list…" })); return; }
	const mods = state.installable.filter(gmMatches);
	if (!mods.length) {
		list.replaceChildren(el("div", { class: "empty", text: state.installable.length ? "No mods match your search." : "Nothing new to install." }));
		return;
	}
	const blocked = state.proxy !== "stopped";
	list.replaceChildren(...mods.map(mod => {
		const meta = [mod.version ? `v${mod.version}` : null, mod.author].filter(Boolean).join(" · ");
		const btn = el("button", { class: "btn", text: "Install", disabled: blocked || state.installing });
		btn.addEventListener("click", () => {
			if (state.proxy !== "stopped") return showModal("Stop the proxy before installing mods.");
			state.installing = true;
			btn.textContent = "Installing…";
			$$("#gm-list .btn").forEach(b => { b.disabled = true; });
			ipcRenderer.send("install mod", mod);
		});
		return el("div", { class: "gm-row" },
			el("div", { style: "min-width:0" },
				el("div", { class: "nm" }, displayName(mod), meta ? el("span", { class: "au", text: meta }) : null),
				mod.description ? el("div", { class: "ds", text: mod.description }) : null),
			btn);
	}));
}

ipcRenderer.on("set installable mods", (_, mods) => {
	state.installing = false;
	state.installable = mods || [];
	renderInstallable();
});

let gmTimer = null;
$("#gm-search").addEventListener("input", e => {
	clearTimeout(gmTimer);
	gmTimer = setTimeout(() => { gmFilter.q = e.target.value.trim().toLowerCase(); renderInstallable(); }, 120);
});
for (const key of ["network", "client"]) {
	const chip = $(`#gm-${key}`);
	chip.addEventListener("click", () => {
		gmFilter[key] = !gmFilter[key];
		chip.classList.toggle("on", gmFilter[key]);
		chip.setAttribute("aria-pressed", gmFilter[key]);
		renderInstallable();
	});
}

// ===================================================================
// Settings
// ===================================================================
const langSelect = $("#set-lang");
Object.keys(LanguageNames).forEach(id => langSelect.append(el("option", { value: id, text: LanguageNames[id] })));

function themeOf(config) {
	const t = (config && config.gui && config.gui.theme) || "dark";
	return /white|light/.test(t) ? "light" : "dark";
}

function renderSettings() {
	const c = state.config;
	if (!c) return;
	const g = c.gui || {};
	document.documentElement.dataset.theme = themeOf(c);
	langSelect.value = LanguageNames[c.uilanguage] ? c.uilanguage : "en";
	$$("[data-theme-btn]").forEach(b => { b.classList.toggle("on", b.dataset.themeBtn === themeOf(c)); b.setAttribute("aria-pressed", b.dataset.themeBtn === themeOf(c)); });
	$("#set-autostart").checked = !!g.autostart;
	$("#set-tray").checked = !!g.minimizetotray;
	$("#set-logtimes").checked = g.logtimes !== false;
	$("#set-cleanstart").checked = !!g.cleanstart;
	$("#set-devmode").checked = !!c.devmode;
	$("#set-modupdate").checked = !c.noupdate;
	$("#set-selfupdate").checked = !c.noselfupdate && !state.build.lockSelfUpdate;
	$("#set-selfupdate").disabled = !!state.build.lockSelfUpdate;
	$("#set-updatelog").checked = !!c.updatelog;
	$("#set-slstags").checked = !!c.noslstags;
	$("#set-counters").checked = !!c.removecounters;
	$("#set-autojoin").checked = !c.noserverautojoin;
}

function saveConfig() {
	ipcRenderer.send("set config", state.config);
	renderSettings();
}
function setTop(key, value) { state.config[key] = value; saveConfig(); }
function setGui(key, value) { state.config.gui = Object.assign({}, state.config.gui, { [key]: value }); saveConfig(); }

langSelect.addEventListener("change", () => setTop("uilanguage", langSelect.value));
$$("[data-theme-btn]").forEach(b => b.addEventListener("click", () => setGui("theme", b.dataset.themeBtn)));
$("#set-autostart").addEventListener("change", e => setGui("autostart", e.target.checked));
$("#set-tray").addEventListener("change", e => setGui("minimizetotray", e.target.checked));
$("#set-logtimes").addEventListener("change", e => { setGui("logtimes", e.target.checked); rerenderLog(); });
$("#set-cleanstart").addEventListener("change", e => setGui("cleanstart", e.target.checked));
$("#set-devmode").addEventListener("change", e => setTop("devmode", e.target.checked));
$("#set-updatelog").addEventListener("change", e => setTop("updatelog", e.target.checked));
$("#set-slstags").addEventListener("change", e => setTop("noslstags", e.target.checked));
$("#set-counters").addEventListener("change", e => setTop("removecounters", e.target.checked));
$("#set-autojoin").addEventListener("change", e => setTop("noserverautojoin", !e.target.checked));
$("#set-modupdate").addEventListener("change", async e => {
	if (!e.target.checked) {
		const ok = await showModal("Turn off updates for all mods? Mods can break after a game or Toolbox change if they aren't updated.", { confirm: true, okLabel: "Turn off" });
		if (!ok) { e.target.checked = true; return; }
	}
	setTop("noupdate", !e.target.checked);
});
$("#set-selfupdate").addEventListener("change", e => setTop("noselfupdate", !e.target.checked));
$("#btn-uninstall").addEventListener("click", async () => {
	const ok = await showModal("Uninstall TERA Toolbox?\n\nToolbox will close, then the uninstaller opens. It will ask whether to keep your mods and settings.", { confirm: true, okLabel: "Uninstall" });
	if (ok) ipcRenderer.send("uninstall toolbox");
});

ipcRenderer.on("set config", (_, config) => {
	state.config = config || {};
	if (!state.config.gui) state.config.gui = {};
	renderSettings();
	renderProxy();
});

// ===================================================================
// Packet inspector (virtual list)
// ===================================================================
const pk = {
	ROW: 22,
	MAX: 5000,
	items: [],            // all summaries (newest last)
	view: [],             // filtered summaries
	dir: "all",
	include: [], exclude: [],
	selected: null,
	recording: false,
	follow: true,
	stored: 0,
	dropped: 0,
	connections: [],
	scroll: $("#pk-scroll"),
	spacer: $("#pk-spacer"),
	rafPending: false,
	detailTab: "fields",
	lastDetail: null,

	matches(p) {
		if (this.dir !== "all" && p.dir !== this.dir) return false;
		const name = (p.name || `#${p.code}`).toLowerCase();
		if (this.exclude.some(x => name.includes(x))) return false;
		if (this.include.length && !this.include.some(x => name.includes(x))) return false;
		return true;
	},
	refilter() {
		this.view = this.items.filter(p => this.matches(p));
		this.follow = true;
		this.layout();
	},
	add(batch) {
		for (const p of batch) {
			this.items.push(p);
			if (this.matches(p)) this.view.push(p);
		}
		if (this.items.length > this.MAX) {
			const cut = this.items.length - this.MAX;
			const firstKeptId = this.items[cut].id;
			this.items.splice(0, cut);
			let i = 0;
			while (i < this.view.length && this.view[i].id < firstKeptId) i++;
			if (i) this.view.splice(0, i);
		}
		this.schedule();
	},
	schedule() {
		if (this.rafPending) return;
		this.rafPending = true;
		requestAnimationFrame(() => { this.rafPending = false; this.layout(); });
	},
	layout() {
		if (state.view !== "packets") return;
		const total = this.view.length;
		this.spacer.style.height = `${total * this.ROW}px`;
		if (this.follow) this.scroll.scrollTop = this.scroll.scrollHeight;
		this.draw();
		$("#pk-empty").hidden = total > 0;
		$("#pk-empty").textContent = this.items.length
			? "No packets match the filter."
			: (this.recording ? (state.proxy === "running" ? "Recording. Waiting for packets…" : "Recording. Start the proxy and connect to a server.") : "Press Record to start capturing packets.");
		this.renderStatus();
	},
	draw() {
		const top = this.scroll.scrollTop;
		const h = this.scroll.clientHeight || 300;
		const first = Math.max(0, Math.floor(top / this.ROW) - 5);
		const last = Math.min(this.view.length, Math.ceil((top + h) / this.ROW) + 5);
		const frag = document.createDocumentFragment();
		for (let i = first; i < last; i++) {
			const p = this.view[i];
			const flags = [p.fake ? "mod" : null, p.modified ? "edited" : null, p.silenced ? "blocked" : null].filter(Boolean).join(" ");
			const d = new Date(p.t);
			frag.append(el("div", {
				class: `pk-row pk-item${p.id === this.selected ? " sel" : ""}`,
				style: `top:${i * this.ROW}px`,
				"data-id": p.id
			},
				el("span", { class: "t", text: `${clock(d)}.${pad(d.getMilliseconds(), 3)}` }),
				el("span", { class: `d ${p.dir}`, text: p.dir === "in" ? "↓" : "↑", title: p.dir === "in" ? "Server → game" : "Game → server" }),
				el("span", {}, el("span", { class: p.name ? "" : "unmapped", text: p.name || `opcode ${p.code}`, title: p.name || `opcode ${p.code}` }), flags ? el("span", { class: "flag", text: flags }) : null),
				el("span", { class: "r", text: p.len })
			));
		}
		this.spacer.replaceChildren(frag);
	},
	renderStatus() {
		const parts = [];
		parts.push(this.recording ? "Recording" : "Paused");
		parts.push(`${this.view.length.toLocaleString()} shown`);
		if (this.view.length !== this.items.length) parts.push(`${this.items.length.toLocaleString()} captured`);
		parts.push(`${this.connections.length} ${this.connections.length === 1 ? "connection" : "connections"}`);
		if (this.dropped) parts.push(`${this.dropped.toLocaleString()} skipped (too fast to show)`);
		$("#pk-status").textContent = parts.join(" · ");
	},
	setRecording(on) {
		this.recording = on;
		$("#btn-rec").classList.toggle("on", on);
		$("#btn-rec-label").textContent = on ? "Pause" : "Record";
		$("#nav-rec").hidden = !on;
		this.layout();
	},
	select(id) {
		this.selected = id;
		this.draw();
		$("#pk-detail").replaceChildren(el("div", { class: "pk-detail-empty", text: "Loading…" }));
		ipcRenderer.send("packets detail", id);
	},
	renderDetail(d) {
		this.lastDetail = d;
		const box = $("#pk-detail");
		if (d.error) { box.replaceChildren(el("div", { class: "pk-detail-empty", text: d.error })); return; }
		const t = new Date(d.t);
		const conn = this.connections.find(c => c.id === d.conn);
		const meta = [
			d.dir === "in" ? "Server → game" : "Game → server",
			`opcode ${d.code}`,
			`${d.len} bytes`,
			d.version !== null && d.version !== undefined ? `def v${d.version}` : null
		].filter(Boolean).join(" · ");
		const flags = [d.fake ? "Sent by a mod" : null, d.modified ? "Changed by a mod" : null, d.silenced ? "Blocked by a mod" : null].filter(Boolean).join(" · ");

		const tabBtn = (id, label) => {
			const b = el("button", { class: `chip${this.detailTab === id ? " on" : ""}`, text: label });
			b.addEventListener("click", () => { this.detailTab = id; this.renderDetail(d); });
			return b;
		};
		const copyBtn = el("button", { class: "chip", text: "Copy", style: "margin-left:auto" });
		copyBtn.addEventListener("click", () => {
			navigator.clipboard.writeText(this.detailTab === "fields" ? (d.parsed || "") : hexDump(d.hex)).then(() => {
				copyBtn.textContent = "Copied"; setTimeout(() => { copyBtn.textContent = "Copy"; }, 1200);
			}).catch(() => {});
		});

		let body;
		if (this.detailTab === "fields") {
			body = d.parsed ? el("pre", { text: d.parsed }) : el("div", { class: "perr", text: d.parseError || "No fields." });
		} else {
			body = el("pre", { text: hexDump(d.hex) + (d.hexTruncated ? "\n… (first 4 KB only)" : "") });
		}

		box.replaceChildren(
			el("div", { class: "dh" },
				el("div", { class: "dn", text: d.name || `Unmapped opcode ${d.code}` }),
				el("div", { class: "dm", text: meta }),
				el("div", { class: "dm", text: `${clock(t)}.${pad(t.getMilliseconds(), 3)}${conn ? ` · ${conn.label}` : ""}` }),
				flags ? el("div", { class: "dm", style: "color: var(--warn)", text: flags }) : null),
			el("div", { class: "tabs" }, tabBtn("fields", "Fields"), tabBtn("hex", "Hex"), copyBtn),
			body
		);
	}
};

function hexDump(hex) {
	const lines = [];
	for (let off = 0; off < hex.length / 2; off += 16) {
		const bytes = [];
		let ascii = "";
		for (let i = off; i < Math.min(off + 16, hex.length / 2); i++) {
			const b = parseInt(hex.substr(i * 2, 2), 16);
			bytes.push(hex.substr(i * 2, 2));
			ascii += b >= 32 && b < 127 ? String.fromCharCode(b) : ".";
		}
		lines.push(`${off.toString(16).padStart(4, "0")}  ${bytes.join(" ").padEnd(47)}  ${ascii}`);
	}
	return lines.join("\n");
}

pk.scroll.addEventListener("scroll", () => {
	pk.follow = pk.scroll.scrollHeight - pk.scroll.scrollTop - pk.scroll.clientHeight < pk.ROW * 2;
	pk.draw();
});
pk.spacer.addEventListener("click", e => {
	const row = e.target.closest(".pk-item");
	if (row) pk.select(Number(row.dataset.id));
});
window.addEventListener("resize", () => pk.layout());

$("#btn-rec").addEventListener("click", () => ipcRenderer.send("packets record", !pk.recording));
$("#btn-pk-clear").addEventListener("click", () => {
	pk.items = []; pk.view = []; pk.selected = null;
	$("#pk-detail").replaceChildren(el("div", { class: "pk-detail-empty", text: "Select a packet to see its fields." }));
	ipcRenderer.send("packets clear");
	pk.layout();
});
$$("[data-pkdir]").forEach(b => b.addEventListener("click", () => {
	pk.dir = b.dataset.pkdir;
	$$("[data-pkdir]").forEach(x => x.classList.toggle("on", x === b));
	pk.refilter();
}));
let pkTimer = null;
$("#pk-filter").addEventListener("input", e => {
	clearTimeout(pkTimer);
	pkTimer = setTimeout(() => {
		const terms = e.target.value.split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
		pk.exclude = terms.filter(t => t.startsWith("-") && t.length > 1).map(t => t.slice(1));
		pk.include = terms.filter(t => !t.startsWith("-"));
		pk.refilter();
	}, 150);
});

ipcRenderer.on("packets batch", (_, batch, dropped) => { pk.dropped = dropped || 0; pk.add(batch || []); });
ipcRenderer.on("packets status", (_, s) => {
	if (!s) return;
	pk.connections = s.connections || [];
	pk.dropped = s.dropped || 0;
	state.clients = pk.connections.length;
	pk.setRecording(!!s.recording);
	renderProxySub();
});
ipcRenderer.on("packets detail", (_, d) => { if (d && d.id === pk.selected) pk.renderDetail(d); });

// ===================================================================
// Performance (per-mod timing)
// ===================================================================
const perf = { measuring: false, last: null };

function perfName(moduleName) {
	if (moduleName === "toolbox-packet-inspector") return "Packet inspector";
	const mod = state.mods.find(m => m.name === moduleName);
	return mod ? displayName(mod) : moduleName;
}
const fmt = (n, d = 1) => (n >= 100 ? Math.round(n).toLocaleString() : n.toFixed(d));

function renderPerf(snap, faulted = []) {
	perf.last = snap;
	perf.measuring = !!(snap && snap.enabled);
	$("#btn-measure").classList.toggle("on", perf.measuring);
	$("#btn-measure-label").textContent = perf.measuring ? "Stop" : "Measure";
	$("#nav-perf-rec").hidden = !perf.measuring;

	const list = $("#perf-list");
	if (!snap || !snap.rows.length) {
		$("#perf-summary").textContent = "";
		list.replaceChildren(el("div", { class: "empty", text: perf.measuring
			? (state.proxy === "running" ? "Measuring. Play for a bit and numbers will show up here." : "Measuring. Start the proxy and connect to a server.")
			: "Press Measure to see how much time each mod takes." }));
		return;
	}

	$("#perf-summary").textContent = `${fmt(snap.packetsPerSec, 0)} packets/s · ${fmt(snap.msPerSec, 2)} ms/s in mods · ${fmt(snap.avgUsPerPacket)} µs per packet`;

	const rows = [el("div", { class: "prow header" },
		el("span", { text: "Mod" }), el("span", { text: "Calls/s" }), el("span", { text: "Avg", title: "Average time per call" }),
		el("span", { text: "Max", title: "Slowest single call" }), el("span", { text: "Share" }))];

	for (const r of snap.rows) {
		const off = faulted.includes(r.name);
		const sub = off
			? el("div", { class: "ps err", text: `Turned off · ${r.errors} errors` })
			: r.errors
				? el("div", { class: "ps err", text: `${r.errors} error${r.errors > 1 ? "s" : ""}` })
				: (r.topPacket ? el("div", { class: "ps", text: `${r.topPacket}${r.topShare < 0.995 ? ` · ${Math.round(r.topShare * 100)}%` : ""}`, title: "Packet this mod spends the most time on" }) : null);
		const pct = Math.round(r.share * 100);
		rows.push(el("div", { class: `prow${off ? " off" : ""}` },
			el("div", { style: "min-width:0" }, el("div", { class: "pn", text: perfName(r.name), title: r.name }), sub),
			el("span", { class: "n", text: fmt(r.callsPerSec, 1) }),
			el("span", { class: "n", text: `${fmt(r.avgUs, 1)} µs` }),
			el("span", { class: "n", text: `${r.maxMs.toFixed(r.maxMs >= 10 ? 0 : 2)} ms` }),
			el("div", { class: "share" },
				el("div", { class: `bar${r.share >= 0.4 && snap.rows.length > 1 ? " hot" : ""}` }, el("i", { style: `width:${Math.max(2, pct)}%` })),
				el("span", { class: "pct", text: `${pct}%` }))));
	}
	list.replaceChildren(...rows);
}

$("#btn-measure").addEventListener("click", () => ipcRenderer.send("perf measure", !perf.measuring));
$("#btn-perf-reset").addEventListener("click", () => ipcRenderer.send("perf reset"));
ipcRenderer.on("perf data", (_, snap, faulted) => {
	perf.measuring = !!(snap && snap.enabled);
	$("#nav-perf-rec").hidden = !perf.measuring;
	if (state.view === "perf") renderPerf(snap, faulted || []);
	else perf.last = snap;
});

// ===================================================================
// Go
// ===================================================================
renderProxy();
renderMods();
ipcRenderer.send("init");
ipcRenderer.send("get mods");
