"use strict";

let electron;
try {
    electron = require("electron");
} catch (_) {
    electron = {};
}

const OAUTH_CLIENT_ID = "97fe03033fa34407ac9bcf91d5afed5b";
const OAUTH_REDIRECT_URI = "https://music.yandex.ru/oauth";
const OAUTH_URL = `https://oauth.yandex.ru/authorize?response_type=token&client_id=${OAUTH_CLIENT_ID}&redirect_uri=${encodeURIComponent(OAUTH_REDIRECT_URI)}`;

function parseOAuthHash(hashStr) {
    if (!hashStr) return null;
    const clean = hashStr.startsWith("#") ? hashStr.slice(1) : hashStr;
    const params = new URLSearchParams(clean);

    const error = params.get("error");
    const errorDescription = params.get("error_description");
    if (error) {
        return {
            error: error,
            errorDescription: errorDescription || "",
        };
    }

    const accessToken = params.get("access_token");
    if (accessToken) {
        const tokenType = params.get("token_type") || "bearer";
        const expiresInRaw = params.get("expires_in");
        const expiresIn = expiresInRaw ? parseInt(expiresInRaw, 10) : 31536000;
        return {
            access_token: accessToken,
            token_type: tokenType,
            expires_in: isNaN(expiresIn) ? 31536000 : expiresIn,
            obtained_at: Date.now(),
        };
    }

    return null;
}

class DesktopOAuthFlow {
    constructor(storageManager) {
        this.storage = storageManager;
        this.activeAuthWin = null;
    }

    startOAuth(parentWindow) {
        return new Promise((resolve, reject) => {
            if (this.activeAuthWin) {
                try {
                    this.activeAuthWin.focus();
                } catch (_) { }
                resolve({ success: false, error: "Auth window already open" });
                return;
            }

            const sessionToUse =
                parentWindow?.webContents?.session ||
                electron.session.defaultSession;

            const authWin = new electron.BrowserWindow({
                width: 520,
                height: 640,
                center: true,
                parent: parentWindow || undefined,
                modal: Boolean(parentWindow),
                title: "Авторизация AppYa",
                autoHideMenuBar: true,
                webPreferences: {
                    nodeIntegration: false,
                    contextIsolation: true,
                    sandbox: true,
                    session: sessionToUse,
                },
            });

            this.activeAuthWin = authWin;
            let resolved = false;

            const cleanup = () => {
                this.activeAuthWin = null;
            };

            const handleUrl = (urlStr) => {
                if (!urlStr || resolved) return;

                try {
                    const parsed = new URL(urlStr);
                    if (
                        parsed.origin === "https://music.yandex.ru" &&
                        parsed.pathname.startsWith("/oauth")
                    ) {
                        resolved = true;
                        const result = parseOAuthHash(parsed.hash);

                        if (result?.error) {
                            console.warn(
                                "[AppYa/oauth] Authorization denied:",
                                result.error,
                            );
                            resolve({ success: false, error: result.error });
                        } else if (result?.access_token) {
                            this.storage.saveToken(result);
                            console.log(
                                "[AppYa/oauth] Token stored securely via main process",
                            );
                            resolve({
                                success: true,
                                expiresAt:
                                    result.obtained_at +
                                    result.expires_in * 1000,
                            });
                        } else {
                            resolve({
                                success: false,
                                error: "No token in callback",
                            });
                        }

                        setTimeout(() => {
                            try {
                                if (!authWin.isDestroyed()) authWin.close();
                            } catch (_) { }
                        }, 100);
                    }
                } catch (e) {
                    // Ignore invalid URLs
                }
            };

            authWin.webContents.on("will-navigate", (event, navigationUrl) => {
                handleUrl(navigationUrl);
            });

            authWin.webContents.on("will-redirect", (event, redirectUrl) => {
                handleUrl(redirectUrl);
            });

            authWin.webContents.on("did-navigate", (event, navigatedUrl) => {
                handleUrl(navigatedUrl);
            });

            authWin.on("closed", () => {
                cleanup();
                if (!resolved) {
                    resolved = true;
                    resolve({ success: false, error: "Window closed by user" });
                }
            });

            authWin.loadURL(OAUTH_URL).catch((err) => {
                if (!resolved) {
                    resolved = true;
                    cleanup();
                    try {
                        if (!authWin.isDestroyed()) authWin.close();
                    } catch (_) { }
                    resolve({ success: false, error: err.message });
                }
            });
        });
    }
}

module.exports = {
    DesktopOAuthFlow,
    parseOAuthHash,
    OAUTH_CLIENT_ID,
    OAUTH_REDIRECT_URI,
    OAUTH_URL,
};
