const path = require("path");
const exec = require('child_process').exec;
const { app, BrowserWindow, powerMonitor, Tray, Menu, ipcMain, shell } = require("electron");
const DataFolder = path.join(__dirname, "..", "data");
const ModuleFolder = path.join(__dirname, "..", "mods");
const DevBuild = require("./devbuild");

// Packet inspector (dev build). Hooks nothing until recording is turned on.
const PacketInspector = require("./packet-inspector");
const hookStats = require("tera-network-proxy/lib/connection/hook-stats");
const faultedMods = new Set();   // mods turned off this session because they kept crashing
const inspector = new PacketInspector((channel, ...args) => {
	if (gui && gui.window && !gui.window.isDestroyed())
		gui.window.webContents.send(channel, ...args);
});

// MUI
const mui = require("tera-toolbox-mui").DefaultInstance;

function InitializeMUI(language) {
	const { InitializeDefaultInstance } = require("tera-toolbox-mui");
	InitializeDefaultInstance(language);
}

// Main window size: opens at 951 x 524, can be dragged bigger or maximized
// (never smaller than 743 x 514, like the original Toolbox), and remembers the last size.
const GuiSize = { width: 951, height: 524, minWidth: 743, minHeight: 514, resizable: true };

// Mod settings windows (tera-mod-ui) still use the old theme names
function ModUITheme(theme) {
	if (!theme || theme === "dark") return "black";
	if (theme === "light") return "white";
	return theme;
}

// Configuration
function LoadConfiguration() {
	try {
		return require("./config").loadConfig();
	} catch (_) {
		const { dialog } = require("electron");

		dialog.showMessageBoxSync({
			"type": "error",
			"title": mui.get("loader-gui/error-config-file-corrupt/title"),
			"message": mui.get("loader-gui/error-config-file-corrupt/message", { "supportUrl": global.TeraProxy.SupportUrl })
		});

		app.exit();
	}
}

function SaveConfiguration(newConfig) {
	global.TeraProxy.DevMode = !!newConfig.devmode;
	global.TeraProxy.GUITheme = ModUITheme(newConfig.gui.theme);

	InitializeMUI(newConfig.uilanguage);

	require("./config").saveConfig(newConfig);
}

// Migration
function Migration() {
	try {
		const { ToolboxMigration } = require("./migration");
		ToolboxMigration();
	} catch (e) {
		const { dialog } = require("electron");

		dialog.showMessageBoxSync({
			"type": "error",
			"title": mui.get("loader-gui/error-migration-failed/title"),
			"message": mui.get("loader-gui/error-migration-failed/message", { "supportUrl": global.TeraProxy.SupportUrl })
		});

		app.exit();
	}
}

// Installed mod management
const AvailableModuleListUrl = "https://raw.githubusercontent.com/tera-private-toolbox/tera-mods/master/modulelist.json";
const { listModuleInfos, installModule, uninstallModule, toggleAutoUpdate, toggleLoad } = require("tera-mod-management");

let CachedAvailableModuleList = null;
async function getInstallableMods(forceRefresh = false) {
	// (Re)download list of all available modules if required
	if (!CachedAvailableModuleList || forceRefresh) {
		const fetch = require("node-fetch");
		try {
			CachedAvailableModuleList = await (await fetch(AvailableModuleListUrl)).json();
		} catch (e) {
			showError(e.toString());
			return [];
		}
	}

	// Filter out already installed mods
	const installedModInfos = listModuleInfos(ModuleFolder);
	return CachedAvailableModuleList.filter(modInfo => !installedModInfos.some(installedModInfo => installedModInfo.name === modInfo.name.toLowerCase()));
}

// Proxy Main
let proxy = null;
let proxyRunning = false;
function _StartProxy(ModuleFolder, ProxyConfig) {
	if (proxy || proxyRunning)
		return false;

	const TeraProxy = require("./proxy");
	proxy = new TeraProxy(ModuleFolder, DataFolder, ProxyConfig);
	try {
		// Switch to highest process priority so we don't starve because of game client using all CPU
		const { setHighestProcessPriority } = require("./utils");
		setHighestProcessPriority();

		// Start proxy
		proxy.run();
		proxyRunning = true;
		inspector.attach(proxy.connectionManager);
		faultedMods.clear();
		proxy.connectionManager.onModuleFault = (name, turnedOff) => {
			if (turnedOff) faultedMods.add(name);
			if (gui && gui.window && !gui.window.isDestroyed())
				gui.window.webContents.send("mod faulted", name, turnedOff);
		};
		return true;
	} catch (_) {
		console.error(mui.get("loader-gui/error-cannot-start-proxy"));
		proxy = null;
		proxyRunning = false;
		return false;
	}
}

async function StartProxy(ModuleFolder, ProxyConfig) {
	if (proxy || proxyRunning)
		return false;

	if (ProxyConfig.noupdate) {
		console.warn(mui.get("loader-gui/warning-noupdate-1"));
		console.warn(mui.get("loader-gui/warning-noupdate-2"));
		console.warn(mui.get("loader-gui/warning-noupdate-3"));
		console.warn(mui.get("loader-gui/warning-noupdate-4"));
		console.warn(mui.get("loader-gui/warning-noupdate-5"));
	} else {
		const autoUpdate = require("./update");

		try {
			const updateResult = await autoUpdate(ModuleFolder, ProxyConfig.updatelog, true);
			updateResult.legacy.forEach(mod => console.warn(mui.get("loader-gui/warning-update-mod-not-supported", { "name": mod.name })));
			updateResult.failed.forEach(mod => console.error(mui.get("loader-gui/error-update-mod-failed", { "name": mod.name })));
		} catch (e) {
			console.error(mui.get("loader-gui/error-update-failed"));
			console.error(e);
		}
	}

	return _StartProxy(ModuleFolder, ProxyConfig);
}

async function StopProxy() {
	if (!proxy || !proxyRunning)
		return false;

	// Stop proxy
	inspector.detach();
	proxy.destructor();
	proxy = null;
	proxyRunning = false;

	// Switch back to normal process priority
	const { setNormalProcessPriority } = require("./utils");
	setNormalProcessPriority();

	return true;
}

// Periodic update check
let UpdateCheckInterval = null;
let UpdateChecker = null;
function startUpdateCheck(branch, onUpdateAvailable, interval = 30 * 60 * 1000) {
	if (UpdateCheckInterval || UpdateChecker)
		return;

	const Updater = require("./update-self");
	UpdateChecker = new Updater(branch);

	UpdateCheckInterval = setInterval(async () => {
		try {
			const CheckResult = await UpdateChecker.check();
			if (CheckResult && CheckResult.operations && CheckResult.operations.length > 0)
				onUpdateAvailable();
		} catch (_) {
			// Ignore
		}
	}, interval);
}

function stopUpdateCheck() {
	clearInterval(UpdateCheckInterval);
	UpdateCheckInterval = null;
	UpdateChecker = null;
}

// Clean exit
const isWindows = process.platform === "win32";

function cleanExit() {
	console.log(mui.get("loader-gui/terminating"));

	StopProxy().then(() => {
		if (isWindows)
			process.stdin.pause();
	});
}

if (isWindows) {
	require("readline").createInterface({
		"input": process.stdin,
		"output": process.stdout
	}).on("SIGINT", () => process.emit("SIGINT"));
}

process.on("SIGHUP", cleanExit);
process.on("SIGINT", cleanExit);
process.on("SIGTERM", cleanExit);

// IPC
ipcMain.on("init", (event, _) => {
	event.sender.send("set config", config);
	event.sender.send("proxy running", false);
	event.sender.send("is admin", global.TeraProxy.IsAdmin);
	if (gui && gui.window) event.sender.send("window maximized", gui.window.isMaximized(), GuiSize.resizable);
	event.sender.send("build info", { dev: DevBuild.DEV_BUILD, canUninstall: !!findUninstaller(), lockSelfUpdate: DevBuild.LOCK_SELF_UPDATE, version: DevBuild.VERSION, supportUrl: global.TeraProxy.SupportUrl, repository: DevBuild.REPOSITORY });
	event.sender.send("packets status", inspector.status());

	if (DevBuild.LOCK_SELF_UPDATE) {
		if (!global.TeraProxy.DevBuildNoticeShown) {
			global.TeraProxy.DevBuildNoticeShown = true;
			console.log("[toolbox] Toolbox self-update is locked in this build. Mods still update.");
		}
	} else if (config.noselfupdate) {
		console.warn(mui.get("loader-gui/warning-noselfupdate-1"));
		console.warn(mui.get("loader-gui/warning-noselfupdate-2"));
		console.warn(mui.get("loader-gui/warning-noselfupdate-3"));
		console.warn(mui.get("loader-gui/warning-noselfupdate-4"));
		console.warn(mui.get("loader-gui/warning-noselfupdate-5"));
	}

	if (config.gui.autostart) {
		event.sender.send("proxy starting");
		console.log(mui.get("loader-gui/proxy-starting"));
		StartProxy(ModuleFolder, config).then((result) => {
			event.sender.send("proxy running", result);
		});
	}
});

ipcMain.on("start proxy", (event, _) => {
	if (proxy || proxyRunning)
		return;

	event.sender.send("proxy starting");
	console.log(mui.get("loader-gui/proxy-starting"));
	StartProxy(ModuleFolder, config).then((result) => {
		event.sender.send("proxy running", result);
	});
});

ipcMain.on("stop proxy", (event, _) => {
	if (!proxy || !proxyRunning)
		return;

	console.log(mui.get("loader-gui/proxy-stopping"));
	StopProxy().then(() => {
		event.sender.send("proxy running", false);
		console.log(mui.get("loader-gui/proxy-stopped"));
	});
});

ipcMain.on("get config", (event, _) => {
	event.sender.send("set config", config);
});

ipcMain.on("set config", (_, newConfig) => {
	config = newConfig;
	SaveConfiguration(config);
});

ipcMain.on("get mods", (event, _) => {
	event.sender.send("set mods", listModuleInfos(ModuleFolder));
});

ipcMain.on("get installable mods", (event, _) => {
	getInstallableMods(true).then(mods => event.sender.send("set installable mods", mods));
});

ipcMain.on("install mod", (event, modInfo) => {
	installModule(ModuleFolder, modInfo);
	console.log(mui.get("loader-gui/mod-installed", { "name": modInfo.name }));
	getInstallableMods().then(mods => event.sender.send("set installable mods", mods));
});

ipcMain.on("toggle mod load", (event, modInfo) => {
	toggleLoad(modInfo);
	console.log(mui.get("loader-gui/mod-load-toggled", { "enabled": modInfo.disabled, "name": modInfo.rawName }));
	event.sender.send("set mods", listModuleInfos(ModuleFolder));
});

ipcMain.on("toggle mod autoupdate", (event, modInfo) => {
	toggleAutoUpdate(modInfo);
	console.log(mui.get("loader-gui/mod-updates-toggled", { "updatesEnabled": modInfo.disableAutoUpdate, "name": modInfo.rawName }));
	event.sender.send("set mods", listModuleInfos(ModuleFolder));
});

ipcMain.on("uninstall mod", (event, modInfo) => {
	uninstallModule(modInfo);
	console.log(mui.get("loader-gui/mod-uninstalled", { "name": modInfo.rawName }));
	event.sender.send("set mods", listModuleInfos(ModuleFolder));
});

ipcMain.on("show mods folder", () => {
	shell.openPath(ModuleFolder);
});

ipcMain.on("open in notepad", (event, str) => {
	exec(`notepad "${str}"`)
});

// Window controls (the window has no system frame)
ipcMain.on("window minimize", () => {
	if (!gui || !gui.window) return;
	if (config && config.gui && config.gui.minimizetotray) gui.window.hide();
	else gui.window.minimize();
});

ipcMain.on("window maximize", () => {
	if (!gui || !gui.window || !GuiSize.resizable) return;
	if (gui.window.isMaximized()) gui.window.unmaximize();
	else gui.window.maximize();
});

// Uninstall: start the installer's uninstaller after Toolbox has closed.
function findUninstaller() {
	try {
		const fs = require("fs");
		const root = path.join(__dirname, "..");
		const name = fs.readdirSync(root).filter(f => /^unins\d+\.exe$/i.test(f)).sort().pop();
		return name ? path.join(root, name) : null;
	} catch (_) {
		return null;
	}
}

ipcMain.on("uninstall toolbox", () => {
	const uninstaller = findUninstaller();
	if (!uninstaller) {
		showError("This copy of Toolbox wasn't installed with the installer, so there's no uninstaller.\n\nClose Toolbox and delete its folder instead.");
		return;
	}
	const { spawn } = require("child_process");
	// Start the uninstaller on its own (no console window), then close Toolbox.
	// The uninstaller waits a few seconds for Toolbox to finish closing.
	try {
		spawn(uninstaller, [], { cwd: path.dirname(uninstaller), detached: true, stdio: "ignore" }).unref();
	} catch (e) {
		showError(`Couldn't start the uninstaller:\n${e}`);
		return;
	}
	StopProxy();
	app.exit();
});

ipcMain.on("window close", () => {
	if (gui && gui.window) gui.window.close();
});

ipcMain.on("open external", (_, url) => {
	if (typeof url === "string" && /^https?:\/\//i.test(url))
		shell.openExternal(url);
});

ipcMain.on("save log", async (event, text) => {
	const { dialog } = require("electron");
	const fs = require("fs");
	try {
		const result = await dialog.showSaveDialog(gui.window, {
			title: "Save log",
			defaultPath: `toolbox-${new Date().toISOString().slice(0, 10)}.log`,
			filters: [{ name: "Log files", extensions: ["log", "txt"] }]
		});
		if (!result.canceled && result.filePath)
			fs.writeFileSync(result.filePath, text, "utf8");
	} catch (e) {
		showError(e.toString());
	}
});

// Packet inspector
ipcMain.on("packets record", (_, on) => inspector.setRecording(on));
ipcMain.on("packets clear", () => inspector.clear());
ipcMain.on("packets status", (event) => event.sender.send("packets status", inspector.status()));
ipcMain.on("packets detail", (event, id) => event.sender.send("packets detail", inspector.detail(id)));

// Per-mod timing (Performance tab). Only measures while turned on.
let perfTimer = null;
function sendPerf(target) {
	try { target.send("perf data", hookStats.snapshot(), [...faultedMods]); } catch (_) { /* window closed */ }
}
ipcMain.on("perf measure", (event, on) => {
	hookStats.setEnabled(on);
	if (perfTimer) { clearInterval(perfTimer); perfTimer = null; }
	if (on) perfTimer = setInterval(() => sendPerf(event.sender), 1000);
	sendPerf(event.sender);
});
ipcMain.on("perf reset", (event) => { hookStats.reset(); sendPerf(event.sender); });
ipcMain.on("perf get", (event) => sendPerf(event.sender));

// GUI
class TeraProxyGUI {
	constructor() {
		this.window = null;
		this.tray = null;
	}

	show() {
		if (this.window !== null) {
			this.window.show();
			if (this.window.isMinimized())
				this.window.restore();
			this.window.focus();
			return;
		}

		// Migration
		Migration();

		// Load configuration
		config = LoadConfiguration();
		InitializeMUI(config.uilanguage);

		global.TeraProxy.GUIMode = true;
		global.TeraProxy.DevMode = !!config.devmode;

		if (!config.gui) {
			config.gui = {
				enabled: true,
				theme: "black",
				autostart: false,
				logtimes: true,
				width: 880,
				height: 500,
				maximized: false
			};

			SaveConfiguration(config);
		} else {
			if (config.gui.logtimes === undefined) {
				config.gui.logtimes = true;
				SaveConfiguration(config);
			}

			global.TeraProxy.GUITheme = ModUITheme(config.gui.theme);
		}

		// Initialize main window
		const guiRoot = path.join(__dirname, "gui");
		const guiIcon = path.join(guiRoot, "/assets/icon.ico")
		this.window = new BrowserWindow({
			title: "TERA Toolbox",
			// Same as the original Toolbox (see GuiSize at the top)
			width: Math.max(GuiSize.minWidth, (GuiSize.resizable && config?.gui?.width) || GuiSize.width),
			height: Math.max(GuiSize.minHeight, (GuiSize.resizable && config?.gui?.height) || GuiSize.height),
			minWidth: GuiSize.minWidth,
			minHeight: GuiSize.minHeight,
			useContentSize: true,
			icon: guiIcon,
			frame: false,
			backgroundColor: "#0E0F11",
			resizable: GuiSize.resizable,
			maximizable: GuiSize.resizable,
			fullscreenable: false,
			centered: true,
			show: false,
			webPreferences: {
				nodeIntegration: true,
				enableRemoteModule: true,
				devTools: false,
				spellcheck: false
			}
		});
		this.window.loadFile(path.join(guiRoot, "main.html"));
		this.window.on("focus", () => this.window.webContents.send("window focus", true));
		this.window.on("blur", () => this.window.webContents.send("window focus", false));
		this.window.on("maximize", () => this.window.webContents.send("window maximized", true));
		this.window.on("unmaximize", () => this.window.webContents.send("window maximized", false));
		//this.window.webContents.openDevTools();

		this.window.once("ready-to-show", () => {
			this.window.show();
			if (GuiSize.resizable && config?.gui?.maximized) this.window.maximize();
		});

		this.window.on("close", () => {
			if (GuiSize.resizable) {
				config.gui.maximized = this.window.isMaximized();
				if (!config.gui.maximized) {
					const size = this.window.getContentSize();
					config.gui.width = size[0];
					config.gui.height = size[1];
				}
			}

			SaveConfiguration(config);
		});
		
		//this.window.on('minimize', () => { this.window.hide(); });
		this.window.on("closed", () => { StopProxy(); this.window = null; });
		
		// Initialize tray icon
		this.tray = new Tray(guiIcon);
		this.tray.setToolTip("TERA Toolbox");
		this.tray.setContextMenu(Menu.buildFromTemplate([
			{
				"label": mui.get("loader-gui/tray/quit"),
				"click": () => { app.exit(); }
			}
		]));

		this.tray.on("click", () => {
			if (this.window)
				this.window.isVisible() ? this.window.hide() : this.window.show();
		});

		// Redirect console to built-in one
		const nodeConsole = require("console");
		console = new nodeConsole.Console(process.stdout, process.stderr);

		// console.warn and console.error both write to stderr. Remember which one is
		// writing, so the log shows warnings as warnings instead of errors.
		let stderrType = null;
		const consoleWarn = console.warn.bind(console);
		console.warn = (...args) => {
			stderrType = "warn";
			try { consoleWarn(...args); } finally { stderrType = null; }
		};

		const old_stdout = process.stdout.write;
		process.stdout.write = function (msg, ...args) {
			old_stdout(msg, ...args);
			log(msg, "log");
		};
		const old_stderr = process.stderr.write;
		process.stderr.write = function (msg, ...args) {
			old_stderr(msg, ...args);
			msg = String(msg);
			if (msg.startsWith("warn:"))
				log(msg.replace("warn:", ""), "warn");
			else
				log(msg, stderrType || "error");
		};

		// Start periodic update check
		if (!config.noselfupdate && !DevBuild.LOCK_SELF_UPDATE) {
			startUpdateCheck((config.branch || "master").toLowerCase(), () => {
				if (this.window)
					this.window.webContents.send("update available");
			});
		}

		powerMonitor.on('suspend', () => {
			if (this.window) {
				if (!proxy || !proxyRunning)
					return;

				console.log(mui.get("loader-gui/proxy-stopping"));
				
				StopProxy().then(() => {
					this.window.webContents.send("proxy running", false);
					console.log(mui.get("loader-gui/proxy-stopped"));
				});

			}
		});
	}

	hide() {
		if (this.window !== null)
			this.window.hide();
	}

	close() {
		if (this.window !== null) {
			stopUpdateCheck();
			inspector.destructor();
			hookStats.setEnabled(false);
			if (perfTimer) { clearInterval(perfTimer); perfTimer = null; }
			StopProxy();

			this.window.close();
			this.window = null;
		}
	}

	showError(error) {
		if (this.window)
			this.window.webContents.send("error", error);
	}

	log(msg, type = "log") {
		if (this.window)
			this.window.webContents.send("log", msg, type);
	}
}

// Main
let gui;
let config;

function showError(error) {
	console.error(error);
	if (gui)
		gui.showError(error);
}

function log(msg, type = "log") {
	if (msg.length === 0)
		return;

	if (gui)
		gui.log(msg, type);
}

process.on("warning", (warning) => {
	console.warn(warning.name);
	console.warn(warning.message);
	console.warn(warning.stack);
});

module.exports = function StartGUI() {
	return new Promise((resolve, reject) => {
		const { initGlobalSettings } = require("./utils");
		initGlobalSettings(false).then(() => {
			// Boot GUI
			gui = new TeraProxyGUI;

			if (app.isReady()) {
				gui.show();
				resolve();
			} else {
				app.on("ready", () => {
					gui.show();
					resolve();
				});
			}

			app.on("second-instance", () => {
				if (gui)
					gui.show();
			});

			app.on("window-all-closed", () => {
				if (process.platform !== "darwin")
					app.quit();
			});

			app.on("activate", () => {
				gui.show();
			});
		});
	});
};
