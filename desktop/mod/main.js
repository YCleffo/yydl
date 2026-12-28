"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
let electron;
try {
	electron = require("electron");
} catch (_) {
	electron = {};
}

const { StorageManager } = require("./storage.js");
const { YandexMusicApi } = require("./api.js");
const { DownloadManager } = require("./downloader.js");
const { DesktopOAuthFlow } = require("./oauth.js");
const { createWallpaper } = require("./wallpaper.js");
const { updateTaskbar } = require("./taskbar.js");

console.log("[AppYa/main] Desktop mod initializing...");

let initialized = false;

// IPC Security Helper (Requirements 10 & 11)
function assertTrustedSender(event) {
	if (!event) {
		const err = new Error("ACCESS_DENIED: missing sender context");
		err.code = "ACCESS_DENIED";
		throw err;
	}

	const frameUrl = event.senderFrame?.url || "";
	const senderUrl =
		typeof event.sender?.getURL === "function" ? event.sender.getURL() : "";
	const effectiveUrl = frameUrl || senderUrl;

	if (
		!effectiveUrl ||
		!effectiveUrl.startsWith("music-application://desktop")
	) {
		const err = new Error(
			`ACCESS_DENIED: untrusted sender origin '${effectiveUrl}'`,
		);
		err.code = "ACCESS_DENIED";
		throw err;
	}
}

function initAppYa() {
	if (initialized || !electron.app) return;
	initialized = true;

	const { app, ipcMain, session, dialog, BrowserWindow } = electron;
	const modDir = __dirname;
	const preloadPath = path.join(modDir, "preload.js");
	const cssPath = path.join(modDir, "styles.css");
	const rendererPath = path.join(modDir, "renderer.js");
	const equalizerPath = path.join(modDir, "equalizer.js");

	const storage = new StorageManager();
	const api = new YandexMusicApi(() => storage.getToken(), {
		cookieProvider: async () => {
			try {
				const cookieTargets = [
					{ domain: "yandex.ru" },
					{ domain: "yandex.com" },
					{ domain: "yandex.by" },
					{ domain: "yandex.kz" },
					{ url: "https://api.music.yandex.ru" },
					{ url: "https://music.yandex.ru" },
				];
				const cookieMap = new Map();
				if (session?.defaultSession?.cookies) {
					for (const target of cookieTargets) {
						try {
							const cookies =
								await session.defaultSession.cookies.get(
									target,
								);
							for (const c of cookies) {
								if (c && c.name && c.value) {
									cookieMap.set(c.name, c.value);
								}
							}
						} catch (_) {}
					}
				}
				return Array.from(cookieMap.entries())
					.map(([k, v]) => `${k}=${v}`)
					.join("; ");
			} catch (_) {
				return "";
			}
		},
	});
	const oauth = new DesktopOAuthFlow(storage);

	const broadcast = (channel, data) => {
		try {
			for (const win of BrowserWindow.getAllWindows()) {
				if (!win.isDestroyed() && win.webContents) {
					const url = win.webContents.getURL() || "";
					if (url.startsWith("music-application://desktop")) {
						win.webContents.send(channel, data);
					}
				}
			}
		} catch (_) {}
	};

	const wallpaper = createWallpaper(electron, storage, broadcast);
	const downloadManager = new DownloadManager(api, storage, {
		onProgress: (progress) => {
			broadcast("appya:download:progress-event", progress);
		},
	});

	// --- 1. Session Preload Configuration ---
	const registerPreloadForSession = (sess) => {
		if (!sess || typeof sess.setPreloads !== "function") return;
		try {
			const existing = sess.getPreloads();
			if (!existing.includes(preloadPath)) {
				sess.setPreloads([...existing, preloadPath]);
				console.log("[AppYa/main] Preload registered in session");
			}
		} catch (e) {
			console.warn(
				"[AppYa/main] Could not set preloads on session:",
				e.message,
			);
		}
	};

	const setupPreload = () => {
		registerPreloadForSession(session.defaultSession);
	};

	if (app.isReady()) {
		setupPreload();
	} else {
		app.whenReady().then(setupPreload);
	}

	// --- 2. IPC Channels with Sender Validation (P0 Security) ---
	ipcMain.handle("appya:auth:status", async (event) => {
		assertTrustedSender(event);
		const oauthStatus = storage.getAuthStatus();
		if (oauthStatus && oauthStatus.authorized) {
			return oauthStatus;
		}
		try {
			if (session?.defaultSession?.cookies) {
				const cookies = await session.defaultSession.cookies.get({
					domain: "yandex.ru",
				});
				const hasSession = cookies.some(
					(c) => c.name === "Session_id" || c.name === "sessionid2",
				);
				if (hasSession) {
					return {
						authorized: true,
						source: "session",
						expiresAt: 0,
					};
				}
			}
		} catch (_) {}
		return oauthStatus;
	});

	ipcMain.handle("appya:auth:start", async (event) => {
		assertTrustedSender(event);
		const senderWin = BrowserWindow.fromWebContents(event.sender);
		const res = await oauth.startOAuth(senderWin);
		broadcast("appya:auth:changed-event", storage.getAuthStatus());
		return res;
	});

	ipcMain.handle("appya:auth:logout", async (event) => {
		assertTrustedSender(event);
		storage.clearToken();
		broadcast("appya:auth:changed-event", {
			authorized: false,
			expiresAt: 0,
		});
		return { success: true };
	});

	ipcMain.handle("appya:settings:get", async (event) => {
		assertTrustedSender(event);
		return storage.getSettings();
	});

	ipcMain.handle("appya:settings:update", async (event, partial) => {
		assertTrustedSender(event);
		const updated = storage.updateSettings(partial);
		wallpaper.setEnabled(updated.wallpaper);
		if (partial?.downloadCount) {
			downloadManager.queue.setConcurrency(partial.downloadCount);
		}
		broadcast("appya:settings:changed-event", updated);
		return updated;
	});

	function isPlayerFrame(event) {
		const frame = event.senderFrame;
		return frame === event.sender.mainFrame && /^music-application:\/\/desktop(?:[/?#]|$)/.test(frame?.url);
	}

	ipcMain.on("appya:wallpaper:state", (event, data) => {
		if (isPlayerFrame(event)) wallpaper.update(event.sender, data);
	});

	if (process.platform === "win32") {
		ipcMain.on("appya:taskbar:state", (event, state) => {
			if (isPlayerFrame(event)) updateTaskbar(electron, event.sender, state);
		});
	}

	ipcMain.handle("appya:download:track", async (event, trackId) => {
		assertTrustedSender(event);
		const cleanId = String(trackId || "").trim();
		if (!/^\d+$/.test(cleanId)) {
			throw new Error("Invalid track ID: digits required");
		}
		return downloadManager.downloadSingleTrack(cleanId);
	});

	ipcMain.handle("appya:download:collection", async (event, payload) => {
		assertTrustedSender(event);
		if (!payload || typeof payload !== "object") {
			throw new Error("Invalid collection payload");
		}
		const { type, id, owner, title } = payload;
		if (type !== "album" && type !== "playlist") {
			throw new Error(
				"Invalid collection type: expected 'album' or 'playlist'",
			);
		}

		let trackIds = [];
		if (Array.isArray(payload.trackIds)) {
			trackIds = payload.trackIds
				.map((t) => String(t).trim())
				.filter((t) => /^\d+$/.test(t));
		}

		return downloadManager.downloadCollection({
			type,
			id: id ? String(id).trim() : undefined,
			owner: owner ? String(owner).trim() : undefined,
			title: typeof title === "string" ? title.slice(0, 150) : type,
			trackIds,
		});
	});

	ipcMain.handle("appya:download:state", async (event) => {
		assertTrustedSender(event);
		return downloadManager.queue.getState();
	});

	ipcMain.handle("appya:download:cancel", async (event, jobId) => {
		assertTrustedSender(event);
		if (typeof jobId === "string") {
			downloadManager.queue.cancelJob(jobId);
			return { success: true };
		}
		return { success: false, error: "Invalid jobId" };
	});

	ipcMain.handle("appya:folder:choose", async (event) => {
		assertTrustedSender(event);
		const win = BrowserWindow.fromWebContents(event.sender);
		const result = await dialog.showOpenDialog(win || undefined, {
			title: "Выберите папку для сохранения музыки",
			properties: ["openDirectory", "createDirectory"],
			defaultPath: downloadManager.getDownloadFolder(),
		});
		if (!result.canceled && result.filePaths.length > 0) {
			const chosen = result.filePaths[0];
			storage.updateSettings({ downloadFolder: chosen });
			broadcast("appya:settings:changed-event", storage.getSettings());
			return { success: true, folder: chosen };
		}
		return { success: false, canceled: true };
	});

	// --- 3. Renderer & CSS Injection Lifecycle ---
	const injectIntoWebContents = (webContents) => {
		const url = webContents.getURL() || "";
		// STRICT SECURITY: Only inject into the main music application window
		if (!url.startsWith("music-application://desktop")) {
			return;
		}

		// Inject CSS
		try {
			if (fs.existsSync(cssPath)) {
				const css = fs.readFileSync(cssPath, "utf8");
				const cssHash = crypto
					.createHash("sha256")
					.update(css)
					.digest("hex");
				if (webContents._appYaInsertedCssKey) {
					webContents
						.removeInsertedCSS(webContents._appYaInsertedCssKey)
						.catch(() => {});
					webContents._appYaInsertedCssKey = null;
				}
				webContents
					.insertCSS(css)
					.then((key) => {
						webContents._appYaInsertedCssKey = key;
						console.log(
							`[AppYa/main] injected styles.css ${cssHash}`,
						);
					})
					.catch(() => {
						webContents
							.insertCSS(css, { cssOrigin: "user" })
							.then((key) => {
								webContents._appYaInsertedCssKey = key;
								console.log(
									`[AppYa/main] injected styles.css fallback ${cssHash}`,
								);
							})
							.catch(() => {});
					});
			}
		} catch (e) {
			console.warn("[AppYa/main] CSS injection warning:", e.message);
		}

		// Install the WebAudio hooks before the renderer adds the settings entry.
		let equalizerReady = Promise.resolve();
		if (fs.existsSync(equalizerPath)) {
			equalizerReady = webContents
				.executeJavaScript(fs.readFileSync(equalizerPath, "utf8"))
				.catch((err) =>
					console.warn(
						"[AppYa/main] Equalizer injection warning:",
						err.message,
					),
				);
		}

		// Inject Renderer script
		try {
			if (fs.existsSync(rendererPath)) {
				const rendererJs = fs.readFileSync(rendererPath, "utf8");
				const rendererHash = crypto
					.createHash("sha256")
					.update(rendererJs)
					.digest("hex");
				equalizerReady
					.then(() => webContents.executeJavaScript(rendererJs))
					.then(() => {
						console.log(
							`[AppYa/main] injected renderer.js ${rendererHash}`,
						);
					})
					.catch((err) => {
						console.warn(
							"[AppYa/main] Renderer injection warning:",
							err.message,
						);
					});
			}
		} catch (e) {
			console.warn(
				"[AppYa/main] Renderer script read warning:",
				e.message,
			);
		}
	};

	app.on("web-contents-created", (_event, webContents) => {
		registerPreloadForSession(webContents.session);
		webContents.on("dom-ready", () => {
			injectIntoWebContents(webContents);
		});
		webContents.on("did-finish-load", () => {
			injectIntoWebContents(webContents);
		});
	});

	// Handle already open windows
	try {
		for (const win of BrowserWindow.getAllWindows()) {
			if (!win.isDestroyed() && win.webContents) {
				win.webContents.on("dom-ready", () => {
					injectIntoWebContents(win.webContents);
				});
				win.webContents.on("did-finish-load", () => {
					injectIntoWebContents(win.webContents);
				});
				const url = win.webContents.getURL() || "";
				if (url.startsWith("music-application://desktop")) {
					injectIntoWebContents(win.webContents);
				}
			}
		}
	} catch (_) {}

	console.log("[AppYa/main] Desktop mod ready.");
}

try {
	initAppYa();
} catch (e) {
	console.error("[AppYa/main] Initialization error:", e);
}

module.exports = {
	initAppYa,
	assertTrustedSender,
};
