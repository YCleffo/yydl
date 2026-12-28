// Request parameters are shared. The caller supplies its own session transport.
(() => {
	const API_BASE = "https://api.music.yandex.ru/";
	const SECRET_KEY = "kzqU4XhfCaY6B6JTHODeq5";
	const clientHeaders = Object.freeze({ "X-Yandex-Music-Client": "YandexMusicDesktopAppWindows/2" });

	async function webSign(secret, input) {
		const bytes = new TextEncoder();
		const key = await crypto.subtle.importKey(
			"raw",
			bytes.encode(secret),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		);
		const digest = new Uint8Array(
			await crypto.subtle.sign("HMAC", key, bytes.encode(input)),
		);
		return btoa(String.fromCharCode(...digest)).replace(/=+$/, "");
	}

	async function fileInfoPath(trackId, profile, sign = webSign) {
		const ts = String(Math.floor(Date.now() / 1000));
		const { apiQuality: quality, codec: codecs, transport: transports } = profile;
		const signature = await sign(SECRET_KEY, ts + trackId + quality + codecs + transports);
		const params = new URLSearchParams({ ts, trackId, quality, codecs, transports, sign: signature, byVectorserver: "1" });
		return "get-file-info?" + params;
	}

	const trackInfoPath = (id) => `tracks?trackIds=${id}&byVectorserver=1`;
	const creditsPath = (id) => `tracks/${id}/credits/?byVectorserver=1`;
	const requests = Object.freeze({ API_BASE, clientHeaders, fileInfoPath, trackInfoPath, creditsPath });
	if (typeof module !== "undefined" && module.exports) module.exports = { ...requests, SECRET_KEY };
	else globalThis.appYaYandexRequests = requests;
})();
