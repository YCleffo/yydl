const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

function session(status = 200, statusForUrl = () => status, payload = (_url, result) => ({ result })) {
	const listeners = new Map();
	const requests = [];
	const results = [];
	const window = {
		addEventListener(name, fn) {
			listeners.set(name, fn);
		},
		dispatchEvent(event) {
			results.push(event.detail);
		},
	};
	const context = vm.createContext({
		window,
		URL,
		URLSearchParams,
		TextEncoder,
		crypto: webcrypto,
		Date,
		AbortController,
		setTimeout,
		clearTimeout,
		CustomEvent: class {
			constructor(_name, options) {
				this.detail = options.detail;
			}
		},
		btoa: (value) => Buffer.from(value, "binary").toString("base64"),
		fetch: async (url, options) => {
			requests.push({ url: String(url), options });
			const result = String(url).includes("get-file-info")
				? {
						downloadInfo: {
							url: "https://storage.yandex.net/media.mp3",
						},
					}
				: [
						{
							id: "123",
							title: "Song",
							artists: [{ name: "Artist" }],
							albums: [
								{
									title: "Album",
									coverUri: "avatars.yandex.net/%%",
								},
							],
						},
					];
			const responseStatus = statusForUrl(String(url));
			return {
				status: responseStatus,
				ok: responseStatus === 200,
				json: async () => payload(String(url), result),
			};
		},
	});
	for (const file of ["download-common.js", "track-request.js", "session-request.js"])
		vm.runInContext(read(`js/sites/yandex/${file}`), context);
	return { listeners, requests, results, context };
}

test("resolver uses browser site session and returns only media fields", async () => {
	const h = session();
	await h.listeners.get("appYa:site-request")({
		detail: {
			requestId: "req-1",
			type: "resolve",
			trackId: "123",
			settings: { audioQuality: "hq" },
		},
	});
	assert.equal(h.results[0].result.trackinfo.title, "Song");
	assert.equal(
		h.results[0].result.download,
		"https://storage.yandex.net/media.mp3",
	);
	assert.equal(h.requests.length, 2);
	for (const request of h.requests) {
		assert.equal(request.options.credentials, "include");
		assert.equal(
			JSON.stringify(request.options).includes("Authorization"),
			false,
		);
	}
	assert.equal(JSON.stringify(h.results).includes("profile"), false);
	assert.equal(JSON.stringify(h.results).includes("token"), false);
});

test("the browser and Desktop use the same track requests, metadata and file names", async (t) => {
	const { YandexMusicApi } = require("../desktop/mod/api.js");
	const rules = require("../js/sites/yandex/download-common.js");
	require("../js/core/media.js");
	require("../js/core/filename-builder.js");
	t.mock.method(Date, "now", () => 1700000000000);
	const track = {
		id: 123, title: "Song", artists: [{ name: "Artist" }, { name: "Guest" }],
		albums: [{ title: "Album", year: 2020, genre: "pop", trackCount: 12, trackPosition: { index: 2 } }],
	};
	for (const [quality, requested, actual, ext] of [
		["standard", "lq", "mp3", ".mp3"],
		["high", "nq", "mp3", ".mp3"],
		["lossless", "lossless", "flac", ".flac"],
		["lossless", "lossless", "mp3", ".mp3"],
	]) {
		const settings = { audioQuality: quality, numberingTracks: true };
		const payload = (url) => ({ result: url.includes("get-file-info")
			? { downloadInfo: { codec: actual, url: "https://storage.yandex.net/media" } }
			: [track] });
		const browser = session(200, () => 200, payload);
		await browser.listeners.get("appYa:site-request")({
			detail: { requestId: "track", type: "resolve", trackId: "123", settings },
		});
		const web = browser.results[0].result;
		const desktop = new YandexMusicApi("local-test");
		const requests = [];
		desktop._fetchWithRetry = async (url) => {
			requests.push(url);
			return { ok: true, data: payload(url) };
		};
		const media = await desktop.getFileInfo("123", quality);
		const info = await desktop.getTrackInfo("123");
		assert.deepEqual(requests, browser.requests.map((request) => request.url));
		assert.equal(new URL(requests[0]).searchParams.get("quality"), requested);
		assert.equal(web.coverUrl, null);
		assert.equal(web.codec, actual);
		const desktopFile = rules.trackFile(info, media.codec, settings, "album");
		const browserFile = browser.context.appYaYandexDownload.trackFile(web.trackinfo, web.codec, settings, "album");
		assert.deepEqual(desktopFile, structuredClone(browserFile));
		assert.equal(desktopFile.coverUrl, "");
		assert.equal(desktopFile.metadata.trackNumber, 2);
		assert.equal(globalThis.appYaCore.buildMediaPath(desktopFile), "02. Artist, Guest - Song" + ext);
		assert.equal(globalThis.appYaCore.buildMediaPath(rules.trackFile(info, media.codec, settings, "playlist")),
			"Artist, Guest - Song" + ext);
	}
});

test("album and playlist order comes from the API in Desktop, while the page removes repeated rows", async () => {
	const { YandexMusicApi } = require("../desktop/mod/api.js");
	const rules = require("../js/sites/yandex/download-common.js");
	const api = new YandexMusicApi("local-test");
	const items = [{ id: 1 }, { track: { id: "2" } }, { id: 1 }];
	api._fetchWithRetry = async () => ({ ok: true, data: { result: { volumes: [items.slice(0, 2), items.slice(2)], tracks: items } } });
	assert.deepEqual((await api.getAlbum(3)).authoritativeTrackIds, ["1", "2", "1"]);
	assert.deepEqual((await api.getPlaylist("owner", 4)).authoritativeTrackIds, ["1", "2", "1"]);
	assert.deepEqual(rules.collectionTrackIds(items), ["1", "2"]);
});

test("Yandex keeps the returned codec and distinguishes unavailable tracks from preview-only tracks", async () => {
	for (const [file, expected] of [
		[{ downloadInfo: { codec: "mp3", url: "https://storage.yandex.net/media.mp3" } }, null],
		[{ preview: true, downloadInfo: { url: "https://storage.yandex.net/media.mp3" } }, "TRACK_PREVIEW_ONLY"],
		[{}, "TRACK_UNAVAILABLE"],
	]) {
		const h = session(200, () => 200, (url, result) => ({ result: url.includes("get-file-info") ? file : result }));
		await h.listeners.get("appYa:site-request")({ detail: {
			requestId: "file-info", type: "resolve", trackId: "123", settings: { audioQuality: "lossless" },
		} });
		assert.equal(h.results[0].code, expected);
		const { YandexMusicApi } = require("../desktop/mod/api.js");
		const api = new YandexMusicApi("local-test");
		api._fetchWithRetry = async () => ({ ok: true, data: { result: file } });
		if (expected) await assert.rejects(api.getFileInfo("123"), { code: expected });
		else assert.equal((await api.getFileInfo("123")).codec, h.results[0].result.codec);
	}
});

test("isolated content reaches page session through the message bridge", async () => {
	const h = session();
	const posted = [];
	h.context.location = { origin: "https://music.yandex.ru" };
	h.context.window.postMessage = (message) => posted.push(message);
	await h.listeners.get("message")({
		source: h.context.window,
		origin: "https://music.yandex.ru",
		data: {
			source: "appya-yandex-content",
			type: "site-request",
			operation: "resolve",
			requestId: "req-message",
			trackId: "123",
			settings: {},
		},
	});
	assert.equal(posted[0].source, "appya-yandex-page");
	assert.equal(posted[0].result.trackinfo.id, "123");
	assert.equal(posted[0].code, null);
});

test("playing track info is reduced to media metadata before page storage", async () => {
	const h = session();
	await h.listeners.get("appYa:track-info-request")({
		detail: {
			requestId: "playing-123",
			trackId: "123",
		},
	});
	const reply = h.results.find((entry) => entry.requestId === "playing-123");
	assert.equal(JSON.parse(reply.value).trackinfo.title, "Song");
	assert.equal(reply.value.includes("profile"), false);
	assert.equal(reply.value.includes("token"), false);
});

test("playing track keeps title and cover when optional credits request fails", async () => {
	const h = session(200, (url) => (url.includes("/credits/") ? 403 : 200));
	await h.listeners.get("appYa:track-info-request")({
		detail: {
			requestId: "playing-without-credits",
			trackId: "123",
		},
	});
	const reply = h.results.find(
		(entry) => entry.requestId === "playing-without-credits",
	);
	const track = JSON.parse(reply.value).trackinfo;
	assert.equal(track.title, "Song");
	assert.equal(track.albums[0].coverUri, "avatars.yandex.net/%%");
	assert.equal(track.credits.length, 0);
});

test("missing site session returns normalized login error", async () => {
	const h = session(401);
	await h.listeners.get("appYa:site-request")({
		detail: {
			requestId: "req-2",
			type: "resolve",
			trackId: "123",
			settings: {},
		},
	});
	assert.equal(h.results[0].code, "SITE_LOGIN_REQUIRED");
	assert.equal(h.results[0].result, null);
});

test("background resolver preserves login-required error from page session", async () => {
	const context = vm.createContext({
		setTimeout, clearTimeout,
		URL,
		console,
		chrome: {
			tabs: {
				sendMessage: async () => ({
					success: false,
					code: "SITE_LOGIN_REQUIRED",
				}),
			},
		},
		messageRouter: { register() {} },
	});
	for (const file of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/sites/yandex/media.js",
		"js/sites/yandex/download-common.js",
		"js/background/response-timeout.js",
		"js/sites/yandex/background.js",
	])
		vm.runInContext(read(file), context);
	await assert.rejects(
		() =>
			context.appYaCore.sources.get("yandex").resolveRequest(
				{
					resolverData: { trackId: "123" },
				},
				7,
				{},
			),
		(error) =>
			error.code === "SITE_LOGIN_REQUIRED" &&
			/Войдите в Яндекс Музыку/.test(error.message),
	);
});

test("background resolves a track with missing settings into a downloadable plan", async () => {
	const context = vm.createContext({
		setTimeout, clearTimeout,
		URL,
		console,
		chrome: {
			tabs: {
				sendMessage: async (_tab, message) => ({
					success: true,
					result: {
						download: "https://storage.yandex.net/media.mp3",
						codec: "mp3",
						trackinfo: {
							id: message.trackId,
							title: "Song",
							artists: [{ name: "Artist" }],
							albums: [
								{
									title: "Album",
									coverUri: "avatars.yandex.net/%%",
								},
							],
						},
						coverUrl: "https://avatars.yandex.net/400x400",
					},
				}),
			},
		},
		messageRouter: { register() {} },
	});
	for (const file of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/core/format-planner.js",
		"js/core/filename-builder.js",
		"js/core/download-planner.js",
		"js/sites/yandex/media.js",
		"js/sites/yandex/download-common.js",
		"js/background/response-timeout.js",
		"js/sites/yandex/background.js",
	])
		vm.runInContext(read(file), context);
	const plan = await context.appYaCore.sources.get("yandex").resolveRequest(
		{
			source: "yandex",
			entityId: "123",
			itemId: "123",
			kind: "audio",
			formatId: "default",
			pageUrl: "https://music.yandex.ru/track/123",
			resolverData: { trackId: "123", playlistName: "" },
		},
		7,
		null,
	);
	assert.equal(plan.url, "https://storage.yandex.net/media.mp3");
	assert.equal(plan.kind, "audio");
	assert.equal(plan.coverUrl, "https://avatars.yandex.net/400x400");
	assert.notEqual(plan.requireCover, true);
});

test("old credential containers are removed without reading or migration", () => {
	const removed = [];
	const context = vm.createContext({
		globalThis: {
			chrome: {
				storage: {
					local: {
						remove(keys) {
							removed.push(...keys);
						},
						get() {
							throw new Error("Credential read forbidden");
						},
						set() {
							throw new Error("Credential write forbidden");
						},
					},
				},
			},
		},
		console,
	});
	vm.runInContext(read("js/service_worker.js"), context);
	assert.ok(removed.includes("aYa_token"));
	assert.ok(removed.includes("appya.auth"));
	assert.ok(removed.includes("aYa_db"));
});

test("runtime has no extension OAuth, credential manager, or credential bridge", () => {
	const runtime = ["js", "css", "ui/components", "ui/options", "ui/popup", "ui/renderer.js"].flatMap((dir) => {
		if (dir.endsWith(".js")) return [dir];
		const visit = (folder) =>
			fs
				.readdirSync(path.join(root, folder), { withFileTypes: true })
				.flatMap((entry) =>
					entry.isDirectory()
						? visit(path.join(folder, entry.name))
						: [path.join(folder, entry.name)],
				);
		return visit(dir);
	});
	const source = runtime
		.filter((file) => /\.(js|vue|html|css)$/.test(file))
		.map((file) => read(file))
		.join("\n");
	for (const forbidden of [
		"AuthManager",
		"CredentialStore",
		"refreshToken",
		"refresh_token",
		"accessToken",
		"access_token",
		"oauth_success",
		"oauth_logout",
		"oauth.yandex.ru",
		"appYa.tokenData",
		"appya.auth.connect",
		"appya.auth.callback",
	])
		assert.equal(source.includes(forbidden), false, forbidden);
	for (const removed of [
		"js/background/auth-manager.js",
		"js/background/credential-store.js",
		"js/migrations/legacy-credentials.js",
		"js/migrations/legacy-page-auth.js",
		"js/core/auth-client.js",
		"js/core/auth-modal.js",
		"js/oauth_callback.js",
	])
		assert.equal(fs.existsSync(path.join(root, removed)), false, removed);
	assert.equal(source.includes("core.auth"), false);
	assert.equal(
		read("js/sites/yandex/main.js").includes("monitorFetchRequests"),
		false,
	);
	assert.equal(source.includes("Authorization: `OAuth"), false);
});
