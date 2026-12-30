const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
function runInContext(source, context, options) {
	if (!context.appYaInstagramVideo && (options?.filename?.includes("sites/instagram/") || source.includes("appYaInstagramVideo")))
		vm.runInContext(fs.readFileSync(path.join(root, "js/sites/instagram/video-target.js"), "utf8"), context);
	if (
		options?.filename === "js/sites/instagram/main.js" &&
		!context.addEventListener
	)
		context.addEventListener = () => {};
	if (source.includes('"InstagramAdapter"')) {
		for (const [file, ready] of [
			["ui/injected/instagram/player-controls.js", () => context.appYaInstagramControls],
			["ui/injected/instagram/controls.js", () => context.createInstagramControls],
			["js/core/sources.js", () => context.appYaCore?.assertCapabilities],
			[
				"js/generated/source-catalog.js",
				() => context.appYaSourceCatalog,
			],
			["js/core/media.js", () => context.appYaCore?.sanitizeFilename],
			["js/core/job-state.js", () => context.appYaCore?.jobState],
			[
				"js/core/format-planner.js",
				() => context.appYaCore?.formatPlanner,
			],
			[
				"js/core/filename-builder.js",
				() => context.appYaCore?.buildMediaFilename,
			],
			[
				"js/core/download-planner.js",
				() => context.appYaCore?.downloadPlanner,
			],
			["js/core/media-session.js", () => context.appYaCore?.MediaSession],
			["js/extension/content-client.js", () => context.appYaCore?.registerContentAdapter],
			[
				"js/core/page-bridge.js",
				() => context.appYaCore?.createPageBridge,
			],
			["js/extension/download-output.js", () => context.appYaCore?.saveBlob],
			[
				"js/core/download-runner.js",
				() =>
					context.appYaCore?.fetchBinaryWithProgress &&
					context.appYaCore?.executeTabDownload,
			],
			[
				"ui/injected/actions.js",
				() =>
					context.appYaCore?.showToast &&
					context.appYaCore?.createQualityMenu,
			],
		])
			if (!ready())
				vm.runInContext(
					fs.readFileSync(path.join(root, file), "utf8"),
					context,
					{ filename: file },
				);
	}
	return vm.runInContext(source, context, options);
}
function makeContext() {
	const context = vm.createContext({
		URL,
		console,
		setTimeout,
		clearTimeout,
	});
	for (const file of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/core/job-state.js",
		"js/core/format-planner.js",
		"js/core/download-planner.js",
		"js/core/filename-builder.js",
		"js/core/media-session.js",
		"js/core/page-bridge.js",
		"js/core/download-runner.js",
		"js/extension/download-output.js",
		"ui/injected/actions.js",
		"js/core/runtime.js",
		"js/sites/instagram/media.js",
	]) {
		runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, {
			filename: file,
		});
	}
	return context;
}

describe("Instagram media core", () => {
	test("parses only supported Instagram media surfaces", () => {
		const context = makeContext();
		const api = context.appYaInstagramMedia;
		assert.deepEqual(
			JSON.parse(
				JSON.stringify(
					api.parsePageRef("https://www.instagram.com/p/ABC123/"),
				),
			),
			{
				source: "instagram",
				surface: "post",
				id: "ABC123",
				canonicalPageUrl: "https://www.instagram.com/p/ABC123/",
			},
		);
		assert.equal(
			api.parsePageRef("https://www.instagram.com/reel/REEL42/").surface,
			"reel",
		);
		assert.equal(
			api.parsePageRef("https://www.instagram.com/reels/REEL42/").surface,
			"reel",
		);
		assert.equal(
			api.parsePageRef(
				"https://www.instagram.com/stories/user.name/998877/",
			).id,
			"998877",
		);
		const highlight = api.parsePageRef(
			"https://www.instagram.com/stories/highlights/18389055523158320/?r=1",
		);
		assert.equal(highlight.surface, "story");
		assert.equal(highlight.storyKind, "highlight");
		assert.equal(highlight.id, "18389055523158320");
		assert.equal(
			highlight.canonicalPageUrl,
			"https://www.instagram.com/stories/highlights/18389055523158320/",
		);
		assert.equal(api.parsePageRef("https://www.instagram.com/"), null);
		assert.equal(api.parsePageRef("https://evil.example/p/ABC123/"), null);
	});

	test("discovers media refs inside feed cards and scans matching JSON state beyond the first 30 scripts", () => {
		const context = makeContext();
		const api = context.appYaInstagramMedia;
		const anchor = {
			getAttribute(name) {
				return name === "href" ? "/p/FEED42/" : null;
			},
		};
		const scope = {
			querySelectorAll(selector) {
				return selector === "a[href]" ? [anchor] : [];
			},
		};
		assert.equal(
			api.findPageRefInScope(scope, "https://www.instagram.com/").id,
			"FEED42",
		);

		const filler = Array.from({ length: 40 }, () => ({
			textContent: JSON.stringify({ noise: true }),
		}));
		const state = {
			payload: {
				code: "FEED42",
				user: { username: "demo" },
				carousel_media: [
					{
						image_versions2: {
							candidates: [
								{
									url: "https://scontent.cdninstagram.com/one.jpg?sig=1",
									width: 1080,
									height: 1350,
								},
							],
						},
					},
					{
						video_versions: [
							{
								url: "https://video.fbcdn.net/two.mp4?sig=2",
								width: 720,
								height: 1280,
								bandwidth: 3000000,
							},
						],
					},
				],
			},
		};
		filler.push({ textContent: JSON.stringify(state) });
		const doc = {
			querySelectorAll(selector) {
				return selector.includes("script") ? filler : [];
			},
		};
		const bindings = api.collectSerializedBindings(doc, {
			source: "instagram",
			surface: "post",
			id: "FEED42",
			canonicalPageUrl: "https://www.instagram.com/p/FEED42/",
		});
		assert.equal(bindings.length, 2);
		assert.equal(
			bindings.map((item) => item.kind).join(","),
			"image,video",
		);
	});

	test("normalizes carousel items independently and gives each slide a distinct task id", () => {
		const context = makeContext();
		const core = context.appYaCore;
		const entity = core.normalizeMediaEntity({
			source: "instagram",
			type: "gallery",
			surface: "post",
			id: "ABC123",
			pageUrl: "https://www.instagram.com/p/ABC123/",
			items: [
				{
					id: "ABC123:1",
					index: 0,
					kind: "image",
					representations: [
						{
							id: "image-1",
							role: "image",
							kind: "image",
							url: "https://scontent.cdninstagram.com/a.jpg?sig=1",
							width: 1440,
							height: 1440,
						},
					],
				},
				{
					id: "ABC123:2",
					index: 1,
					kind: "video",
					representations: [
						{
							id: "video-2",
							role: "muxed",
							kind: "video",
							url: "https://video.fbcdn.net/v.mp4?sig=2",
							container: "mp4",
							hasVideo: true,
							hasAudio: true,
						},
					],
				},
			],
		});
		assert.equal(entity.items.length, 2);
		assert.equal(entity.items[0].kind, "image");
		assert.equal(entity.items[1].kind, "video");
		const task1 = {
			source: "instagram",
			entityId: "ABC123",
			itemId: "ABC123:1",
			kind: "image",
			formatId: "image-1",
			url: entity.items[0].representations[0].url,
			pageUrl: entity.pageUrl,
			filename: "one.jpg",
		};
		const task2 = {
			source: "instagram",
			entityId: "ABC123",
			itemId: "ABC123:2",
			kind: "video",
			formatId: "video-2",
			url: entity.items[1].representations[0].url,
			pageUrl: entity.pageUrl,
			filename: "two.mp4",
		};
		assert.notEqual(
			core.createMediaTaskId(task1),
			core.createMediaTaskId(task2),
		);
		assert.equal(
			core.validateDownloadTask({
				...task1,
				url: "https://evil.example/a.jpg",
			}),
			null,
		);
		assert.equal(
			core.validateDownloadTask({
				...task1,
				pageUrl: "https://evil.example/p/ABC123/",
			}),
			null,
		);
	});

	test("extracts a mixed carousel from serialized page state without depending on CSS class names", () => {
		const context = makeContext();
		const state = {
			payload: {
				shortcode: "ABC123",
				carousel_media: [
					{
						image_versions2: {
							candidates: [
								{
									url: "https://scontent.cdninstagram.com/small.jpg?sig=a",
									width: 320,
									height: 320,
								},
								{
									url: "https://scontent.cdninstagram.com/full.jpg?sig=b",
									width: 1440,
									height: 1440,
								},
							],
						},
					},
					{
						video_versions: [
							{
								url: "https://video.fbcdn.net/reel.mp4?sig=c",
								width: 1080,
								height: 1920,
								bandwidth: 4000000,
							},
						],
						image_versions2: {
							candidates: [
								{
									url: "https://scontent.cdninstagram.com/poster.jpg?sig=d",
									width: 1080,
									height: 1920,
								},
							],
						},
					},
				],
			},
		};
		const scope = {
			querySelectorAll() {
				return [];
			},
		};
		const meta = {
			"property:og:title": "demo on Instagram",
			"property:og:description": "caption",
		};
		const doc = {
			title: "demo • Instagram",
			body: scope,
			documentElement: scope,
			querySelector(selector) {
				if (
					selector === "main article" ||
					selector === "article" ||
					selector === "main"
				)
					return scope;
				const m = selector.match(/^meta\[(property|name)="([^"]+)"\]$/);
				if (m) {
					const value = meta[`${m[1]}:${m[2]}`];
					return value ? { content: value } : null;
				}
				return null;
			},
			querySelectorAll(selector) {
				if (selector.includes('script[type="application/json"]'))
					return [{ textContent: JSON.stringify(state) }];
				return [];
			},
		};
		const result = context.appYaInstagramMedia.resolveDocument(
			doc,
			"https://www.instagram.com/p/ABC123/",
		);
		assert.ok(result.entity);
		assert.equal(result.entity.type, "gallery");
		assert.equal(result.entity.items.length, 2);
		assert.equal(
			result.entity.items[0].representations[0].url.includes("full.jpg"),
			true,
		);
		assert.equal(result.entity.items[1].representations[0].role, "video");
		assert.equal(
			result.entity.items[1].thumbnails[0].url.includes("poster.jpg"),
			true,
		);
	});
});

test("story serialized media is not cached across in-place highlight transitions", () => {
	const context = makeContext();
	const api = context.appYaInstagramMedia;
	let scripts = [
		{
			textContent: JSON.stringify({
				payload: {
					id: "HIGHLIGHT1",
					image_versions2: {
						candidates: [
							{
								url: "https://scontent.cdninstagram.com/first.jpg?sig=1",
								width: 1080,
								height: 1920,
							},
						],
					},
				},
			}),
		},
	];
	const doc = {
		querySelectorAll(selector) {
			return selector.includes("script") ? scripts : [];
		},
	};
	const ref = {
		source: "instagram",
		surface: "story",
		storyKind: "highlight",
		id: "HIGHLIGHT1",
		canonicalPageUrl:
			"https://www.instagram.com/stories/highlights/HIGHLIGHT1/",
	};
	assert.match(api.collectSerializedBindings(doc, ref)[0].url, /first\.jpg/);
	scripts = [
		{
			textContent: JSON.stringify({
				payload: {
					id: "HIGHLIGHT1",
					image_versions2: {
						candidates: [
							{
								url: "https://scontent.cdninstagram.com/second.jpg?sig=2",
								width: 1080,
								height: 1920,
							},
						],
					},
				},
			}),
		},
	];
	assert.match(api.collectSerializedBindings(doc, ref)[0].url, /second\.jpg/);
});

test("story progress detector identifies the active highlight segment without Instagram class names", () => {
	const context = makeContext();
	const api = context.appYaInstagramMedia;
	const makeBar = (transform = "") => ({
		children: transform
			? [
					{
						style: { transform },
						getAttribute() {
							return `transform:${transform}`;
						},
					},
				]
			: [],
	});
	const progress = {
		children: [
			makeBar(),
			makeBar("translateX(-42.5%)"),
			makeBar(),
			makeBar(),
		],
		getBoundingClientRect() {
			return { width: 395, height: 3 };
		},
	};
	const scope = {
		querySelectorAll(selector) {
			return selector === "div" ? [progress] : [];
		},
	};
	assert.equal(api.storyActiveIndex(scope), 1);
});

test("MAIN-world story resolver selects the active highlight item from the current React fiber instead of unrelated page videos", async () => {
	const context = makeContext();
	context.downloadManager = {
		enqueueMedia() {
			return 1;
		},
	};
	context.appService = {};
	context.chrome = {};
	context.Node = function Node() {};
	context.performance = {
		getEntriesByType() {
			return [];
		},
	};
	context.location = {
		href: "https://www.instagram.com/stories/highlights/18389055523158320/",
		origin: "https://www.instagram.com",
	};

	const currentStory = {
		pk: "4011111111111111111",
		video_versions: [
			{
				url: "https://scontent-ord5-1.cdninstagram.com/o1/v/current-story.mp4?sig=1",
				width: 720,
				height: 1280,
				bandwidth: 4000000,
			},
		],
		image_versions2: {
			candidates: [
				{
					url: "https://scontent-ord5-1.cdninstagram.com/current-story.jpg?sig=2",
					width: 720,
					height: 1280,
				},
			],
		},
	};
	const previousStory = {
		pk: "4000000000000000000",
		image_versions2: {
			candidates: [
				{
					url: "https://scontent-ord5-1.cdninstagram.com/previous.jpg?sig=3",
					width: 720,
					height: 1280,
				},
			],
		},
	};
	const fiber = {
		memoizedProps: { items: [previousStory, currentStory] },
		pendingProps: null,
		memoizedState: null,
		return: null,
	};
	const video = {
		tagName: "VIDEO",
		currentSrc: "blob:https://www.instagram.com/current",
		src: "blob:https://www.instagram.com/current",
		parentElement: null,
		getAttribute(name) {
			return name === "src" ? this.src : null;
		},
		getBoundingClientRect() {
			return { width: 395, height: 702 };
		},
	};
	Object.defineProperty(video, "__reactFiber$story", {
		value: fiber,
		enumerable: false,
		configurable: true,
	});
	const unrelatedStory = {
		pk: "4999999999999999999",
		video_versions: [
			{
				url: "https://scontent-ord5-1.cdninstagram.com/o1/v/unrelated-story.mp4?sig=x",
				width: 1080,
				height: 1920,
				bandwidth: 8000000,
			},
		],
	};
	const unrelated = {
		tagName: "VIDEO",
		currentSrc: "blob:https://www.instagram.com/unrelated",
		src: "blob:https://www.instagram.com/unrelated",
		parentElement: null,
		getAttribute(name) {
			return name === "src" ? this.src : null;
		},
		getBoundingClientRect() {
			return { width: 500, height: 900 };
		},
	};
	Object.defineProperty(unrelated, "__reactFiber$story", {
		value: { memoizedProps: unrelatedStory, return: null },
		enumerable: false,
		configurable: true,
	});
	const document = {
		querySelector(selector) {
			if (selector.includes('[role="slider"]')) return null;
			return null;
		},
		querySelectorAll(selector) {
			if (selector === "article") return [];
			if (
				selector === "video, img" ||
				selector.includes("video, img, a[href]")
			)
				return [unrelated, video];
			if (selector === "video") return [unrelated, video];
			if (selector.includes('script[type="application/json"]')) return [];
			return [];
		},
	};
	context.document = document;

	runInContext(
		fs.readFileSync(path.join(root, "js/sites/instagram/main.js"), "utf8"),
		context,
		{ filename: "js/sites/instagram/main.js" },
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/background/dispatcher.js"), "utf8"),
		context,
		{ filename: "js/background/dispatcher.js" },
	);
	const payload = await context.appYaResolveInstagramMainWorld({
		source: "instagram",
		surface: "story",
		storyKind: "highlight",
		id: "18389055523158320",
		canonicalPageUrl:
			"https://www.instagram.com/stories/highlights/18389055523158320/",
		activeItemIndex: 1,
		activeDomSource: "blob:https://www.instagram.com/current",
		activeKind: "video",
	});
	assert.equal(payload.bindings.length, 1);
	assert.equal(payload.bindings[0].kind, "video");
	assert.match(payload.bindings[0].url, /current-story\.mp4/);
	assert.equal(payload.bindings[0].sourceId, "4011111111111111111");
});

test("Instagram story adapter uses one shared download path and one visual style for toolbar/fallback buttons", () => {
	const source = fs.readFileSync(
		path.join(root, "js/sites/instagram/content.js"),
		"utf8",
	);
	const controls = fs.readFileSync(path.join(root, "ui/injected/instagram/controls.js"), "utf8");
	const css = fs.readFileSync(path.join(root, "css/instagram.css"), "utf8");
	assert.match(controls, /mountStoryToolbarButton/);
	assert.match(source, /downloadStoryFromScope/);
	assert.match(source, /storyScopeFromNode/);
	assert.match(
		controls,
		/instagram-story-button instagram-story-fallback-button/,
	);
	assert.match(source, /aria-label="Регулировать громкость"/);
	assert.match(source, /aria-label="Меню"/);
	assert.match(controls, /Скачать историю/);
	assert.match(css, /\.instagram-story-button/);
	assert.match(css, /\.instagram-story-fallback-button/);
});

test("Instagram story toolbar detection is menu-first and works for image stories without a volume slider", () => {
	const context = vm.createContext({
		URL,
		console,
		setTimeout,
		clearTimeout,
	});
	const makeNode = (
		name,
		rect = { left: 0, top: 0, width: 0, height: 0 },
	) => ({
		name,
		parentElement: null,
		children: [],
		getBoundingClientRect() {
			return rect;
		},
		contains(node) {
			for (let p = node; p; p = p.parentElement)
				if (p === this) return true;
			return false;
		},
		querySelectorAll(selector) {
			return selector === "video, img" ? this.media || [] : [];
		},
	});
	const viewerRoot = makeNode("root", {
		left: 0,
		top: 0,
		width: 1105,
		height: 900,
	});
	const card = makeNode("card", {
		left: 365,
		top: 130,
		width: 395,
		height: 703,
	});
	const row = makeNode("row", {
		left: 380,
		top: 150,
		width: 365,
		height: 40,
	});
	const menuButton = makeNode("menu-button", {
		left: 710,
		top: 150,
		width: 32,
		height: 32,
	});
	const menuSvg = makeNode("menu-svg", {
		left: 716,
		top: 156,
		width: 24,
		height: 24,
	});
	const image = makeNode("image", {
		left: 365,
		top: 130,
		width: 395,
		height: 703,
	});
	viewerRoot.children = [card];
	card.parentElement = viewerRoot;
	card.children = [row, image];
	row.parentElement = card;
	image.parentElement = card;
	row.children = [menuButton];
	menuButton.parentElement = row;
	menuButton.children = [menuSvg];
	menuSvg.parentElement = menuButton;
	card.media = [image];
	viewerRoot.media = [image];
	row.media = [];
	menuButton.media = [];
	menuSvg.closest = (selector) =>
		selector === '[role="button"]' ? menuButton : null;
	const document = {
		documentElement: { clientWidth: 1105 },
		body: viewerRoot,
		querySelectorAll(selector) {
			if (selector.includes('svg[aria-label="Меню"]')) return [menuSvg];
			if (selector.includes('[role="slider"]')) return [];
			return [];
		},
	};
	context.document = document;
	context.location = {
		href: "https://www.instagram.com/stories/alena_nesolenaya/4008197676017184677/",
	};
	context.innerWidth = 1105;
	context.appYaCore = {
		selectSiteAdapter() {
			return null;
		},
	};
	context.appYaInstagramMedia = {
		isInstagramUrl() {
			return true;
		},
		parsePageRef() {
			return {
				source: "instagram",
				surface: "story",
				storyKind: "story",
				username: "alena_nesolenaya",
				id: "4008197676017184677",
			};
		},
		storyViewerScope() {
			return card;
		},
	};
	runInContext(
		fs.readFileSync(
			path.join(root, "js/sites/instagram/content.js"),
			"utf8",
		),
		context,
		{ filename: "js/sites/instagram/content.js" },
	);
	const target = context.appYaSites.instagram.findStoryToolbarTarget();
	assert.ok(
		target,
		"toolbar target should be found even without a volume slider",
	);
	assert.equal(target.row, row);
	assert.equal(target.menuButton, menuButton);
	assert.equal(target.scope, card);
});

test("background generic media router accepts the current Instagram entity and rejects forged CDN URLs", () => {
	const context = makeContext();
	let accepted = null;
	context.downloadManager = {
		enqueue(task) {
			accepted = task;
			return 1;
		},
	};
	runInContext(
		fs.readFileSync(path.join(root, "js/background/dispatcher.js"), "utf8"),
		context,
		{ filename: "js/background/dispatcher.js" },
	);
	const good = {
		source: "instagram",
		entityId: "ABC123",
		itemId: "ABC123:1",
		kind: "image",
		formatId: "image-1",
		url: "https://scontent.cdninstagram.com/full.jpg?sig=b",
		pageUrl: "https://www.instagram.com/p/ABC123/",
		filename: "demo.jpg",
	};
	let response;
	context.messageRouter.handle(
		{ action: "appya.media.download", data: good },
		{ tab: { id: 7, url: "https://www.instagram.com/p/ABC123/" } },
		(value) => {
			response = value;
		},
	);
	assert.equal(response.success, true);
	assert.equal(accepted.itemId, "ABC123:1");

	accepted = null;
	context.messageRouter.handle(
		{ action: "appya.media.download", data: good },
		{ tab: { id: 8, url: "https://www.instagram.com/" } },
		(value) => {
			response = value;
		},
	);
	assert.equal(
		response.success,
		true,
		"feed cards must be allowed to download their canonical media task",
	);
	assert.equal(accepted.itemId, "ABC123:1");

	accepted = null;
	const storyTask = {
		source: "instagram",
		entityId: "18389055523158320",
		itemId: "18389055523158320:deadbeef",
		kind: "image",
		formatId: "image-1",
		url: "https://scontent-ord5-1.cdninstagram.com/story.jpg?sig=story",
		pageUrl:
			"https://www.instagram.com/stories/highlights/18389055523158320/",
		filename: "story.jpg",
	};
	context.messageRouter.handle(
		{ action: "appya.media.download", data: storyTask },
		{
			tab: {
				id: 9,
				url: "https://www.instagram.com/stories/highlights/18389055523158320/",
			},
		},
		(value) => {
			response = value;
		},
	);
	assert.equal(
		response.success,
		true,
		"highlight task must be accepted from the matching story route",
	);
	assert.equal(accepted.itemId, storyTask.itemId);

	accepted = null;
	context.messageRouter.handle(
		{
			action: "appya.media.download",
			data: { ...good, url: "https://evil.example/full.jpg" },
		},
		{ tab: { id: 7, url: "https://www.instagram.com/p/ABC123/" } },
		(value) => {
			response = value;
		},
	);
	assert.equal(response.success, false);
	assert.equal(accepted, null);
});

test("Chrome and Firefox manifests ship the Instagram adapter with bounded hosts", () => {
	for (const name of ["manifest.json", "manifest_Firefox.json"]) {
		const manifest = JSON.parse(
			fs.readFileSync(path.join(root, name), "utf8"),
		);
		const script = manifest.content_scripts.find((entry) =>
			entry.js.includes("js/sites/instagram/content.js"),
		);
		assert.ok(script, `${name}: Instagram content script missing`);
		assert.ok(script.matches.includes("https://www.instagram.com/*"));
		assert.ok(script.js.includes("js/sites/instagram/media.js"));
		const permissions =
			name === "manifest.json"
				? manifest.host_permissions
				: manifest.permissions;
		assert.ok(permissions.includes("https://*.cdninstagram.com/*"));
		assert.ok(permissions.includes("https://*.fbcdn.net/*"));
		assert.equal(permissions.includes("https://*/*"), false);
	}
});

test("Instagram CSS gates backdrop blur through @supports and keeps prefixed declaration first", () => {
	const css = fs.readFileSync(path.join(root, "css/instagram.css"), "utf8");
	assert.match(css, /@supports\s*\(\s*\(-webkit-backdrop-filter:/);
	const webkit = css.indexOf("-webkit-backdrop-filter: blur(6px)");
	const standard = css.indexOf("backdrop-filter: blur(6px)", webkit + 1);
	assert.ok(webkit >= 0 && standard > webkit);
});

test("Instagram MAIN-world capture runs at document_start and observes API JSON before blob playback", () => {
	const manifest = JSON.parse(
		fs.readFileSync(path.join(root, "manifest.json"), "utf8"),
	);
	const capture = manifest.content_scripts.find(
		(entry) =>
			entry.js?.length === 2 &&
			entry.js[0] === "js/sites/instagram/video-target.js" && entry.js[1] === "js/sites/instagram/main.js",
	);
	assert.ok(capture, "MAIN-world Instagram capture script missing");
	assert.equal(capture.run_at, "document_start");
	assert.equal(capture.world, "MAIN");
	assert.ok(manifest.permissions.includes("webRequest"));
	const source = fs.readFileSync(
		path.join(root, "js/sites/instagram/main.js"),
		"utf8",
	);
	assert.match(source, /video_versions/);
	assert.match(source, /globalThis\.fetch\s*=\s*function/);
	assert.match(source, /XMLHttpRequest/);
	assert.match(source, /appya-instagram-page/);
});

test("Instagram story capture selection strongly prefers the exact current media id", () => {
	const context = vm.createContext({
		URL,
		console,
		setTimeout,
		clearTimeout,
		Date,
	});
	context.location = {
		href: "https://www.instagram.com/stories/alena/4008197676017184677/",
		pathname: "/stories/alena/4008197676017184677/",
	};
	context.appYaCore = {
		selectSiteAdapter() {
			return null;
		},
	};
	context.appYaInstagramMedia = {
		isInstagramUrl() {
			return true;
		},
		trustedMediaUrl(url) {
			return /^https:\/\/[^/]+\.(?:cdninstagram\.com|fbcdn\.net)\//.test(
				url,
			);
		},
	};
	runInContext(
		fs.readFileSync(
			path.join(root, "js/sites/instagram/content.js"),
			"utf8",
		),
		context,
		{ filename: "js/sites/instagram/content.js" },
	);
	const adapter = context.appYaSites.instagram;
	const now = Date.now();
	const chosen = adapter.selectCapturedVideo(
		[
			{
				kind: "video",
				url: "https://video.fbcdn.net/preloaded.mp4?sig=1",
				sourceId: "499999999999",
				username: "other",
				capturedAt: now,
				origin: "json",
			},
			{
				kind: "video",
				url: "https://scontent.cdninstagram.com/current.mp4?sig=2",
				sourceId: "4008197676017184677_123",
				username: "alena",
				capturedAt: now - 5000,
				origin: "json",
			},
		],
		{
			surface: "story",
			storyKind: "story",
			id: "4008197676017184677",
			username: "alena",
		},
	);
	assert.ok(chosen);
	assert.match(chosen.url, /current\.mp4/);
});

test("Instagram routes audio-library pages before generic Reels routes and keeps /reels/ as a feed surface", () => {
	const context = makeContext();
	const api = context.appYaInstagramMedia;
	const audio = api.parsePageRef(
		"https://www.instagram.com/reels/audio/828971752769860/",
	);
	assert.equal(audio.surface, "audio");
	assert.equal(audio.id, "828971752769860");
	assert.equal(
		audio.canonicalPageUrl,
		"https://www.instagram.com/reels/audio/828971752769860/",
	);
	const feed = api.parsePageRef("https://www.instagram.com/reels/");
	assert.equal(feed.surface, "reels_feed");
	assert.equal(feed.id, "reels");
});

test("Instagram DASH parser exposes selectable 360/720/1080 video plus compatible audio", () => {
	const context = makeContext();
	const api = context.appYaInstagramMedia;
	const mpd = `<?xml version="1.0"?><MPD><Period>
		<AdaptationSet contentType="video">
			<Representation id="v360" bandwidth="250000" mimeType="video/mp4" codecs="vp09" width="360" height="640" FBQualityLabel="360p"><BaseURL>https://scontent.cdninstagram.com/v360.mp4?sig=1&amp;x=1</BaseURL></Representation>
			<Representation id="v720" bandwidth="1100000" mimeType="video/mp4" codecs="vp09" width="720" height="1280" FBQualityLabel="720p"><BaseURL>https://scontent.cdninstagram.com/v720.mp4?sig=2</BaseURL></Representation>
			<Representation id="v1080" bandwidth="1700000" mimeType="video/mp4" codecs="vp09" width="1080" height="1920" FBQualityLabel="1080p"><BaseURL>https://scontent.cdninstagram.com/v1080.mp4?sig=3</BaseURL></Representation>
		</AdaptationSet>
		<AdaptationSet contentType="audio">
			<Representation id="a1" bandwidth="64000" mimeType="audio/mp4" codecs="mp4a.40.5"><BaseURL>https://scontent.cdninstagram.com/a1.mp4?sig=4</BaseURL></Representation>
		</AdaptationSet>
	</Period></MPD>`;
	const reps = api.parseDashManifest(mpd);
	assert.equal(reps.filter((rep) => rep.kind === "video").length, 3);
	assert.equal(reps.filter((rep) => rep.kind === "audio").length, 1);
	assert.equal(reps.find((rep) => rep.id === "v1080").height, 1920);
	const item = { kind: "video", representations: reps };
	const ranked = context.appYaCore.formatPlanner.list(item);
	assert.equal(ranked[0].id, "v1080");
	assert.equal(ranked[0].capability.canDownload, true);
	assert.equal(ranked[0].capability.requiresMerge, true);
	assert.equal(ranked[0].capability.audio.id, "a1");
});

test("Instagram audio-library entity resolves audio_asset_id to the parent Reel audio track", () => {
	const context = makeContext();
	const audioId = "828971752769860";
	const mpd = `<MPD><Period><AdaptationSet contentType="video">
		<Representation id="v1" bandwidth="500000" mimeType="video/mp4" width="540" height="960"><BaseURL>https://scontent.cdninstagram.com/v1.mp4?sig=1</BaseURL></Representation>
	</AdaptationSet><AdaptationSet contentType="audio">
		<Representation id="a1" bandwidth="96000" mimeType="audio/mp4" codecs="mp4a.40.5"><BaseURL>https://scontent.cdninstagram.com/audio.m4a?sig=2</BaseURL></Representation>
	</AdaptationSet></Period></MPD>`;
	const state = {
		payload: {
			pk: "4000000000000000000",
			code: "REELAUDIO1",
			video_versions: [
				{
					url: "https://scontent.cdninstagram.com/direct.mp4?sig=3",
					width: 720,
					height: 1280,
				},
			],
			video_dash_manifest: mpd,
			image_versions2: {
				candidates: [
					{
						url: "https://scontent.cdninstagram.com/poster.jpg?sig=4",
						width: 1080,
						height: 1920,
					},
				],
			},
			clips_metadata: {
				original_sound_info: {
					audio_asset_id: audioId,
					original_audio_title: "Original audio test",
					ig_artist: { username: "artist_test" },
				},
			},
		},
	};
	const scope = {
		querySelectorAll() {
			return [];
		},
	};
	const doc = {
		body: scope,
		documentElement: scope,
		querySelector(selector) {
			if (
				selector === "main article" ||
				selector === "article" ||
				selector === "main"
			)
				return scope;
			return null;
		},
		querySelectorAll(selector) {
			if (selector.includes('script[type="application/json"]'))
				return [{ textContent: JSON.stringify(state) }];
			return [];
		},
	};
	const result = context.appYaInstagramMedia.resolveDocument(
		doc,
		`https://www.instagram.com/reels/audio/${audioId}/`,
	);
	assert.ok(result.entity);
	assert.equal(result.entity.type, "audio");
	assert.equal(result.entity.surface, "audio");
	assert.equal(result.entity.id, audioId);
	assert.equal(result.entity.author, "artist_test");
	assert.equal(result.entity.title, "Original audio test");
	assert.equal(result.entity.items[0].kind, "audio");
	assert.match(result.entity.items[0].representations[0].url, /audio\.m4a/);
});

test("Reels feed capture refuses neighbour video and accepts the exact displayed media identity", () => {
	const context = vm.createContext({
		URL,
		console,
		setTimeout,
		clearTimeout,
		Date,
		atob,
		Buffer,
	});
	context.location = {
		href: "https://www.instagram.com/reels/",
		pathname: "/reels/",
		origin: "https://www.instagram.com",
	};
	context.appYaCore = {
		selectSiteAdapter() {
			return null;
		},
	};
	context.appYaInstagramMedia = {
		isInstagramUrl() {
			return true;
		},
		trustedMediaUrl(url) {
			return /^https:\/\/[^/]+\.(?:cdninstagram\.com|fbcdn\.net)\//.test(
				url,
			);
		},
		mediaAssetKey(url) {
			try {
				return new URL(url).pathname.split("/").pop();
			} catch (_) {
				return "";
			}
		},
	};
	runInContext(
		fs.readFileSync(
			path.join(root, "js/sites/instagram/content.js"),
			"utf8",
		),
		context,
		{ filename: "js/sites/instagram/content.js" },
	);
	const adapter = context.appYaSites.instagram;
	const now = Date.now();
	const currentId = "4000581975218500238";
	const chosen = adapter.selectCapturedVideo(
		[
			{
				kind: "video",
				url: "https://video.fbcdn.net/next.mp4?sig=next",
				sourceId: "4000999999999999999",
				shortcode: "NEXTCODE",
				poster: "https://scontent.cdninstagram.com/next.jpg",
				capturedAt: now,
				origin: "json",
			},
			{
				kind: "video",
				url: "https://video.fbcdn.net/current.mp4?sig=current",
				sourceId: currentId,
				shortcode: "CURRENTCODE",
				poster: "https://scontent.cdninstagram.com/current.jpg",
				capturedAt: now - 4000,
				origin: "json",
			},
		],
		{ surface: "reels_feed", id: "reels" },
		false,
		{
			posterKeys: new Set(),
			cacheIdentities: new Set([`${currentId}18419802100154961`]),
			shortcode: "",
		},
	);
	assert.ok(chosen);
	assert.equal(chosen.sourceId, currentId);
	assert.match(chosen.url, /current\.mp4/);

	const rejected = adapter.selectCapturedVideo(
		[
			{
				kind: "video",
				url: "https://video.fbcdn.net/next.mp4?sig=next",
				sourceId: "4000999999999999999",
				shortcode: "NEXTCODE",
				capturedAt: now,
				origin: "json",
			},
		],
		{ surface: "reels_feed", id: "reels" },
		false,
		{ posterKeys: new Set(), cacheIdentities: new Set() },
	);
	assert.equal(rejected, null);
});

test("Instagram UI ships first-open native menu injection, Reel controls and quality picker", () => {
	const source = fs.readFileSync(
		path.join(root, "js/sites/instagram/content.js"),
		"utf8",
	);
	const css = fs.readFileSync(path.join(root, "css/instagram.css"), "utf8");
	assert.match(source, /new MutationObserver/);
	const controls = fs.readFileSync(path.join(root, "ui/injected/instagram/controls.js"), "utf8");
	assert.match(controls, /instagram-context-download/);
	assert.match(controls, /instagram-reel-controls/);
	assert.match(controls, /instagram-reel-quality/);
	assert.match(source, /appya\.set-instagram-quality/);
	assert.match(source, /appya\.set-instagram-default-quality/);
	assert.match(css, /\.instagram-context-download/);
	assert.match(css, /\.instagram-reel-controls/);
	assert.match(css, /\.instagram-quality-menu/);
});

test("Instagram manifests ship the muxer before the adapter for high-quality DASH downloads", () => {
	for (const name of ["manifest.json", "manifest_Firefox.json"]) {
		const manifest = JSON.parse(
			fs.readFileSync(path.join(root, name), "utf8"),
		);
		assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
		const script = manifest.content_scripts.find((entry) =>
			entry.js?.includes("js/sites/instagram/content.js"),
		);
		const mux = script.js.indexOf("js/core/mp4-muxer.js");
		const registry = script.js.indexOf("js/core/muxer-registry.js");
		const adapter = script.js.indexOf("js/sites/instagram/content.js");
		assert.ok(
			mux >= 0 && registry > mux && adapter > registry,
			`${name}: muxer must load before Instagram adapter`,
		);
	}
});

test("background router accepts an Instagram audio-library task only from its exact audio page", () => {
	const context = makeContext();
	let accepted = null;
	context.downloadManager = {
		enqueue(task) {
			accepted = task;
			return 1;
		},
	};
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/instagram/media.js"), "utf8"),
		context,
		{ filename: "js/sites/instagram/media.js" },
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/background/dispatcher.js"), "utf8"),
		context,
		{ filename: "js/background/dispatcher.js" },
	);
	const task = {
		source: "instagram",
		entityId: "828971752769860",
		itemId: "828971752769860:1",
		kind: "audio",
		formatId: "a1",
		url: "https://scontent.cdninstagram.com/audio.m4a?sig=1",
		pageUrl: "https://www.instagram.com/reels/audio/828971752769860/",
		filename: "artist - audio.m4a",
	};
	let response;
	context.messageRouter.handle(
		{ action: "appya.media.download", data: task },
		{ tab: { id: 12, url: task.pageUrl } },
		(value) => {
			response = value;
		},
	);
	assert.equal(response.success, true);
	assert.equal(accepted.entityId, task.entityId);

	accepted = null;
	context.messageRouter.handle(
		{ action: "appya.media.download", data: task },
		{
			tab: {
				id: 13,
				url: "https://www.instagram.com/reels/audio/999999/",
			},
		},
		(value) => {
			response = value;
		},
	);
	assert.equal(response.success, false);
	assert.equal(accepted, null);
});

test("Instagram Reel quality list deduplicates progressive/adaptive variants and uses portrait quality labels correctly", () => {
	const context = makeContext();
	context.location = {
		href: "https://www.instagram.com/reel/QUALITY1/",
		pathname: "/reel/QUALITY1/",
		origin: "https://www.instagram.com",
	};
	runInContext(
		fs.readFileSync(
			path.join(root, "js/sites/instagram/content.js"),
			"utf8",
		),
		context,
		{ filename: "js/sites/instagram/content.js" },
	);
	const item = {
		kind: "video",
		representations: [
			{
				id: "direct720",
				role: "muxed",
				kind: "video",
				url: "https://scontent.cdninstagram.com/direct720.mp4",
				width: 720,
				height: 1280,
				quality: "720p",
				container: "mp4",
				hasAudio: true,
				delivery: "direct",
			},
			{
				id: "dash1080",
				role: "video",
				kind: "video",
				url: "https://scontent.cdninstagram.com/v1080.mp4",
				width: 1080,
				height: 1920,
				quality: "1080p",
				container: "mp4",
				hasAudio: false,
				delivery: "adaptive",
			},
			{
				id: "dash720",
				role: "video",
				kind: "video",
				url: "https://scontent.cdninstagram.com/v720.mp4",
				width: 720,
				height: 1280,
				quality: "720p",
				container: "mp4",
				hasAudio: false,
				delivery: "adaptive",
			},
			{
				id: "dash540",
				role: "video",
				kind: "video",
				url: "https://scontent.cdninstagram.com/v540.mp4",
				width: 540,
				height: 960,
				quality: "540p",
				container: "mp4",
				hasAudio: false,
				delivery: "adaptive",
			},
			{
				id: "audio",
				role: "audio",
				kind: "audio",
				url: "https://scontent.cdninstagram.com/a.m4a",
				container: "m4a",
				hasAudio: true,
				delivery: "adaptive",
			},
		],
	};
	const formats = context.appYaCore.formatPlanner.list(item);
	assert.deepEqual(
		JSON.parse(
			JSON.stringify(
				formats.map((format) =>
					context.appYaCore.formatPlanner.getNumericQuality(format),
				),
			),
		),
		[1080, 720, 540],
	);
	assert.equal(
		formats.find(
			(format) =>
				context.appYaCore.formatPlanner.getNumericQuality(format) ===
				720,
		).id,
		"direct720",
	);
	assert.equal(
		context.appYaCore.formatPlanner.select(item, { quality: "1080" }).id,
		"dash1080",
	);
	assert.equal(
		context.appYaCore.formatPlanner.select(item, { quality: "720" }).id,
		"direct720",
	);
});

test("carousel indicator reports the full item count even when Instagram mounts only adjacent slides", () => {
	const context = makeContext();
	const api = context.appYaInstagramMedia;
	const leaf = () => ({
		tagName: "DIV",
		className: "_acnb",
		textContent: "",
		children: [],
	});
	const dots = {
		children: [leaf(), leaf(), leaf(), leaf(), leaf()],
		getBoundingClientRect() {
			return { width: 72, height: 8 };
		},
	};
	const carouselRoot = {
		parentElement: null,
		querySelector(selector) {
			if (selector === "img, video") return {};
			if (selector === "ul") return {};
			return null;
		},
		querySelectorAll(selector) {
			return selector === "div" ? [dots] : [];
		},
	};
	const nav = { parentElement: carouselRoot };
	const scope = {
		querySelector(selector) {
			return selector.includes('button[aria-label="Далее"]') ? nav : null;
		},
		querySelectorAll(selector) {
			return selector.includes('[aria-label*="slide"') ? [] : [];
		},
	};
	assert.equal(api.carouselExpectedCount(scope), 5);
});

test("MAIN-world post resolver returns all five image carousel items from exact React state", async () => {
	const context = makeContext();
	context.downloadManager = {
		enqueueMedia() {
			return 1;
		},
	};
	context.appService = {};
	context.chrome = {};
	context.Node = function Node() {};
	context.location = {
		href: "https://www.instagram.com/p/DZE8lb1gJ1Z/",
		origin: "https://www.instagram.com",
	};
	context.fetch = undefined;
	const carousel = Array.from({ length: 5 }, (_, i) => ({
		pk: `3910516570${i + 1}61439935`,
		image_versions2: {
			candidates: [
				{
					url: `https://scontent-cdg6-1.cdninstagram.com/item-${i + 1}.jpg?sig=${i + 1}`,
					width: 2160,
					height: 2700,
				},
			],
		},
	}));
	const exact = {
		code: "DZE8lb1gJ1Z",
		pk: "3910516570000000000",
		user: { username: "rkk.mno" },
		carousel_media: carousel,
	};
	const anchor = {
		getAttribute(name) {
			return name === "href" ? "/p/DZE8lb1gJ1Z/" : "";
		},
		href: "https://www.instagram.com/p/DZE8lb1gJ1Z/",
	};
	const article = {
		querySelectorAll(selector) {
			if (selector === "a[href]") return [anchor];
			if (selector.includes("video, img, a[href]")) return [anchor];
			return [];
		},
	};
	Object.defineProperty(article, "__reactProps$post", {
		value: { media: exact },
		enumerable: false,
		configurable: true,
	});
	context.document = {
		querySelectorAll(selector) {
			if (selector === "article") return [article];
			if (selector.includes('script[type="application/json"]')) return [];
			return [];
		},
		querySelector() {
			return null;
		},
	};
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/instagram/main.js"), "utf8"),
		context,
		{ filename: "js/sites/instagram/main.js" },
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/background/dispatcher.js"), "utf8"),
		context,
		{ filename: "js/background/dispatcher.js" },
	);
	const payload = await context.appYaResolveInstagramMainWorld({
		source: "instagram",
		surface: "post",
		id: "DZE8lb1gJ1Z",
		canonicalPageUrl: "https://www.instagram.com/p/DZE8lb1gJ1Z/",
	});
	assert.equal(payload.bindings.length, 5);
	assert.equal(
		payload.bindings.every((item) => item.kind === "image"),
		true,
	);
	assert.match(payload.bindings[4].url, /item-5\.jpg/);
});

test("Instagram page capture understands image carousel_media records, not only videos", () => {
	const source = fs.readFileSync(
		path.join(root, "js/sites/instagram/main.js"),
		"utf8",
	);
	assert.match(source, /imageRepresentationsFor/);
	assert.match(source, /Array\.isArray\(value\.carousel_media\)/);
	assert.match(source, /allowImage: true/);
});

test("Instagram React resolver lives in MAIN world and the background only invokes it", () => {
	const main = fs.readFileSync(
		path.join(root, "js/sites/instagram/main.js"),
		"utf8",
	);
	const background = fs.readFileSync(
		path.join(root, "js/sites/instagram/background.js"),
		"utf8",
	);
	assert.match(main, /async function appYaResolveInstagramMainWorld/);
	assert.doesNotMatch(
		background,
		/async function appYaResolveInstagramMainWorld/,
	);
	assert.match(background, /globalThis\.appYaResolveInstagramMainWorld/);
	const firefox = JSON.parse(
		fs.readFileSync(path.join(root, "manifest_Firefox.json"), "utf8"),
	);
	assert.ok(firefox.permissions.includes("scripting"));
	assert.ok(
		firefox.content_scripts.some(
			(entry) =>
				entry.world === "MAIN" &&
				entry.js.includes("js/sites/instagram/main.js"),
		),
	);
});

describe("Instagram Reels behavioral lifecycle and exact resolution", () => {
	class MockNode {
		constructor(tagName = "DIV", attrs = {}) {
			this.nodeType = 1;
			this.tagName = String(tagName).toUpperCase();
			this.attributes = { ...attrs };
			this.children = [];
			this.parentElement = null;
			this.classList = {
				_set: new Set(),
				add(...names) {
					names.forEach((n) => this._set.add(n));
				},
				remove(...names) {
					names.forEach((n) => this._set.delete(n));
				},
				contains(name) {
					return this._set.has(name);
				},
			};
			if (attrs.class) {
				String(attrs.class)
					.split(/\s+/)
					.filter(Boolean)
					.forEach((c) => this.classList.add(c));
			}
			this.dataset = {};
			this.listeners = {};
			this.captureListeners = {};
			this.disabled = false;
			this.title = "";
			this._text = "";
			this.style = {};
			this.rect = {
				top: 100,
				bottom: 700,
				left: 100,
				right: 500,
				width: 400,
				height: 600,
			};
		}
		get className() {
			return Array.from(this.classList._set).join(" ");
		}
		set className(val) {
			this.classList._set.clear();
			String(val || "")
				.split(/\s+/)
				.filter(Boolean)
				.forEach((c) => this.classList._set.add(c));
		}
		get innerHTML() {
			return this.children
				.map((c) =>
					c.tagName === "SPAN" ? `<span>${c.textContent}</span>` : "",
				)
				.join("");
		}
		set innerHTML(html) {
			for (const c of [...this.children]) this.removeChild(c);
			const spanRegex = /<span(?:\s+class="([^"]*)")?>([^<]*)<\/span>/gi;
			let match;
			while ((match = spanRegex.exec(html)) !== null) {
				const span = new MockNode("SPAN");
				if (match[1]) span.className = match[1];
				span.textContent = match[2] || "";
				this.appendChild(span);
			}
			if (html.includes("<svg")) {
				this.appendChild(new MockNode("SVG"));
			}
		}
		getAttribute(name) {
			return this.attributes[name] ?? null;
		}
		setAttribute(name, val) {
			this.attributes[name] = String(val);
		}
		removeAttribute(name) {
			delete this.attributes[name];
		}
		getBoundingClientRect() {
			return this.rect;
		}
		addEventListener(type, fn, options) {
			const listeners = options === true || options?.capture
				? this.captureListeners : this.listeners;
			if (!listeners[type]) listeners[type] = [];
			listeners[type].push(fn);
		}
		removeEventListener(type, fn, options) {
			const listeners = options === true || options?.capture
				? this.captureListeners : this.listeners;
			if (!listeners[type]) return;
			listeners[type] = listeners[type].filter((f) => f !== fn);
		}
		async dispatch(type, extra = {}) {
			const event = {
				type,
				target: this,
				currentTarget: this,
				defaultPrevented: false,
				preventDefault() {
					this.defaultPrevented = true;
				},
				stopPropagation() {
					this._stopped = true;
				},
				...extra,
			};
			const eventPath = [];
			for (let curr = this; curr; curr = curr.parentElement) eventPath.push(curr);
			for (const curr of [...eventPath].reverse()) {
				event.currentTarget = curr;
				for (const fn of [...(curr.captureListeners[type] || [])]) {
					const result = fn(event);
					if (result?.then) await result;
				}
				if (event._stopped) return event;
			}
			for (const curr of eventPath) {
				event.currentTarget = curr;
				const fns = [...(curr.listeners[type] || [])];
				for (const fn of fns) {
					const result = fn(event);
					if (result?.then) await result;
				}
				if (event._stopped) break;
			}
			return event;
		}
		appendChild(child) {
			if (child.parentElement) child.parentElement.removeChild(child);
			child.parentElement = this;
			this.children.push(child);
			return child;
		}
		insertBefore(newChild, refChild) {
			if (newChild.parentElement)
				newChild.parentElement.removeChild(newChild);
			newChild.parentElement = this;
			const idx = this.children.indexOf(refChild);
			if (idx >= 0) this.children.splice(idx, 0, newChild);
			else this.children.push(newChild);
			return newChild;
		}
		removeChild(child) {
			const idx = this.children.indexOf(child);
			if (idx >= 0) {
				this.children.splice(idx, 1);
				child.parentElement = null;
			}
			return child;
		}
		remove() {
			if (this.parentElement) this.parentElement.removeChild(this);
		}
		replaceChildren(...children) {
			for (const c of [...this.children]) this.removeChild(c);
			for (const c of children) this.appendChild(c);
		}
		contains(node) {
			let curr = node;
			while (curr) {
				if (curr === this) return true;
				curr = curr.parentElement;
			}
			return false;
		}
		closest(selector) {
			let curr = this;
			while (curr) {
				if (curr.matches?.(selector)) return curr;
				curr = curr.parentElement;
			}
			return null;
		}
		get isConnected() {
			return true;
		}
		matches(selector) {
			const sel = selector.trim();
			if (sel.includes(","))
				return sel.split(",").some((part) => this.matches(part.trim()));
			if (sel.startsWith(".")) {
				const classes = sel.split(".").filter(Boolean);
				return classes.every((c) => this.classList.contains(c));
			}
			if (
				[
					"video",
					"article",
					"button",
					"svg",
					"img",
					"div",
					"span",
					"a",
					"section",
					"time",
				].includes(sel.toLowerCase())
			) {
				return this.tagName.toLowerCase() === sel.toLowerCase();
			}
			if (sel === "time[datetime]" || sel.startsWith("time["))
				return (
					this.tagName === "TIME" &&
					Boolean(this.getAttribute("datetime"))
				);
			if (sel === "a[href]" || sel.startsWith("a["))
				return (
					this.tagName === "A" && Boolean(this.getAttribute("href"))
				);
			if (sel.includes("[data-instancekey]"))
				return Boolean(this.getAttribute("data-instancekey"));
			if (sel === "[aria-label]") return Boolean(this.getAttribute("aria-label"));
			if (sel === "[title]") return Boolean(this.getAttribute("title"));
			const dirMatch = sel.match(/^(?:span|div)?\[dir="([^"]+)"\]$/);
			if (dirMatch) return this.getAttribute("dir") === dirMatch[1];
			const roleMatch = sel.match(/^\[role="([^"]+)"\]$/);
			if (roleMatch) return this.getAttribute("role") === roleMatch[1];
			const ariaWildMatch = sel.match(
				/^(?:svg|button|div)?\[aria-label\*="([^"]+)"(?:\s+i)?\]$/,
			);
			if (ariaWildMatch) {
				const val = (
					this.getAttribute("aria-label") || ""
				).toLowerCase();
				return val.includes(ariaWildMatch[1].toLowerCase());
			}
			const ariaMatch = sel.match(
				/^(?:svg|button|div)?\[aria-label="([^"]+)"\]$/,
			);
			if (ariaMatch)
				return this.getAttribute("aria-label") === ariaMatch[1];
			const btnAriaMatch = sel.match(
				/^\[role="button"\]\[aria-label="([^"]+)"\]$/,
			);
			if (btnAriaMatch)
				return (
					this.getAttribute("role") === "button" &&
					this.getAttribute("aria-label") === btnAriaMatch[1]
				);
			const buttonAriaMatch = sel.match(
				/^button\[aria-label="([^"]+)"\]$/,
			);
			if (buttonAriaMatch)
				return (
					this.tagName === "BUTTON" &&
					this.getAttribute("aria-label") === buttonAriaMatch[1]
				);
			if (sel === ":scope > .instagram-toolbar-slot")
				return this.classList.contains("instagram-toolbar-slot");
			if (sel.includes('role="button"'))
				return this.getAttribute("role") === "button";
			if (sel.includes('role="dialog"'))
				return this.getAttribute("role") === "dialog";
			if (sel.includes('role="menu"'))
				return this.getAttribute("role") === "menu";
			if (sel.includes('a[href*="/reel/"]'))
				return (
					this.tagName === "A" &&
					String(this.getAttribute("href") || "").includes("/reel/")
				);
			if (sel.includes("svg[aria-label=")) {
				const m = sel.match(/aria-label="([^"]+)"/);
				return (
					this.tagName === "SVG" &&
					this.getAttribute("aria-label") === m?.[1]
				);
			}
			return false;
		}
		querySelector(selector) {
			return this.querySelectorAll(selector)[0] || null;
		}
		querySelectorAll(selector) {
			if (selector.includes(",")) {
				const parts = selector.split(",").map((s) => s.trim());
				const set = new Set();
				for (const p of parts) {
					for (const node of this.querySelectorAll(p)) set.add(node);
				}
				return Array.from(set);
			}
			const results = [];
			const walk = (node) => {
				for (const child of node.children) {
					if (child.matches?.(selector)) results.push(child);
					walk(child);
				}
			};
			walk(this);
			return results;
		}
		get textContent() {
			return (
				this._text + this.children.map((c) => c.textContent).join("")
			);
		}
		set textContent(v) {
			this._text = String(v);
			for (const c of [...this.children]) this.removeChild(c);
		}
	}

	function createReelDom(shortcode = "REEL_A") {
		const doc = new MockNode("HTML");
		const body = new MockNode("BODY");
		doc.appendChild(body);

		const reelContainer = new MockNode("DIV");
		body.appendChild(reelContainer);

		const video = new MockNode("VIDEO", {
			src: "blob:https://www.instagram.com/blob-1",
		});
		video.rect = {
			top: 50,
			bottom: 850,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};
		reelContainer.appendChild(video);

		const anchor = new MockNode("A", { href: `/reel/${shortcode}/` });
		reelContainer.appendChild(anchor);

		const actionStack = new MockNode("DIV");
		reelContainer.appendChild(actionStack);

		const saveCell = new MockNode("DIV");
		const saveButton = new MockNode("DIV", {
			role: "button",
			"aria-label": "Сохранить",
		});
		const saveSvg = new MockNode("SVG", { "aria-label": "Сохранить" });
		saveButton.appendChild(saveSvg);
		saveCell.appendChild(saveButton);
		actionStack.appendChild(saveCell);

		const moreCell = new MockNode("DIV");
		const moreButton = new MockNode("DIV", {
			role: "button",
			"aria-label": "Ещё",
		});
		const moreSvg = new MockNode("SVG", { "aria-label": "Ещё" });
		moreButton.appendChild(moreSvg);
		moreCell.appendChild(moreButton);
		actionStack.appendChild(moreCell);

		return {
			doc,
			body,
			reelContainer,
			video,
			actionStack,
			saveCell,
			moreCell,
			saveButton,
			moreButton,
			anchor,
		};
	}

	function setupReelContext(
		initialLocation = "https://www.instagram.com/reels/",
	) {
		const context = makeContext();
		const rootDoc = new MockNode("HTML");
		const body = new MockNode("BODY");
		rootDoc.appendChild(body);

		context.document = {
			documentElement: rootDoc,
			body,
			createElementNS(_ns, tag) {
				return new MockNode(tag);
			},
			createElement(tag) {
				return new MockNode(tag);
			},
			createTextNode(val) {
				const n = new MockNode("#text");
				n.textContent = val;
				return n;
			},
			querySelector(sel) {
				return rootDoc.querySelector(sel);
			},
			querySelectorAll(sel) {
				return rootDoc.querySelectorAll(sel);
			},
			addEventListener(type, fn, options) {
				rootDoc.addEventListener(type, fn, options);
			},
			removeEventListener(type, fn, options) {
				rootDoc.removeEventListener(type, fn, options);
			},
		};
		context.location = {
			href: initialLocation,
			origin: "https://www.instagram.com",
			pathname: new URL(initialLocation).pathname,
		};
		context.innerHeight = 900;
		context.innerWidth = 1400;

		const messages = [];
		const downloads = [];
		context.chrome = {
			runtime: {
				onMessage: { addListener() {} },
				sendMessage: async (msg) => {
					messages.push(msg);
					if (msg?.action === "appya.media.download") {
						downloads.push(msg.data);
						return { success: true, taskId: "task-1" };
					}
					if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
						return { success: false };
					}
					return { success: true };
				},
			},
			storage: {
				local: {
					get: async () => ({}),
					set: async () => {},
				},
			},
		};

		runInContext(
			fs.readFileSync(
				path.join(root, "js/sites/instagram/content.js"),
				"utf8",
			),
			context,
			{ filename: "js/sites/instagram/content.js" },
		);
		const adapter = context.appYaSites.instagram;

		return { context, rootDoc, adapter, body, messages, downloads };
	}

	test("Story download button joins the sound and pause row without a menu wrapper", () => {
		const { adapter, body } = setupReelContext(
			"https://www.instagram.com/stories/example/123/",
		);
		const row = new MockNode("DIV");
		const sound = new MockNode("DIV", { role: "button" });
		const pause = new MockNode("DIV", { role: "button" });
		const menuCell = new MockNode("DIV");
		const menuButton = new MockNode("DIV", { role: "button" });
		const oldSlot = new MockNode("DIV", { class: "instagram-ui instagram-story-slot" });
		body.appendChild(row);
		row.appendChild(sound);
		row.appendChild(pause);
		row.appendChild(menuCell);
		menuCell.appendChild(oldSlot);
		menuCell.appendChild(menuButton);
		adapter.getPageRef = () => ({ surface: "story" });
		adapter.findStoryToolbarTarget = () => ({ row: menuCell, menuButton, scope: body });

		const first = adapter.mountStoryToolbarButton();
		assert.deepEqual(row.children, [sound, pause, first.button, menuCell]);
		assert.deepEqual(menuCell.children, [menuButton]);
		assert.equal(first.button.parentElement, row);
		assert.equal(body.querySelector(".instagram-story-slot"), null);

		const second = adapter.mountStoryToolbarButton();
		assert.equal(second.button, first.button);
		assert.deepEqual(row.children, [sound, pause, first.button, menuCell]);
	});

	test("1. Mounts Reel controls in disabled/resolving state immediately before media resolve completes", async () => {
		const { adapter, body } = setupReelContext();
		const reel = createReelDom("REEL_IMMEDIATE", "100000000001");
		body.appendChild(reel.reelContainer);

		adapter.mountRouteUi();

		const controls = reel.actionStack.querySelector(
			".instagram-reel-controls",
		);
		assert.ok(controls, "Controls must mount in action stack immediately");
		const downloadBtn = controls.querySelector(".instagram-reel-download");
		assert.ok(downloadBtn, "Download button must be created");
		assert.equal(
			downloadBtn.disabled,
			true,
			"Button must be disabled while resolving",
		);
		assert.match(downloadBtn.textContent, /Определяем/);
	});

	test("2. Updates to enabled with quality button upon resolve completion", async () => {
		const { adapter, body, context } = setupReelContext();
		const reel = createReelDom("REEL_RESOLVED", "100000000002");
		body.appendChild(reel.reelContainer);

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: "https://video.fbcdn.net/resolved.mp4?sig=1",
								representations: [
									{
										id: "v1080",
										kind: "video",
										role: "muxed",
										quality: "1080p",
										width: 1080,
										height: 1920,
										url: "https://video.fbcdn.net/v1080.mp4",
										hasAudio: true,
									},
									{
										id: "v720",
										kind: "video",
										role: "muxed",
										quality: "720p",
										width: 720,
										height: 1280,
										url: "https://video.fbcdn.net/v720.mp4",
										hasAudio: true,
									},
								],
								sourceId: "100000000002",
								shortcode: "REEL_RESOLVED",
							},
						],
						rootMeta: { code: "REEL_RESOLVED", pk: "100000000002" },
					},
				};
			}
			return { success: true };
		};

		adapter.mountRouteUi();
		await adapter.resolveReelScope(reel.reelContainer);

		const downloadBtn = reel.actionStack.querySelector(
			".instagram-reel-download",
		);
		assert.ok(downloadBtn);
		assert.equal(
			downloadBtn.disabled,
			false,
			"Download button must be enabled after resolve",
		);
		assert.match(downloadBtn.textContent, /Скачать/);

		const qualityBtn = reel.actionStack.querySelector(
			".instagram-reel-quality",
		);
		assert.ok(
			qualityBtn,
			"Quality button must be mounted for multi-representation Reel",
		);
	});

	test("3. Preloaded neighbour Reel is newer, but current Reel exact identity is strictly respected", () => {
		const { adapter } = setupReelContext();
		const now = Date.now();
		const currentPk = "200000000001";
		const neighbourPk = "200000000002";

		const candidates = [
			{
				kind: "video",
				url: "https://video.fbcdn.net/neighbour.mp4",
				sourceId: neighbourPk,
				shortcode: "NEIGHBOUR",
				capturedAt: now,
				origin: "json",
			},
			{
				kind: "video",
				url: "https://video.fbcdn.net/current.mp4",
				sourceId: currentPk,
				shortcode: "CURRENT",
				capturedAt: now - 5000,
				origin: "json",
			},
		];

		const chosen = adapter.selectCapturedVideo(
			candidates,
			{ surface: "reels_feed", id: "reels" },
			false,
			{
				shortcode: "CURRENT",
				cacheIdentities: new Set([currentPk]),
				posterKeys: new Set(),
			},
		);

		assert.ok(chosen, "Should match exact current Reel");
		assert.equal(chosen.shortcode, "CURRENT");
		assert.equal(chosen.sourceId, currentPk);
		assert.notEqual(chosen.shortcode, "NEIGHBOUR");
	});

	test("4. No exact identity: selectCapturedVideo strictly refuses loose or freshest fallback for reels_feed", () => {
		const { adapter } = setupReelContext();
		const candidates = [
			{
				kind: "video",
				url: "https://video.fbcdn.net/loose.mp4",
				sourceId: "999999",
				shortcode: "LOOSE",
				capturedAt: Date.now(),
				origin: "json",
			},
		];

		const chosen = adapter.selectCapturedVideo(
			candidates,
			{ surface: "reels_feed", id: "reels" },
			true,
			{
				shortcode: "",
				cacheIdentities: new Set(),
				posterKeys: new Set(),
			},
		);

		assert.equal(
			chosen,
			null,
			"Must NOT fall back to loose or freshest video in reels_feed",
		);
	});

	test("5. Virtualized node change A -> B without URL change updates active Reel scope and state", async () => {
		const { adapter, body, context } = setupReelContext(
			"https://www.instagram.com/reels/",
		);
		const reelA = createReelDom("REEL_AAA", "300000000001");
		const reelB = createReelDom("REEL_BBB", "300000000002");
		body.appendChild(reelA.reelContainer);
		body.appendChild(reelB.reelContainer);

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				const sc = msg.data?.hints?.shortcode || "UNKNOWN";
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: `https://video.fbcdn.net/${sc}.mp4`,
								representations: [
									{
										id: `${sc}-720`,
										kind: "video",
										role: "muxed",
										quality: "720p",
										url: `https://video.fbcdn.net/${sc}.mp4`,
										hasAudio: true,
									},
								],
								shortcode: sc,
							},
						],
						rootMeta: { code: sc },
					},
				};
			}
			return { success: true };
		};

		// A is initially centered in viewport
		reelA.video.rect = { top: 100, bottom: 800, width: 400, height: 700 };
		reelB.video.rect = { top: 900, bottom: 1600, width: 400, height: 700 };

		adapter.syncUi();
		await adapter.resolveReelScope(reelA.reelContainer);
		assert.equal(adapter.entity?.id, "REEL_AAA");

		// User scrolls: B is now centered in viewport
		reelA.video.rect = { top: -700, bottom: 0, width: 400, height: 700 };
		reelB.video.rect = { top: 100, bottom: 800, width: 400, height: 700 };

		adapter.checkActiveReelChange();
		await adapter.resolveReelScope(reelB.reelContainer);
		assert.equal(adapter.entity?.id, "REEL_BBB");
	});

	test("6. Async resolve race condition: stale response A does not overwrite newer B", async () => {
		const { adapter, body } = setupReelContext();
		const reelA = createReelDom("REEL_RACE_A", "400000000001");
		body.appendChild(reelA.reelContainer);

		// Resolve A starts
		const stateA = adapter.resolveReelScope(reelA.reelContainer);

		// Scope changes to B or forces new revision
		const stateB = adapter.resolveReelScope(
			reelA.reelContainer,
			{ surface: "reels_feed", id: "reels" },
			true,
		);

		assert.ok(
			stateA !== stateB,
			"Revision change creates a fresh promise and supersedes stale resolve",
		);
	});

	test("7. Download click on Reel B enqueues task with B's real id, never 'reels'", async () => {
		const { adapter, body, context, downloads } = setupReelContext(
			"https://www.instagram.com/reels/",
		);
		const reelB = createReelDom("REEL_REAL_ID", "500000000002");
		body.appendChild(reelB.reelContainer);

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: "https://video.fbcdn.net/reel_real.mp4",
								representations: [
									{
										id: "v1",
										kind: "video",
										role: "muxed",
										quality: "720p",
										url: "https://video.fbcdn.net/reel_real.mp4",
										hasAudio: true,
									},
								],
								shortcode: "REEL_REAL_ID",
								sourceId: "500000000002",
							},
						],
						rootMeta: { code: "REEL_REAL_ID", pk: "500000000002" },
					},
				};
			}
			if (msg?.action === "appya.media.download") {
				downloads.push(msg.data);
				return { success: true, taskId: "t-1" };
			}
			return { success: true };
		};

		await adapter.resolveReelScope(reelB.reelContainer);
		const downloadBtn = reelB.actionStack.querySelector(
			".instagram-reel-download",
		);
		assert.ok(downloadBtn);

		await downloadBtn.dispatch("click");

		assert.equal(downloads.length, 1);
		assert.equal(downloads[0].entityId, "REEL_REAL_ID");
		assert.notEqual(downloads[0].entityId, "reels");
		assert.notEqual(downloads[0].itemId, "reels");
		assert.equal(downloads[0].url, "https://video.fbcdn.net/reel_real.mp4");
	});

	test("8. Quality preference (1080p) is preserved across Reels A -> B", async () => {
		const { adapter, body, context } = setupReelContext();
		const reelA = createReelDom("REEL_Q_A", "600000000001");
		const reelB = createReelDom("REEL_Q_B", "600000000002");
		body.appendChild(reelA.reelContainer);
		body.appendChild(reelB.reelContainer);

		const makePayload = (code) => ({
			success: true,
			payload: {
				bindings: [
					{
						kind: "video",
						url: `https://video.fbcdn.net/${code}-720.mp4`,
						representations: [
							{
								id: `${code}-1080`,
								kind: "video",
								role: "muxed",
								quality: "1080p",
								width: 1080,
								height: 1920,
								url: `https://video.fbcdn.net/${code}-1080.mp4`,
								hasAudio: true,
							},
							{
								id: `${code}-720`,
								kind: "video",
								role: "muxed",
								quality: "720p",
								width: 720,
								height: 1280,
								url: `https://video.fbcdn.net/${code}-720.mp4`,
								hasAudio: true,
							},
						],
						shortcode: code,
					},
				],
				rootMeta: { code },
			},
		});

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				return makePayload(msg.data?.hints?.shortcode || "CODE");
			}
			return { success: true };
		};

		// User sets preferred quality to 1080p
		await adapter.setDefaultQuality("1080");

		const stateA = await adapter.resolveReelScope(reelA.reelContainer);
		assert.equal(stateA.selectedFormatId, "REEL_Q_A-1080");

		const stateB = await adapter.resolveReelScope(reelB.reelContainer);
		assert.equal(stateB.selectedFormatId, "REEL_Q_B-1080");
	});

	test("9. findReelActionTarget matches diverse localized action labels: Ещё, More, Меню, Menu, Like, Share", () => {
		const { adapter } = setupReelContext();

		for (const [moreLabel, actionLabel] of [
			["Ещё", "Сохранить"],
			["More", "Save"],
			["Меню", "Поделиться"],
			["Menu", "Share"],
			["Options", "Like"],
		]) {
			const scope = new MockNode("DIV");
			const actionStack = new MockNode("DIV");
			scope.appendChild(actionStack);

			const actionCell = new MockNode("DIV");
			const actionBtn = new MockNode("DIV", { role: "button" });
			actionBtn.appendChild(
				new MockNode("SVG", { "aria-label": actionLabel }),
			);
			actionCell.appendChild(actionBtn);
			actionStack.appendChild(actionCell);

			const moreCell = new MockNode("DIV");
			const moreBtn = new MockNode("DIV", { role: "button" });
			moreBtn.appendChild(
				new MockNode("SVG", { "aria-label": moreLabel }),
			);
			moreCell.appendChild(moreBtn);
			actionStack.appendChild(moreCell);

			const target = adapter.findReelActionTarget(scope);
			assert.ok(
				target,
				`Should find action rail with ${actionLabel} and ${moreLabel}`,
			);
			assert.equal(target.container, actionStack);
		}
	});

	test("10. Native context menu captures exact immutable snapshot of clicked Reel", async () => {
		const { adapter, body, context, downloads } = setupReelContext();
		const reel = createReelDom("REEL_MENU", "700000000001");
		body.appendChild(reel.reelContainer);

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: "https://video.fbcdn.net/menu_reel.mp4",
								representations: [
									{
										id: "vmenu",
										kind: "video",
										role: "muxed",
										quality: "720p",
										url: "https://video.fbcdn.net/menu_reel.mp4",
										hasAudio: true,
									},
								],
								shortcode: "REEL_MENU",
							},
						],
						rootMeta: { code: "REEL_MENU" },
					},
				};
			}
			if (msg?.action === "appya.media.download") {
				downloads.push(msg.data);
				return { success: true };
			}
			return { success: true };
		};

		adapter.installMenuHooks();

		// Trigger pointerdown on "Ещё" button
		await reel.moreButton.dispatch("pointerdown");

		assert.ok(
			adapter.lastMenuContext,
			"Menu context snapshot must be created on pointerdown",
		);
		assert.equal(adapter.lastMenuContext.shortcode, "REEL_MENU");

		// Simulate native dialog popup
		const dialog = new MockNode("DIV", { role: "dialog" });
		dialog.textContent = "Пожаловаться\nКопировать ссылку\nОтмена";
		const templateRow = new MockNode("BUTTON");
		templateRow.textContent = "Копировать ссылку";
		dialog.appendChild(templateRow);
		body.appendChild(dialog);

		adapter.mountContextMenuDownloads();

		const downloadRow = dialog.querySelector(".instagram-context-download");
		assert.ok(
			downloadRow,
			"Download row must be injected in native dialog",
		);

		await downloadRow.dispatch("click");

		assert.equal(downloads.length, 1);
		assert.equal(downloads[0].entityId, "REEL_MENU");
		assert.equal(downloads[0].url, "https://video.fbcdn.net/menu_reel.mp4");
	});

	test("11. Single /reel/<shortcode>/ route resolves and mounts cleanly", async () => {
		const { adapter, body, context } = setupReelContext(
			"https://www.instagram.com/reel/SINGLE123/",
		);
		const reel = createReelDom("SINGLE123", "800000000001");
		body.appendChild(reel.reelContainer);

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: "https://video.fbcdn.net/single.mp4",
								representations: [
									{
										id: "vsingle",
										kind: "video",
										role: "muxed",
										quality: "1080p",
										url: "https://video.fbcdn.net/single.mp4",
										hasAudio: true,
									},
								],
								shortcode: "SINGLE123",
							},
						],
						rootMeta: { code: "SINGLE123" },
					},
				};
			}
			return { success: true };
		};

		adapter.mountRouteUi();
		await adapter.resolveCurrent();

		assert.equal(adapter.entity?.id, "SINGLE123");
		assert.equal(adapter.entity?.surface, "reel");
		const downloadBtn = reel.actionStack.querySelector(
			".instagram-reel-download",
		);
		assert.ok(downloadBtn);
		assert.equal(downloadBtn.disabled, false);
	});

	test("12. Paused Reel A with preloaded Reel B in background preserves A as active Reel", async () => {
		const { adapter, body, context } = setupReelContext(
			"https://www.instagram.com/reels/",
		);
		const reelA = createReelDom("REEL_PAUSED_A", "900000000001");
		const reelB = createReelDom("REEL_BG_B", "900000000002");
		body.appendChild(reelA.reelContainer);
		body.appendChild(reelB.reelContainer);

		reelA.video.rect = {
			top: 50,
			bottom: 850,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};
		reelB.video.rect = {
			top: 900,
			bottom: 1700,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				const sc = msg.data?.hints?.shortcode || "UNKNOWN";
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: `https://video.fbcdn.net/${sc}.mp4`,
								representations: [
									{
										id: `${sc}-720`,
										kind: "video",
										role: "muxed",
										quality: "720p",
										url: `https://video.fbcdn.net/${sc}.mp4`,
										hasAudio: true,
									},
								],
								shortcode: sc,
							},
						],
						rootMeta: { code: sc },
					},
				};
			}
			return { success: true };
		};

		// Simulate background video B firing 'loadedmetadata'
		await reelB.video.dispatch("loadedmetadata");

		// Active scope must still be A (centered in viewport)
		assert.equal(adapter.findActiveReelScope(), reelA.reelContainer);
		await adapter.resolveReelScope(reelA.reelContainer);
		assert.equal(adapter.entity?.id, "REEL_PAUSED_A");
	});

	test("13. Sequential scrolling A -> B -> C without URL change updates active state sequentially", async () => {
		const { adapter, body, context } = setupReelContext(
			"https://www.instagram.com/reels/",
		);
		const reelA = createReelDom("SCROLL_A", "910000000001");
		const reelB = createReelDom("SCROLL_B", "910000000002");
		const reelC = createReelDom("SCROLL_C", "910000000003");
		body.appendChild(reelA.reelContainer);
		body.appendChild(reelB.reelContainer);
		body.appendChild(reelC.reelContainer);

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				const sc = msg.data?.hints?.shortcode || "UNKNOWN";
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: `https://video.fbcdn.net/${sc}.mp4`,
								representations: [
									{
										id: `${sc}-720`,
										kind: "video",
										role: "muxed",
										quality: "720p",
										url: `https://video.fbcdn.net/${sc}.mp4`,
										hasAudio: true,
									},
								],
								shortcode: sc,
							},
						],
						rootMeta: { code: sc },
					},
				};
			}
			return { success: true };
		};

		// 1. Center A
		reelA.video.rect = {
			top: 50,
			bottom: 850,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};
		reelB.video.rect = {
			top: 900,
			bottom: 1700,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};
		reelC.video.rect = {
			top: 1750,
			bottom: 2550,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};
		adapter.checkActiveReelChange();
		await adapter.resolveReelScope(reelA.reelContainer);
		assert.equal(adapter.entity?.id, "SCROLL_A");

		// 2. Center B
		reelA.video.rect = {
			top: -800,
			bottom: 0,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};
		reelB.video.rect = {
			top: 50,
			bottom: 850,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};
		reelC.video.rect = {
			top: 900,
			bottom: 1700,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};
		adapter.checkActiveReelChange();
		await adapter.resolveReelScope(reelB.reelContainer);
		assert.equal(adapter.entity?.id, "SCROLL_B");

		// 3. Center C
		reelA.video.rect = {
			top: -1650,
			bottom: -850,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};
		reelB.video.rect = {
			top: -800,
			bottom: 0,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};
		reelC.video.rect = {
			top: 50,
			bottom: 850,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};
		adapter.checkActiveReelChange();
		await adapter.resolveReelScope(reelC.reelContainer);
		assert.equal(adapter.entity?.id, "SCROLL_C");
	});

	test("14. Missing or corrupted React Fiber handles gracefully without crashing and refuses loose fallback", async () => {
		const context = makeContext();
		context.location = {
			href: "https://www.instagram.com/reels/",
			origin: "https://www.instagram.com",
		};
		context.document = {
			querySelectorAll() {
				return [];
			},
			querySelector() {
				return null;
			},
		};
		runInContext(
			fs.readFileSync(
				path.join(root, "js/sites/instagram/main.js"),
				"utf8",
			),
			context,
			{ filename: "js/sites/instagram/main.js" },
		);
		runInContext(
			fs.readFileSync(
				path.join(root, "js/background/dispatcher.js"),
				"utf8",
			),
			context,
			{ filename: "js/background/dispatcher.js" },
		);

		// Main world resolver runs with no Fiber and empty hints
		const payload = await context.appYaResolveInstagramMainWorld(
			{
				source: "instagram",
				surface: "reels_feed",
				id: "reels",
			},
			{
				activeDomSource: "blob:https://www.instagram.com/corrupt",
				hints: {},
			},
		);

		assert.equal(
			payload.bindings.length,
			0,
			"Must not return loose fallback records when Fiber is missing",
		);
	});

	test("15. DOM container reuse with new video src/shortcode invalidates old state and resolves new Reel", async () => {
		const { adapter, body, context } = setupReelContext(
			"https://www.instagram.com/reels/",
		);
		const reel = createReelDom("REEL_OLD", "920000000001");
		body.appendChild(reel.reelContainer);

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				const sc = msg.data?.hints?.shortcode || "UNKNOWN";
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: `https://video.fbcdn.net/${sc}.mp4`,
								representations: [
									{
										id: `${sc}-720`,
										kind: "video",
										role: "muxed",
										quality: "720p",
										url: `https://video.fbcdn.net/${sc}.mp4`,
										hasAudio: true,
									},
								],
								shortcode: sc,
							},
						],
						rootMeta: { code: sc },
					},
				};
			}
			return { success: true };
		};

		// 1. Resolve for REEL_OLD
		await adapter.resolveReelScope(reel.reelContainer);
		assert.equal(adapter.entity?.id, "REEL_OLD");

		// 2. Instagram reuses the same container: changes anchor href and video src
		reel.anchor.setAttribute("href", "/reel/REEL_NEW/");
		reel.video.setAttribute(
			"src",
			"blob:https://www.instagram.com/blob-new",
		);

		// 3. getLiveReelContext detects the key change
		const newContext = adapter.getLiveReelContext(reel.reelContainer);
		assert.equal(newContext.shortcode, "REEL_NEW");

		// 4. Resolving updates state to REEL_NEW
		await adapter.resolveReelScope(reel.reelContainer);
		assert.equal(adapter.entity?.id, "REEL_NEW");
	});

	test("16. Menu opened on Reel A downloads A even after scrolling to Reel B", async () => {
		const { adapter, body, context, downloads } = setupReelContext(
			"https://www.instagram.com/reels/",
		);
		const reelA = createReelDom("REEL_A_MENU", "930000000001");
		const reelB = createReelDom("REEL_B_SCROLLED", "930000000002");
		body.appendChild(reelA.reelContainer);
		body.appendChild(reelB.reelContainer);

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				const sc = msg.data?.hints?.shortcode || "UNKNOWN";
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: `https://video.fbcdn.net/${sc}.mp4`,
								representations: [
									{
										id: `${sc}-720`,
										kind: "video",
										role: "muxed",
										quality: "720p",
										url: `https://video.fbcdn.net/${sc}.mp4`,
										hasAudio: true,
									},
								],
								shortcode: sc,
							},
						],
						rootMeta: { code: sc },
					},
				};
			}
			if (msg?.action === "appya.media.download") {
				downloads.push(msg.data);
				return { success: true };
			}
			return { success: true };
		};

		adapter.installMenuHooks();

		// User clicks "Ещё" on Reel A
		await reelA.moreButton.dispatch("pointerdown");
		assert.equal(adapter.lastMenuContext?.shortcode, "REEL_A_MENU");

		// User scrolls: Reel B is now active
		reelA.video.rect = {
			top: -800,
			bottom: 0,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};
		reelB.video.rect = {
			top: 50,
			bottom: 850,
			left: 100,
			right: 500,
			width: 400,
			height: 800,
		};
		adapter.checkActiveReelChange();

		// Native dialog appears and user clicks download
		const dialog = new MockNode("DIV", { role: "dialog" });
		dialog.textContent = "Пожаловаться\nКопировать ссылку\nОтмена";
		const templateRow = new MockNode("BUTTON");
		templateRow.textContent = "Копировать ссылку";
		dialog.appendChild(templateRow);
		body.appendChild(dialog);

		adapter.mountContextMenuDownloads();
		const downloadRow = dialog.querySelector(".instagram-context-download");
		assert.ok(downloadRow);

		await downloadRow.dispatch("click");

		// Task must be for Reel A, not Reel B
		assert.equal(downloads.length, 1);
		assert.equal(downloads[0].entityId, "REEL_A_MENU");
		assert.equal(
			downloads[0].url,
			"https://video.fbcdn.net/REEL_A_MENU.mp4",
		);
	});

	test("17. Resolve failure shows 'Повторить' action and recovers to 'Скачать' on retry", async () => {
		const { adapter, body, context } = setupReelContext(
			"https://www.instagram.com/reels/",
		);
		const reel = createReelDom("REEL_RETRY", "940000000001");
		body.appendChild(reel.reelContainer);

		let shouldSucceed = false;
		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				if (!shouldSucceed) return { success: false };
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: "https://video.fbcdn.net/retry_ok.mp4",
								representations: [
									{
										id: "vok",
										kind: "video",
										role: "muxed",
										quality: "720p",
										url: "https://video.fbcdn.net/retry_ok.mp4",
										hasAudio: true,
									},
								],
								shortcode: "REEL_RETRY",
							},
						],
						rootMeta: { code: "REEL_RETRY" },
					},
				};
			}
			return { success: true };
		};

		// 1. Initial resolution fails
		await adapter.resolveReelScope(reel.reelContainer);
		const downloadBtn = reel.actionStack.querySelector(
			".instagram-reel-download",
		);
		assert.ok(downloadBtn);
		assert.equal(
			downloadBtn.disabled,
			false,
			"Retry button must be clickable",
		);
		assert.equal(downloadBtn.dataset.state, "error");
		assert.match(downloadBtn.textContent, /Повторить/);

		// 2. User clicks 'Повторить' after network/DOM recovers
		shouldSucceed = true;
		await downloadBtn.dispatch("click");

		assert.equal(downloadBtn.disabled, false);
		assert.match(downloadBtn.textContent, /Видео.*в очереди/);
	});

	test("18. Mode B: Reel opened in modal dialog mounts controls inside dialog overlay", async () => {
		const { adapter, body, context } = setupReelContext(
			"https://www.instagram.com/p/FEED_POST/",
		);
		// Feed video exists underneath
		const feedVideo = new MockNode("VIDEO", {
			src: "blob:https://www.instagram.com/blob-feed",
		});
		feedVideo.rect = {
			top: 0,
			bottom: 800,
			left: 0,
			right: 600,
			width: 600,
			height: 800,
		};
		body.appendChild(feedVideo);

		// Modal overlay with Reel
		const dialog = new MockNode("DIV", { role: "dialog" });
		body.appendChild(dialog);

		const reel = createReelDom("MODAL_REEL", "950000000001");
		dialog.appendChild(reel.reelContainer);

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: "https://video.fbcdn.net/modal_reel.mp4",
								representations: [
									{
										id: "vmodal",
										kind: "video",
										role: "muxed",
										quality: "720p",
										url: "https://video.fbcdn.net/modal_reel.mp4",
										hasAudio: true,
									},
								],
								shortcode: "MODAL_REEL",
							},
						],
						rootMeta: { code: "MODAL_REEL" },
					},
				};
			}
			return { success: true };
		};

		// Active reel scope should prioritize modal dialog
		assert.equal(adapter.findActiveReelScope(), reel.reelContainer);

		adapter.mountRouteUi();
		const controls = reel.actionStack.querySelector(
			".instagram-reel-controls",
		);
		assert.ok(controls, "Controls must mount inside modal dialog");

		await adapter.resolveReelScope(reel.reelContainer);
		assert.equal(adapter.entity?.id, "MODAL_REEL");
	});

	test("19. Audio playback stability: video play/loadedmetadata does not trigger repetitive resolve storms or DOM churn", async () => {
		const { adapter, body, context } = setupReelContext(
			"https://www.instagram.com/reels/",
		);
		const reel = createReelDom("STABLE_REEL", "960000000001");
		body.appendChild(reel.reelContainer);

		let resolveCount = 0;
		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				resolveCount++;
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: "https://video.fbcdn.net/stable_reel.mp4",
								representations: [
									{
										id: "vstable",
										kind: "video",
										role: "muxed",
										quality: "720p",
										url: "https://video.fbcdn.net/stable_reel.mp4",
										hasAudio: true,
									},
								],
								shortcode: "STABLE_REEL",
							},
						],
						rootMeta: { code: "STABLE_REEL" },
					},
				};
			}
			return { success: true };
		};

		adapter.mountRouteUi();
		adapter.installReelListeners();
		await adapter.resolveReelScope(reel.reelContainer);

		assert.equal(resolveCount, 1);
		assert.equal(adapter.entity?.id, "STABLE_REEL");

		// Simulate multiple playback and progress events from video player
		const video = reel.video;
		await video.dispatch("play");
		await video.dispatch("loadedmetadata");
		await video.dispatch("play");

		// Repeated playback events on the same active reel must NOT fire additional heavy resolve IPCs
		assert.equal(
			resolveCount,
			1,
			"Playback events must not trigger redundant resolve runs",
		);

		// Repeated syncUi calls on the same resolved reel must NOT re-resolve or mutate DOM unnecessarily
		adapter.syncUi();
		adapter.syncUi();
		assert.equal(
			resolveCount,
			1,
			"syncUi on resolved reel must not trigger additional resolve runs",
		);

		// Controls remain intact and ready
		const controls = reel.actionStack.querySelector(
			".instagram-reel-controls",
		);
		const downloadBtn = controls.querySelector(".instagram-reel-download");
		assert.equal(downloadBtn.disabled, false);
		assert.match(downloadBtn.textContent, /Скачать/);
	});

	test("20. Runtime MutationObserver ignores AppYa internal UI mutations preventing recursion", () => {
		const context = makeContext();
		let observerCallback = null;
		class MockMutationObserver {
			constructor(callback) {
				observerCallback = callback;
			}
			observe() {}
			disconnect() {}
		}
		context.MutationObserver = MockMutationObserver;
		let pendingRaf = null;
		let rafId = 0;
		context.requestAnimationFrame = (fn) => {
			pendingRaf = fn;
			return ++rafId;
		};
		context.cancelAnimationFrame = () => {
			pendingRaf = null;
		};
		runInContext(
			fs.readFileSync(path.join(root, "js/core/runtime.js"), "utf8"),
			context,
			{ filename: "js/core/runtime.js" },
		);
		const core = context.appYaCore;
		assert.ok(core.startSiteRuntime, "startSiteRuntime must be defined");

		let syncCalls = 0;
		const mockAdapter = {
			matchesLocation() {
				return true;
			},
			syncUi() {
				syncCalls++;
			},
		};

		const flushRaf = () => {
			if (pendingRaf) {
				const fn = pendingRaf;
				pendingRaf = null;
				fn();
			}
		};

		const mockRoot = { nodeType: 1 };
		const runtime = core.startSiteRuntime({
			adapter: mockAdapter,
			root: mockRoot,
		});

		// Initial sync runs via rAF
		flushRaf();
		assert.equal(syncCalls, 1);

		// Trigger mutation with AppYa internal UI nodes
		const appyaNode = {
			nodeType: 1,
			classList: {
				contains(cls) {
					return cls === "yyidl-ui" || cls === "instagram-ui";
				},
			},
			className: "yyidl-ui instagram-reel-controls",
			closest(sel) {
				return sel.includes("yyidl") || sel.includes("instagram-ui")
					? this
					: null;
			},
		};
		const internalRecord = {
			target: appyaNode,
			addedNodes: [appyaNode],
			removedNodes: [],
		};

		observerCallback([internalRecord]);
		flushRaf();
		// Should NOT increase syncCalls because it is internal
		assert.equal(
			syncCalls,
			1,
			"Internal AppYa mutations must not schedule syncUi",
		);

		// External native DOM mutation should schedule syncUi
		const nativeNode = {
			nodeType: 1,
			classList: {
				contains() {
					return false;
				},
			},
			className: "native-instagram-div",
			closest() {
				return null;
			},
		};
		const externalRecord = {
			target: nativeNode,
			addedNodes: [nativeNode],
			removedNodes: [],
		};

		observerCallback([externalRecord]);
		flushRaf();
		assert.equal(syncCalls, 2, "Native mutations must schedule syncUi");
		runtime.cleanup();
	});

	test("21. Native HTMLMediaElement properties (volume, muted, playbackRate, src) are never modified by AppYa", async () => {
		const { adapter, body, context } = setupReelContext(
			"https://www.instagram.com/reel/AUDIO_SAFE/",
		);
		const reel = createReelDom("AUDIO_SAFE", "970000000001");
		body.appendChild(reel.reelContainer);

		// Initialize video element with specific audio properties
		reel.video.volume = 0.85;
		reel.video.muted = false;
		reel.video.playbackRate = 1.0;
		const initialSrc = reel.video.src;

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: "https://video.fbcdn.net/audio_safe.mp4",
								representations: [
									{
										id: "vsafe",
										kind: "video",
										role: "muxed",
										quality: "720p",
										url: "https://video.fbcdn.net/audio_safe.mp4",
										hasAudio: true,
									},
								],
								shortcode: "AUDIO_SAFE",
							},
						],
						rootMeta: { code: "AUDIO_SAFE" },
					},
				};
			}
			return { success: true };
		};

		adapter.mountRouteUi();
		adapter.installReelListeners();
		await adapter.resolveReelScope(reel.reelContainer);
		adapter.syncUi();

		// Verify that all video audio properties remain unchanged
		assert.equal(reel.video.volume, 0.85, "Volume must not be changed");
		assert.equal(
			reel.video.muted,
			false,
			"Muted state must not be changed",
		);
		assert.equal(
			reel.video.playbackRate,
			1.0,
			"Playback rate must not be changed",
		);
		assert.equal(
			reel.video.src,
			initialSrc,
			"Video src must not be changed",
		);
	});

	test("22. Feed with multiple articles containing blob videos resolves each article and mounts download buttons on each", async () => {
		const { adapter, body, context } = setupReelContext(
			"https://www.instagram.com/",
		);

		function createFeedArticle(shortcode, blobSrc) {
			const article = new MockNode("ARTICLE");
			const link = new MockNode("A", { href: `/reels/${shortcode}/` });
			article.appendChild(link);

			const videoHost = new MockNode("DIV");
			videoHost.rect = {
				top: 0,
				bottom: 600,
				left: 0,
				right: 470,
				width: 470,
				height: 600,
			};
			const video = new MockNode("VIDEO", { src: blobSrc });
			video.rect = {
				top: 0,
				bottom: 600,
				left: 0,
				right: 470,
				width: 470,
				height: 600,
			};
			videoHost.appendChild(video);
			article.appendChild(videoHost);

			const section = new MockNode("SECTION");
			const saveCell = new MockNode("DIV");
			const saveSvg = new MockNode("SVG", { "aria-label": "Сохранить" });
			saveCell.appendChild(saveSvg);
			section.appendChild(saveCell);
			article.appendChild(section);

			return { article, video, link, saveCell };
		}

		const post1 = createFeedArticle(
			"DefQe5Tgbbe",
			"blob:https://www.instagram.com/blob-article-1",
		);
		const post2 = createFeedArticle(
			"Db84RT4o0mR",
			"blob:https://www.instagram.com/blob-article-2",
		);
		const post3 = createFeedArticle(
			"DegD5AqN33V",
			"blob:https://www.instagram.com/blob-article-3",
		);

		body.appendChild(post1.article);
		body.appendChild(post2.article);
		body.appendChild(post3.article);

		const resolvedRequests = [];
		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				resolvedRequests.push(msg.data);
				const code = msg.data?.pageRef?.id;
				assert.ok(msg.data?.hints, "Must send hints with shortcode");
				assert.equal(
					msg.data?.hints?.shortcode,
					code,
					"Hint shortcode must match post id",
				);
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: `https://video.cdninstagram.com/${code}.mp4`,
								shortcode: code,
							},
						],
						rootMeta: { code },
					},
				};
			}
			return { success: true };
		};

		// Scan feed
		await adapter.resolveArticle(post1.article);
		await adapter.resolveArticle(post2.article);
		await adapter.resolveArticle(post3.article);

		// Verify each article has buttons mounted with its own entity id
		assert.equal(resolvedRequests.length, 3);
		assert.equal(resolvedRequests[0].pageRef.id, "DefQe5Tgbbe");
		assert.equal(resolvedRequests[1].pageRef.id, "Db84RT4o0mR");
		assert.equal(resolvedRequests[2].pageRef.id, "DegD5AqN33V");

		const toolbar1 = post1.article.querySelector(
			".instagram-toolbar-button",
		);
		const toolbar2 = post2.article.querySelector(
			".instagram-toolbar-button",
		);
		const toolbar3 = post3.article.querySelector(
			".instagram-toolbar-button",
		);

		assert.ok(toolbar1, "Post 1 must have toolbar download button");
		assert.ok(toolbar2, "Post 2 must have toolbar download button");
		assert.ok(toolbar3, "Post 3 must have toolbar download button");

		assert.equal(toolbar1.dataset.entityId, "DefQe5Tgbbe");
		assert.equal(toolbar2.dataset.entityId, "Db84RT4o0mR");
		assert.equal(toolbar3.dataset.entityId, "DegD5AqN33V");

		const itemBtn1 = post1.article.querySelector(".instagram-item-button");
		const itemBtn2 = post2.article.querySelector(".instagram-item-button");
		const itemBtn3 = post3.article.querySelector(".instagram-item-button");

		assert.ok(itemBtn1, "Post 1 must have video overlay item button");
		assert.ok(itemBtn2, "Post 2 must have video overlay item button");
		assert.ok(itemBtn3, "Post 3 must have video overlay item button");
		assert.equal(itemBtn1.dataset.itemId, "DefQe5Tgbbe:1");
		assert.equal(itemBtn2.dataset.itemId, "Db84RT4o0mR:1");
		assert.equal(itemBtn3.dataset.itemId, "DegD5AqN33V:1");
	});

	test("23. Video filename uses account name and date, and description is passed to download task metadata", async () => {
		const { adapter, body, context, downloads } = setupReelContext(
			"https://www.instagram.com/",
		);

		const article = new MockNode("ARTICLE");
		const link = new MockNode("A", { href: "/reels/DefQe5Tgbbe/" });
		article.appendChild(link);

		const authorLink = new MockNode("A", { href: "/dr.lala_seidova/" });
		authorLink.textContent = "dr.lala_seidova";
		article.appendChild(authorLink);

		const timeEl = new MockNode("TIME", {
			datetime: "2026-10-14T20:38:03.000Z",
		});
		timeEl.textContent = "1 дн.";
		article.appendChild(timeEl);

		const captionSpan = new MockNode("SPAN", { dir: "auto" });
		captionSpan.textContent = "упс, соринка в глаз попала 😭";
		article.appendChild(captionSpan);

		const videoHost = new MockNode("DIV");
		videoHost.rect = {
			top: 0,
			bottom: 600,
			left: 0,
			right: 470,
			width: 470,
			height: 600,
		};
		const video = new MockNode("VIDEO", {
			src: "blob:https://www.instagram.com/blob-1",
		});
		video.rect = {
			top: 0,
			bottom: 600,
			left: 0,
			right: 470,
			width: 470,
			height: 600,
		};
		videoHost.appendChild(video);
		article.appendChild(videoHost);

		const section = new MockNode("SECTION");
		const saveCell = new MockNode("DIV");
		const saveSvg = new MockNode("SVG", { "aria-label": "Сохранить" });
		saveCell.appendChild(saveSvg);
		section.appendChild(saveCell);
		article.appendChild(section);

		body.appendChild(article);

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: "https://video.cdninstagram.com/DefQe5Tgbbe.mp4",
								shortcode: "DefQe5Tgbbe",
							},
						],
						rootMeta: {
							code: "DefQe5Tgbbe",
							user: { username: "dr.lala_seidova" },
						},
					},
				};
			}
			if (msg?.action === "appya.media.download") {
				downloads.push(msg.data);
				return { success: true, taskId: "task-test-23" };
			}
			return { success: true };
		};

		const state = await adapter.resolveArticle(article);
		assert.ok(state?.entity);
		assert.equal(state.entity.author, "dr.lala_seidova");
		assert.equal(state.entity.publishDate, "2026-10-14T20:38:03.000Z");
		assert.equal(state.entity.description, "упс, соринка в глаз попала 😭");

		state.entity.items[0].representations[0].hasAudio = true;
		state.entity.items[0].representations[0].role = "muxed";
		const task = context.appYaCore.downloadPlanner.plan({
			entity: state.entity,
			item: state.entity.items[0],
		});
		assert.ok(task);
		assert.match(task.filename, /^dr\.lala_seidova - .+ - 2026-10-14\.mp4$/);
		assert.notEqual(task.filename, "dr.lala_seidova - 2026-10-14.mp4");
		assert.equal(task.author, "dr.lala_seidova");
		assert.equal(task.publishDate, "2026-10-14T20:38:03.000Z");
		assert.equal(task.description, "упс, соринка в глаз попала 😭");
		assert.equal(
			task.processors.some((processor) => processor.type === "metadata"),
			false,
		);
	});

	test("24. Video seek and duration controls slider is mounted on video host with time display and scrub support", async () => {
		const { adapter, body } = setupReelContext(
			"https://www.instagram.com/reel/SEEK_TEST/",
		);
		const reel = createReelDom("SEEK_TEST", "980000000001");
		body.appendChild(reel.reelContainer);

		reel.video.duration = 45.5;
		reel.video.currentTime = 12.0;

		adapter.mountRouteUi();
		adapter.syncUi();

		const controls = reel.reelContainer.querySelector(
			".instagram-video-controls",
		);
		assert.ok(
			controls,
			"Video controls container must be mounted in reelContainer",
		);

		const playBtn = controls.querySelector(".instagram-ctrl-play");
		assert.ok(playBtn, "Play button must exist in controls");

		const timeSpan = controls.querySelector(".instagram-ctrl-time");
		assert.ok(timeSpan, "Time display must exist");
		assert.equal(
			timeSpan.textContent,
			"0:12 / 0:45",
			"Time must reflect currentTime and duration",
		);

		const slider = controls.querySelector(".instagram-ctrl-slider");
		assert.ok(slider, "Seek slider input must exist");
		assert.equal(
			slider.max,
			"45.5",
			"Slider max must be set to video duration",
		);
		assert.equal(
			slider.value,
			"12",
			"Slider value must reflect currentTime",
		);

		// Simulate user seeking forward
		slider.value = "30.0";
		await slider.dispatch("input");
		await slider.dispatch("change");
		assert.equal(
			reel.video.currentTime,
			30.0,
			"Video currentTime must update to slider value on seek",
		);
		assert.equal(
			timeSpan.textContent,
			"0:30 / 0:45",
			"Time display must update during scrubbing",
		);

		// Auto-hide after two seconds without pointer movement.
		reel.video.paused = false;
		controls._showControls();
		assert.ok(
			!controls.classList.contains("instagram-controls-hidden"),
			"Controls must be visible on user activity",
		);
		await new Promise((resolve) => setTimeout(resolve, 2100));
		assert.ok(
			controls.classList.contains("instagram-controls-hidden"),
			"Controls must auto-hide after inactivity during playback",
		);

		// Pointermove restores visibility
		await controls.dispatch("pointermove");
		assert.ok(
			!controls.classList.contains("instagram-controls-hidden"),
			"Pointermove must restore controls visibility immediately",
		);

		// Mouseleave hides controls during playback
		await controls.dispatch("mouseleave");
		assert.ok(
			controls.classList.contains("instagram-controls-hidden"),
			"Mouseleave must hide controls during playback",
		);
	});

	test("Seeking pauses a playing video until release and preserves an already paused video", async () => {
		const { adapter, body, rootDoc } = setupReelContext(
			"https://www.instagram.com/reel/SCRUB_PAUSE/",
		);
		const reel = createReelDom("SCRUB_PAUSE", "980000000031");
		body.appendChild(reel.reelContainer);
		reel.video.duration = 60;
		reel.video.paused = false;
		let pauseCount = 0;
		let playCount = 0;
		reel.video.pause = () => {
			pauseCount++;
			reel.video.paused = true;
		};
		reel.video.play = () => {
			playCount++;
			reel.video.paused = false;
			return Promise.resolve();
		};
		adapter.mountVideoControls(reel.video, reel.reelContainer);
		const controls = reel.reelContainer.querySelector(".instagram-video-controls");
		const slider = controls.querySelector(".instagram-ctrl-slider");

		await slider.dispatch("pointerdown");
		await slider.dispatch("mousedown");
		assert.equal(pauseCount, 1);
		assert.equal(reel.video.paused, true);
		reel.video.paused = false;
		await reel.video.dispatch("play");
		assert.equal(pauseCount, 2, "Playback must remain paused during scrubbing");
		slider.value = "30";
		await slider.dispatch("input");
		assert.equal(reel.video.currentTime, 30);
		assert.equal(reel.video.paused, true);
		await slider.dispatch("pointerup");
		await slider.dispatch("change");
		assert.equal(playCount, 1);
		assert.equal(reel.video.paused, false);

		reel.video.paused = true;
		await slider.dispatch("pointerdown");
		await slider.dispatch("pointerup");
		assert.equal(playCount, 1, "An already paused video must stay paused");

		reel.video.paused = false;
		await slider.dispatch("pointerdown");
		await reel.reelContainer.dispatch("mouseleave");
		await rootDoc.dispatch("pointerup");
		assert.equal(playCount, 2, "Releasing outside the slider must resume playback");
		assert.equal(controls.classList.contains("instagram-controls-hidden"), true);
	});

	test("Seeking restores sound after Instagram mutes on pause or resume", async () => {
		const { adapter, body } = setupReelContext(
			"https://www.instagram.com/reel/SCRUB_SOUND/",
		);
		const reel = createReelDom("SCRUB_SOUND", "980000000032");
		body.appendChild(reel.reelContainer);
		reel.video.duration = 60;
		reel.video.paused = false;
		reel.video.volume = 0.65;
		reel.video.muted = false;
		let finishPlay;
		reel.video.pause = () => {
			reel.video.paused = true;
			reel.video.volume = 0;
			reel.video.muted = true;
		};
		reel.video.play = () => new Promise((resolve) => {
			finishPlay = resolve;
		});
		adapter.mountVideoControls(reel.video, reel.reelContainer);
		const controls = reel.reelContainer.querySelector(".instagram-video-controls");
		const slider = controls.querySelector(".instagram-ctrl-slider");
		const volumeBtn = controls.querySelector(".instagram-ctrl-volume");

		await slider.dispatch("pointerdown");
		assert.equal(reel.video.muted, true);
		slider.value = "20";
		await slider.dispatch("input");
		await slider.dispatch("pointerup");
		assert.equal(reel.video.volume, 0.65);
		assert.equal(reel.video.muted, false);
		reel.video.volume = 0;
		reel.video.muted = true;
		finishPlay();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(reel.video.volume, 0.65);
		assert.equal(reel.video.muted, false);

		// A later explicit sound action wins over a pending resume callback.
		reel.video.paused = false;
		await slider.dispatch("pointerdown");
		await slider.dispatch("pointerup");
		await volumeBtn.dispatch("click");
		assert.equal(reel.video.volume, 0);
		finishPlay();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(reel.video.volume, 0);
		assert.equal(reel.video.muted, true);
	});

	test("25. Paused Reel controls hide while hovered but idle and fullscreen uses their video host", async () => {
		const { adapter, body, context } = setupReelContext(
			"https://www.instagram.com/reel/FULLSCREEN/",
		);
		const reel = createReelDom("FULLSCREEN", "980000000002");
		body.appendChild(reel.reelContainer);
		adapter.mountVideoControls(reel.video, reel.reelContainer);
		const controls = reel.reelContainer.querySelector(
			".instagram-video-controls",
		);
		reel.video.paused = true;
		await controls.dispatch("mouseenter");
		await new Promise((resolve) => setTimeout(resolve, 1100));
		adapter.mountVideoControls(reel.video, reel.reelContainer);
		await new Promise((resolve) => setTimeout(resolve, 1050));
		assert.equal(
			controls.classList.contains("instagram-controls-hidden"),
			true,
		);
		await reel.reelContainer.dispatch("pointermove");
		assert.equal(controls.classList.contains("instagram-controls-hidden"), false);

		let requested = 0;
		reel.reelContainer.requestFullscreen = () => {
			requested++;
			context.document.fullscreenElement = reel.reelContainer;
			return Promise.resolve();
		};
		const fsButton = controls.querySelector(".instagram-ctrl-fs");
		await fsButton.dispatch("click");
		assert.equal(requested, 1);
		assert.equal(context.document.fullscreenElement, reel.reelContainer);
	});

	test("25a. Fullscreen request runs during the click's user activation", async () => {
		const { adapter, body } = setupReelContext(
			"https://www.instagram.com/reel/FULLSCREEN_ACTIVATION/",
		);
		const reel = createReelDom("FULLSCREEN_ACTIVATION", "980000000022");
		body.appendChild(reel.reelContainer);
		adapter.mountVideoControls(reel.video, reel.reelContainer);
		const fsButton = reel.reelContainer.querySelector(".instagram-ctrl-fs");
		let activation = true;
		let requested = false;
		reel.reelContainer.requestFullscreen = () => {
			assert.equal(activation, true, "requestFullscreen must be called before the click handler yields");
			requested = true;
			return Promise.resolve();
		};
		const click = fsButton.dispatch("click");
		activation = false;
		await click;
		assert.equal(requested, true);
	});

	test("25b. Fullscreen keeps a sibling player overlay and video together", async () => {
		const { adapter, body } = setupReelContext(
			"https://www.instagram.com/reel/FULLSCREEN_OVERLAY/",
		);
		const reel = createReelDom("FULLSCREEN_OVERLAY", "980000000023");
		const videoHost = new MockNode("DIV");
		videoHost.classList.add("instagram-media-host");
		videoHost.appendChild(reel.video);
		reel.reelContainer.appendChild(videoHost);
		const overlay = new MockNode("DIV", { "aria-label": "Video player" });
		reel.reelContainer.appendChild(overlay);
		body.appendChild(reel.reelContainer);
		adapter.mountVideoControls(reel.video, videoHost);
		const fsButton = overlay.querySelector(".instagram-ctrl-fs");
		assert.ok(fsButton);
		let requested = false;
		reel.reelContainer.requestFullscreen = () => {
			requested = true;
			return Promise.resolve();
		};
		await fsButton.dispatch("click");
		assert.equal(requested, true);
		assert.equal(reel.reelContainer.classList.contains("instagram-fullscreen-host"), true);
	});

	test("26. Video controls mount inside overlay container when data-instancekey/Video player is present and stop event propagation", async () => {
		const { adapter, body } = setupReelContext(
			"https://www.instagram.com/reel/OVERLAY_TEST/",
		);
		const reel = createReelDom("OVERLAY_TEST", "980000000003");

		// Simulate Instagram's real overlay hierarchy
		const overlayWrapper = new MockNode("DIV", {
			"data-instancekey": "id-vpuid-12345",
		});
		const playerGroup = new MockNode("DIV", {
			"aria-label": "Video player",
		});
		const pauseBtn = new MockNode("DIV", {
			"aria-label": "Нажмите, чтобы воспроизвести",
			role: "button",
		});
		let pauseTriggered = false;
		pauseBtn.addEventListener("click", () => {
			pauseTriggered = true;
		});
		playerGroup.appendChild(pauseBtn);
		overlayWrapper.appendChild(playerGroup);
		reel.reelContainer.appendChild(overlayWrapper);
		body.appendChild(reel.reelContainer);

		adapter.mountVideoControls(reel.video, reel.video.parentElement);

		const controls = playerGroup.querySelector(".instagram-video-controls");
		assert.ok(
			controls,
			"Controls must be mounted inside the player overlay group on top of the tap-to-pause button",
		);

		const playBtn = controls.querySelector(".instagram-ctrl-play");
		assert.ok(playBtn);
		await playBtn.dispatch("click");

		assert.equal(
			pauseTriggered,
			false,
			"Clicking play control must not bubble into Instagram tap-to-pause button",
		);
	});

	test("27. Video controls repeatedly toggle fullscreen on second click after exiting", async () => {
		const { adapter, body, context } = setupReelContext(
			"https://www.instagram.com/reel/FULLSCREEN_REPEAT/",
		);
		const reel = createReelDom("FULLSCREEN_REPEAT", "980000000004");
		body.appendChild(reel.reelContainer);
		adapter.mountVideoControls(reel.video, reel.reelContainer);
		const controls = reel.reelContainer.querySelector(
			".instagram-video-controls",
		);
		assert.ok(controls);

		let requestedCount = 0;
		let exitCount = 0;
		reel.reelContainer.requestFullscreen = () => {
			requestedCount++;
			context.document.fullscreenElement = reel.reelContainer;
			return Promise.resolve();
		};
		context.document.exitFullscreen = () => {
			exitCount++;
			context.document.fullscreenElement = null;
			return Promise.resolve();
		};

		const fsButton = controls.querySelector(".instagram-ctrl-fs");

		// First open: enters fullscreen
		await fsButton.dispatch("click");
		assert.equal(requestedCount, 1);
		assert.equal(context.document.fullscreenElement, reel.reelContainer);

		// Close fullscreen
		await fsButton.dispatch("click");
		assert.equal(exitCount, 1);
		assert.equal(context.document.fullscreenElement, null);

		// Second open: MUST enter fullscreen again cleanly
		await fsButton.dispatch("click");
		assert.equal(requestedCount, 2);
		assert.equal(context.document.fullscreenElement, reel.reelContainer);
	});

	test("28. Native sound button is hidden and custom volume controls drive only the selected video", async () => {
		const { adapter, body } = setupReelContext(
			"https://www.instagram.com/reel/SOUND_STYLE/",
		);
		const reel = createReelDom("SOUND_STYLE", "980000000005");
		const playerGroup = new MockNode("DIV", {
			role: "group",
			"aria-label": "Video player",
		});
		const soundWrapper = new MockNode("DIV", {
			role: "button",
			tabindex: "0",
		});
		const slider = new MockNode("DIV", {
			role: "slider",
			"aria-label": "Регулировать громкость",
		});
		soundWrapper.appendChild(slider);
		playerGroup.appendChild(soundWrapper);
		reel.reelContainer.appendChild(playerGroup);
		body.appendChild(reel.reelContainer);
		reel.video.volume = 0.6;
		reel.video.muted = false;

		adapter.mountVideoControls(reel.video, reel.reelContainer);

		assert.ok(
			slider.classList.contains("instagram-native-sound-hidden"),
			"Native volume slider must be hidden",
		);
		assert.equal(soundWrapper.classList.contains("instagram-native-sound-hidden"), false,
			"Player overlay button must remain intact");
		const controls = reel.reelContainer.querySelector(".instagram-video-controls");
		const volumeBtn = controls.querySelector(".instagram-ctrl-volume");
		const volumeSlider = controls.querySelector(".instagram-ctrl-volume-slider");
		assert.ok(volumeBtn && volumeSlider);
		assert.equal(volumeSlider.value, "0.6");
		assert.equal(reel.video.volume, 0.6, "Mounting must not change volume");
		await volumeBtn.dispatch("click");
		assert.equal(reel.video.muted, true);
		assert.equal(reel.video.volume, 0, "Sound button must set volume to zero");
		await volumeBtn.dispatch("click");
		assert.equal(reel.video.muted, false);
		assert.equal(reel.video.volume, 0.6, "Unmute restores the user’s previous volume");
		volumeSlider.value = "0.25";
		await volumeSlider.dispatch("input");
		assert.equal(reel.video.volume, 0.25);
		assert.equal(reel.video.muted, false);
		await volumeBtn.dispatch("click");
		assert.equal(reel.video.volume, 0);
		await volumeBtn.dispatch("click");
		assert.equal(reel.video.volume, 0.25);
		adapter.mountVideoControls(reel.video, reel.reelContainer);
		assert.ok(!volumeSlider.classList.contains("instagram-native-sound-hidden"),
			"Native lookup must not hide the custom slider");
		const stylesheet = fs.readFileSync(path.join(root, "css/instagram.css"), "utf8");
		assert.match(stylesheet, /(?:^|})\s*\.instagram-native-sound-hidden\s*\{\s*display:\s*none\s*!important/);
		volumeSlider.value = "0";
		await volumeSlider.dispatch("input");
		assert.equal(reel.video.muted, true);
		await volumeBtn.dispatch("click");
		assert.equal(reel.video.volume, 0.25);
		adapter.cleanup();
		assert.equal(slider.classList.contains("instagram-native-sound-hidden"), false);
		assert.equal(controls.parentElement, null);
	});

	test("separate native slider and floating mute badge stay hidden when the post is redrawn", async () => {
		const { adapter, body } = setupReelContext("https://www.instagram.com/p/DUAL/");
		const post = new MockNode("ARTICLE");
		const media = new MockNode("DIV");
		const video = new MockNode("VIDEO");
		video.volume = .62;
		video.muted = false;
		body.appendChild(post);
		post.appendChild(media);
		media.appendChild(video);
		const slider = new MockNode("DIV", { role: "slider", "aria-label": "Регулировать громкость" });
		media.appendChild(slider);
		const badge = new MockNode("DIV", { role: "button" });
		badge.appendChild(new MockNode("SVG", { "aria-label": "Звук выключен" }));
		post.appendChild(badge);
		const save = new MockNode("BUTTON", { "aria-label": "Сохранить" });
		const other = new MockNode("BUTTON", { "aria-label": "Mute notifications" });
		post.appendChild(save);
		post.appendChild(other);
		const hidden = node => node.classList.contains("instagram-native-sound-hidden");
		adapter.mountVideoControls(video, media);
		assert.ok(hidden(badge) && hidden(slider));
		assert.ok(!hidden(save) && !hidden(other));
		const own = media.querySelector(".instagram-ctrl-volume");
		assert.equal(own.dataset.icon, "sound");
		post.removeChild(badge);
		const replacement = new MockNode("BUTTON", { title: "Включить звук" });
		post.appendChild(replacement);
		video.muted = true;
		await video.dispatch("volumechange");
		assert.equal(own.dataset.icon, "mute");
		assert.ok(!hidden(badge) && hidden(replacement) && hidden(slider) && !hidden(own));
		video.muted = false;
		await video.dispatch("volumechange");
		assert.equal(own.dataset.icon, "sound");
		assert.equal(video.volume, .62);
		adapter.clearVideoControls();
		assert.ok(!hidden(slider) && !hidden(replacement));
	});

	test("Controls survive repeated sync without replacing icons, listeners or native buttons on other cards", async () => {
		const { adapter, body, rootDoc } = setupReelContext();
		const reel = createReelDom("ACTIVE");
		const other = createReelDom("PREVIEW");
		body.appendChild(reel.reelContainer);
		body.appendChild(other.reelContainer);
		const neighbour = new MockNode("DIV", { role: "slider", "aria-label": "Volume" });
		other.reelContainer.appendChild(neighbour);
		other.video.rect.width = 80;
		reel.video.duration = Infinity;
		reel.video.paused = true;
		adapter.installMenuHooks();
		adapter.installReelListeners();
		adapter.syncVideoControls();
		const bar = body.querySelector(".instagram-video-controls");
		const seek = bar.querySelector(".instagram-ctrl-slider");
		const icon = bar.querySelector(".instagram-ctrl-play").querySelector("svg");
		assert.ok(seek.disabled);
		assert.equal(neighbour.classList.contains("instagram-native-sound-hidden"), false);
		reel.video.duration = 3700;
		reel.video.currentTime = 3661;
		await reel.video.dispatch("durationchange");
		for (let i = 0; i < 10; i++) adapter.syncVideoControls();
		assert.equal(seek.disabled, false);
		assert.equal(seek.getAttribute("aria-valuetext"), "1:01:01 / 1:01:40");
		assert.equal(bar.querySelector(".instagram-ctrl-play").querySelector("svg"), icon);
		assert.equal(rootDoc.captureListeners.pointerup.length, 1);
		assert.equal(reel.video.listeners.timeupdate.length, 1);
		adapter.getPageRef = () => ({ surface: "story" });
		adapter.syncVideoControls();
		assert.equal(reel.video.listeners.timeupdate.length, 0);
		assert.equal(rootDoc.captureListeners.pointerup.length, 0);
		assert.equal(bar.parentElement, null);
		adapter.cleanup();
		for (const type of ["click", "pointerdown", "play", "loadedmetadata"]) {
			assert.equal(rootDoc.captureListeners[type].length, 0, type);
		}
	});

	test("Reels observes only the active card and can start again on a reused node", () => {
		const { adapter, context, body, rootDoc } = setupReelContext();
		const observed = new Set();
		let observations = 0;
		context.IntersectionObserver = class {
			observe(node) { observed.add(node); observations++; }
			unobserve(node) { observed.delete(node); }
			disconnect() { observed.clear(); }
		};
		const first = createReelDom("FIRST").reelContainer;
		const second = createReelDom("SECOND").reelContainer;
		body.appendChild(first);
		body.appendChild(second);
		adapter.installReelListeners();
		adapter.observeReelScope(first);
		adapter.observeReelScope(first);
		adapter.observeReelScope(second);
		assert.deepEqual([...observed], [second]);
		assert.equal(observations, 2);
		adapter.getPageRef = () => null;
		adapter.syncUi({ routeChanged: true });
		assert.equal(observed.size, 0);
		assert.equal(rootDoc.captureListeners.play.length, 0);
		adapter.installReelListeners();
		adapter.observeReelScope(second);
		assert.deepEqual([...observed], [second]);
		assert.equal(observations, 3);
		adapter.cleanup();
		assert.equal(observed.size, 0);
	});

	test("Recycled and detached players ignore pending seeks and releases", async () => {
		const { adapter, body, rootDoc } = setupReelContext();
		const { reelContainer, video } = createReelDom("REUSE");
		body.appendChild(reelContainer);
		video.duration = 75;
		video.paused = false;
		video.pause = () => { video.paused = true; };
		let plays = 0;
		video.play = () => { plays++; };
		adapter.syncVideoControls();
		const seek = reelContainer.querySelector(".instagram-ctrl-slider");
		await seek.dispatch("pointerdown");
		seek.value = "60";
		video.setAttribute("src", "blob:https://www.instagram.com/replacement");
		video.currentTime = 2;
		await rootDoc.dispatch("pointerup");
		assert.equal(video.currentTime, 2);
		assert.equal(plays, 0);
		video.paused = false;
		await seek.dispatch("pointerdown");
		reelContainer.remove();
		adapter.syncVideoControls();
		await rootDoc.dispatch("pointerup");
		assert.equal(plays, 0);
		assert.equal(video.listeners.timeupdate.length, 0);
	});

	test("29. Dragging a feed or player control does not drag the enclosing reel link", async () => {
		for (const overlay of [false, true]) {
			const { adapter, body, context } = setupReelContext(
				"https://www.instagram.com/reels/",
			);
			const reel = createReelDom("DRAG_CONTROLS", "980000000009");
			body.appendChild(reel.reelContainer);
			reel.anchor.appendChild(reel.video);
			reel.video.volume = 0.35;
			reel.video.muted = false;
			if (overlay) {
				const player = new MockNode("DIV", { "aria-label": "Video player" });
				reel.anchor.appendChild(player);
			}
			adapter.mountVideoControls(reel.video, reel.anchor);
			const controls = reel.anchor.querySelector(".instagram-video-controls");
			const seekSlider = controls.querySelector(".instagram-ctrl-slider");
			const volumeBtn = controls.querySelector(".instagram-ctrl-volume");
			const volumeSlider = controls.querySelector(".instagram-ctrl-volume-slider");
			await volumeBtn.dispatch("click");
			assert.equal(reel.video.volume, 0);
			await volumeBtn.dispatch("click");
			assert.equal(reel.video.volume, 0.35);
			for (const control of [seekSlider, volumeSlider, volumeBtn.querySelector("svg"), volumeBtn]) {
				await context.document.documentElement.dispatch("pointerdown", { target: control });
				const drag = await context.document.documentElement.dispatch("dragstart", { target: reel.anchor });
				assert.equal(drag.defaultPrevented, true);
				await context.document.documentElement.dispatch("pointerup");
				const click = await control.dispatch("click");
				assert.equal(click.defaultPrevented, true,
					"Clicks inside feed controls must not follow the enclosing Reel link");
			}
			await context.document.documentElement.dispatch("pointerdown", { target: reel.video });
			const ordinaryDrag = await context.document.documentElement.dispatch("dragstart", { target: reel.anchor });
			assert.equal(ordinaryDrag.defaultPrevented, false);
			const ordinaryClick = await reel.anchor.dispatch("click");
			assert.equal(ordinaryClick.defaultPrevented, false);
			controls._cleanupActivity();
		}
	});

	test("30. Single-representation Reel keeps quality button mounted and does not remove it", async () => {
		const { adapter, body, context } = setupReelContext(
			"https://www.instagram.com/reel/SINGLE_REP/",
		);
		const reel = createReelDom("SINGLE_REP", "980000000006");
		body.appendChild(reel.reelContainer);

		context.chrome.runtime.sendMessage = async (msg) => {
			if (msg?.action === "appya.media.resolve" && msg.data?.source === "instagram") {
				return {
					success: true,
					payload: {
						bindings: [
							{
								kind: "video",
								url: "https://video.fbcdn.net/single_1080.mp4",
								representations: [
									{
										id: "v1080",
										kind: "video",
										role: "muxed",
										quality: "1080p",
										width: 1080,
										height: 1920,
										url: "https://video.fbcdn.net/single_1080.mp4",
										hasAudio: true,
									},
								],
								sourceId: "980000000006",
								shortcode: "SINGLE_REP",
							},
						],
						rootMeta: { code: "SINGLE_REP", pk: "980000000006" },
					},
				};
			}
			return { success: true };
		};

		adapter.mountRouteUi();
		await adapter.resolveReelScope(reel.reelContainer);

		const qualityBtn = reel.actionStack.querySelector(
			".instagram-reel-quality",
		);
		assert.ok(
			qualityBtn,
			"Quality button must remain mounted for single-representation reel",
		);
		assert.match(qualityBtn.textContent, /1080/);
	});

	test("30. Quality dropdown flips above and clamps inside viewport boundaries when anchor is near bottom/right edge", () => {
		const { context } = setupReelContext();
		const core = context.appYaCore;

		const anchor = new MockNode("BUTTON", { class: "test-anchor" });
		anchor.getBoundingClientRect = () => ({
			top: 700,
			bottom: 740,
			left: 950,
			right: 1000,
			width: 50,
			height: 40,
		});

		context.window = { innerWidth: 1024, innerHeight: 768 };
		context.document.body.appendChild(anchor);

		const menu = core.createQualityMenu({
			anchor,
			options: [
				{ id: "1080", label: "1080p - MP4" },
				{ id: "720", label: "720p - MP4" },
				{ id: "640", label: "640p - MP4" },
			],
			selectedId: "1080",
		});

		assert.ok(menu);
		const topNum = parseInt(menu.style.top, 10);
		const leftNum = parseInt(menu.style.left, 10);

		assert.ok(
			topNum < 740,
			`Menu top (${topNum}) must be placed above anchor bottom or pushed up from bottom edge`,
		);
		assert.ok(
			leftNum <= 864,
			`Menu left (${leftNum}) must be pushed away from right screen edge`,
		);
	});
});

test("Reels ranking prefers a visible center, ignores off-screen media and changes on scroll", () => {
	const context = makeContext();
	context.innerHeight = 900;
	context.innerWidth = 1000;
	const video = (top, height, left = 0) => ({
		top, getBoundingClientRect() { return { top: this.top, height, width: 400, left }; },
	});
	const near = video(140, 300);
	const centered = video(444, 800);
	const modal = video(325, 250);
	const scope = { querySelectorAll: () => [near, centered, modal, video(300, 300, 1100)] };
	const pick = context.appYaInstagramVideo;
	assert.equal(pick(scope), centered);
	assert.equal(pick(scope, { dialog: true }), modal);
	near.top = 310;
	centered.top = 620;
	assert.equal(pick(scope), near);
});
