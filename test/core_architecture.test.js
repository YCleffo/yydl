const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");

function createTestCoreContext() {
	const listeners = new Map();
	const dummyWindow = {
		addEventListener(type, fn) {
			if (!listeners.has(type)) listeners.set(type, new Set());
			listeners.get(type).add(fn);
		},
		removeEventListener(type, fn) {
			listeners.get(type)?.delete(fn);
		},
		postMessage(data, targetOrigin) {
			// loopback to window listeners asynchronously
			setTimeout(() => {
				for (const fn of listeners.get("message") || []) {
					fn({ data, source: dummyWindow });
				}
			}, 0);
		},
	};

	const bodyChildren = [];
	const dummyDoc = {
		body: {
			appendChild(node) {
				bodyChildren.push(node);
				return node;
			},
			children: bodyChildren,
		},
		createElement(tag) {
			const attrs = new Map();
			let _className = "";
			const classes = new Set();
			const elListeners = new Map();
			const children = [];
			const el = {
				tagName: tag.toUpperCase(),
				dataset: {},
				style: {},
				textContent: "",
				children,
				get className() {
					return _className;
				},
				set className(val) {
					_className = String(val || "");
					classes.clear();
					for (const c of _className.split(/\s+/))
						if (c) classes.add(c);
				},
				classList: {
					add(...cls) {
						for (const c of cls) classes.add(c);
						_className = Array.from(classes).join(" ");
					},
					remove(...cls) {
						for (const c of cls) classes.delete(c);
						_className = Array.from(classes).join(" ");
					},
					contains(c) {
						return classes.has(c);
					},
				},
				setAttribute(name, val) {
					attrs.set(name, String(val));
				},
				getAttribute(name) {
					return attrs.get(name) || null;
				},
				removeAttribute(name) {
					attrs.delete(name);
				},
				hasAttribute(name) {
					return attrs.has(name);
				},
				appendChild(child) {
					children.push(child);
					return child;
				},
				contains(child) {
					return children.includes(child);
				},
				remove() {
					const idx = bodyChildren.indexOf(el);
					if (idx !== -1) bodyChildren.splice(idx, 1);
				},
				addEventListener(type, fn) {
					if (!elListeners.has(type))
						elListeners.set(type, new Set());
					elListeners.get(type).add(fn);
				},
				removeEventListener(type, fn) {
					elListeners.get(type)?.delete(fn);
				},
				click() {
					for (const fn of elListeners.get("click") || []) {
						fn({
							preventDefault() {},
							stopPropagation() {},
							target: el,
						});
					}
				},
				getBoundingClientRect() {
					return { left: 100, top: 100, width: 80, height: 32 };
				},
			};
			return el;
		},
		querySelector(sel) {
			const findIn = (list) => {
				for (const node of list) {
					if (sel.startsWith(".")) {
						const cls = sel.slice(1);
						if (node.classList?.contains?.(cls)) return node;
					}
					if (node.children?.length) {
						const sub = findIn(node.children);
						if (sub) return sub;
					}
				}
				return null;
			};
			return findIn(bodyChildren);
		},
		querySelectorAll(sel) {
			const matches = [];
			const scan = (list) => {
				for (const node of list) {
					if (sel.startsWith(".")) {
						const cls = sel.slice(1);
						if (node.classList?.contains?.(cls)) matches.push(node);
					}
					if (node.children?.length) scan(node.children);
				}
			};
			scan(bodyChildren);
			return matches;
		},
		addEventListener(type, fn) {},
		removeEventListener(type, fn) {},
	};

	const ctx = vm.createContext({
		console,
		URL,
		Date,
		Blob,
		Uint8Array,
		ArrayBuffer,
		setTimeout,
		clearTimeout,
		window: dummyWindow,
		document: dummyDoc,
		location: { href: "https://example.com" },
		chrome: {
			runtime: {
				sendMessage(msg, cb) {
					if (cb) cb({ success: true });
				},
				lastError: null,
			},
			storage: {
				local: {
					_store: {},
					async get(key) {
						if (typeof key === "string")
							return { [key]: this._store[key] };
						return { ...this._store };
					},
					async set(items) {
						Object.assign(this._store, items);
					},
				},
			},
		},
	});

	// Load core and registered site media files
	for (const f of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/core/filename-builder.js",
		"js/core/page-bridge.js",
		"js/core/download-runner.js",
		"js/extension/download-output.js",
		"js/core/format-planner.js",
		"js/core/download-planner.js",
		"js/extension/content-client.js",
		"js/core/ui.js",
		"js/sites/youtube/media.js",
		"js/sites/instagram/media.js",
	]) {
		vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx);
	}

	return { ctx, dummyDoc, dummyWindow };
}

describe("YYIdl Core unified architecture", () => {
	test("filename builder generates normalized filenames across sites", () => {
		const { ctx } = createTestCoreContext();
		const core = ctx.appYaCore;

		// YouTube format
		const ytVideoName = core.buildMediaFilename({
			source: "youtube",
			author: "Author Name",
			title: "Cool Video!",
			publishDate: "2024-05-10",
			quality: "1080p",
			kind: "video",
			ext: "mp4",
		});
		assert.equal(
			ytVideoName,
			"Author Name - Cool Video! (2024-05-10) - 1080p.mp4",
		);

		const ytAudioName = core.buildMediaFilename({
			source: "youtube",
			author: "Author",
			title: "Song",
			kind: "audio",
			ext: "m4a",
		});
		assert.equal(ytAudioName, "Author - Song - audio.m4a");

		// Instagram formats
		const igVideoName = core.buildMediaFilename({
			source: "instagram",
			author: "influencer",
			title: "My post caption",
			publishDate: "2026-03-15T12:00:00Z",
			kind: "video",
			ext: "mp4",
		});
		assert.equal(igVideoName, "influencer - My post caption - 2026-03-15.mp4");

		const igCarouselItem = core.buildMediaFilename({
			source: "instagram",
			author: "photographer",
			title: "Vacation",
			publishDate: "2026-03-15T12:00:00Z",
			kind: "image",
			index: 2,
			totalItems: 5,
			ext: "jpg",
		});
		assert.equal(
			igCarouselItem,
			"photographer - Vacation - 2026-03-15 - 03.jpg",
		);
	});

	test("long YouTube titles keep the date, quality and extension through download validation", () => {
		const { ctx } = createTestCoreContext();
		const core = ctx.appYaCore;
		const title = "Ferrari 🔊 ".repeat(30);
		const filename = core.buildMediaFilename({
			source: "youtube",
			author: "Speed Shots",
			title,
			publishDate: "2026-12-06T12:00:00Z",
			quality: "1080p60",
			kind: "video",
			ext: "mp4",
		});
		assert.match(filename, /^Speed Shots - Ferrari .+ \(2026-12-06\) - 1080p60\.mp4$/u);
		assert.ok(filename.length <= 120);
		assert.doesNotMatch(filename, /[\uD800-\uDFFF]/u);

		const task = core.validateDownloadTask({
			source: "youtube",
			entityId: "lRu8l4nJoos",
			kind: "video",
			pageUrl: "https://www.youtube.com/shorts/lRu8l4nJoos",
			url: "https://r1.googlevideo.com/videoplayback",
			filename,
			fallbackFilename: `YouTube/${"x".repeat(115)}🎵 title.mp4`,
		});
		assert.equal(task.filename, filename);
		assert.equal(task.fallbackFilename, `YouTube/${"x".repeat(115)}.mp4`);
		assert.equal(core.validateDownloadTask(task).fallbackFilename, task.fallbackFilename);
	});

	test("page bridge correctly routes requests and matches responses via postMessage", async () => {
		const { ctx, dummyWindow } = createTestCoreContext();
		const core = ctx.appYaCore;

		const bridge = core.createPageBridge({
			sourceOut: "appya-test-ext",
			sourceIn: "appya-test-page",
			defaultTimeoutMs: 500,
		});

		// Simulate page response listener
		dummyWindow.addEventListener("message", (event) => {
			if (
				event.data?.source === "appya-test-ext" &&
				event.data?.type === "test-query"
			) {
				dummyWindow.postMessage({
					source: "appya-test-page",
					type: "test-query",
					requestId: event.data.requestId,
					payload: { answer: 42 },
				});
			}
		});

		const res = await bridge.request({ type: "test-query" });
		assert.equal(res?.payload?.answer, 42);
	});

	test("page bridge returns null on timeout when page does not answer", async () => {
		const { ctx } = createTestCoreContext();
		const core = ctx.appYaCore;

		const bridge = core.createPageBridge({
			sourceOut: "appya-silent-ext",
			sourceIn: "appya-silent-page",
			defaultTimeoutMs: 100,
		});

		const res = await bridge.request({ type: "no-answer" }, 80);
		assert.equal(res, null);
	});

	test("format planner parses numeric qualities and manages quality preferences", async () => {
		const { ctx } = createTestCoreContext();
		const core = ctx.appYaCore;

		// getNumericQuality
		assert.equal(
			core.formatPlanner.getNumericQuality({
				quality: "1080p",
				width: 1080,
				height: 1920,
			}),
			1080,
		);
		assert.equal(
			core.formatPlanner.getNumericQuality({
				quality: "720p",
				width: 1280,
				height: 720,
			}),
			720,
		);
		assert.equal(
			core.formatPlanner.getNumericQuality({ width: 640, height: 360 }),
			360,
		);

		// Universal selection uses an item with normalized representations.
		const formats = [
			{
				id: "f1080",
				kind: "image",
				role: "image",
				url: "https://example.com/1080.jpg",
				quality: "1080p",
				height: 1080,
			},
			{
				id: "f720",
				kind: "image",
				role: "image",
				url: "https://example.com/720.jpg",
				quality: "720p",
				height: 720,
			},
			{
				id: "f480",
				kind: "image",
				role: "image",
				url: "https://example.com/480.jpg",
				quality: "480p",
				height: 480,
			},
		];
		const item = { kind: "image", representations: formats };
		assert.equal(
			core.formatPlanner.select(item, { quality: "best" })?.id,
			"f1080",
		);
		assert.equal(
			core.formatPlanner.select(item, { quality: "720" })?.id,
			"f720",
		);
		assert.equal(
			core.formatPlanner.select(item, { quality: "500" })?.id,
			"f480",
		);

		// Storage preferences
		await core.qualityPreferences.save("test_site_quality", "720");
		const loaded = await core.qualityPreferences.load("test_site_quality");
		assert.equal(loaded, "720");
	});

	test("ui showToast creates and updates toast in document", () => {
		const { ctx, dummyDoc } = createTestCoreContext();
		const core = ctx.appYaCore;

		const toast = core.showToast("Скачивание начато", {
			className: "yyidl-test-toast",
			duration: 1000,
		});
		assert.ok(toast);
		assert.equal(toast.textContent, "Скачивание начато");
		assert.ok(dummyDoc.querySelector(".yyidl-test-toast"));
	});

	test("ui createQualityMenu builds selectable options and fires callback on click", () => {
		const { ctx, dummyDoc } = createTestCoreContext();
		const core = ctx.appYaCore;

		const anchor = dummyDoc.createElement("button");
		dummyDoc.body.appendChild(anchor);

		let selectedOption = null;
		const menu = core.createQualityMenu({
			anchor,
			options: [
				{ id: "1080", label: "1080p Full HD" },
				{ id: "720", label: "720p HD" },
			],
			selectedId: "1080",
			menuClassName: "yyidl-test-menu",
			optionClassName: "yyidl-test-option",
			onSelect: (opt) => {
				selectedOption = opt;
			},
		});

		assert.ok(menu);
		assert.ok(dummyDoc.querySelector(".yyidl-test-menu"));

		const buttons = dummyDoc.querySelectorAll(".yyidl-test-option");
		assert.equal(buttons.length, 2);
		assert.equal(buttons[0].dataset.selected, "true");

		// Click second option
		buttons[1].click();
		assert.equal(selectedOption?.id, "720");
	});
});
