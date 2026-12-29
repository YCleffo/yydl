const { test, describe, beforeEach, before } = require("node:test");
const { compileEmbedded } = require("./helpers/embedded.js");
let embedded;
before(async () => { embedded = await compileEmbedded(); });
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const vm = require("node:vm");

function loadPageModules() {
	const rootDir = path.resolve(__dirname, "..");
	const order = [
		"ui/injected/icons.js",
		"js/core/media.js",
		"ui/injected/actions.js",
		"js/core/job-state.js",
		"js/sites/yandex/download-common.js",
		"js/sites/yandex/player-dom.js",
		"ui/injected/yandex/downloads.js",
		"js/sites/yandex/equalizer.js",
		"ui/injected/yandex/equalizer.js",
		"ui/injected/yandex/player.js",
		"js/sites/yandex/main.js",
	];
	globalThis.appYa = {};
	globalThis.loadAppYaUI = embedded.load();
	delete globalThis.__APPYA_YANDEX_EQUALIZER_INITIALIZED__;
	for (const rel of order) {
		const fullPath = path.resolve(rootDir, rel);
		const code = fs.readFileSync(fullPath, "utf8");
		vm.runInThisContext(code, { filename: fullPath });
	}
	return globalThis.appYa;
}

const { registerPlayerScenarios } = require("./fixtures/yandex-player-scenarios.js");
const { MockElement, setupPlayerDom } = require("./fixtures/yandex-player.js");

describe("Universal Native Download UI Tests", () => {
	let mockDoc;
	let appYa;
	let dispatchedEvents;

	test("labels and saved preset names stay text in menus, buttons and the studio", async () => {
		const label = 'A & B <strong>mix</strong> "live"';
		const item = appYa.createDownloadMenuItem({ label, type: "track" });
		const button = globalThis.appYaCore.createActionButton();
		globalThis.appYaCore.setDownloadButtonState(button, "downloading", { label });
		appYa.equalizer.saveCustomPreset(label);
		appYa.equalizer.toggleDesktopModal();
		const studio = document.querySelector(".yandex-studio-eq-root");
		await studio.querySelector(".yandex-studio-preset-trigger").click();
		const menu = studio.querySelector(".yandex-studio-presets-menu");
		for (const node of [item, button, studio.querySelector(".yandex-studio-preset-text"),
			menu.querySelector(".yandex-eq-preset-active").querySelector("span")]) {
			assert.equal(node.textContent, label);
			assert.equal(node.querySelector("strong"), null);
		}
		assert.ok(button.querySelector(".yyidl-download-spinner"));
		assert.equal(menu.querySelector(".yandex-preset-del").dataset.delId, appYa.equalizer.presetId);
		appYa.equalizer.toggleDesktopModal();
	});

	beforeEach(() => {
		dispatchedEvents = [];
		const windowListeners = new Map();

		mockDoc = setupPlayerDom();

		global.window = {
			location: {
				href: "https://music.yandex.ru/album/42314509",
				pathname: "/album/42314509",
				origin: "https://music.yandex.ru",
			},
			addEventListener: (type, handler) => {
				const handlers = windowListeners.get(type) || [];
				handlers.push(handler);
				windowListeners.set(type, handlers);
			},
			removeEventListener: (type, handler) => {
				windowListeners.set(
					type,
					(windowListeners.get(type) || []).filter((item) => item !== handler),
				);
			},
			dispatchEvent: (event) => {
				dispatchedEvents.push(event);
				for (const handler of windowListeners.get(event.type) || [])
					handler(event);
				if (event.type === "appYa:download-request")
					for (const handler of windowListeners.get("message") || [])
						handler({ source: window, origin: location.origin, data: {
							source: "appya-yandex-content", type: "download-response",
							requestId: event.detail.requestId, accepted: true,
						} });
				return true;
			},
		};
		global.location = global.window.location;

		appYa = loadPageModules();

		appYa.lastDownloadedTrackId = null;
		appYa.downloadTrackById = async function (trackId) {
			if (!trackId) throw new Error("No trackId");
			appYa.lastDownloadedTrackId = trackId;
			return true;
		};
	});

	registerPlayerScenarios(() => ({
		appYa, mockDoc,
		openCollection(pathname, type, meta, ids) {
			location.pathname = pathname;
			appYa.notifyStateChange("aYa_page", {
				location: { pathname },
				[type]: { meta, items: ids.map((id) => ({ id })) },
			});
			dispatchedEvents.length = 0;
		},
		assertCollection(type, _id, ids) {
			assert.equal(dispatchedEvents.length, 1);
			assert.equal(dispatchedEvents[0].type, "appYa:download-request");
			assert.equal(dispatchedEvents[0].detail.type, type);
			assert.deepEqual(dispatchedEvents[0].detail.trackIds, ids);
		},
	}));

	test("Test 52 (File-based Styles & Classes): Buttons use classes styled by css/yandex.css without global 48x48 constraint", () => {
		const cssPath = path.resolve(__dirname, "../css/yandex.css");
		const cssContent = fs.readFileSync(cssPath, "utf8");
		assert.ok(
			cssContent.includes(".yyidl-download-button"),
			"yandex.css must define .yyidl-download-button",
		);
		assert.ok(
			cssContent.includes("flex-shrink: 0"),
			"yandex.css must define flex-shrink 0",
		);
		assert.ok(
			!cssContent.match(
				/\.yyidl-download-button\s*\{[^}]*width:\s*48px\s*!important;/,
			),
			"Base .yyidl-download-button must NOT force 48px width",
		);

		const btn = appYa.createDownloadButton("123", "track");
		assert.ok(
			btn.classList.contains("yyidl-download-button"),
			"Must have .yyidl-download-button class",
		);

		const refBtn = new MockElement("BUTTON", {
			className: "CommonControlsBar_item__abc",
		});
		appYa.applyNativeButtonClasses(btn, refBtn, { surface: "track" });
		assert.ok(
			btn.classList.contains("yyidl-download-button"),
			"Must retain .yyidl-download-button",
		);
		assert.ok(
			btn.classList.contains("yandex-track-download-button"),
			"Must have surface class",
		);
	});

	test("Test 53 (Fullscreen Player): Adds single download button in fullscreen root without queue class", () => {
		const fsRoot = new MockElement("DIV", {
			className: "FullscreenPlayerDesktopControls_root__tviu4",
		});
		const queueBtn = new MockElement("BUTTON", {
			className:
				"FullscreenPlayerDesktopControls_playQueueButton__reNOW GenericButton_root__123",
		});
		queueBtn.setAttribute("aria-label", "Очередь воспроизведения");
		const sonataControls = new MockElement("DIV", {
			className: "SonataFullscreenControlsDesktop_root__abc",
		});
		const menuWrapper = new MockElement("DIV", {
			className: "FullscreenMenu_wrapper__def",
		});

		fsRoot.appendChild(queueBtn);
		fsRoot.appendChild(sonataControls);
		fsRoot.appendChild(menuWrapper);
		document.body.appendChild(fsRoot);

		appYa.currentTrackId = "555";
		appYa.syncDownloadControls();

		const buttons = fsRoot.querySelectorAll(
			'[data-appya-download="fullscreen-player"]',
		);
		assert.equal(
			buttons.length,
			1,
			"Exactly 1 fullscreen download button must exist",
		);

		const btn = buttons[0];
		assert.equal(
			btn.parentNode,
			fsRoot,
			"Button must be a direct child of fullscreen controls root",
		);
		assert.equal(
			btn.dataset.appyaTrackId,
			"555",
			"Must store current track ID",
		);
		assert.ok(
			btn.classList.contains("yyidl-download-button"),
			"Must have yyidl-download-button",
		);
		assert.ok(
			btn.classList.contains("yandex-fullscreen-download-button"),
			"Must have yandex-fullscreen-download-button",
		);
		assert.ok(
			!btn.classList.contains(
				"FullscreenPlayerDesktopControls_playQueueButton__reNOW",
			),
			"Must NOT inherit semantic playQueueButton class",
		);

		// Idempotency: second sync must not create duplicates
		appYa.syncDownloadControls();
		const afterSecondSync = fsRoot.querySelectorAll(
			'[data-appya-download="fullscreen-player"]',
		);
		assert.equal(
			afterSecondSync.length,
			1,
			"Idempotency: must not duplicate button on re-sync",
		);
	});

	test("Test 54 (Fullscreen Player Track Switch): Updates dataset.trackId and downloads latest track on click", async () => {
		const fsRoot = new MockElement("DIV", {
			className: "FullscreenPlayerDesktopControls_root__test",
		});
		const queueBtn = new MockElement("BUTTON", {
			className: "FullscreenPlayerDesktopControls_playQueueButton__test",
		});
		fsRoot.appendChild(queueBtn);
		document.body.appendChild(fsRoot);

		// Step 1: Initial track 111
		appYa.currentTrackId = "111";
		appYa.syncDownloadControls();

		const btn = fsRoot.querySelector(
			'[data-appya-download="fullscreen-player"]',
		);
		assert.ok(btn, "Fullscreen button must be created");
		assert.equal(btn.dataset.appyaTrackId, "111");

		// Step 2: Track switches to 222
		appYa.currentTrackId = "222";
		appYa.syncDownloadControls();

		const sameBtn = fsRoot.querySelector(
			'[data-appya-download="fullscreen-player"]',
		);
		assert.equal(sameBtn, btn, "Must be the exact same DOM button element");
		assert.equal(
			sameBtn.dataset.appyaTrackId,
			"222",
			"Must update trackId to 222",
		);

		// Step 3: Click downloads 222, not 111
		await sameBtn.click();
		assert.equal(
			appYa.lastDownloadedTrackId,
			"222",
			"Click must download current active track 222",
		);
	});

	test("Player bar without a track link takes the current track from React state instead of a stale ID", async () => {
		const playerBar = new MockElement("SECTION", {
			className: "PlayerBarDesktopWithBackgroundProgressBar_root__test",
		});
		playerBar["__reactFiber$fixture"] = {
			stateNode: playerBar,
			return: { memoizedProps: { entityMeta: { id: "777" } } },
		};
		document.body.appendChild(playerBar);
		appYa.currentTrackId = "999";

		const button = appYa.createDownloadButton(null, "player", "Скачать текущий трек");
		document.body.appendChild(button);
		await button.click();

		assert.equal(appYa.lastDownloadedTrackId, "777");
		assert.equal(appYa.currentTrackId, "777");
	});

	test("Vibe player takes the current track from track props inside its React subtree", async () => {
		const playerBar = new MockElement("SECTION", {
			className: "VibePlayerBar_root__test",
		});
		playerBar["__reactFiber$fixture"] = {
			stateNode: playerBar,
			child: { memoizedProps: { track: { id: "888" } } },
		};
		document.body.appendChild(playerBar);
		appYa.currentTrackId = "999";

		const button = appYa.createDownloadButton(null, "vibe-player", "Скачать текущий трек");
		document.body.appendChild(button);
		await button.click();

		assert.equal(appYa.lastDownloadedTrackId, "888");
	});

	test("desktop player shows real job percent and keeps completion until the track changes", async () => {
		const meta = new MockElement("DIV", {
			className: "PlayerBarDesktopWithBackgroundProgressBar_meta__FhKTC",
		});
		meta.appendChild(new MockElement("BUTTON"));
		document.body.appendChild(meta);
		appYa.currentTrackId = "28098397";
		appYa.syncDownloadControls();
		const button = meta.querySelector('[data-appya-download="player"]');
		assert.ok(button);

		await button.click();
		assert.equal(button.dataset.state, "idle");
		assert.equal(button.dataset.appyaProgress, undefined);
		assert.ok(!button.innerHTML.includes("yyidl-icon-success"));

		const job = (state, percent = null, entityId = "28098397") =>
			window.dispatchEvent({
				type: "message",
				source: window,
				origin: location.origin,
				data: {
					source: "appya-yandex-content",
					type: "download-job",
					job: { source: "yandex", kind: "audio", entityId, state, percent, bytesReceived: percent ? 100 : 0 },
				},
			});
		job("queued");
		assert.equal(button.dataset.state, "pending");
		assert.ok(!button.innerHTML.includes("download-spinner"));
		job("downloading", null, "28098398");
		assert.equal(button.dataset.state, "pending");
		job("downloading", 42);
		assert.equal(button.dataset.appyaProgress, "42");
		assert.equal(button.querySelector(".yandex-download-progress")?.textContent, "42%");
		job("completed", 100);
		assert.equal(button.dataset.state, "success");
		assert.equal(button.disabled, false);
		assert.ok(button.innerHTML.includes("yyidl-icon-success"));
		appYa.syncDownloadControls();
		assert.equal(button.dataset.state, "success");
		job("downloading", 85);
		assert.equal(button.dataset.state, "success");

		appYa.currentTrackId = "28098398";
		appYa.syncDownloadControls();
		assert.equal(button.dataset.appyaTrackId, "28098398");
		assert.equal(button.dataset.state, "pending");
		job("completed", 100);
		assert.equal(button.dataset.state, "pending");
	});

	test("Yandex batches progress updates and ignores reordered revisions of the same track retry", () => {
		const meta = new MockElement("DIV", { className: "PlayerBarDesktopWithBackgroundProgressBar_meta__fixture" });
		meta.appendChild(new MockElement("BUTTON"));
		document.body.appendChild(meta);
		appYa.currentTrackId = "123";
		appYa.syncDesktopPlayer();
		const button = meta.querySelector('[data-appya-download="player"]');
		const frames = [];
		window.requestAnimationFrame = (callback) => frames.push(callback);
		const job = (generation, revision, state, percent = null) => window.dispatchEvent({
			type: "message", source: window, origin: location.origin, data: {
				source: "appya-yandex-content", type: "download-job", job: {
					source: "yandex", kind: "audio", taskId: "track-123", entityId: "123",
					generation, revision, state, percent, bytesReceived: percent || 0,
				},
			},
		});
		job(20, 4, "failed");
		job(21, 1, "queued");
		job(21, 3, "downloading", 50);
		job(21, 2, "resolving");
		job(20, 5, "completed", 100);
		assert.equal(frames.length, 1);
		frames.shift()();
		assert.equal(button.dataset.state, "loading");
		assert.equal(button.dataset.appyaProgress, "50");
		job(21, 4, "completed", 100);
		job(21, 3, "downloading", 50);
		assert.equal(frames.length, 1);
		frames.shift()();
		assert.equal(button.dataset.state, "success");
	});

	test("a page album button reports accepted counts and waits for all accepted tracks", async () => {
		const button = appYa.createDownloadButton(null, "album");
		document.body.appendChild(button);
		const message = (data) => window.dispatchEvent({
			type: "message", source: window, origin: location.origin, data: { source: "appya-yandex-content", ...data },
		});
		let requestId;
		window.postMessage = (data) => {
			requestId = data.requestId;
			message({ type: "download-response", requestId, accepted: true, count: 2, failed: 1, observeBatch: true });
		};
		await appYa.requestCollectionDownload({ type: "album", title: "Record", trackIds: ["1", "2", "3"] }, button);
		assert.equal(button.disabled, true);
		assert.match(document.querySelector(".yandex-download-notice").textContent, /Добавлено: 2, пропущено: 1/);
		const update = (batch) => message({ type: "download-batch", requestId, batch });
		update({ status: "active", accepted: 2, completed: 1, failed: 0, pending: 1 });
		assert.equal(button.dataset.appyaProgress, "50");
		update({ status: "active", accepted: 2, completed: 0, failed: 0, pending: 2 });
		assert.equal(button.dataset.appyaProgress, "50");
		update({ status: "completed", accepted: 2, completed: 2, failed: 0, pending: 0 });
		assert.equal(button.dataset.state, "error");
		assert.equal(button.disabled, false);
		assert.equal(button.getAttribute("aria-label"), "Скачано: 2, пропущено: 1");
		assert.equal(document.querySelector(".yandex-download-notice").textContent, button.getAttribute("aria-label"));
		update({ status: "active", accepted: 2, completed: 1, failed: 0, pending: 1 });
		assert.equal(button.dataset.state, "error");
	});

	test("Yandex album summary separates duplicates, other skips and cancellations", async () => {
		for (const [skipped, cancelled, expected] of [
			[1, 0, "Скачано: 2, уже загружается: 1"],
			[2, 1, "Скачано: 1, отменено: 1, уже загружается: 1, пропущено: 1"],
		]) {
			const button = appYa.createDownloadButton(null, "album");
			document.body.appendChild(button);
			window.postMessage = ({ requestId }) => {
				const message = data => window.dispatchEvent({
					type: "message", source: window, origin: location.origin,
					data: { source: "appya-yandex-content", requestId, ...data },
				});
				message({ type: "download-response", accepted: true, count: 2, failed: skipped, duplicates: 1, observeBatch: true });
				// Final progress can arrive before the acceptance promise settles.
				message({ type: "download-batch", batch: {
					status: cancelled ? "cancelled" : "completed", accepted: 2, completed: 2 - cancelled,
					cancelled, failed: 0, pending: 0,
				} });
			};
			await appYa.requestCollectionDownload({ type: "album", trackIds: ["1", "2", "3", "4"].slice(0, 2 + skipped) }, button);
			assert.equal(button.dataset.state, cancelled ? "cancelled" : "error");
			assert.equal(button.getAttribute("aria-label"), expected);
			assert.equal(button.getAttribute("title"), expected);
			assert.equal(document.querySelector(".yandex-download-notice").textContent, expected);
			assert.equal(button.disabled, false);
		}
	});

	test("Yandex player styles are not rewritten during an unchanged UI sync", () => {
		const reference = new MockElement("BUTTON", { className: "Native_item__one" });
		const button = new MockElement("BUTTON", { className: "yyidl-owned" });
		let written = 0;
		let classes = button.className;
		Object.defineProperty(button, "className", {
			get: () => classes,
			set(value) { written++; classes = value; },
		});
		appYa.applyNativeButtonClasses(button, reference, { surface: "player" });
		appYa.applyNativeButtonClasses(button, reference, { surface: "player" });
		assert.equal(written, 1);
		assert.equal(classes, "Native_item__one yyidl-owned yandex-player-download-button");
		reference.className = "Native_item__two";
		appYa.applyNativeButtonClasses(button, reference, { surface: "player" });
		assert.equal(written, 2);
		assert.equal(classes, "Native_item__two yyidl-owned yandex-player-download-button");
	});

	test("Yandex publishes playback metadata only for the latest request even after switching away and back", async () => {
		const requests = [];
		const flush = () => new Promise((resolve) => setImmediate(resolve));
		const trackMeta = (id, title) => JSON.stringify({ trackinfo: { id, title } });
		appYa.fetchTrackInfo = (id) => new Promise((resolve) => requests.push({ id, resolve }));
		appYa.currentTrackId = "123";
		appYa.syncDownloadControls();
		appYa.syncDownloadControls();
		await flush();
		assert.deepEqual(requests.map(({ id }) => id), ["123"]);
		appYa.currentTrackId = "456";
		appYa.syncDownloadControls();
		await flush();
		appYa.currentTrackId = "123";
		appYa.syncDownloadControls();
		await flush();
		assert.deepEqual(requests.map(({ id }) => id), ["123", "456", "123"]);
		requests[2].resolve(trackMeta("123", "Latest A"));
		await flush();
		requests[0].resolve(trackMeta("123", "Old A"));
		requests[1].resolve(trackMeta("456", "Old B"));
		await flush();
		const emitted = dispatchedEvents.filter((e) => e.detail?.key === "aYa_cureitTrack");
		assert.deepEqual(emitted.map((e) => e.detail.value.trackinfo.title), ["Latest A"]);
	});

	test("Yandex ignores a previous SPA page response and will not offer its tracks on the new album", async () => {
		const realFetch = global.fetch;
		const realParser = global.DOMParser;
		const requests = [];
		const goto = (pathname) => Object.assign(location, { pathname, href: `${location.origin}${pathname}` });
		const responseFor = (title, id) => ({ ok: true, async text() {
			return `window.__STATE_PATCHES__.push(${JSON.stringify({ path: "/album", op: "replace", value: {
				meta: { title }, items: [{ id }],
			} })});`;
		} });
		global.fetch = (url, { signal }) => new Promise((resolve) => requests.push({ url, signal, resolve }));
		global.DOMParser = class {
			parseFromString(textContent) { return { querySelectorAll: () => [{ textContent }] }; }
		};
		try {
			goto("/album/1");
			appYa.notifyStateChange("aYa_page", { location: { pathname: "/album/1" }, album: { items: ["10"] } });
			const oldRequest = appYa.parsePage();
			goto("/album/2");
			assert.equal(appYa.getCurrentCollectionInfo(), null);
			const newRequest = appYa.parsePage();
			assert.equal(requests[0].signal.aborted, true);
			requests[1].resolve(responseFor("New album", "20"));
			await newRequest;
			requests[0].resolve(responseFor("Old album", "10"));
			await oldRequest;
			assert.equal(appYa.getCurrentCollectionInfo().title, "New album");
			assert.deepEqual(appYa.getCurrentCollectionInfo().trackIds, ["20"]);
			const emitted = dispatchedEvents.filter((e) => e.detail?.key === "aYa_page");
			assert.deepEqual(emitted.map((e) => e.detail.value.location.pathname), ["/album/1", "/album/2"]);
		} finally {
			global.fetch = realFetch;
			global.DOMParser = realParser;
		}
	});

	test("Test 55 (Fullscreen Grid CSS Styles): Verify CSS Grid placement rules", () => {
		const cssPath = path.resolve(__dirname, "../css/yandex.css");
		const cssContent = fs.readFileSync(cssPath, "utf8");

		assert.ok(
			cssContent.includes(".yandex-fullscreen-download-button"),
			"Must define .yandex-fullscreen-download-button",
		);
		assert.ok(
			cssContent.includes("grid-column: 1;"),
			"Must specify grid-column: 1;",
		);
		assert.ok(
			cssContent.includes("grid-row: 1;"),
			"Must specify grid-row: 1;",
		);
		assert.ok(
			cssContent.includes("margin-block-start: var(--ym-spacer-size-l);"),
			"Must specify margin-block-start spacer",
		);
		assert.ok(
			cssContent.includes(
				"margin-inline-start: var(--ym-spacer-size-l);",
			),
			"Must specify margin-inline-start spacer",
		);
	});

	test("Test 56 (UI Size System & SVG Runtime Audit): Verify sizes and zero inline style/margin in SVG", () => {
		const cssPath = path.resolve(__dirname, "../css/yandex.css");
		const cssContent = fs.readFileSync(cssPath, "utf8");

		// Surface tokens & classes in CSS
		assert.ok(
			cssContent.includes("--yyidl-icon-xs: 16px;"),
			"Must define --yyidl-icon-xs: 16px",
		);
		assert.ok(
			cssContent.includes("--yyidl-icon-sm: 20px;"),
			"Must define --yyidl-icon-sm: 20px",
		);
		assert.ok(
			cssContent.includes("--yyidl-icon-md: 24px;"),
			"Must define --yyidl-icon-md: 24px",
		);
		assert.ok(
			cssContent.includes(".yandex-vibe-download-button"),
			"Must style vibe button",
		);
		assert.ok(
			cssContent.includes("48px"),
			"Vibe must have 48px control size",
		);

		// Context menu check
		assert.ok(
			cssContent.includes(".yandex-menu-item"),
			"Must style menu item",
		);
		assert.ok(
			cssContent.includes("gap: var(--ym-spacer-size-xs, 8px);"),
			"Menu item must use 8px gap",
		);

		// Runtime SVG checks
		for (const name of ["download", "spinner", "success", "error"]) {
			const container = document.createElement("div");
			appYa.icons.render(container, name);
			const svg = container.innerHTML;
			assert.ok(
				!svg.includes('style="width:'),
				`appYa.icons.${name} must NOT contain style="width:`,
			);
			assert.ok(
				!svg.includes('style="height:'),
				`appYa.icons.${name} must NOT contain style="height:`,
			);
			assert.ok(
				!svg.includes("margin-inline-end:"),
				`appYa.icons.${name} must NOT contain margin-inline-end`,
			);
			assert.ok(
				svg.includes('stroke="currentColor"'),
				`appYa.icons.${name} must use stroke="currentColor"`,
			);
		}

		// Context menu item creation runtime check
		const menuItem = appYa.createDownloadMenuItem({
			label: "Скачать трек",
			type: "track",
		});
		assert.ok(
			!menuItem.innerHTML.includes('style="width:'),
			"Menu item must NOT contain style='width:'",
		);
		assert.ok(
			!menuItem.innerHTML.includes("margin-inline-end:"),
			"Menu item must NOT contain margin-inline-end",
		);
	});

	test("Vibe recommendations use unique native cards in a grid and disable Swiper", async () => {
		const vibePage = new MockElement("DIV", {
			className: "VibePage_root__page",
		});
		const wheel = new MockElement("SECTION", {
			className: "VibePage_wheel__wheel",
		});
		const root = new MockElement("SECTION", {
			className: "WheelDesktop_root__ABC",
		});
		const wrapper = new MockElement("DIV", {
			className: "swiper-wrapper WheelDesktop_wrapper__123",
		});
		const slide = (href) => {
			const item = new MockElement("DIV", {
				className: "swiper-slide WheelDesktop_slide__item",
			});
			item.appendChild(new MockElement("A", { href }));
			wrapper.appendChild(item);
			return item;
		};
		const first = slide("/album/1/track/2");
		const duplicate = slide("/album/1/track/2?from=wave");
		const unique = slide("/album/1/track/3");
		root.appendChild(wrapper);
		wheel.appendChild(root);
		vibePage.appendChild(wheel);
		document.body.appendChild(vibePage);

		let disableCount = 0;
		let destroyCount = 0;
		root.swiper = {
			mousewheel: { disable() {} },
			keyboard: { disable() {} },
			allowTouchMove: true,
			disable() {
				disableCount++;
			},
			destroy() {
				destroyCount++;
			},
		};
		appYa.syncVibeRecommendationsGrid();

		assert.equal(wheel.classList.contains("yandex-vibe-grid"), true);
		assert.equal(root.swiper.allowTouchMove, false);
		assert.equal(disableCount, 1);
		assert.equal(destroyCount, 0);
		assert.equal(
			first.classList.contains("yandex-vibe-grid-duplicate"),
			false,
		);
		assert.equal(
			duplicate.classList.contains("yandex-vibe-grid-duplicate"),
			true,
		);
		assert.equal(
			unique.classList.contains("yandex-vibe-grid-duplicate"),
			false,
		);

		const close = wheel.querySelector("[data-appya-vibe-grid-close]");
		assert.ok(close);
		assert.match(close.innerHTML, /sprite\.svg#close_xs/);
		appYa.syncVibeRecommendationsGrid();
		assert.equal(
			wheel.querySelectorAll("[data-appya-vibe-grid-close]").length,
			1,
		);
		await close.click();
		assert.equal(wheel.classList.contains("yandex-vibe-grid-hidden"), true);
		assert.equal(wheel.querySelector("[data-appya-vibe-grid-close]"), null);
		assert.equal(vibePage.querySelector("[data-appya-vibe-grid-toggle]"), null);
		appYa.syncVibeRecommendationsGrid();
		assert.equal(wheel.querySelector("[data-appya-vibe-grid-close]"), null);

		const css = fs.readFileSync(
			path.resolve(__dirname, "../css/yandex.css"),
			"utf8",
		);
		assert.match(css, /display:\s*grid !important;/);
		assert.match(css, /overflow-y:\s*auto !important;/);
		assert.match(css, /transform:\s*none !important;/);
		assert.match(css, /opacity:\s*1 !important;/);
		assert.doesNotMatch(
			appYa.syncVibeRecommendationsGrid.toString(),
			/scrollLeft\s*\+=|preventDefault\(\).*wheel/s,
		);
	});

	test("Vibe grid sync disables replacement Swiper instances and ignores other pages", () => {
		const unrelated = new MockElement("SECTION", {
			className: "WheelDesktop_root__outside",
		});
		let unrelatedDisabled = false;
		unrelated.swiper = {
			disable() {
				unrelatedDisabled = true;
			},
		};
		document.body.appendChild(unrelated);

		const vibePage = new MockElement("DIV", {
			className: "VibePage_root__page",
		});
		const wheel = new MockElement("SECTION", {
			className: "VibePage_wheel__wheel WheelDesktop_root__ABC",
		});
		vibePage.appendChild(wheel);
		document.body.appendChild(vibePage);
		let replacementDisabled = false;
		wheel.swiper = {
			mousewheel: { disable() {} },
			keyboard: { disable() {} },
			allowTouchMove: true,
			disable() {
				replacementDisabled = true;
			},
		};
		appYa.syncVibeRecommendationsGrid();
		assert.equal(replacementDisabled, true);
		assert.equal(unrelatedDisabled, false);

		let secondReplacementDisabled = false;
		wheel.swiper = {
			mousewheel: { disable() {} },
			keyboard: { disable() {} },
			allowTouchMove: true,
			disable() {
				secondReplacementDisabled = true;
			},
		};
		appYa.syncVibeRecommendationsGrid();
		assert.equal(secondReplacementDisabled, true);
		assert.equal(unrelatedDisabled, false);
	});

	test("Vibe identity uses native ids and Swiper index only as a fallback", () => {
		const byId = new MockElement("DIV");
		byId.setAttribute("data-track-id", "42");
		byId.setAttribute("data-swiper-slide-index", "7");
		assert.equal(appYa.getVibeRecommendationIdentity(byId), "track:42");

		const byIndex = new MockElement("DIV");
		byIndex.setAttribute("data-swiper-slide-index", "7");
		assert.equal(appYa.getVibeRecommendationIdentity(byIndex), "swiper:7");

		const withHref = new MockElement("DIV");
		withHref.appendChild(
			new MockElement("A", { href: "/album/1/track/2" }),
		);
		withHref.setAttribute("data-track-id", "99");
		assert.equal(
			appYa.getVibeRecommendationIdentity(withHref),
			"href:/album/1/track/2",
		);
	});

	test("Yandex resolver delegates to current site session and returns a generic plan", async () => {
		const messages = [];
		const context = vm.createContext({
			setTimeout, clearTimeout,
			URL,
			URLSearchParams,
			chrome: {
				tabs: {
					sendMessage: async (_tabId, message) => {
						messages.push(message);
						return {
							success: true,
							result: {
								download: "https://storage.yandex.net/file.mp3",
								codec: "mp3",
								coverUrl: "https://avatars.yandex.net/400x400",
								trackinfo: {
									id: "777",
									title: "Track",
									artists: [{ name: "Artist" }],
									albums: [{ title: "Album" }],
								},
							},
						};
					},
				},
			},
			messageRouter: { register() {} },
			console,
		});
		context.globalThis = context;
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
			vm.runInContext(
				fs.readFileSync(path.resolve(__dirname, "..", file), "utf8"),
				context,
			);
		const request = {
			source: "yandex",
			entityId: "777",
			itemId: "777",
			kind: "audio",
			formatId: "default",
			pageUrl: "https://music.yandex.ru/track/777",
			deferred: true,
			filename: "777.mp3",
			resolverData: { trackId: "777", playlistName: "Album" },
		};
		const plan = await context.appYaCore.sources
			.get("yandex")
			.resolveRequest(request, 1, { audioQuality: "hq" });
		assert.equal(plan.url, "https://storage.yandex.net/file.mp3");
		assert.equal(plan.container, "mp3");
		assert.match(plan.filename, /^music\/Album\//);
		assert.equal(plan.processors[0].type, "audio-tag");
		assert.notEqual(plan.requireCover, true);
		assert.equal(messages.length, 1);
		assert.equal(messages[0].action, "appya.yandex.resolve-track");
		assert.equal(JSON.stringify(messages).includes("token"), false);
	});

	test("Test 62: Popup action layout keeps spacing and a full-width primary action", () => {
		const css = fs.readFileSync(path.resolve(__dirname, "../ui/popup/popup.css"), "utf8");
		assert.match(css, /\.actions\s*\{[^}]*gap:\s*8px/);
		assert.match(css, /\.actions \.au-btn:first-child\s*\{[^}]*flex-basis:\s*100%/);
	});

	test("Test 63: Vibe Radio Modal strictly deduplicates stations and moods without repeats", () => {
		const vibePage = new MockElement("DIV", {
			className: "VibePage_root__page",
		});
		const wheel = new MockElement("SECTION", {
			className: "VibePage_wheel__wheel yandex-vibe-grid",
		});
		const createSlide = (title, href, isDuplicate = false) => {
			const slide = new MockElement("DIV", {
				className: `swiper-slide WheelDesktop_slide__item ${isDuplicate ? "swiper-slide-duplicate" : ""}`,
			});
			const link = new MockElement("A", { href });
			const titleEl = new MockElement("SPAN", {
				className: "WheelItem_title__123",
			});
			titleEl.textContent = title;
			link.appendChild(titleEl);
			slide.appendChild(link);
			wheel.appendChild(slide);
			return slide;
		};

		createSlide("Моя волна", "/vibe");
		createSlide("Моя волна", "/vibe?from=dup", true); // swiper-slide-duplicate clone
		createSlide("Любимое", "/vibe/favorites");
		createSlide("Любимое", "/vibe/favorites?variant=2"); // identical title repeat
		createSlide("Бодрое", "/vibe/energetic");

		vibePage.appendChild(wheel);
		document.body.appendChild(vibePage);

		appYa.openVibeRadioModal();

		const modal = document.querySelector(".yandex-radio-modal-overlay");
		assert.ok(modal, "Modal overlay must be present");
		const items = modal.querySelectorAll(".yandex-radio-item");
		assert.equal(
			items.length,
			3,
			"Only unique radio stations must appear (Моя волна, Любимое, Бодрое)",
		);

		const titles = Array.from(items).map((el) => {
			const t = el.querySelector(".yandex-radio-item-title");
			return t?.textContent?.trim();
		});
		assert.deepEqual(titles, ["Моя волна", "Любимое", "Бодрое"]);

		appYa.closeVibeRadioModal();
		assert.equal(
			document.querySelector(".yandex-radio-modal-overlay"),
			null,
		);
	});

	test("Test 64: Navbar recs item connects to Vibe Radio Modal", () => {
		const navGroup = new MockElement("UL", {
			className: "NavbarDesktop_navigationGroup__123",
		});
		const vibeNav = new MockElement("LI", {
			className: "NavbarDesktop_item__123",
		});
		const link = new MockElement("A", { href: "/" });
		link.textContent = "Моя волна";
		vibeNav.appendChild(link);
		navGroup.appendChild(vibeNav);
		document.body.appendChild(navGroup);

		appYa.syncNavbarVibeRecsItem();

		const recsItem = navGroup.querySelector(".yandex-nav-vibe-recs");
		assert.ok(recsItem, "Navbar recommendations item must be inserted");
		assert.match(recsItem.textContent, /Рекомендации/);
	});

	test("Test 65: When on non-main page, clicking recommendations navigates to main page and opens modal", async () => {
		const navGroup = new MockElement("UL", {
			className: "NavbarDesktop_navigationGroup__test",
		});

		const vibeNav = new MockElement("LI", {
			className: "NavbarDesktop_item__test",
		});
		const vibeLink = new MockElement("A", { href: "/" });
		vibeLink.textContent = "Моя волна";
		let vibeLinkClicked = false;
		vibeLink.addEventListener("click", () => {
			vibeLinkClicked = true;
		});
		vibeNav.appendChild(vibeLink);
		navGroup.appendChild(vibeNav);

		// Current active page is Search
		const searchNav = new MockElement("LI", {
			className: "NavbarDesktop_item__test",
			attributes: { "aria-current": "page" },
		});
		const searchLink = new MockElement("A", { href: "/search" });
		searchLink.textContent = "Поиск";
		searchNav.appendChild(searchLink);
		navGroup.appendChild(searchNav);

		document.body.appendChild(navGroup);

		// Ensure we are simulated on /search
		global.window.location = {
			pathname: "/search",
			href: "https://music.yandex.ru/search",
		};

		appYa.syncNavbarVibeRecsItem();

		const recsItem = navGroup.querySelector(".yandex-nav-vibe-recs");
		assert.ok(recsItem, "Navbar recommendations item must be inserted");

		// Click recommendations item while on /search
		await recsItem.click();

		assert.equal(
			vibeLinkClicked,
			true,
			"Clicking recommendations while outside main page must trigger navigation to main page",
		);

		const modal = document.querySelector(".yandex-radio-modal-overlay");
		assert.ok(modal, "Radio modal overlay must be opened immediately");
		assert.ok(
			recsItem.classList.contains("yandex-nav-vibe-recs-active"),
			"Navbar item should have active class when modal is open",
		);

		// Clean up
		appYa.closeVibeRadioModal();
		assert.equal(
			document.querySelector(".yandex-radio-modal-overlay"),
			null,
		);
		assert.equal(
			recsItem.classList.contains("yandex-nav-vibe-recs-active"),
			false,
			"Active class must be removed when modal closes",
		);
	});

	test("Test 66: Dynamic population of stations when slides arrive after route transition", async () => {
		// Open modal when no stations are in DOM yet
		appYa.openVibeRadioModal();

		const modal = document.querySelector(".yandex-radio-modal-overlay");
		assert.ok(modal, "Radio modal must be open");

		const grid = modal.querySelector(".yandex-radio-modal-grid");
		assert.ok(
			grid.querySelector(".yandex-radio-modal-empty"),
			"Loading state must be present when stations are not yet mounted",
		);
		assert.match(grid.textContent, /Загрузка станций/);

		// Now simulate React mounting the Vibe wheel slides
		const vibePage = new MockElement("DIV", {
			className: "VibePage_root__page",
		});
		const wheel = new MockElement("DIV", {
			className: "WheelDesktop_root__test yandex-vibe-grid",
		});

		const slide1 = new MockElement("DIV", {
			className: "WheelDesktop_slide__1",
		});
		const link1 = new MockElement("A", { href: "/vibe" });
		const title1 = new MockElement("SPAN", {});
		title1.textContent = "Моя волна";
		link1.appendChild(title1);
		slide1.appendChild(link1);
		wheel.appendChild(slide1);

		const slide2 = new MockElement("DIV", {
			className: "WheelDesktop_slide__2",
		});
		const link2 = new MockElement("A", { href: "/vibe/energy" });
		const title2 = new MockElement("SPAN", {});
		title2.textContent = "Энергичное";
		link2.appendChild(title2);
		slide2.appendChild(link2);
		wheel.appendChild(slide2);

		vibePage.appendChild(wheel);
		document.body.appendChild(vibePage);

		// Await next polling interval tick (runs at 100ms)
		await new Promise((resolve) => setTimeout(resolve, 150));

		const items = document.querySelectorAll(".yandex-radio-item");
		assert.equal(items.length, 2, "Items must be populated dynamically");
		assert.equal(
			grid.querySelector(".yandex-radio-modal-empty"),
			null,
			"Loading state must be cleared after population",
		);
		appYa.closeVibeRadioModal();
	});

	test("Vibe radio does not treat an unrelated carousel as native stations", () => {
		const unrelated = new MockElement("DIV", { className: "swiper-slide" });
		unrelated.textContent = "Карточка с другой страницы";
		document.body.appendChild(unrelated);
		appYa.openVibeRadioModal();
		try {
			assert.equal(document.querySelectorAll(".yandex-radio-item").length, 0);
			assert.match(document.querySelector(".yandex-radio-modal-empty").textContent, /Загрузка станций/);
		} finally {
			appYa.closeVibeRadioModal();
		}
	});

	test("Navbar recommendations tooltip follows the icon and leaves native tooltips untouched", async (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const navGroup = new MockElement("UL", {className: "NavbarDesktop_navigationGroup__test"});
		const vibeNav = new MockElement("LI");
		const vibeLink = new MockElement("A", { href: "/" });
		vibeLink.textContent = "Моя волна";
		vibeNav.appendChild(vibeLink);
		navGroup.appendChild(vibeNav);
		const navbar = new MockElement("ASIDE", {className: "Navbar_root__test Navbar_root_collapsed__test"});
		navbar.appendChild(navGroup);
		document.body.appendChild(navbar);

		const nativeTooltip = new MockElement("DIV", {attributes: {role: "tooltip"}});
		nativeTooltip.textContent = "Коллекция";
		document.body.appendChild(nativeTooltip);
		window.innerWidth = 800;
		window.innerHeight = 600;
		appYa.syncNavbarVibeRecsItem();
		const recs = navGroup.querySelector(".yandex-nav-vibe-recs");
		const button = recs.querySelector("button");
		const icon = button.querySelector(".appya-sidebar-icon");
		icon.getBoundingClientRect = () => ({top: 200, left: 40, right: 64, width: 24, height: 24});
		await button.dispatchEvent(new Event("mouseenter"));
		t.mock.timers.tick(199);
		assert.equal(document.querySelector(".appya-sidebar-tooltip"), null);
		await button.dispatchEvent(new Event("mouseleave"));
		t.mock.timers.tick(200);
		assert.equal(document.querySelector(".appya-sidebar-tooltip"), null);
		await button.dispatchEvent(new Event("mouseenter"));
		t.mock.timers.tick(200);
		const tooltip = document.querySelector(".appya-sidebar-tooltip");
		assert.match(tooltip.textContent, /Рекомендации/);
		assert.equal(tooltip.style.left, "72px");
		assert.equal(nativeTooltip.textContent, "Коллекция");
		await button.dispatchEvent(new Event("mouseleave"));
		assert.equal(document.querySelector(".appya-sidebar-tooltip"), null);

		navbar.classList.remove("Navbar_root_collapsed__test");
		await button.dispatchEvent(new Event("mouseenter"));
		assert.equal(document.querySelector(".appya-sidebar-tooltip"), null);
		assert.equal(button.querySelector(".appya-sidebar-label").textContent, "Рекомендации");
	});

	test("Test 68: Vibe player bar opens its equalizer when desktop settings are hidden", async () => {
		const vibePlayer = new MockElement("SECTION", {
			className: "VibePlayerBar_root__test",
		});
		const dislikeBtn = new MockElement("BUTTON", {
			attributes: { "aria-label": "Не нравится" },
		});
		const likeBtn = new MockElement("BUTTON", {
			attributes: { "aria-label": "Нравится" },
		});
		vibePlayer.appendChild(dislikeBtn);
		vibePlayer.appendChild(likeBtn);
		document.body.appendChild(vibePlayer);
		const hiddenSettings = new MockElement("BUTTON", {
			className: "PlayerBarDesktopWithBackgroundProgressBar_settingsButton__HnCgK",
		});
		hiddenSettings.getClientRects = () => [];
		let nativeClicks = 0;
		hiddenSettings.addEventListener("click", () => { nativeClicks++; });
		document.body.appendChild(hiddenSettings);

		appYa.syncVibePlayer();

		assert.ok(
			dislikeBtn.classList.contains("yandex-vibe-hide-dislike"),
			"Dislike button must be hidden with hide class",
		);
		const eqBtn = vibePlayer.querySelector(
			'[data-appya-vibe-action="equalizer"]',
		);
		assert.ok(eqBtn, "Equalizer button must be mounted into Vibe player");
		assert.ok(
			eqBtn.classList.contains("yandex-vibe-equalizer-button"),
			"Equalizer button must have class",
		);

		await eqBtn.click();
		assert.equal(nativeClicks, 0);
		const dialog = document.querySelector(".appya-vibe-settings-dialog");
		assert.ok(dialog);
		const switchBtn = dialog.querySelector(".yandex-eq-switch");
		assert.ok(switchBtn);
		assert.equal(switchBtn.getAttribute("aria-label"), "Выключить эквалайзер");
		switchBtn.checked = false;
		switchBtn.dispatchEvent({ type: "change", target: switchBtn });
		await Promise.resolve();
		assert.equal(appYa.equalizer.enabled, false);
		assert.equal(switchBtn.getAttribute("aria-checked"), "false");
		assert.equal(switchBtn.getAttribute("aria-label"), "Включить эквалайзер");
		await eqBtn.click();
		assert.equal(document.querySelector(".appya-vibe-settings-dialog"), null);
	});

	test("Vibe album cover opens the native fullscreen player from a single hover button", async () => {
		const vibePlayer = new MockElement("SECTION", {
			className: "VibePlayerBar_root__test VibePage_player__test",
		});
		const cover = new MockElement("DIV", {
			className: "AlbumCover_coverContainer__test",
		});
		const albumLink = new MockElement("A", {
			className: "AlbumCover_link__test",
			href: "/album/43884876",
		});
		cover.appendChild(albumLink);
		vibePlayer.appendChild(cover);
		document.body.appendChild(vibePlayer);
		const nativeFullscreen = new MockElement("BUTTON", {
			className: "FullscreenPlayerDesktopButton_button__test",
			attributes: { "aria-label": "Плеер на весь экран" },
		});
		let opens = 0;
		nativeFullscreen.addEventListener("click", () => { opens++; });
		document.body.appendChild(nativeFullscreen);

		appYa.syncVibePlayer();
		appYa.syncVibePlayer();
		const buttons = cover.querySelectorAll('[data-appya-vibe-action="fullscreen"]');
		assert.equal(buttons.length, 1);
		assert.ok(cover.classList.contains("appya-vibe-cover-container"));
		assert.equal(albumLink.href, "/album/43884876");
		assert.match(buttons[0].innerHTML, /fullscreen_xs/);
		await buttons[0].click();
		assert.equal(opens, 1);
		assert.match(
			fs.readFileSync(path.resolve(__dirname, "../css/yandex.css"), "utf8"),
			/\.appya-vibe-cover-container:hover \.appya-vibe-cover-fullscreen/,
		);
	});

	test("Vibe cover opens the Vibe page in fullscreen when the compact player is absent", async () => {
		const vibePage = new MockElement("DIV", { className: "VibePage_root__test" });
		const vibePlayer = new MockElement("SECTION", {
			className: "VibePlayerBar_root__test",
		});
		const cover = new MockElement("DIV", {
			className: "AlbumCover_coverContainer__test",
		});
		cover.appendChild(new MockElement("A", {
			className: "AlbumCover_link__test",
			href: "/album/43884876",
		}));
		vibePlayer.appendChild(cover);
		vibePage.appendChild(vibePlayer);
		document.body.appendChild(vibePage);
		let opened = 0;
		vibePage.requestFullscreen = () => { opened++; return Promise.resolve(); };

		appYa.syncVibePlayer();
		const button = cover.querySelector('[data-appya-vibe-action="fullscreen"]');
		assert.ok(button);
		await button.click();
		assert.equal(opened, 1);
	});

	test("Vibe playlist button opens the native playlist selector beside the button", async () => {
		const vibePlayer = new MockElement("SECTION", {
			className: "VibePlayerBar_root__playlist",
		});
		const menuButton = new MockElement("BUTTON", {
			id: "native-menu-trigger",
			attributes: {
				"data-test-id": "VIBE_CONTEXT_MENU_BUTTON",
				"aria-label": "Контекстное меню",
				"aria-haspopup": "menu",
			},
		});
		const parentMenu = new MockElement("DIV", {
			attributes: { role: "menu", "data-test-id": "VIBE_CONTEXT_MENU" },
		});
		const otherMenu = new MockElement("DIV", {
			attributes: { role: "menu", "aria-labelledby": "other-track-trigger" },
		});
		const otherAddItem = new MockElement("BUTTON", {
			attributes: { role: "menuitem", "data-test-id": "TRACK_CONTEXT_MENU_ADD_TO_PLAYLIST_BUTTON" },
		});
		otherAddItem.textContent = "Добавить в плейлист";
		otherMenu.appendChild(otherAddItem);
		document.body.appendChild(otherMenu);
		const addItem = new MockElement("BUTTON", {
			attributes: { role: "menuitem", "aria-haspopup": "dialog", "data-test-id": "TRACK_CONTEXT_MENU_ADD_TO_PLAYLIST_BUTTON" },
		});
		addItem.textContent = "Добавить в плейлист";
		parentMenu.appendChild(addItem);
		const submenu = new MockElement("DIV", {
			attributes: { role: "dialog" },
		});
		const content = new MockElement("DIV", { attributes: { "data-test-id": "TRACK_SUBMENU" } });
		const rows = new MockElement("DIV", { attributes: { role: "menu" } });
		content.appendChild(rows);
		submenu.appendChild(content);
		submenu.offsetWidth = 260;
		submenu.offsetHeight = 320;
		let nativeMenuClicks = 0;
		let nativePlaylistClicks = 0;
		const frames = [];
		window.requestAnimationFrame = (callback) => frames.push(callback);
		const nextFrame = () => frames.splice(0).forEach((callback) => callback());
		menuButton.addEventListener("click", () => {
			nativeMenuClicks++;
			const open = menuButton.getAttribute("aria-expanded") !== "true";
			menuButton.setAttribute("aria-expanded", String(open));
			if (open) document.body.appendChild(parentMenu);
			else parentMenu.remove();
		});
		addItem.addEventListener("click", () => {
			nativePlaylistClicks++;
			document.body.appendChild(submenu);
		});
		vibePlayer.appendChild(menuButton);
		document.body.appendChild(vibePlayer);
		appYa.syncVibePlayer();
		const playlistButton = vibePlayer.querySelector(
			'[data-appya-vibe-action="add-to-playlist"]',
		);
		assert.ok(playlistButton);
		let left = 120;
		playlistButton.getBoundingClientRect = () => ({
			left,
			top: 560,
			bottom: 608,
		});
		const originalMutationObserver = global.MutationObserver;
		let menuObserver = null;
		global.MutationObserver = class {
			constructor(callback) { menuObserver = callback; }
			observe() {}
			disconnect() {}
		};
		try {
			await playlistButton.click();
			assert.equal(nativeMenuClicks, 1);
			assert.equal(nativePlaylistClicks, 0);
			nextFrame();
			assert.equal(nativePlaylistClicks, 0);
			nextFrame();
			assert.equal(nativePlaylistClicks, 1);
			assert.equal(parentMenu.getAttribute("data-appya-vibe-playlist-parent"), "");
			assert.equal(submenu.getAttribute("data-appya-vibe-playlist-menu"), "");
			assert.equal(submenu.style["--appya-playlist-left"], "120px");
			assert.equal(rows.getAttribute("data-appya-vibe-playlist-menu"), null);
			left = 190;
			window.dispatchEvent({ type: "resize" });
			assert.equal(submenu.style["--appya-playlist-left"], "190px");
			submenu.remove();
			menuObserver();
			assert.equal(nativeMenuClicks, 2, "Closing the playlist selector closes the three-dot menu");
			assert.equal(menuButton.getAttribute("aria-expanded"), "false");

			await playlistButton.click();
			assert.equal(nativeMenuClicks, 3);
			nextFrame();
			nextFrame();
			assert.equal(nativePlaylistClicks, 2);
			// The native menu has closed but its outer portal is still animating out.
			menuButton.setAttribute("aria-expanded", "false");
			submenu.remove();
			menuObserver();
			assert.equal(nativeMenuClicks, 3, "A lingering parent portal must not be reopened");
		} finally {
			global.MutationObserver = originalMutationObserver;
		}
	});

	test("Test 69: Vibe equalizer button clicks native PlayerBarDesktopWithBackgroundProgressBar_settingsButton to open native QualitySettingsModal", async () => {
		const vibePlayer = new MockElement("SECTION", {
			className: "VibePlayerBar_root__test2",
		});
		const dislikeBtn = new MockElement("BUTTON", {
			attributes: { "aria-label": "Не нравится" },
		});
		const likeBtn = new MockElement("BUTTON", {
			attributes: { "aria-label": "Нравится" },
		});
		vibePlayer.appendChild(dislikeBtn);
		vibePlayer.appendChild(likeBtn);
		document.body.appendChild(vibePlayer);

		const nativeSettingsBtn = new MockElement("BUTTON", {
			className:
				"PlayerBarDesktopWithBackgroundProgressBar_settingsButton__HnCgK",
			attributes: { "aria-label": "Настройки звука" },
		});
		let nativeClicks = 0;
		nativeSettingsBtn.addEventListener("click", () => {
			nativeClicks++;
		});
		document.body.appendChild(nativeSettingsBtn);

		appYa.syncVibePlayer();

		const eqBtn = vibePlayer.querySelector(
			'[data-appya-vibe-action="equalizer"]',
		);
		assert.ok(eqBtn);

		let standaloneOpened = false;
		appYa.equalizer.toggleDesktopModal = () => {
			standaloneOpened = true;
		};

		await eqBtn.click();
		assert.equal(
			nativeClicks,
			1,
			"Native sound settings handler must run exactly once",
		);
		assert.equal(
			standaloneOpened,
			false,
			"Standalone modal must NOT be opened when native settings button exists",
		);
	});

	test("Repeated equalizer UI sync creates one native modal observer", () => {
		const previousObserver = global.MutationObserver;
		let created = 0;
		global.MutationObserver = class {
			constructor() {
				created++;
			}
			observe() {}
		};
		try {
			appYa.equalizer.syncUi();
			appYa.equalizer.syncUi();
			appYa.equalizer.syncUi();
			assert.equal(created, 1);
		} finally {
			global.MutationObserver = previousObserver;
		}
	});
});

test("AI skipping follows live settings and disabling cancels a pending metadata action", async () => {
	let enabled = false, changeTrack, resolveInfo, clicks = 0;
	const listeners = {};
	const action = { click: () => { clicks++; } };
	const bar = { querySelector: key => key.includes("PAUSE_BUTTON") || key.includes("aria-pressed") ? action : null };
	const context = vm.createContext({
		console, appYa: {}, appYaCore: {},
		window: { addEventListener(name, fn) { listeners[name] = fn; } },
		document: { querySelector: () => null, querySelectorAll: () => [bar] },
		localStorage: { getItem: () => String(enabled) },
		createYandexDownloads: () => ({}),
		createYandexPlayerUI: () => ({ observePlayback(fn) { changeTrack = fn; }, syncPlayerUI() {} }),
	});
	for (const name of ["download-common", "player-dom", "main"]) {
		const file = path.join(__dirname, "../js/sites/yandex", name + ".js");
		vm.runInContext(fs.readFileSync(file, "utf8"), context);
	}
	context.appYa.fetchTrackInfo = () => new Promise(resolve => { resolveInfo = resolve; });
	context.appYa.monitorAudioConstructor();
	const finish = async id => {
		resolveInfo({ trackinfo: { id, credits: [{ title: "Использование ИИ" }] } });
		await new Promise(setImmediate);
	};
	changeTrack("1");
	await new Promise(setImmediate);
	await finish("1");
	assert.equal(clicks, 0);
	enabled = true;
	changeTrack("2");
	await new Promise(setImmediate);
	await finish("2");
	assert.equal(clicks, 1);
	changeTrack("3");
	await new Promise(setImmediate);
	enabled = false;
	listeners["appYa:ai-setting"]();
	enabled = true;
	await finish("3");
	assert.equal(clicks, 1);
});
