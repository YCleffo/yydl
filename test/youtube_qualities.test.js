const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(__dirname, "..");
function runInContext(source, context, options) {
	if (source.includes('"appYa_media_jobs"') && !context.appYaCore?.jobState) {
		vm.runInContext(
			fs.readFileSync(path.join(root, "js/core/job-state.js"), "utf8"),
			context,
			{ filename: "js/core/job-state.js" },
		);
	}
	if (source.includes('"YouTubeAdapter"')) {
		const buttonRenderer = context.appYaCore?.setDownloadButtonState;
		for (const [file, ready] of [
			["js/core/sources.js", () => context.appYaCore?.assertCapabilities],
			[
				"js/generated/source-catalog.js",
				() => context.appYaSourceCatalog,
			],
			["js/core/url-policy.js", () => context.appYaCore?.urlPolicy],
			["js/core/media.js", () => context.appYaCore?.sanitizeFilename],
			["js/core/job-state.js", () => context.appYaCore?.jobState],
			[
				"js/core/format-planner.js",
				() => context.appYaCore?.formatPlanner,
			],
			[
				"js/core/download-planner.js",
				() => context.appYaCore?.downloadPlanner,
			],
			[
				"js/core/filename-builder.js",
				() => context.appYaCore?.buildMediaFilename,
			],
			["js/core/media-session.js", () => context.appYaCore?.MediaSession],
			[
				"js/core/download-runner.js",
				() =>
					context.appYaCore?.saveBlob &&
					context.appYaCore?.executeTabDownload,
			],
			["js/core/ui.js", () => context.appYaCore?.showToast],
			["js/sites/youtube/media.js", () => context.appYaYoutubeMedia],
			[
				"js/sites/youtube/main.js",
				() => context.appYaYoutubeResolvePageData,
			],
		])
			if (!ready())
				vm.runInContext(
					fs.readFileSync(path.join(root, file), "utf8"),
					context,
					{ filename: file },
				);
		if (!context.appYaCore.sources.has("youtube")) {
			const mockedMedia = context.appYaYoutubeMedia;
			vm.runInContext(
				fs.readFileSync(
					path.join(root, "js/sites/youtube/media.js"),
					"utf8",
				),
				context,
				{ filename: "js/sites/youtube/media.js" },
			);
			if (mockedMedia) context.appYaYoutubeMedia = mockedMedia;
		}
		if (buttonRenderer)
			context.appYaCore.setDownloadButtonState = buttonRenderer;
	}
	return vm.runInContext(source, context, options);
}

test("YouTube adapter exposes all available qualities (including 1080p/4K adaptive) and audio for download", async () => {
	const root = path.resolve(__dirname, "..");
	const location = new URL("https://www.youtube.com/watch?v=mkbhdvideo1");
	const entity = {
		source: "youtube",
		type: "video",
		id: "mkbhdvideo1",
		pageUrl: location.href,
		title: "Apple Homeview Impressions: Not Convinced!",
		author: "Marques Brownlee",
		thumbnail: "https://i.ytimg.com/vi/mkbhdvideo1/hqdefault.jpg",
		items: [
			{
				id: "video:0",
				index: 0,
				kind: "video",
				representations: [
					// Single-file format (typically only 360p on modern YouTube)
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
						delivery: "single",
						requiresMerge: false,
					},
				],
			},
		],
		metadata: {
			adaptiveFormats: [
				// High resolution adaptive streams
				{
					id: "313",
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=313",
					mime: "video/mp4",
					container: "mp4",
					ext: "mp4",
					height: 2160,
					quality: "2160p",
					hasVideo: true,
					delivery: "adaptive",
					requiresMerge: true,
				},
				{
					id: "137",
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=137",
					mime: "video/mp4",
					container: "mp4",
					ext: "mp4",
					height: 1080,
					quality: "1080p",
					hasVideo: true,
					delivery: "adaptive",
					requiresMerge: true,
				},
				{
					id: "136",
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=136",
					mime: "video/mp4",
					container: "mp4",
					ext: "mp4",
					height: 720,
					quality: "720p",
					hasVideo: true,
					delivery: "adaptive",
					requiresMerge: true,
				},
				{
					id: "135",
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=135",
					mime: "video/mp4",
					container: "mp4",
					ext: "mp4",
					height: 480,
					quality: "480p",
					hasVideo: true,
					delivery: "adaptive",
					requiresMerge: true,
				},
				{
					id: "140",
					kind: "audio",
					url: "https://r.googlevideo.com/videoplayback?itag=140",
					mime: "audio/mp4",
					container: "m4a",
					ext: "m4a",
					bitrate: 128000,
					hasAudio: true,
					delivery: "adaptive",
					requiresMerge: true,
				},
			],
		},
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
				if (message.action === "appya.resolve-youtube")
					return { success: true, entity };
				if (message.action === "appya.media.download") {
					tasks.push(message.data);
					return {
						success: true,
						taskId: `media:youtube:${message.data.entityId}:${message.data.kind}:${message.data.formatId}`,
					};
				}
				if (message.action === "appya.get-media-job")
					return { success: true, job: null };
				return null;
			},
		},
		storage: {
			local: {
				get: async () => ({}),
				set: async () => {},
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
		"js/core/download-runner.js",
		"js/core/format-planner.js",
		"js/core/download-planner.js",
		"js/core/ui.js",
		"js/core/runtime.js",
		"js/sites/youtube/main.js",
		"js/sites/youtube/content.js",
	]) {
		runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, {
			filename: file,
		});
	}

	const adapter = context.appYaSites.youtube;
	const ask = (message) =>
		new Promise((resolve) => listener(message, {}, resolve));

	// 1. Resolve entity
	await adapter.resolveEntity({ force: true });
	const formats = adapter.getFormats();

	// Verify all resolutions are present in formats
	assert.ok(
		formats.length >= 5,
		"Should have 2160p, 1080p, 720p, 480p, 360p",
	);
	assert.equal(
		formats[0].height,
		2160,
		"First format should be 2160p (highest)",
	);
	assert.ok(
		formats.some((f) => f.height === 1080),
		"1080p should be present",
	);
	assert.ok(
		formats.some((f) => f.height === 720),
		"720p should be present",
	);
	assert.ok(
		formats.some((f) => f.height === 480),
		"480p should be present",
	);
	assert.ok(
		formats.some((f) => f.height === 360),
		"360p should be present",
	);

	// 2. Select 1080p and download
	await ask({ action: "appya.set-youtube-quality", formatId: "137" });
	const dl1080 = await ask({
		action: "appya.download-current-media",
		kind: "video",
	});
	assert.equal(dl1080.success, true);
	assert.equal(tasks[0].formatId, "137");
	assert.match(tasks[0].filename, /1080p\.mp4/);
	assert.equal(
		tasks[0].fallbackUrl,
		"https://r.googlevideo.com/videoplayback?itag=18",
	);
	assert.equal(tasks[0].fallbackFormatId, "18");

	// 3. Select 4K (2160p) and download
	await ask({ action: "appya.set-youtube-quality", formatId: "313" });
	const dl4k = await ask({
		action: "appya.download-current-media",
		kind: "video",
	});
	assert.equal(dl4k.success, true);
	assert.equal(tasks[1].formatId, "313");
	assert.match(tasks[1].filename, /2160p\.mp4/);

	// 4. Download audio track
	const dlAudio = await ask({
		action: "appya.download-current-media",
		kind: "audio",
	});
	assert.equal(dlAudio.success, true);
	assert.equal(tasks[2].kind, "audio");
	assert.equal(tasks[2].formatId, "140");
	assert.match(tasks[2].filename, /audio\.mp3/);
	assert.equal(tasks[2].container, "mp3");
	assert.equal(tasks[2].mime, "audio/mpeg");
	assert.equal(tasks[2].processors[0].type, "audio-tag");
	assert.equal(tasks[2].metadata.title, tasks[2].title);
	assert.equal(tasks[2].metadata.artist, tasks[2].author);

	// 5. Page context exposes both video and audio capabilities
	const pageContext = await ask({ action: "appya.get-page-context" });
	assert.equal(pageContext.capabilities.downloadVideo, true);
	assert.equal(pageContext.capabilities.downloadAudio, true);
	listener({
		action: "appya.media-job-update",
		job: {
			taskId: "media:youtube:mkbhdvideo1:video:137",
			entityId: "mkbhdvideo1",
			kind: "video",
			state: "failed",
			phase: "failed",
			replacedByTaskId: "media:youtube:mkbhdvideo1:video:18",
		},
	}, {}, () => {});
	assert.notEqual(adapter.currentEntity, null, "fallback keeps available formats visible");

	// A failure for an earlier format cannot invalidate the active audio job.
	listener({
		action: "appya.media-job-update",
		job: {
			taskId: "media:youtube:mkbhdvideo1:video:313",
			entityId: "mkbhdvideo1",
			kind: "video",
			state: "failed",
			phase: "failed",
			error: "Network stalled",
		},
	}, {}, () => {});
	assert.notEqual(adapter.currentEntity, null);
	// Failure of the selected transfer must discard its expiring URLs before retry.
	listener({
		action: "appya.media-job-update",
		job: { ...adapter.currentJob, state: "failed", phase: "failed", error: "Network stalled" },
	}, {}, () => {});
	assert.equal(adapter.currentEntity, null);
	assert.equal(adapter.hasReadyMedia(), false);
});

test("Popup renders all available video qualities (including adaptive 1080p/4K) in quality-select dropdown", async () => {
	const root = path.resolve(__dirname, "..");
	class Element {
		constructor(tag = "div") {
			this.tagName = tag;
			this.children = [];
			this.dataset = {};
			this.listeners = {};
			this.hidden = false;
			this.className = "";
			this.value = "";
			this._text = "";
		}
		set textContent(value) {
			this._text = String(value);
			this.children = [];
		}
		get textContent() {
			return (
				this._text +
				this.children.map((child) => child.textContent).join("")
			);
		}
		append(...children) {
			this.children.push(...children);
		}
		replaceChildren(...children) {
			this._text = "";
			this.children = children;
		}
		get childElementCount() {
			return this.children.filter((child) => child.tagName !== "#text")
				.length;
		}
		addEventListener(type, handler) {
			this.listeners[type] = handler;
		}
		async click() {
			return this.listeners.click?.({ target: this });
		}
	}

	function find(node, predicate) {
		if (predicate(node)) return node;
		for (const child of node.children) {
			const found = find(child, predicate);
			if (found) return found;
		}
		return null;
	}

	const ids = Object.fromEntries(
		[
			"popup",
			"sourceBadge",
			"mainView",
			"settingsView",
			"settingsButton",
			"homeButton",
			"siteOptions",
			"saveHistory",
			"historyCount",
		].map((id) => [id, new Element()]),
	);
	const document = {
		readyState: "loading",
		getElementById: (id) => ids[id],
		createElement: (tag) => new Element(tag),
		createTextNode: (value) => {
			const el = new Element("#text");
			el.textContent = value;
			return el;
		},
		addEventListener() {},
	};

	const entity = {
		source: "youtube",
		id: "mkbhdvideo1",
		title: "Apple Homeview Impressions: Not Convinced!",
		items: [
			{
				id: "video:0",
				index: 0,
				kind: "video",
				representations: [
					{
						id: "18",
						kind: "video",
						url: "https://r.googlevideo.com/videoplayback?itag=18",
						height: 360,
						quality: "360p",
						hasAudio: true,
						hasVideo: true,
					},
				],
			},
		],
		metadata: {
			adaptiveFormats: [
				{
					id: "140",
					kind: "audio",
					url: "https://r.googlevideo.com/videoplayback?itag=140",
					mime: "audio/mp4",
					container: "m4a",
					hasAudio: true,
				},
				{
					id: "313",
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=313",
					height: 2160,
					quality: "2160p",
				},
				{
					id: "137",
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=137",
					height: 1080,
					quality: "1080p",
				},
				{
					id: "136",
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=136",
					height: 720,
					quality: "720p",
				},
				{
					id: "140",
					kind: "audio",
					url: "https://r.googlevideo.com/videoplayback?itag=140",
				},
			],
		},
		bestThumbnail: {
			url: "https://i.ytimg.com/vi/mkbhdvideo1/maxres.jpg",
			width: 1280,
			height: 720,
		},
	};

	const chrome = {
		tabs: {
			query: async () => [
				{ id: 11, url: "https://www.youtube.com/watch?v=mkbhdvideo1" },
			],
			sendMessage: async () => ({
				supported: true,
				source: "youtube",
				entity,
				capabilities: {
					downloadVideo: true,
					downloadAudio: true,
					downloadThumbnail: true,
					requiresAuth: false,
				},
			}),
		},
		storage: {
			local: { get: async () => ({}) },
			onChanged: { addListener() {} },
		},
		runtime: {
			sendMessage: async (message) =>
				message.action === "appya.auth.state"
					? {
							success: true,
							state: { status: "connected", authenticated: true },
						}
					: { success: true },
			openOptionsPage() {},
		},
	};

	const context = vm.createContext({
		document,
		chrome,
		URL,
		Date,
		console,
		setTimeout: () => 1,
		clearTimeout() {},
	});
	for (const file of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/core/format-planner.js",
		"js/core/runtime.js",
		"js/core/job-state.js",
		"js/sites/youtube/media.js",
		"js/popup.js",
	]) {
		runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, {
			filename: file,
		});
	}

	await context.appYaPopup.refresh();
	const select = find(ids.mainView, (item) => item.tagName === "select");
	assert.ok(select, "Select element must be rendered");

	// Verify options exist for 2160p, 1080p, 720p, 360p
	const options = select.children.map((opt) => opt.value);
	assert.ok(options.includes("313"), "2160p option exists");
	assert.ok(options.includes("137"), "1080p option exists");
	assert.ok(options.includes("136"), "720p option exists");
	assert.ok(options.includes("18"), "360p option exists");

	// Verify audio button is rendered
	const audioBtn = find(
		ids.mainView,
		(item) => item.dataset.label === "Скачать аудио",
	);
	assert.ok(audioBtn, "Audio download button must be rendered");
});

test("YouTube popover closes on toggle click, Escape key, or outside click", async () => {
	const root = path.resolve(__dirname, "..");
	const listeners = {};
	const bodyChildren = [];
	const document = {
		body: {
			appendChild: (child) => {
				bodyChildren.push(child);
				child.parentNode = document.body;
				return child;
			},
		},
		querySelector: (sel) =>
			bodyChildren.find(
				(el) => el.className === sel.replace(/^\./, ""),
			) || null,
		createElement: (tag) => ({
			tagName: tag,
			className: "",
			children: [],
			listeners: {},
			style: {},
			dataset: {},
			attributes: {},
			appendChild(child) {
				this.children.push(child);
				child.parentNode = this;
				return child;
			},
			setAttribute(k, v) {
				this.attributes[k] = String(v);
			},
			getAttribute(k) {
				return this.attributes[k];
			},
			remove() {
				const idx = bodyChildren.indexOf(this);
				if (idx !== -1) bodyChildren.splice(idx, 1);
			},
			contains(el) {
				return this === el || this.children.includes(el);
			},
			addEventListener(type, handler) {
				this.listeners[type] = handler;
			},
		}),
		addEventListener(type, handler) {
			listeners[type] = listeners[type] || [];
			listeners[type].push(handler);
		},
		removeEventListener(type, handler) {
			if (listeners[type])
				listeners[type] = listeners[type].filter(
					(fn) => fn !== handler,
				);
		},
	};
	const trigger = {
		getBoundingClientRect: () => ({ left: 100, bottom: 200 }),
		contains: (el) => el === trigger,
	};
	const windowMock = {
		addEventListener: (type, handler) =>
			document.addEventListener(type, handler),
		removeEventListener: (type, handler) =>
			document.removeEventListener(type, handler),
	};
	const context = vm.createContext({
		document,
		window: windowMock,
		URL,
		Date,
		console,
		location: new URL("https://www.youtube.com/watch?v=mkbhdvideo1"),
		chrome: {
			storage: { local: { get: async () => ({}) } },
			runtime: { onMessage: { addListener() {} } },
		},
		appYaCore: { selectSiteAdapter: () => null },
		appYaSites: {},
	});
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/main.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/content.js"), "utf8"),
		context,
	);

	const adapter = context.appYaSites.youtube;
	adapter.currentEntity = {
		items: [
			{
				id: "video:0",
				index: 0,
				kind: "video",
				representations: [
					{
						id: "18",
						kind: "video",
						url: "https://r.googlevideo.com/18",
						height: 360,
						quality: "360p",
					},
				],
			},
		],
		metadata: {
			adaptiveFormats: [
				{
					id: "313",
					kind: "video",
					url: "https://r.googlevideo.com/313",
					height: 2160,
					quality: "2160p",
				},
			],
		},
	};

	// 1. Open popover
	adapter.showMenu(trigger);
	assert.ok(
		document.querySelector(".youtube-popover"),
		"Menu should be open in DOM",
	);

	// 2. Click trigger again -> should close (toggle behavior)
	adapter.showMenu(trigger);
	assert.equal(
		document.querySelector(".youtube-popover"),
		null,
		"Menu should be closed after second trigger click",
	);

	// 3. Open popover again and press Escape -> should close
	adapter.showMenu(trigger);
	assert.ok(
		document.querySelector(".youtube-popover"),
		"Menu should be open again",
	);
	const keyHandlers = listeners.keydown || [];
	keyHandlers.forEach((fn) => fn({ key: "Escape" }));
	assert.equal(
		document.querySelector(".youtube-popover"),
		null,
		"Menu should close on Escape",
	);

	// 4. Open popover and click outside -> should close
	adapter.showMenu(trigger);
	assert.ok(document.querySelector(".youtube-popover"), "Menu open");
	const clickHandlers = listeners.click || [];
	const outsideElement = { tagName: "div" };
	clickHandlers.forEach((fn) => fn({ target: outsideElement }));
	assert.equal(
		document.querySelector(".youtube-popover"),
		null,
		"Menu should close on outside click",
	);

	// 5. Open popover and scroll inside -> should NOT close
	adapter.showMenu(trigger);
	const menu = document.querySelector(".youtube-popover");
	assert.ok(menu, "Menu open before scroll test");
	const scrollHandlers = listeners.scroll || [];
	scrollHandlers.forEach((fn) => fn({ type: "scroll", target: menu }));
	assert.ok(
		document.querySelector(".youtube-popover"),
		"Menu must remain open when scrolling inside popover",
	);

	// 6. Scroll outside -> should close
	scrollHandlers.forEach((fn) =>
		fn({ type: "scroll", target: outsideElement }),
	);
	assert.equal(
		document.querySelector(".youtube-popover"),
		null,
		"Menu must close when scrolling outside",
	);

	// 7. Trigger near the bottom of the viewport -> popover opens UPWARDS
	const bottomTrigger = {
		getBoundingClientRect: () => ({ left: 100, top: 720, bottom: 756 }),
		contains: (el) => el === bottomTrigger,
	};
	adapter.showMenu(bottomTrigger);
	const upMenu = document.querySelector(".youtube-popover");
	assert.ok(upMenu, "Menu open near bottom");
	assert.equal(
		upMenu.getAttribute("data-placement"),
		"top",
		"Popover must open upwards when bottom space is insufficient",
	);
	const topVal = parseFloat(upMenu.style.top);
	assert.ok(topVal < 720, "Top position must be above trigger");
	adapter.closeMenu();
});

test("YouTube resolvePageData resolves adaptive formats through the current Innertube fallback chain when web SABR is present", async () => {
	const root = path.resolve(__dirname, "..");
	const mockAndroidResponse = {
		streamingData: {
			formats: [
				{
					itag: 18,
					mimeType: 'video/mp4; codecs="avc1.42001e, mp4a.40.2"',
					url: "https://r.googlevideo.com/videoplayback?itag=18",
					height: 360,
					qualityLabel: "360p",
				},
			],
			adaptiveFormats: [
				{
					itag: 313,
					mimeType: 'video/webm; codecs="vp9"',
					url: "https://r.googlevideo.com/videoplayback?itag=313",
					height: 2160,
					qualityLabel: "2160p",
				},
				{
					itag: 137,
					mimeType: 'video/mp4; codecs="avc1.640028"',
					url: "https://r.googlevideo.com/videoplayback?itag=137",
					height: 1080,
					qualityLabel: "1080p",
				},
				{
					itag: 140,
					mimeType: 'audio/mp4; codecs="mp4a.40.2"',
					url: "https://r.googlevideo.com/videoplayback?itag=140",
					bitrate: 128000,
				},
			],
		},
		videoDetails: {
			videoId: "mkbhdvideo1",
			title: "Apple Homeview Impressions: Not Convinced!",
			author: "Marques Brownlee",
		},
	};

	const requestedPayloads = [];
	const fetchMock = async (url, options) => {
		const payload = JSON.parse(options.body);
		requestedPayloads.push(payload);
		return {
			ok: true,
			json: async () =>
				payload.context.client.clientName === "VISIONOS"
					? mockAndroidResponse
					: {
							playabilityStatus: { status: "OK" },
							streamingData: {},
							videoDetails: mockAndroidResponse.videoDetails,
						},
		};
	};

	const context = vm.createContext({
		location: new URL("https://www.youtube.com/watch?v=mkbhdvideo1"),
		fetch: fetchMock,
		URL,
		Date,
		console,
		document: { querySelector: () => null, getElementById: () => null },
		ytInitialPlayerResponse: {
			playabilityStatus: { status: "OK" },
			videoDetails: {
				videoId: "mkbhdvideo1",
				title: "Apple Homeview Impressions: Not Convinced!",
				author: "Marques Brownlee",
			},
			streamingData: {
				formats: [
					{
						itag: 18,
						mimeType: 'video/mp4; codecs="avc1.42001e, mp4a.40.2"',
						url: "https://r.googlevideo.com/videoplayback?itag=18&stale=1",
						height: 360,
						qualityLabel: "360p",
					},
				],
				adaptiveFormats: [
					// SABR format without url or cipher
					{
						itag: 137,
						mimeType: 'video/mp4; codecs="avc1.640028"',
						height: 1080,
						qualityLabel: "1080p",
					},
				],
			},
		},
		chrome: {
			storage: { local: { get: async () => ({}) } },
			runtime: { onMessage: { addListener() {} } },
		},
		appYaCore: { selectSiteAdapter: () => null },
		appYaSites: {},
	});
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/main.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(
			path.join(root, "js/sites/youtube/background.js"),
			"utf8",
		),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/content.js"), "utf8"),
		context,
	);

	const resultPromise =
		context.appYaSites.youtube.resolvePageData("mkbhdvideo1");
	assert.equal(
		typeof resultPromise?.then,
		"function",
		"resolvePageData must be thenable so executeScript awaits it",
	);
	const result = await resultPromise;
	assert.ok(result.entity, "Entity resolved");
	assert.equal(result.entity.items[0].representations.find((format) => format.id === "18")?.url,
		"https://r.googlevideo.com/videoplayback?itag=18",
		"the fresh player URL replaces a matching stale page URL");
	const requestedClients = requestedPayloads.map(
		(payload) => payload.context.client.clientName,
	);
	assert.ok(
		requestedClients.includes("VISIONOS"),
		"VisionOS no-PO-token fallback must be requested",
	);
	assert.equal(requestedClients.length, 2, "a usable first batch avoids more profiles");
	assert.ok(requestedClients.includes("WEB_EMBEDDED_PLAYER"),
		"first batch includes the embeddable client");
	assert.ok(
		result.entity.metadata.adaptiveFormats.some((f) => f.height === 2160),
		"4K format resolved",
	);
	assert.ok(
		result.entity.metadata.adaptiveFormats.some((f) => f.height === 1080),
		"1080p format resolved",
	);
	assert.ok(
		result.entity.metadata.adaptiveFormats.some((f) => f.kind === "audio"),
		"Audio format resolved",
	);
});

test("Regression: Shorts resolver falls back to Innertube even before page player metadata is populated", async () => {
	const root = path.resolve(__dirname, "..");
	let fetchCount = 0;
	const context = vm.createContext({
		location: new URL("https://www.youtube.com/shorts/5070Z85r-L0"),
		fetch: async (_url, options) => {
			fetchCount++;
			const payload = JSON.parse(options.body);
			const hasStreams = payload.context.client.clientName === "VISIONOS";
			return {
				ok: true,
				json: async () => ({
					playabilityStatus: { status: "OK" },
					videoDetails: {
						videoId: "5070Z85r-L0",
						title: "Short",
						author: "Creator",
					},
					streamingData: hasStreams
						? {
								adaptiveFormats: [
									{
										itag: 137,
										mimeType:
											'video/mp4; codecs="avc1.640028"',
										url: "https://r.googlevideo.com/v137",
										height: 1080,
										qualityLabel: "1080p",
									},
									{
										itag: 140,
										mimeType:
											'audio/mp4; codecs="mp4a.40.2"',
										url: "https://r.googlevideo.com/a140",
										bitrate: 128000,
									},
								],
							}
						: {},
				}),
			};
		},
		document: { querySelector: () => null, getElementById: () => null },
		URL,
		console,
		appYaCore: { selectSiteAdapter: () => null },
		appYaSites: {},
	});
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/main.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(
			path.join(root, "js/sites/youtube/background.js"),
			"utf8",
		),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/content.js"), "utf8"),
		context,
	);
	const result =
		await context.appYaSites.youtube.resolvePageData("5070Z85r-L0");
	assert.ok(fetchCount > 0, "Innertube fallback must be attempted");
	assert.ok(
		result.entity,
		"Shorts entity must resolve without initial page metadata",
	);
	assert.ok(
		result.entity.metadata.adaptiveFormats.some((f) => f.height === 1080),
	);
	assert.ok(
		result.entity.metadata.adaptiveFormats.some((f) => f.kind === "audio"),
	);
});

test("YouTube adapter allows selecting and downloading 144p, 240p, and higher resolutions without forcing 360p", async () => {
	const root = path.resolve(__dirname, "..");
	const location = new URL("https://www.youtube.com/watch?v=mkbhdvideo1");
	const entity = {
		source: "youtube",
		type: "video",
		id: "mkbhdvideo1",
		pageUrl: location.href,
		title: "Test Video",
		author: "Creator",
		thumbnail: "https://i.ytimg.com/vi/mkbhdvideo1/hqdefault.jpg",
		items: [
			{
				id: "video:0",
				index: 0,
				kind: "video",
				representations: [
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
		metadata: {
			adaptiveFormats: [
				{
					id: "140",
					kind: "audio",
					url: "https://r.googlevideo.com/videoplayback?itag=140",
					mime: "audio/mp4",
					container: "m4a",
					hasAudio: true,
				},
				{
					id: "137",
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=137",
					mime: "video/mp4",
					ext: "mp4",
					height: 1080,
					quality: "1080p",
					hasVideo: true,
				},
				{
					id: "133",
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=133",
					mime: "video/mp4",
					ext: "mp4",
					height: 240,
					quality: "240p",
					hasVideo: true,
				},
				{
					id: "160",
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=160",
					mime: "video/mp4",
					ext: "mp4",
					height: 144,
					quality: "144p",
					hasVideo: true,
				},
			],
		},
	};

	const tasks = [];
	const chrome = {
		runtime: {
			onMessage: { addListener() {} },
			async sendMessage(message) {
				if (message.action === "appya.resolve-youtube")
					return { success: true, entity };
				if (message.action === "appya.media.download") {
					tasks.push(message.data);
					return {
						success: true,
						taskId: `media:${message.data.formatId}`,
					};
				}
				if (message.action === "appya.get-media-job")
					return { success: true, job: null };
				return null;
			},
		},
		storage: { local: { get: async () => ({}), set: async () => {} } },
	};
	const context = vm.createContext({
		location,
		document: {
			documentElement: {},
			querySelector: () => null,
			querySelectorAll: () => [],
			addEventListener() {},
		},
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
		"js/core/download-runner.js",
		"js/core/format-planner.js",
		"js/core/download-planner.js",
		"js/core/ui.js",
		"js/core/runtime.js",
		"js/sites/youtube/main.js",
		"js/sites/youtube/content.js",
	]) {
		runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, {
			filename: file,
		});
	}

	const adapter = context.appYaSites.youtube;
	await adapter.resolveEntity({ force: true });

	// Default "best" must choose 1080p, NOT force 360p
	const best = adapter.getSelectedMedia();
	assert.equal(
		best.height,
		1080,
		"Best quality must choose 1080p, not downgrade to 360p",
	);

	// Select 144p
	await adapter.selectFormat("160");
	const media144 = adapter.getSelectedMedia();
	assert.equal(media144.height, 144);
	assert.equal(media144.id, "160");
	await adapter.requestDownload("video", "160");
	assert.equal(tasks[0].formatId, "160");
	assert.match(tasks[0].filename, /144p\.mp4/);

	// Select 240p
	await adapter.selectFormat("133");
	const media240 = adapter.getSelectedMedia();
	assert.equal(media240.height, 240);
	assert.equal(media240.id, "133");
	await adapter.requestDownload("video", "133");
	assert.equal(tasks[1].formatId, "133");
	assert.match(tasks[1].filename, /240p\.mp4/);
});

test("YouTube adapter injects Shorts download button into reel-action-bar-view-model with quality options", async () => {
	const root = path.resolve(__dirname, "..");
	const location = new URL("https://www.youtube.com/shorts/shorts12345");
	class MockElement {
		constructor(tagName = "div") {
			this.tagName = tagName.toUpperCase();
			this.children = [];
			this.dataset = {};
			this.attributes = {};
			this.listeners = {};
			this.className = "";
			this.disabled = false;
			this.parentNode = null;
			this.style = {};
		}
		setAttribute(k, v) {
			this.attributes[k] = String(v);
			if (k.startsWith("data-"))
				this.dataset[
					k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
				] = String(v);
		}
		getAttribute(k) {
			return this.attributes[k] || null;
		}
		addEventListener(n, fn) {
			this.listeners[n] = fn;
		}
		appendChild(c) {
			c.parentNode = this;
			this.children.push(c);
			return c;
		}
		insertBefore(c, ref) {
			c.parentNode = this;
			const idx = this.children.indexOf(ref);
			if (idx >= 0) this.children.splice(idx, 0, c);
			else this.children.push(c);
			return c;
		}
		querySelector(sel) {
			if (sel.includes("pivot"))
				return (
					this.children.find(
						(c) => c.tagName === "PIVOT-BUTTON-VIEW-MODEL",
					) || null
				);
			if (sel.includes("button"))
				return (
					this.children.find((c) => c.tagName === "BUTTON") || this
				);
			return null;
		}
		querySelectorAll() {
			return [];
		}
		remove() {
			if (this.parentNode)
				this.parentNode.children = this.parentNode.children.filter(
					(x) => x !== this,
				);
		}
	}
	const reelBar = new MockElement("reel-action-bar-view-model");
	reelBar.className =
		"ytwReelActionBarViewModelHost ytwReelActionBarViewModelHostDesktop";
	const pivot = new MockElement("pivot-button-view-model");
	reelBar.appendChild(pivot);

	const doc = {
		querySelector(sel) {
			if (sel.includes("reel-action-bar-view-model")) return reelBar;
			return null;
		},
		querySelectorAll(sel) {
			const res = [];
			const search = (node) => {
				if (
					sel.includes("youtube-shorts-download-host") &&
					node.className?.includes("youtube-shorts-download-host")
				)
					res.push(node);
				if (
					sel.includes("youtube-shorts-quality-host") &&
					node.className?.includes("youtube-shorts-quality-host")
				)
					res.push(node);
				if (
					sel.includes('^="youtube-"') &&
					node.dataset?.appyaDownload?.startsWith("youtube-")
				)
					res.push(node);
				for (const child of node.children || []) search(child);
			};
			search(reelBar);
			return res;
		},
		createElement(tag) {
			return new MockElement(tag);
		},
		body: new MockElement("body"),
	};

	const chrome = {
		runtime: {
			onMessage: { addListener() {} },
			async sendMessage() {
				return { success: true };
			},
		},
		storage: { local: { get: async () => ({}), set: async () => {} } },
	};
	const context = vm.createContext({
		location,
		document: doc,
		window: { location, addEventListener() {}, removeEventListener() {} },
		globalThis: null,
		console,
		setTimeout,
		clearTimeout,
		chrome,
		URL,
		requestAnimationFrame: () => 1,
		cancelAnimationFrame() {},
		addEventListener() {},
		removeEventListener() {},
		appYa: { icons: { get: () => "" } },
	});
	context.globalThis = context;
	for (const file of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/core/download-runner.js",
		"js/core/format-planner.js",
		"js/core/download-planner.js",
		"js/core/ui.js",
		"js/core/runtime.js",
		"js/sites/youtube/media.js",
		"js/sites/youtube/main.js",
		"js/sites/youtube/content.js",
	]) {
		runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, {
			filename: file,
		});
	}

	const adapter = context.appYaSites.youtube;
	assert.equal(adapter.getSurface(), "shorts");
	adapter.syncUi();

	assert.ok(
		reelBar.children.length >= 2,
		"Shorts host injected into reel action bar",
	);
	const host = reelBar.children.find((c) =>
		c.className?.includes("youtube-shorts-download-host"),
	);
	const qualityHost = reelBar.children.find((c) =>
		c.className?.includes("youtube-shorts-quality-host"),
	);
	const playlistHost = reelBar.children.find((c) =>
		c.className?.includes("youtube-shorts-playlist-host"),
	);
	assert.ok(
		host,
		"youtube-shorts-download-host element present in reel action bar",
	);
	assert.ok(qualityHost, "Shorts gets a separate quality-selection action");
	assert.equal(playlistHost, undefined, "YouTube owns the playlist action");
	assert.match(host.innerHTML, /ytSpecButtonShapeWithLabelHost/);
	assert.match(qualityHost.innerHTML, /ytSpecButtonShapeWithLabelLabel/);
	assert.equal(
		reelBar.children[reelBar.children.length - 1],
		pivot,
		"Pivot button remains at end",
	);
});

test("Regression: repeated Shorts sync keeps the nested download button instead of deleting it", async () => {
	const root = path.resolve(__dirname, "..");
	const location = new URL("https://www.youtube.com/shorts/5070Z85r-L0");
	const actionRoot = {
		children: [],
		querySelector() {
			return null;
		},
		appendChild(node) {
			node.parentNode = this;
			if (!this.children.includes(node)) this.children.push(node);
		},
		insertBefore(node) {
			this.appendChild(node);
		},
	};
	const button = {
		dataset: { appyaDownload: "youtube-shorts", videoId: "5070Z85r-L0" },
		disabled: false,
		parentNode: null,
		remove() {
			this.removed = true;
		},
	};
	const host = {
		className: "youtube-shorts-download-host",
		dataset: {},
		parentNode: actionRoot,
		querySelector(sel) {
			return sel.includes("youtube-shorts") && !sel.includes("quality")
				? button
				: null;
		},
		contains(node) {
			return node === button;
		},
		remove() {
			this.removed = true;
		},
	};
	const qualityButton = {
		dataset: {
			appyaDownload: "youtube-shorts-quality",
			videoId: "5070Z85r-L0",
		},
		disabled: false,
		parentNode: null,
	};
	const qualityHost = {
		className: "youtube-shorts-quality-host",
		dataset: {},
		parentNode: actionRoot,
		querySelector(sel) {
			return sel.includes("youtube-shorts-quality")
				? qualityButton
				: null;
		},
		remove() {
			this.removed = true;
		},
	};
	const playlistHost = {
		className: "youtube-shorts-playlist-host",
		dataset: {},
		parentNode: actionRoot,
	};
	playlistHost.remove = () => {
		playlistHost.removed = true;
		actionRoot.children = actionRoot.children.filter((item) => item !== playlistHost);
	};
	const nativeSave = { className: "ytSpecButtonViewModelHost", click() { assert.fail("The native Save action must not be clicked"); } };
	button.parentNode = host;
	qualityButton.parentNode = qualityHost;
	actionRoot.children.push(host, qualityHost, nativeSave, playlistHost);

	const document = {
		querySelector() {
			return null;
		},
		querySelectorAll(selector) {
			if (selector === ".youtube-shorts-playlist-host") return actionRoot.children.filter((item) => item === playlistHost);
			if (selector === ".youtube-shorts-download-host") return [host];
			if (selector === ".youtube-shorts-quality-host")
				return [qualityHost];
			if (
				selector.includes("youtube-video") ||
				selector.includes("youtube-thumbnail")
			)
				return [];
			return [];
		},
		createElement() {
			throw new Error("must reuse existing hosts");
		},
	};
	const context = vm.createContext({
		location,
		document,
		URL,
		console,
		appYaCore: { selectSiteAdapter: () => null },
		appYaSites: {},
	});
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/main.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/content.js"), "utf8"),
		context,
	);
	const adapter = context.appYaSites.youtube;
	adapter.syncShortsButton(actionRoot, "5070Z85r-L0");
	adapter.syncShortsButton(actionRoot, "5070Z85r-L0");
	assert.notEqual(
		button.removed,
		true,
		"nested Shorts button must survive repeated sync",
	);
	assert.equal(button.dataset.videoId, "5070Z85r-L0");
	assert.equal(playlistHost.removed, true, "A legacy injected shortcut is removed");
	assert.ok(actionRoot.children.includes(nativeSave), "YouTube’s own Save action stays in the toolbar");
});

test("mediaJobTracker onDeterminingFilename strictly enforces registered task filename over videoplayback default", () => {
	const root = path.resolve(__dirname, "..");
	let determiningListener = null;
	const chrome = {
		runtime: { onMessage: { addListener() {} } },
		storage: { local: { get: async () => ({}), set: async () => {} } },
		downloads: {
			onChanged: { addListener() {} },
			onDeterminingFilename: {
				addListener(fn) {
					determiningListener = fn;
				},
			},
			search() {},
			cancel() {},
			erase() {},
		},
	};
	const context = vm.createContext({
		chrome,
		globalThis: null,
		console,
		setTimeout,
		clearTimeout,
		URL,
	});
	context.globalThis = context;
	runInContext(
		fs.readFileSync(path.join(root, "js/background/media-jobs.js"), "utf8"),
		context,
	);

	assert.ok(
		typeof determiningListener === "function",
		"onDeterminingFilename listener was registered",
	);
	const tracker = context.mediaJobTracker;
	const downloadUrl =
		"https://rr1---sn-4g5edn6s.googlevideo.com/videoplayback?expire=12345&id=test1";
	const expectedName = "Artist - Awesome Track (2024-05-10) - 360p.mp4";

	tracker.registerPendingFilename(downloadUrl, expectedName);

	let suggested = null;
	determiningListener(
		{
			id: 99,
			url: downloadUrl,
			filename: "videoplayback.mp4",
		},
		(arg) => {
			suggested = arg;
		},
	);

	assert.ok(suggested, "suggest was called with arguments");
	assert.equal(
		suggested.filename,
		expectedName,
		"Custom filename must override videoplayback",
	);
});

test("YouTube Shorts button renders circular action button with SVG and handles audio+video muxing in tab", async () => {
	const root = path.resolve(__dirname, "..");
	let tabMessageListener = null;
	const dummyDom = {
		created: [],
		body: { appendChild() {} },
		createElement(tag) {
			const el = {
				tagName: tag.toUpperCase(),
				className: "",
				style: {},
				dataset: {},
				innerHTML: "",
				attributes: {},
				children: [],
				parentNode: null,
				setAttribute(k, v) {
					this.attributes[k] = v;
				},
				getAttribute(k) {
					return this.attributes[k];
				},
				querySelector(sel) {
					if (sel.includes("button")) return this.button || null;
					if (sel.includes("label")) return this.label || null;
					return null;
				},
				querySelectorAll() {
					return [];
				},
				closest() {
					return this;
				},
				addEventListener() {},
				click() {},
				classList: { add() {}, remove() {} },
				insertBefore(child) {
					this.children.unshift(child);
					child.parentNode = this;
				},
				appendChild(child) {
					this.children.push(child);
					child.parentNode = this;
				},
				remove() {},
			};
			if (tag === "div") {
				el.button = dummyDom.createElement("button");
				el.label = dummyDom.createElement("span");
			}
			return el;
		},
		querySelector() {
			return null;
		},
		querySelectorAll() {
			return [];
		},
	};

	let downloadedBlob = null;

	const context = vm.createContext({
		location: new URL("https://www.youtube.com/shorts/5070Z85r-L0"),
		document: dummyDom,
		URL: Object.assign(class extends URL {}, {
			createObjectURL(blob) {
				downloadedBlob = blob;
				return "blob:http://dummy/123";
			},
			revokeObjectURL() {},
		}),
		Blob,
		fetch: async (url) => {
			const makeBox = (type, payload) => {
				const size = 8 + payload.length;
				const buf = new Uint8Array(size);
				buf[0] = (size >>> 24) & 0xff;
				buf[1] = (size >>> 16) & 0xff;
				buf[2] = (size >>> 8) & 0xff;
				buf[3] = size & 0xff;
				for (let i = 0; i < 4; i++) buf[4 + i] = type.charCodeAt(i);
				buf.set(payload, 8);
				return buf;
			};
			const writeU32 = (buf, offset, val) => {
				buf[offset] = (val >>> 24) & 0xff;
				buf[offset + 1] = (val >>> 16) & 0xff;
				buf[offset + 2] = (val >>> 8) & 0xff;
				buf[offset + 3] = val & 0xff;
			};
			const concat = (...arrays) => {
				const total = arrays.reduce((acc, a) => acc + a.length, 0);
				const out = new Uint8Array(total);
				let p = 0;
				for (const a of arrays) {
					out.set(a, p);
					p += a.length;
				}
				return out;
			};
			const ftyp = makeBox(
				"ftyp",
				new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]),
			);
			const mvhd = makeBox("mvhd", new Uint8Array(100));
			const trex = makeBox("trex", new Uint8Array(24));
			writeU32(trex, 12, 1);
			const mvex = makeBox("mvex", trex);
			const tkhd = makeBox("tkhd", new Uint8Array(84));
			writeU32(tkhd, 20, 1);
			const trak = makeBox("trak", tkhd);
			const moov = makeBox("moov", concat(mvhd, mvex, trak));
			const tfhd = makeBox("tfhd", new Uint8Array(20));
			writeU32(tfhd, 12, 1);
			const traf = makeBox("traf", tfhd);
			const moof = makeBox("moof", traf);
			const mdat = makeBox(
				"mdat",
				new Uint8Array(url?.includes("itag=140") ? 32 : 64),
			);
			const file = concat(ftyp, moov, moof, mdat);
			return {
				ok: true,
				status: 200,
				headers: {
					get: (name) =>
						name === "content-length"
							? String(file.byteLength)
							: null,
				},
				arrayBuffer: async () => file.buffer,
			};
		},
		setTimeout,
		clearTimeout,
		console,
		chrome: {
			storage: { local: { get: async () => ({}) } },
			runtime: {
				sendMessage: async (message) =>
					message.action === "appya.media.blob.reserve"
						? { success: true }
						: undefined,
				onMessage: {
					addListener(fn) {
						tabMessageListener = fn;
					},
				},
			},
		},
		appYaCore: {
			selectSiteAdapter: (adapters) => adapters[0],
			startSiteRuntime: () => ({}),
		},
		appYaSites: {},
	});

	runInContext(
		fs.readFileSync(path.join(root, "js/core/mp4-muxer.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/muxer-registry.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/download-runner.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/ui.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/main.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/content.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/sources.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/url-policy.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/media.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/media.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/download-client.js"), "utf8"),
		context,
	);

	assert.ok(
		typeof tabMessageListener === "function",
		"Runtime message listener registered",
	);

	let responseResult = null;
	const handled = tabMessageListener(
		{
			action: "appya.download-via-tab",
			job: {
				source: "youtube",
				entityId: "5070Z85r-L0",
				itemId: "5070Z85r-L0:0",
				kind: "video",
				formatId: "137",
				pageUrl: "https://www.youtube.com/shorts/5070Z85r-L0",
				url: "https://rr.googlevideo.com/videoplayback?itag=137",
				audioUrl: "https://rr.googlevideo.com/videoplayback?itag=140",
				audioMime: "audio/mp4",
				audioContainer: "m4a",
				processors: [{ type: "mux" }],
				requiresMerge: true,
				filename: "Author - Title (2024-01-01) - 1080p.mp4",
				title: "Title",
				author: "Author",
			},
		},
		{},
		(res) => {
			responseResult = res;
		},
	);

	assert.equal(handled, true);
	await new Promise((r) => setTimeout(r, 50));
	assert.ok(responseResult?.success, "download-via-tab reported success");
	assert.ok(downloadedBlob, "Merged blob was created");
});

test("Regression: regular watch quality menu only selects; primary button starts selected download", async () => {
	const root = path.resolve(__dirname, "..");
	const bodyChildren = [];
	class Element {
		constructor(tag = "div") {
			this.tagName = tag;
			this.children = [];
			this.dataset = {};
			this.listeners = {};
			this.attributes = {};
			this.className = "";
			this.disabled = false;
			this.parentNode = null;
			this.style = {};
			this.textContent = "";
			this.classList = {
				contains: (name) => this.className.split(/\s+/).includes(name),
			};
		}
		appendChild(child) {
			this.children.push(child);
			child.parentNode = this;
			return child;
		}
		setAttribute(k, v) {
			this.attributes[k] = String(v);
		}
		getAttribute(k) {
			return this.attributes[k];
		}
		addEventListener(type, handler) {
			this.listeners[type] = handler;
		}
		remove() {
			if (this.parentNode?.children)
				this.parentNode.children = this.parentNode.children.filter(
					(item) => item !== this,
				);
			const i = bodyChildren.indexOf(this);
			if (i >= 0) bodyChildren.splice(i, 1);
		}
		contains(el) {
			return (
				this === el ||
				this.children.some((child) => child.contains?.(el))
			);
		}
		closest() {
			return null;
		}
		getBoundingClientRect() {
			return {
				top: 100,
				bottom: 136,
				left: 100,
				right: 136,
				width: 36,
				height: 36,
			};
		}
		async click() {
			return this.listeners.click?.({
				preventDefault() {},
				stopPropagation() {},
				target: this,
			});
		}
	}
	const document = {
		body: {
			appendChild(child) {
				bodyChildren.push(child);
				child.parentNode = this;
				return child;
			},
		},
		documentElement: {},
		createElement: (tag) => new Element(tag),
		querySelector: (selector) =>
			selector === ".youtube-popover"
				? bodyChildren.find(
						(item) => item.className === "youtube-popover",
					) || null
				: null,
		querySelectorAll: () => [],
		addEventListener() {},
		removeEventListener() {},
	};
	const context = vm.createContext({
		location: new URL("https://www.youtube.com/watch?v=abcdefghijk"),
		document,
		window: { addEventListener() {}, removeEventListener() {} },
		innerHeight: 900,
		innerWidth: 1400,
		URL,
		Date,
		console,
		setTimeout: () => 1,
		clearTimeout() {},
		chrome: {
			runtime: { onMessage: { addListener() {} } },
			storage: { local: { get: async () => ({}) } },
		},
		appYa: { icons: {} },
		appYaCore: {
			selectSiteAdapter: () => null,
			showToast() {},
			createActionButton: ({ downloadType, className }) => {
				const el = new Element("button");
				el.dataset.appyaDownload = downloadType;
				el.className = className;
				return el;
			},
			copyNativeButtonClasses() {},
			setDownloadButtonState() {},
		},
		appYaSites: {},
	});
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/main.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/content.js"), "utf8"),
		context,
	);
	const adapter = context.appYaSites.youtube;
	const format = {
		id: "137",
		kind: "video",
		url: "https://r.googlevideo.com/videoplayback?itag=137",
		height: 1080,
		quality: "1080p",
		qualityDisplay: "1080p",
		container: "mp4",
		capability: { canDownload: true },
		hasAudio: true,
	};
	adapter.currentEntity = {
		source: "youtube",
		id: "abcdefghijk",
		items: [
			{
				id: "abcdefghijk:0",
				index: 0,
				kind: "video",
				representations: [format],
			},
		],
		metadata: { adaptiveFormats: [] },
	};
	adapter.currentKey = "youtube:abcdefghijk";
	adapter.resolver.state = "ready";
	adapter.selectedFormatId = "137";
	let downloads = 0;
	let downloadedFormatId = null;
	adapter.requestDownload = async (_kind, formatId) => {
		downloads++;
		downloadedFormatId = formatId;
		return { success: true };
	};

	const menuTrigger = new Element("button");
	adapter.showMenu(menuTrigger);
	const menu = bodyChildren.find(
		(item) => item.className === "youtube-popover",
	);
	assert.ok(menu, "regular watch menu renders");
	const qualityItem = menu.children.find(
		(item) => item.tagName === "button" && /1080p/.test(item.textContent),
	);
	assert.ok(qualityItem, "quality option exists");
	await qualityItem.click();
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(
		downloads,
		0,
		"choosing quality must not start a regular watch download",
	);
	assert.equal(adapter.selectedFormatId, "137");

	const actionRoot = new Element("div");
	actionRoot.querySelector = () => null;
	adapter.syncButton(actionRoot, "abcdefghijk", "video");
	const primary = actionRoot.children[0];
	assert.ok(primary, "primary download button renders");
	await primary.click();
	assert.equal(downloads, 1, "primary button starts the download");
	assert.equal(
		downloadedFormatId,
		"137",
		"primary button downloads the selected format",
	);
});

test("Regression: Shorts shows one textual percentage without a nested progress ring", () => {
	const root = path.resolve(__dirname, "..");
	const location = new URL("https://www.youtube.com/shorts/5070Z85r-L0");
	const label = { textContent: "Скачать" };
	const icon = { innerHTML: "<svg></svg>", dataset: {} };
	const host = {
		querySelector(selector) {
			if (selector === ".youtube-shorts-label") return label;
			return null;
		},
	};
	const button = {
		dataset: { appyaDownload: "youtube-shorts", videoId: "5070Z85r-L0" },
		disabled: false,
		title: "",
		style: {
			setProperty(name, value) {
				this[name] = value;
			},
		},
		setAttribute(name, value) {
			this[name] = String(value);
		},
		closest(selector) {
			return selector === ".youtube-shorts-download-host" ? host : null;
		},
		querySelector(selector) {
			return selector === ".youtube-shorts-icon-container" ? icon : null;
		},
	};
	const document = {
		querySelector() {
			return null;
		},
		querySelectorAll(selector) {
			if (selector === '[data-appya-download^="youtube-"]')
				return [button];
			return [];
		},
	};
	const context = vm.createContext({
		location,
		document,
		URL,
		console,
		appYa: { icons: { get: () => "" } },
		appYaCore: { selectSiteAdapter: () => null },
		appYaSites: {},
	});
	runInContext(
		fs.readFileSync(path.join(root, "js/core/ui.js"), "utf8"),
		context,
	);
	context.appYaCore.selectSiteAdapter = () => null;
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/main.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/content.js"), "utf8"),
		context,
	);
	const adapter = context.appYaSites.youtube;
	adapter.currentKey = "youtube:5070Z85r-L0";
	adapter.currentEntity = {
		id: "5070Z85r-L0",
		items: [
			{
				id: "video:0",
				index: 0,
				kind: "video",
				representations: [
					{
						id: "18",
						kind: "video",
						url: "https://r.googlevideo.com/videoplayback",
						height: 360,
						quality: "360p",
						hasVideo: true,
						hasAudio: true,
					},
				],
			},
		],
		metadata: { adaptiveFormats: [] },
	};
	adapter.resolver = { state: "ready", attempt: 1, error: null };
	adapter.currentJob = {
		taskId: "media:youtube:5070Z85r-L0:video:18",
		entityId: "5070Z85r-L0",
		state: "downloading",
		phase: "downloading",
		percent: 77,
	};

	adapter.updateButtons();
	assert.equal(button.dataset.phase, "downloading");
	assert.doesNotMatch(icon.innerHTML, /youtube-progress-ring/);
	assert.doesNotMatch(icon.innerHTML, /77%/);
	assert.match(icon.innerHTML, /<svg/);
	assert.equal(label.textContent, "77%");
	assert.match(button.title, /77%/);
	adapter.currentJob.phase = "audio";
	adapter.updateButtons();
	assert.equal(label.textContent, "Звук…");
	adapter.currentJob.state = "completed";
	adapter.updateButtons();
	assert.equal(label.textContent, "Готово");
	assert.equal(button.disabled, false);
});

test("Regression: watch button never falls back to 'Определяем' while usable formats already exist", () => {
	const root = path.resolve(__dirname, "..");
	const location = new URL("https://www.youtube.com/watch?v=abcdefghijk");
	let renderedState = null;
	const button = {
		dataset: { appyaDownload: "youtube-video", videoId: "abcdefghijk" },
		disabled: false,
		title: "",
	};
	const document = {
		querySelector() {
			return null;
		},
		querySelectorAll(selector) {
			if (selector === '[data-appya-download^="youtube-"]')
				return [button];
			return [];
		},
	};
	const context = vm.createContext({
		location,
		document,
		URL,
		console,
		appYa: { icons: { get: () => "" } },
		appYaCore: {
			selectSiteAdapter: () => null,
			setDownloadButtonState(_button, state) {
				renderedState = state;
			},
		},
		appYaSites: {},
	});
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/main.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/content.js"), "utf8"),
		context,
	);
	const adapter = context.appYaSites.youtube;
	adapter.currentKey = "youtube:abcdefghijk";
	adapter.currentEntity = {
		id: "abcdefghijk",
		items: [
			{
				id: "video:0",
				index: 0,
				kind: "video",
				representations: [
					{
						id: "137",
						kind: "video",
						url: "https://r.googlevideo.com/videoplayback",
						height: 1080,
						quality: "1080p",
						hasVideo: true,
						container: "mp4",
					},
				],
			},
		],
		metadata: {
			adaptiveFormats: [
				{
					id: "140",
					kind: "audio",
					url: "https://r.googlevideo.com/audio",
					container: "mp4",
				},
			],
		},
	};
	adapter.resolver = { state: "resolving", attempt: 1, error: null };
	adapter.updateButtons();
	assert.equal(renderedState.phase, "ready");
	assert.match(renderedState.label, /1080p/);
});

test("Regression: one click survives resolver retries and uses a fresh audio selection before enqueueing", async () => {
	const root = path.resolve(__dirname, "..");
	const location = new URL("https://www.youtube.com/watch?v=abcdefghijk");
	const tasks = [];
	let resolveCalls = 0;
	const entityEmpty = {
		source: "youtube",
		type: "video",
		id: "abcdefghijk",
		pageUrl: location.href,
		title: "Video",
		items: [],
		metadata: { adaptiveFormats: [] },
	};
	const entityReady = {
		source: "youtube",
		type: "video",
		id: "abcdefghijk",
		pageUrl: location.href,
		title: "Video",
		items: [
			{
				id: "video:0",
				index: 0,
				kind: "video",
				representations: [
					{
						id: "137",
						kind: "video",
						url: "https://r.googlevideo.com/videoplayback?itag=137",
						mime: "video/mp4",
						container: "mp4",
						height: 1080,
						quality: "1080p",
						hasVideo: true,
						hasAudio: true,
					},
				],
			},
		],
		metadata: { adaptiveFormats: [], audioTrackId: "ru.4" },
	};
	const entityWithNewAudio = {
		...entityReady,
		metadata: { ...entityReady.metadata, audioTrackId: "es-US.10" },
	};
	const chrome = {
		runtime: {
			onMessage: { addListener() {} },
			async sendMessage(message) {
				if (message.action === "appya.resolve-youtube")
					return {
						success: true,
						entity: ++resolveCalls <= 3 ? entityEmpty
							: resolveCalls === 4 ? entityReady : entityWithNewAudio,
					};
				if (message.action === "appya.media.download") {
					tasks.push(message.data);
					return { success: true, taskId: "task-1" };
				}
				return null;
			},
		},
		storage: { local: { get: async () => ({}), set: async () => {} } },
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
		setTimeout,
		clearTimeout,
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
		"js/core/download-runner.js",
		"js/core/format-planner.js",
		"js/core/download-planner.js",
		"js/core/ui.js",
		"js/core/runtime.js",
		"js/sites/youtube/media.js",
		"js/sites/youtube/main.js",
		"js/sites/youtube/content.js",
	]) {
		runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, {
			filename: file,
		});
	}
	const adapter = context.__appYaYoutubeRuntime.adapter;
	adapter.startJobPolling = () => {};
	const first = await adapter.requestDownload("video");
	assert.equal(first.pending, true);
	for (let i = 0; i < 120 && tasks.length === 0; i++)
		await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(
		resolveCalls,
		5,
		"the same click must complete a fresh player check after the first usable response",
	);
	assert.equal(
		tasks.length,
		1,
		"the first click must start exactly one download without another user click",
	);
	assert.equal(tasks[0].formatId, "137");
	assert.equal(tasks[0].audioTrackId, "es-US.10");
});

test("Regression: stale SPA button id is repaired on the same click instead of asking for another click", () => {
	const root = path.resolve(__dirname, "..");
	const location = new URL("https://www.youtube.com/watch?v=newvideo123");
	const context = vm.createContext({
		location,
		document: { querySelector: () => null, querySelectorAll: () => [] },
		URL,
		console,
		appYaCore: { selectSiteAdapter: () => null },
		appYaSites: {},
	});
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/main.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/content.js"), "utf8"),
		context,
	);
	const adapter = context.appYaSites.youtube;
	adapter.currentKey = "youtube:oldvideo123";
	const button = { dataset: { videoId: "oldvideo123" } };
	assert.equal(adapter.syncClickedVideo(button), "newvideo123");
	assert.equal(button.dataset.videoId, "newvideo123");
	assert.equal(adapter.currentKey, "youtube:newvideo123");
});

test("Regression: Shorts defaults to the highest ranked format until quality is explicitly selected", () => {
	const root = path.resolve(__dirname, "..");
	const location = new URL("https://www.youtube.com/shorts/5070Z85r-L0");
	const context = vm.createContext({
		location,
		document: { querySelector: () => null, querySelectorAll: () => [] },
		URL,
		console,
		appYaCore: { selectSiteAdapter: () => null },
		appYaSites: {},
	});
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/main.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/content.js"), "utf8"),
		context,
	);
	const adapter = context.appYaSites.youtube;
	adapter.currentKey = "youtube:5070Z85r-L0";
	adapter.currentEntity = {
		id: "5070Z85r-L0",
		items: [
			{
				id: "video:0",
				index: 0,
				kind: "video",
				representations: [
					{
						id: "137",
						kind: "video",
						url: "https://r.googlevideo.com/1080",
						height: 1080,
						quality: "1080p",
						container: "mp4",
						hasVideo: true,
						hasAudio: true,
					},
					{
						id: "22",
						kind: "video",
						url: "https://r.googlevideo.com/720",
						height: 720,
						quality: "720p",
						container: "mp4",
						hasVideo: true,
						hasAudio: true,
					},
				],
			},
		],
		metadata: { adaptiveFormats: [] },
	};
	assert.equal(adapter.getShortsSelectedMedia().id, "137");
	adapter.selectShortsFormat("22");
	assert.equal(adapter.getShortsSelectedMedia().id, "22");
	adapter.selectShortsFormat(null);
	assert.equal(adapter.getShortsSelectedMedia().id, "137");
});

test("Regression: watch button renderer is idempotent and does not rebuild its SVG on every sync", () => {
	const root = path.resolve(__dirname, "..");
	let innerHtmlWrites = 0;
	let iconReplacements = 0;
	const textNode = { nodeType: 3, nodeValue: "Скачать 1080p" };
	const labelNode = {
		childNodes: [textNode],
		firstChild: textNode,
		textContent: "Скачать 1080p",
	};
	const iconNode = {
		replaceWith() {
			iconReplacements++;
		},
	};
	const button = {
		dataset: { appyaIcon: "download", appyaLabel: "Скачать 1080p" },
		disabled: false,
		attributes: {},
		querySelector(selector) {
			if (selector === ".youtube-button-label") return labelNode;
			if (selector === ".yyidl-download-icon") return iconNode;
			return null;
		},
		setAttribute(name, value) {
			this.attributes[name] = String(value);
		},
		set innerHTML(_value) {
			innerHtmlWrites++;
		},
		get innerHTML() {
			return "";
		},
	};
	const context = vm.createContext({
		console,
		appYa: {
			icons: {
				get: () => '<svg class="yyidl-download-icon"></svg>',
				create: () => ({ replaceWith() {} }),
			},
		},
	});
	runInContext(
		fs.readFileSync(path.join(root, "js/core/ui.js"), "utf8"),
		context,
	);

	for (let i = 0; i < 25; i++) {
		context.appYaCore.setDownloadButtonState(
			button,
			{ phase: "ready", label: "Скачать 1080p" },
			{ labelClassName: "youtube-button-label" },
		);
	}
	assert.equal(
		innerHtmlWrites,
		0,
		"repeated watch sync must not replace button children",
	);
	assert.equal(iconReplacements, 0, "same icon must stay mounted");

	context.appYaCore.setDownloadButtonState(
		button,
		{ phase: "downloading", progress: 70, label: "70%" },
		{ labelClassName: "youtube-button-label" },
	);
	assert.equal(
		textNode.nodeValue,
		"70%",
		"progress updates only the existing text node",
	);
	assert.equal(
		innerHtmlWrites,
		0,
		"progress must not rebuild the SVG/button DOM",
	);
});

test("Regression: rebuilt watch button keeps its label while the icon changes", () => {
	const root = path.resolve(__dirname, "..");
	const label = { textContent: "", childNodes: [] };
	let rebuilt = false;
	const button = {
		dataset: { appyaIcon: "download", appyaLabel: "Скачивание…" },
		querySelector(selector) {
			return selector === ".youtube-button-label" && rebuilt
				? label
				: null;
		},
		setAttribute() {},
		set innerHTML(_value) {
			rebuilt = true;
		},
	};
	const context = vm.createContext({
		appYa: {
			icons: { get: () => '<svg class="yyidl-download-icon"></svg>' },
		},
	});
	runInContext(
		fs.readFileSync(path.join(root, "js/core/ui.js"), "utf8"),
		context,
	);
	context.appYaCore.setDownloadButtonState(
		button,
		{ phase: "downloading", label: "Скачивание…" },
		{ labelClassName: "youtube-button-label" },
	);
	assert.equal(rebuilt, true);
	assert.equal(label.textContent, "Скачивание…");
});

test("Regression: ready watch download start is latched so repeated clicks cannot create parallel starts", async () => {
	const root = path.resolve(__dirname, "..");
	const location = new URL("https://www.youtube.com/watch?v=abcdefghijk");
	const context = vm.createContext({
		location,
		document: { querySelector: () => null, querySelectorAll: () => [] },
		URL,
		console,
		appYaCore: { selectSiteAdapter: () => null },
		appYaSites: {},
		chrome: {
			storage: { local: { get: async () => ({}), set: async () => {} } },
		},
	});
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/main.js"), "utf8"),
		context,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/content.js"), "utf8"),
		context,
	);
	const adapter = context.appYaSites.youtube;
	adapter.currentKey = "youtube:abcdefghijk";
	adapter.qualityLoaded = true;
	adapter.resolver = { state: "ready", attempt: 1, error: null };
	adapter.currentEntity = {
		id: "abcdefghijk",
		items: [
			{
				id: "video:0",
				index: 0,
				kind: "video",
				representations: [
					{
						id: "137",
						kind: "video",
						url: "https://r.googlevideo.com/videoplayback",
						height: 1080,
						quality: "1080p",
						hasVideo: true,
						hasAudio: true,
					},
				],
			},
		],
		metadata: { adaptiveFormats: [] },
	};
	let calls = 0;
	let release;
	adapter.downloadCurrent = async () => {
		calls++;
		await new Promise((resolve) => {
			release = resolve;
		});
		return { success: true, taskId: "task-1" };
	};

	const first = adapter.requestDownload("video", "137");
	const second = adapter.requestDownload("video", "137");
	await Promise.resolve();
	assert.equal(adapter.startingDownload, true);
	assert.equal(
		calls,
		1,
		"second click while the first is starting must reuse the same start",
	);
	release();
	const [a, b] = await Promise.all([first, second]);
	assert.equal(a.success, true);
	assert.equal(b.success, true);
	assert.equal(calls, 1);
	assert.equal(adapter.startingDownload, false);
});
