const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
function load(relative) {
	vm.runInThisContext(fs.readFileSync(path.join(root, relative), "utf8"), {
		filename: path.join(root, relative),
	});
}

describe("AppYa shared media core", () => {
	test("sanitizes names and normalizes only valid entities and HTTP media", () => {
		globalThis.appYaCore = {};
		load("js/core/sources.js");
		load("js/generated/source-catalog.js");
		load("js/core/url-policy.js");
		load("js/core/media.js");
		load("js/sites/youtube/media.js");
		const core = globalThis.appYaCore;
		assert.equal(
			core.sanitizeFilename(' Artist:/ "Song"? '),
			"Artist Song",
		);
		const entity = core.normalizeMediaEntity({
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
							kind: "video",
							url: "https://r.googlevideo.com/videoplayback",
							ext: "mp4",
						},
						{ kind: "video", url: "javascript:alert(1)" },
					],
				},
			],
		});
		assert.equal(entity.items[0].representations.length, 1);
		assert.equal(
			core.normalizeMediaEntity({
				source: "unknown",
				type: "video",
				id: "x",
				pageUrl: "https://x.test",
				items: [],
			}),
			null,
		);
		assert.equal(
			core.validateDownloadTask({
				source: "youtube",
				entityId: "x",
				kind: "video",
				url: "file:///secret",
				pageUrl: "https://www.youtube.com/watch?v=abcdefghijk",
				filename: "x.mp4",
			}),
			null,
		);
	});

	test("detects site accurately from url", () => {
		load("js/core/sources.js");
		load("js/generated/source-catalog.js");
		load("js/core/url-policy.js");
		load("js/core/runtime.js");
		load("js/sites/youtube/media.js");
		load("js/sites/instagram/media.js");
		load("js/sites/yandex/media.js");
		assert.equal(
			globalThis.appYaCore.detectSiteFromUrl(
				"https://www.youtube.com/watch?v=abcdefghijk",
			),
			"youtube",
		);
		assert.equal(
			globalThis.appYaCore.detectSiteFromUrl(
				"https://m.youtube.com/watch?v=abcdefghijk",
			),
			"youtube",
		);
		assert.equal(
			globalThis.appYaCore.detectSiteFromUrl("https://music.yandex.ru/"),
			"yandex",
		);
		assert.equal(
			globalThis.appYaCore.detectSiteFromUrl(
				"https://www.instagram.com/",
			),
			"instagram",
		);
	});
});

describe("YouTube adapter", () => {
	test("selects watch and Shorts surfaces and extracts video ids", () => {
		globalThis.appYaCore = {};
		globalThis.appYaSites = {};
		globalThis.appYa = {
			icons: { get: (name) => `<svg data-icon="${name}"></svg>` },
		};
		delete globalThis.document;
		load("js/core/sources.js");
		load("js/generated/source-catalog.js");
		load("js/core/url-policy.js");
		load("js/core/media.js");
		load("js/core/download-runner.js");
		load("js/extension/download-output.js");
		load("js/core/job-state.js");
		load("js/core/format-planner.js");
		load("js/core/filename-builder.js");
		load("js/core/download-planner.js");
		load("js/core/media-session.js");
		load("js/extension/content-client.js");
		load("js/core/ui.js");
		load("js/core/runtime.js");
		load("js/sites/youtube/media.js");
		load("js/sites/youtube/main.js");
		load("js/sites/youtube/content.js");
		const adapter = globalThis.appYaSites.youtube;
		assert.equal(
			adapter.getVideoId(
				new URL("https://www.youtube.com/watch?v=abcdefghijk"),
			),
			"abcdefghijk",
		);
		assert.equal(
			adapter.getSurface(
				new URL("https://www.youtube.com/watch?v=abcdefghijk"),
			),
			"watch",
		);
		assert.equal(
			adapter.getVideoId(
				new URL("https://www.youtube.com/shorts/12345678901"),
			),
			"12345678901",
		);
		assert.equal(
			adapter.getSurface(
				new URL("https://www.youtube.com/shorts/12345678901"),
			),
			"shorts",
		);
		assert.equal(
			adapter.getVideoId(new URL("https://www.youtube.com/")),
			null,
		);
	});

	test("resolver returns direct single-file formats and excludes ciphered and protected formats", async () => {
		const restore = {
			location: globalThis.location,
			ytInitialPlayerResponse: globalThis.ytInitialPlayerResponse,
			document: globalThis.document,
			fetch: globalThis.fetch,
		};
		globalThis.location = new URL(
			"https://www.youtube.com/watch?v=abcdefghijk",
		);
		globalThis.ytInitialPlayerResponse = {
			playabilityStatus: { status: "OK" },
			videoDetails: {
				videoId: "abcdefghijk",
				title: "Title",
				author: "Artist",
				thumbnail: {
					thumbnails: [
						{
							url: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
						},
					],
				},
			},
			streamingData: {
				formats: [
					{
						url: "https://r.googlevideo.com/videoplayback?id=1",
						mimeType: 'video/mp4; codecs="avc1.640028, mp4a.40.2"',
						height: 1080,
					},
					{
						signatureCipher: "s=hidden",
						mimeType: 'video/mp4; codecs="avc1,mp4a"',
					},
					{
						url: "https://evil.example/file.mp4",
						mimeType: 'video/mp4; codecs="avc1,mp4a"',
					},
				],
				adaptiveFormats: [
					{
						url: "https://r.googlevideo.com/audio",
						mimeType: 'audio/mp4; codecs="mp4a.40.2"',
					},
				],
			},
		};
		globalThis.document = { querySelector: () => null };
		// This unit test verifies local player-response filtering only. Innertube fallback
		// is covered separately and must not leak a real network request here.
		globalThis.fetch = undefined;
		const result =
			await globalThis.appYaSites.youtube.resolvePageData("abcdefghijk");
		assert.equal(result.entity.items[0].representations.length, 1);
		assert.equal(result.entity.items[0].representations[0].height, 1080);
		assert.match(result.entity.thumbnail, /^https:\/\/i\.ytimg\.com\//);
		assert.equal(
			result.entity.metadata.adaptiveFormats[0].requiresMerge,
			true,
		);
		assert.equal(
			(await globalThis.appYaSites.youtube.resolvePageData("12345678901"))
				.error,
			"video-changed",
		);
		globalThis.ytInitialPlayerResponse.streamingData.drmFamilies = [
			"widevine",
		];
		assert.equal(
			(await globalThis.appYaSites.youtube.resolvePageData("abcdefghijk"))
				.error,
			"protected-media",
		);
		Object.assign(globalThis, restore);
	});

	test("thumbnail check chooses the largest image that really loads", async () => {
		const previousImage = globalThis.Image;
		let inFlight = 0;
		let peakInFlight = 0;
		globalThis.Image = class {
			set src(url) {
				inFlight++;
				peakInFlight = Math.max(peakInFlight, inFlight);
				this.naturalWidth = url.includes("maxres")
					? 120
					: url.includes("sddefault")
						? 640
						: 320;
				this.naturalHeight = url.includes("maxres")
					? 90
					: url.includes("sddefault")
						? 480
						: 180;
				queueMicrotask(() => {
					inFlight--;
					this.onload();
				});
			}
		};
		try {
			const entity = {
				thumbnails: [
					{ url: "https://i.ytimg.com/maxres.jpg" },
					{ url: "https://i.ytimg.com/hqdefault.jpg" },
					{ url: "https://i.ytimg.com/sddefault.jpg" },
				],
			};
			await globalThis.appYaSites.youtube.verifyThumbnails(entity);
			assert.equal(
				entity.bestThumbnail.url,
				"https://i.ytimg.com/sddefault.jpg",
			);
			assert.equal(entity.bestThumbnail.width, 640);
			assert.equal(entity.bestThumbnail.verified, true);
			assert.equal(peakInFlight, 1, "thumbnail candidates load serially");
		} finally {
			globalThis.Image = previousImage;
		}
	});

	test("injects one video and thumbnail action and updates them across SPA video changes", async () => {
		class Button {
			constructor() {
				this.dataset = {};
				this.attributes = {};
				this.listeners = {};
				this.className = "";
				this.disabled = false;
				this.parentNode = null;
			}
			setAttribute(key, value) {
				this.attributes[key] = String(value);
				if (key.startsWith("data-"))
					this.dataset[
						key
							.slice(5)
							.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
					] = String(value);
			}
			addEventListener(name, fn) {
				this.listeners[name] = fn;
			}
			remove() {
				if (this.parentNode)
					this.parentNode.children = this.parentNode.children.filter(
						(x) => x !== this,
					);
			}
			async click() {
				await this.listeners.click({
					preventDefault() {},
					stopPropagation() {},
				});
			}
		}
		const actionRoot = {
			children: [],
			appendChild(button) {
				if (button.parentNode)
					button.parentNode.children =
						button.parentNode.children.filter((x) => x !== button);
				this.children.push(button);
				button.parentNode = this;
			},
		};
		globalThis.document = {
			querySelector: () => actionRoot,
			querySelectorAll: (selector) =>
				actionRoot.children.filter(
					(button) =>
						selector.includes('^="youtube-"') ||
						selector.includes(button.dataset.appyaDownload),
				),
			createElement: () => new Button(),
		};
		const tasks = [];
		const resolves = [];
		globalThis.chrome = {
			runtime: {
				sendMessage: async (message) =>
					message.action === "appya.media.resolve"
						? (resolves.push(message.data.videoId), {
								success: true,
								entity: {
									source: "youtube",
									type: "video",
									id: globalThis.appYaSites.youtube.getVideoId(),
									pageUrl: globalThis.location.href,
									title: "Title",
									author: "Artist",
									items: [
										{
											id: `${globalThis.appYaSites.youtube.getVideoId()}:0`,
											index: 0,
											kind: "video",
											representations: [
												{
													kind: "video",
													url: "https://r.googlevideo.com/videoplayback",
													mime: "video/mp4",
													ext: "mp4",
													height: 720,
													hasAudio: true,
													hasVideo: true,
												},
											],
										},
									],
								},
							})
						: message.action === "appya.media.job.get"
							? { success: true, job: null }
							: (tasks.push(message.data), { success: true }),
			},
		};
		globalThis.location = new URL(
			"https://www.youtube.com/watch?v=abcdefghijk",
		);
		const adapter = globalThis.appYaSites.youtube;
		adapter.syncUi();
		adapter.syncUi();
		assert.equal(resolves.length, 0, "ordinary viewing does not resolve formats");
		assert.equal(actionRoot.children.length, 2);
		assert.equal(
			actionRoot.children.filter(
				(b) => b.dataset.appyaDownload === "youtube-video",
			).length,
			1,
		);
		assert.equal(
			actionRoot.children.find(
				(b) => b.dataset.appyaDownload === "youtube-video",
			).disabled,
			false,
			"an early click must remain available while resolving",
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(
			actionRoot.children.find(
				(b) => b.dataset.appyaDownload === "youtube-video",
			).disabled,
			false,
		);
		await actionRoot.children
			.find((b) => b.dataset.appyaDownload === "youtube-video")
			.click();
		await adapter.intentKickPromise;
		assert.deepEqual(resolves, ["abcdefghijk"]);
		assert.equal(actionRoot.children[0].dataset.videoId, "abcdefghijk");
		globalThis.location = new URL(
			"https://www.youtube.com/watch?v=12345678901",
		);
		adapter.syncUi();
		assert.ok(
			actionRoot.children.every(
				(b) => b.dataset.videoId === "12345678901",
			),
		);
		assert.equal(
			adapter.currentEntity,
			null,
			"old video metadata must be invalidated immediately",
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await actionRoot.children
			.find((b) => b.dataset.appyaDownload === "youtube-video")
			.click();
		await adapter.intentKickPromise;
		assert.deepEqual(
			tasks.map((task) => task.entityId),
			["abcdefghijk", "12345678901"],
		);
		globalThis.location = new URL("https://www.youtube.com/");
		adapter.syncUi();
		assert.equal(
			actionRoot.children.length,
			0,
			"buttons must disappear outside a video page",
		);
	});

	test("finds a semantic watch action fallback and keeps the active video context", async () => {
		const adapter = globalThis.appYaSites.youtube;
		globalThis.location = new URL(
			"https://m.youtube.com/watch?v=abcdefghijk",
		);
		const queries = [];
		const target = {};
		globalThis.document = {
			querySelector(selector) {
				queries.push(selector);
				return selector === "ytd-watch-metadata ytd-menu-renderer"
					? target
					: null;
			},
		};
		assert.equal(adapter.matchesLocation(globalThis.location), true);
		assert.equal(adapter.getVideoId(), "abcdefghijk");
		assert.equal(adapter.findYoutubeActionContainer("watch"), target);
		assert.ok(
			queries.includes("ytd-watch-metadata #top-level-buttons-computed"),
		);
	});

	test("runtime and resolver contain no polling, eval, or dynamic code construction", () => {
		const files = ["js/core/runtime.js", "js/sites/youtube/content.js"];
		for (const file of files) {
			const source = fs.readFileSync(path.join(root, file), "utf8");
			assert.doesNotMatch(source, /\bsetInterval\s*\(/);
			assert.doesNotMatch(source, /\beval\s*\(|\bnew\s+Function\b/);
		}
		const manifest = JSON.parse(
			fs.readFileSync(path.join(root, "manifest.json"), "utf8"),
		);
		const youtubePermissions = manifest.host_permissions.filter(
			(permission) => permission.includes("youtube"),
		);
		assert.equal(youtubePermissions.length, 3);
		assert.ok(youtubePermissions.includes("https://www.youtube.com/*"));
		assert.ok(youtubePermissions.includes("https://youtube.com/*"));
		assert.ok(youtubePermissions.includes("https://m.youtube.com/*"));
		assert.equal(
			youtubePermissions.some((permission) =>
				/^https:\/\/\*\./.test(permission),
			),
			false,
		);
		for (const name of ["manifest.json", "manifest_Firefox.json"]) {
			const candidate = JSON.parse(
				fs.readFileSync(path.join(root, name), "utf8"),
			);
			const youtubeScript = candidate.content_scripts.find((script) =>
				script.js.includes("js/sites/youtube/content.js"),
			);
			assert.ok(youtubeScript, `${name} must load the YouTube adapter`);
			for (const host of [
				"youtube.com",
				"www.youtube.com",
				"m.youtube.com",
			]) {
				assert.ok(
					youtubeScript.matches.includes(`https://${host}/*`),
					`${name} lacks ${host}`,
				);
			}
		}
	});

	test("one lifecycle observer batches mutations and resyncs after a route change", () => {
		let observers = 0;
		let frames = 0;
		let pendingFrame;
		const syncs = [];
		const oldObserver = globalThis.MutationObserver;
		const oldRaf = globalThis.requestAnimationFrame;
		const oldCancel = globalThis.cancelAnimationFrame;
		const oldDocument = globalThis.document;
		const oldLocation = globalThis.location;
		globalThis.document = {
			documentElement: {},
			addEventListener() {},
			removeEventListener() {},
		};
		globalThis.location = new URL(
			"https://www.youtube.com/watch?v=abcdefghijk",
		);
		globalThis.MutationObserver = class {
			constructor(callback) {
				observers++;
				this.callback = callback;
			}
			observe() {}
			disconnect() {}
		};
		globalThis.requestAnimationFrame = (callback) => {
			frames++;
			pendingFrame = callback;
			return frames;
		};
		globalThis.cancelAnimationFrame = () => {};
		const runtime = globalThis.appYaCore.startSiteRuntime({
			adapter: { syncUi: (state) => syncs.push(state) },
		});
		runtime.schedule();
		runtime.schedule();
		assert.equal(observers, 1);
		assert.equal(frames, 1);
		pendingFrame();
		assert.equal(syncs[0].routeChanged, false);
		globalThis.location = new URL(
			"https://www.youtube.com/watch?v=12345678901",
		);
		runtime.schedule();
		pendingFrame();
		assert.equal(syncs[1].routeChanged, true);
		runtime.cleanup();
		globalThis.MutationObserver = oldObserver;
		globalThis.requestAnimationFrame = oldRaf;
		globalThis.cancelAnimationFrame = oldCancel;
		globalThis.document = oldDocument;
		globalThis.location = oldLocation;
	});

	test("download message handler rejects untrusted URLs and origins", () => {
		globalThis.appYaCore = globalThis.appYaCore || {};
		globalThis.downloadManager = {
			enqueue() {
				throw new Error("must not enqueue");
			},
		};
		globalThis.appYaSites = { youtube: { resolvePageData() {} } };
		load("js/background/dispatcher.js");
		let response;
		globalThis.messageRouter.handle(
			{
				action: "appya.media.download",
				data: {
					source: "youtube",
					entityId: "abcdefghijk",
					kind: "video",
					url: "javascript:alert(1)",
					pageUrl: "https://www.youtube.com/watch?v=abcdefghijk",
					filename: "video.mp4",
				},
			},
			{ tab: { url: "https://www.youtube.com/watch?v=abcdefghijk" } },
			(value) => {
				response = value;
			},
		);
		assert.equal(response.success, false);
	});

	test("direct media tasks enter the existing shared queue and deduplicate", () => {
		load("js/core/download-queue.js");
		load("js/background/download-manager.js");
		const manager = globalThis.downloadManager;
		manager.processQueue = () => {};
		const task = {
			source: "youtube",
			entityId: "abcdefghijk",
			kind: "video",
			url: "https://r.googlevideo.com/videoplayback",
			pageUrl: "https://www.youtube.com/watch?v=abcdefghijk",
			filename: "Artist - Video.mp4",
		};
		assert.equal(manager.enqueue(task), 1);
		assert.equal(manager.enqueue(task), 0);
		assert.equal(manager.queue.length, 1);
		assert.equal(manager.queue[0].request.source, "youtube");
	});
});
