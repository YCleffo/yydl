const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("YouTube content runtime answers page context and popup download through the shared task", async () => {
	const root = path.resolve(__dirname, "..");
	const location = new URL("https://www.youtube.com/watch?v=abcdefghijk");
	const entity = {
		source: "youtube",
		type: "video",
		id: "abcdefghijk",
		pageUrl: location.href,
		title: "Video",
		author: "Author",
		thumbnail: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
		items: [
			{
				id: "abcdefghijk:0",
				index: 0,
				kind: "video",
				representations: [
					{
						id: "22",
						kind: "video",
						url: "https://r.googlevideo.com/videoplayback?itag=22",
						mime: "video/mp4",
						ext: "mp4",
						height: 720,
						quality: "720p",
						hasAudio: true,
						hasVideo: true,
					},
					{
						id: "18",
						kind: "video",
						url: "https://r.googlevideo.com/videoplayback?itag=18",
						mime: "video/mp4",
						ext: "mp4",
						height: 360,
						quality: "360p",
						hasAudio: true,
						hasVideo: true,
					},
				],
			},
		],
	};
	const tasks = [];
	let listener;
	const chrome = {
		runtime: {
			onMessage: {
				addListener(fn) {
					listener = fn;
				},
			},
			async sendMessage(message) {
				if (message.action === "appya.media.resolve")
					return { success: true, entity };
				if (message.action === "appya.media.download") {
					tasks.push(message.data);
					return { success: true };
				}
				return null;
			},
		},
	};
	const document = {
		documentElement: {},
		querySelector: () => null,
		querySelectorAll: () => [],
		addEventListener() {},
	};
	const context = vm.createContext({
		location,
		document,
		chrome,
		URL,
		Date,
		console,
		MutationObserver: class {
			observe() {}
			disconnect() {}
		},
		requestAnimationFrame: () => 1,
		cancelAnimationFrame() {},
		addEventListener() {},
		removeEventListener() {},
		appYa: { icons: { get: () => "" } },
	});
	for (const file of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/core/job-state.js",
		"js/core/format-planner.js",
		"js/core/filename-builder.js",
		"js/core/download-planner.js",
		"js/core/media-session.js",
		"js/extension/content-client.js",
		"js/core/download-runner.js",
		"js/extension/download-output.js",
		"ui/injected/actions.js",
		"js/core/runtime.js",
		"js/sites/youtube/media.js",
		"js/sites/youtube/main.js",
		"ui/injected/youtube/controls.js",
		"js/sites/youtube/content.js",
	]) {
		vm.runInContext(
			fs.readFileSync(path.join(root, file), "utf8"),
			context,
			{ filename: file },
		);
	}
	assert.equal(context.__appYaYoutubeRuntime.adapter.id, "youtube");
	const ask = (message) =>
		new Promise((resolve) => listener(message, {}, resolve));
	const early = await ask({
		action: "appya.download-current-media",
		kind: "video",
	});
	assert.equal(
		early.pending,
		true,
		"click intent must be saved while the resolver runs",
	);
	const page = await ask({ action: "appya.get-page-context" });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(
		tasks.length,
		1,
		"saved click starts its download when media is ready",
	);
	assert.equal(page.source, "youtube");
	assert.equal(page.entity.id, "abcdefghijk");
	assert.equal(page.capabilities.downloadVideo, true);
	assert.equal(page.capabilities.requiresAuth, false);
	const result = await ask({
		action: "appya.download-current-media",
		kind: "video",
	});
	assert.equal(result.success, true);
	assert.equal(tasks.length, 2);
	assert.equal(tasks[0].entityId, "abcdefghijk");
	assert.equal(tasks[0].source, "youtube");
	assert.equal(tasks[0].formatId, "22");
	assert.equal(
		(await ask({ action: "appya.set-youtube-quality", formatId: "18" }))
			.success,
		true,
	);
	await ask({ action: "appya.download-current-media", kind: "video" });
	assert.equal(tasks[2].formatId, "18");
});

test("YouTube background resolver is available in the service worker without content globals", async () => {
	const root = path.resolve(__dirname, "..");
	const youtubeSource = { matchesLocation: (url) => url.hostname === "www.youtube.com" };
	let injectedFunction = null;
	const injections = [];
	const entity = {
		source: "youtube",
		type: "video",
		id: "abcdefghijk",
		pageUrl: "https://www.youtube.com/watch?v=abcdefghijk",
		items: [
			{
				id: "abcdefghijk:0",
				index: 0,
				kind: "video",
				representations: [
					{
						id: "18",
						kind: "video",
						url: "https://r.googlevideo.com/videoplayback?itag=18",
					},
				],
			},
		],
		metadata: {
			adaptiveFormats: [
				{
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=137",
				},
				{
					kind: "audio",
					url: "https://r.googlevideo.com/videoplayback?itag=140",
				},
			],
		},
	};
	const context = vm.createContext({
		URL,
		console,
		setTimeout,
		clearTimeout,
		appYaCore: {
			normalizeMediaEntity: (value) => value,
			sources: {
				get(id) {
					return id === "youtube" ? youtubeSource : null;
				},
			},
		},
		chrome: {
			scripting: {
				async executeScript(options) {
					injections.push(options);
					if (options.files) return [];
					injectedFunction = options.func;
					return [{ result: { entity } }];
				},
			},
		},
	});
	for (const file of [
		"js/core/format-planner.js",
		"js/sites/youtube/media.js",
		"js/sites/youtube/main.js",
		"js/background/response-timeout.js",
		"js/background/dispatcher.js",
		"js/sites/youtube/background.js",
	]) {
		vm.runInContext(
			fs.readFileSync(path.join(root, file), "utf8"),
			context,
			{ filename: file },
		);
	}
	assert.equal(typeof context.appYaYoutubeResolvePageData, "function");
	assert.equal(
		context.appYaSites,
		undefined,
		"worker must not rely on content-script globals",
	);
	const result = await new Promise((resolve) => {
		const keepChannelOpen = context.messageRouter.handle(
			{ action: "appya.media.resolve", data: { source: "youtube", videoId: "abcdefghijk" } },
			{ tab: { id: 7, url: entity.pageUrl } },
			resolve,
		);
		assert.equal(
			keepChannelOpen,
			true,
			"Chrome must receive a synchronous true to keep sendResponse open",
		);
	});
	assert.equal(injectedFunction, context.appYaYoutubeResolvePageData);
	assert.equal(injections[0].world, "MAIN");
	assert.deepEqual(Array.from(injections[0].files), [
		"js/sites/youtube/media.js",
	]);
	assert.equal(injections[1].world, "MAIN");
	assert.equal(injections.length, 2);
	assert.equal(result.success, true);
	assert.equal(result.entity.id, "abcdefghijk");
});

test("YouTube page resolver uses the shared media component in MAIN world", async () => {
	const root = path.resolve(__dirname, "..");
	const videoId = "abcdefghijk";
	const player = {
		videoDetails: { videoId, title: "Video", author: "Author" },
		streamingData: {
			formats: [
				{
					itag: 18,
					mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
					url: "https://r.googlevideo.com/videoplayback?itag=18",
					height: 360,
					qualityLabel: "360p",
				},
			],
		},
	};
	const page = vm.createContext({
		URL,
		location: new URL(`https://www.youtube.com/watch?v=${videoId}`),
		document: {
			querySelector: (selector) =>
				selector === ".html5-video-player"
					? { getPlayerResponse: () => player }
					: null,
			getElementById: () => null,
			scripts: [],
		},
	});
	const mainCode = fs.readFileSync(
		path.join(root, "js/sites/youtube/main.js"),
		"utf8",
	);
	vm.runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/media.js"), "utf8"),
		page,
	);
	vm.runInContext(mainCode, page);
	const result = await page.appYaYoutubeResolvePageData(videoId);
	assert.equal(result.entity.items[0].representations[0].id, "18");
});

test("YouTube resolves a direct format in the page when worker requests get 403", async () => {
	const root = path.resolve(__dirname, "..");
	const videoId = "CqDmoDqaboc";
	const url = `https://www.youtube.com/watch?v=${videoId}`;
	const directUrl = "https://r.googlevideo.com/videoplayback?itag=18";

	let pageRequests = 0;
	let workerRequests = 0;
	const page = vm.createContext({
		URL,
		location: new URL(url),
		console: { warn() {} },
		setTimeout,
		clearTimeout,
		AbortController,
		document: {
			querySelector(selector) {
				return selector === ".html5-video-player"
					? {
							getPlayerResponse: () => ({
								videoDetails: {
									videoId,
									title: "Video",
									author: "Author",
								},
								streamingData: {
									adaptiveFormats: [
										{
											itag: 137,
											mimeType:
												'video/mp4; codecs="avc1.640028"',
										},
									],
								},
							}),
						}
					: null;
			},
			getElementById: () => null,
			scripts: [],
		},
		async fetch(_url, options) {
			pageRequests++;
			assert.equal(options.credentials, "same-origin");
			const client = JSON.parse(options.body).context.client.clientName;
			if (client !== "ANDROID") return { ok: false, status: 403 };
			return {
				ok: true,
				json: async () => ({
					playabilityStatus: { status: "OK" },
					videoDetails: { videoId, title: "Video", author: "Author" },
					streamingData: {
						formats: [
							{
								itag: 18,
								mimeType:
									'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
								url: directUrl,
								height: 360,
								qualityLabel: "360p",
							},
						],
					},
				}),
			};
		},
	});
	const worker = vm.createContext({
		URL,
		console,
		setTimeout,
		clearTimeout,
		fetch: async () => {
			workerRequests++;
			return { ok: false, status: 403 };
		},
		chrome: {
			scripting: {
				async executeScript(options) {
					if (options.files) {
						vm.runInContext(
							fs.readFileSync(
								path.join(root, options.files[0]),
								"utf8",
							),
							page,
						);
						return [];
					}
					page.__args = options.args;
					return [
						{
							result: await vm.runInContext(
								`(${options.func.toString()})(...__args)`,
								page,
							),
						},
					];
				},
			},
		},
	});
	for (const file of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/core/format-planner.js",
		"js/sites/youtube/media.js",
		"js/sites/youtube/main.js",
		"js/background/response-timeout.js",
		"js/background/dispatcher.js",
		"js/sites/youtube/background.js",
	])
		vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), worker);
	const result = await new Promise((resolve) =>
		worker.messageRouter.handle(
			{ action: "appya.media.resolve", data: { source: "youtube", videoId } },
			{ tab: { id: 7, url } },
			resolve,
		),
	);
	assert.equal(result.success, true);
	assert.equal(result.entity.items[0].representations[0].url, directUrl);
	assert.equal(result.entity.items[0].representations[0].hasAudio, true);
	assert.ok(pageRequests > 0);
	assert.equal(workerRequests, 0);
});
