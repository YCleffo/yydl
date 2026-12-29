const { test, describe, beforeEach, before } = require("node:test");
const { compileEmbedded } = require("../../test/helpers/embedded.js");
let embedded;
before(async () => { embedded = await compileEmbedded("desktop"); });
const assert = require("node:assert/strict");
const path = require("node:path");

const { registerPlayerScenarios } = require("../../test/fixtures/yandex-player-scenarios.js");
const { MockElement, setupPlayerDom } = require("../../test/fixtures/yandex-player.js");

describe("Universal Native Download UI Tests", () => {
	let mockDoc;
	let appYa;
	let dispatchedEvents;
	let downloadProgress;
	let notifyDocumentMutation;

	beforeEach(() => {
		dispatchedEvents = [];
		downloadProgress = null;
		notifyDocumentMutation = null;

		mockDoc = setupPlayerDom();
		globalThis.loadAppYaUI = embedded.load();

		global.requestAnimationFrame = (cb) => {
			cb();
			return 0; // Synchronous fixture: no frame remains pending.
		};
		global.MutationObserver = class {
			constructor(callback) {
				this.callback = callback;
			}
			observe(target) {
				if (target === document.body && !notifyDocumentMutation) {
					notifyDocumentMutation = this.callback;
				}
			}
			disconnect() {}
		};
		global.HTMLMediaElement = class extends MockElement {
			play() {}
		};

		const windowEventListeners = {};
		global.window = {
			location: {
				href: "https://music.yandex.ru/album/42314509",
				pathname: "/album/42314509",
			},
			addEventListener: (event, handler) => {
				windowEventListeners[event] = windowEventListeners[event] || [];
				windowEventListeners[event].push(handler);
			},
			removeEventListener: (event, handler) => {
				if (windowEventListeners[event]) {
					const idx = windowEventListeners[event].indexOf(handler);
					if (idx !== -1) windowEventListeners[event].splice(idx, 1);
				}
			},
			_listeners: windowEventListeners,
			dispatchEvent: (event) => {
				dispatchedEvents.push(event);
				return true;
			},
			appYaDesktop: {
				onDownloadProgress: (callback) => {
					downloadProgress = callback;
					return () => {};
				},
				downloadTrack: async (trackId) => {
					appYa.lastDownloadedTrackId = trackId;
					return { accepted: true, jobId: "test_job" };
				},
				downloadCollection: async (info) => {
					appYa.lastDownloadedCollection = info;
					return {
						accepted: true,
						jobId: "test_coll",
						total: info.trackIds?.length || 0,
					};
				},
			},
		};

		const rendererPath = path.resolve(
			__dirname,
			"..",
			"mod",
			"renderer.js",
		);
		delete require.cache[require.resolve(rendererPath)];
		appYa = require(rendererPath);

		appYa.lastDownloadedTrackId = null;
		appYa.downloadTrackById = async function (trackId) {
			if (!trackId) throw new Error("No trackId");
			appYa.lastDownloadedTrackId = trackId;
			return true;
		};
	});

	test("single track button waits for completed job and displays real progress", async () => {
		appYa.currentTrackId = "123";
		const button = appYa.createDownloadButton(
			"123",
			"player",
			"Скачать трек",
		);
		document.body.appendChild(button);
		await button.click();
		assert.equal(button.dataset.state, "pending");
		assert.doesNotMatch(button.innerHTML, /download-spinner/);
		downloadProgress({ jobId: "test_job", type: "single", trackId: "124", status: "active", bytesReceived: 99 });
		assert.equal(button.dataset.state, "pending");
		downloadProgress({
			jobId: "test_job",
			type: "single",
			trackId: "123",
			status: "active",
			bytesReceived: 420,
			percent: 42,
		});
		assert.equal(button.dataset.appyaProgress, "42");
		assert.equal(button.querySelector(".yandex-download-progress").textContent, "42%");
		downloadProgress({
			jobId: "test_job",
			type: "single",
			trackId: "123",
			status: "completed",
			percent: 99,
			savedFile: { name: "Track.mp3", path: "C:/Music/Track.mp3", bytes: 420 },
		});
		assert.equal(button.dataset.state, "success");
		assert.equal(button.getAttribute("title"), "C:/Music/Track.mp3");
		assert.equal(button.getAttribute("aria-label"), "Сохранён файл Track.mp3");
		assert.equal(button.dataset.appyaProgress, undefined);
		button.dataset.appyaTrackId = "125";
		appYa.syncDownloadControls();
		assert.equal(button.dataset.state, "idle");
	});

	test("a retry ignores the old job, disables duplicate requests and distinguishes cancellation", async () => {
		appYa.currentTrackId = "9";
		const button = appYa.createDownloadButton("9", "player");
		document.body.appendChild(button);
		let calls = 0;
		window.appYaDesktop.downloadTrack = async () => {
			calls++;
			return { accepted: true, jobId: "job-" + calls, generation: calls };
		};
		const update = (generation, revision, status, extra = {}) => downloadProgress({
			jobId: "job-" + generation, type: "single", trackId: "9", generation, revision, status, ...extra,
		});
		await button.click();
		await button.click();
		assert.equal(calls, 1);
		update(1, 1, "failed");
		await button.click();
		assert.equal(calls, 2);
		update(2, 3, "active", { phase: "transferring", bytesReceived: 42, percent: 42 });
		update(2, 2, "active", { phase: "preparing" });
		update(1, 4, "completed", { savedFile: { path: "C:/old.mp3", name: "old.mp3", bytes: 42 } });
		assert.equal(button.dataset.appyaProgress, "42");
		update(2, 4, "cancelled");
		assert.equal(button.dataset.state, "cancelled");
		assert.equal(button.disabled, false);
		assert.equal(button.dataset.appyaProgress, undefined);
		assert.match(button.getAttribute("aria-label"), /отменено/);
		assert.doesNotMatch(button.getAttribute("title"), /old.mp3/);
	test("a late result from an album cannot update a header reused for a different album", async () => {
		const header = new MockElement("DIV", { className: "CommonPageHeader_controls__fixture" });
		document.body.appendChild(header);
		window.location.pathname = "/album/5";
		window.appYaDesktop.downloadCollection = async ({ id }) => ({ accepted: true, jobId: id, total: 1 });
		appYa.syncCollectionHeader();
		const albumButton = header.querySelector('[data-appya-download="album"]');
		await albumButton.click();
		window.location.pathname = "/album/6";
		appYa.syncCollectionHeader();
		await albumButton.click();
		downloadProgress({ jobId: "5", type: "album", status: "completed", completed: 1, total: 1 });
		assert.equal(albumButton.dataset.state, "pending");
		downloadProgress({ jobId: "6", type: "album", status: "cancelled", cancelled: 1, total: 1 });
		assert.equal(albumButton.dataset.state, "cancelled");
		assert.equal(albumButton.disabled, false);
	});

	});

	test("a completed album snapshot received before IPC acknowledgement wins over the queue notice", async () => {
		window.location.pathname = "/album/5";
		const button = appYa.createDownloadButton(null, "album");
		document.body.appendChild(button);
		window.appYaDesktop.downloadCollection = async () => {
			downloadProgress({ jobId: "album", type: "album", total: 3, completed: 2, failed: 1, status: "completed_with_errors" });
			return { accepted: true, jobId: "album", total: 3 };
		};
		await button.click();
		assert.equal(button.dataset.state, "error");
		assert.equal(button.disabled, false);
		assert.match(button.getAttribute("aria-label"), /Скачано: 2, ошибок: 1/);
		assert.match(document.querySelector(".appYa-toast").textContent, /Скачано: 2, ошибок: 1/);
	});

	test("Collection export re-reads the real track from a recycled native card without a link", async () => {
		appYa.currentTrackId = "999999";
		const row = new MockElement("DIV", { className: "HorizontalCardContainer_root__current CommonTrack_root__i6shE" });
		const controls = new MockElement("DIV", { className: "CommonControlsBar_controls__QrogT" });
		const title = new MockElement("SPAN");
		title.textContent = "idfc";
		row.appendChild(title);
		row.appendChild(controls);
		document.body.appendChild(row);
		const root = { stateNode: { current: null } };
		const updatedRoot = { stateNode: root.stateNode, alternate: root };
		root.alternate = updatedRoot;
		root.stateNode.current = root;
		row["__reactFiber$fixture"] = { stateNode: row, return: { memoizedProps: { track: { id: "123" } }, return: root },
			alternate: { stateNode: row, return: { memoizedProps: { track: { id: "456" } }, return: updatedRoot } } };

		appYa.syncTrackRows();
		const button = controls.querySelector('[data-appya-download="track"]');
		assert.equal(button.dataset.appyaTrackId, "123");
		assert.match(button.getAttribute("aria-label"), /как файл/);
		root.stateNode.current = updatedRoot;
		await button.click();
		assert.equal(appYa.lastDownloadedTrackId, "456", "the clicked row wins over both the playing track and the stale button ID");

		downloadProgress({ jobId: "test_job", type: "single", trackId: "456", status: "completed" });
		assert.equal(button.dataset.state, "error", "completed without verification is not reported as a saved file");
	});

	test("Player download reads the current track from React state when the player bar has no track link", async () => {
		const playerBar = new MockElement("SECTION", {
			className: "PlayerBarDesktopWithBackgroundProgressBar_root__current",
		});
		playerBar["__reactFiber$fixture"] = {
			stateNode: playerBar,
			return: { memoizedProps: { entityMeta: { id: 777 } } },
		};
		document.body.appendChild(playerBar);
		delete appYa.currentTrackId;

		const button = appYa.createDownloadButton(null, "player", "Скачать текущий трек");
		document.body.appendChild(button);
		await button.click();

		assert.equal(appYa.lastDownloadedTrackId, "777");
	});

	test("Player download falls back to track props inside the player bar React subtree", async () => {
		const playerBar = new MockElement("SECTION", {
			className: "VibePlayerBar_root__current",
		});
		playerBar["__reactFiber$fixture"] = {
			stateNode: playerBar,
			child: { memoizedProps: { track: { id: "888" } } },
		};
		document.body.appendChild(playerBar);
		delete appYa.currentTrackId;

		const button = appYa.createDownloadButton(null, "vibe-player", "Скачать текущий трек");
		document.body.appendChild(button);
		await button.click();

		assert.equal(appYa.lastDownloadedTrackId, "888");
	});

	registerPlayerScenarios(() => ({
		appYa, mockDoc,
		openCollection(pathname) {
			window.location.pathname = pathname;
		},
		assertCollection(type, id) {
			assert.equal(dispatchedEvents.length, 0);
			assert.equal(appYa.lastDownloadedCollection.type, type);
			assert.equal(appYa.lastDownloadedCollection.id, id);
			assert.equal(appYa.lastDownloadedCollection.trackIds, undefined);
		},
	}));

	test("Regression: AppYa UI inject idempotency", () => {
		// Set up complete page DOM
		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__idem",
		});
		const trackLink = new MockElement("A", { href: "/track/999" });
		const trackControls = new MockElement("DIV", {
			className: "CommonControlsBar_controls__idem",
		});
		trackRow.appendChild(trackLink);
		trackRow.appendChild(trackControls);
		document.body.appendChild(trackRow);

		const desktopPlayer = new MockElement("SECTION", {
			className: "PlayerBarDesktop_root__idem",
		});
		const metaContainer = new MockElement("DIV", {
			className: "PlayerBarDesktop_meta__idem",
		});
		desktopPlayer.appendChild(metaContainer);
		document.body.appendChild(desktopPlayer);

		const vibePlayer = new MockElement("SECTION", {
			className: "VibePlayerBar_root__idem",
		});
		const dislikeBtn = new MockElement("BUTTON");
		dislikeBtn.setAttribute("aria-label", "Не нравится");
		const likeBtn = new MockElement("BUTTON");
		likeBtn.setAttribute("aria-label", "Нравится");
		vibePlayer.appendChild(dislikeBtn);
		vibePlayer.appendChild(likeBtn);
		document.body.appendChild(vibePlayer);

		const fsControls = new MockElement("DIV", {
			className: "FullscreenPlayerDesktopControls_root__idem",
		});
		document.body.appendChild(fsControls);

		const playlistHeader = new MockElement("DIV", {
			className: "PageHeaderPlaylist_mainControls__idem",
		});
		document.body.appendChild(playlistHeader);

		const userNav = new MockElement("DIV", {
			className: "HeaderDesktop_userControls__idem",
		});
		document.body.appendChild(userNav);

		// Run sync three times in a row
		for (let i = 0; i < 3; i++) {
			appYa.syncTrackRows(mockDoc);
			appYa.syncDesktopPlayer();
			appYa.syncVibePlayer();
			appYa.syncFullscreenPlayer();
			appYa.syncCollectionHeader();
			appYa.syncSettingsButton();
		}

		assert.equal(
			trackControls.querySelectorAll('[data-appya-download="track"]')
				.length,
			1,
			"Exactly 1 track download button",
		);
		assert.equal(
			metaContainer.querySelectorAll('[data-appya-download="player"]')
				.length,
			1,
			"Exactly 1 player download button",
		);
		assert.equal(
			vibePlayer.querySelectorAll('[data-appya-download="vibe-player"]')
				.length,
			1,
			"Exactly 1 vibe download button",
		);
		assert.equal(
			vibePlayer.querySelectorAll(
				'[data-appya-vibe-action="add-to-playlist"]',
			).length,
			1,
			"Exactly 1 vibe playlist button",
		);
		assert.equal(
			fsControls.querySelectorAll(
				'[data-appya-download="fullscreen-player"]',
			).length,
			1,
			"Exactly 1 fullscreen download button",
		);
		assert.equal(
			playlistHeader.querySelectorAll('[data-appya-download="playlist"]')
				.length,
			1,
			"Exactly 1 playlist header button",
		);
		assert.equal(
			document.querySelectorAll(".appYa-settings-trigger").length,
			1,
			"Exactly 1 settings capsule button",
		);
	});

	test("Regression: Vibe download button and layout symmetry", () => {
		const vibePlayer = new MockElement("SECTION", {
			className: "VibePlayerBar_root__sym",
		});
		const dislikeBtn = new MockElement("BUTTON");
		dislikeBtn.setAttribute("aria-label", "Не нравится");
		const likeBtn = new MockElement("BUTTON");
		likeBtn.setAttribute("aria-label", "Нравится");
		const contextMenu = new MockElement("BUTTON");
		contextMenu.setAttribute("aria-haspopup", "menu");
		contextMenu.setAttribute("aria-label", "Контекстное меню");

		vibePlayer.appendChild(dislikeBtn);
		vibePlayer.appendChild(likeBtn);
		vibePlayer.appendChild(contextMenu);
		document.body.appendChild(vibePlayer);

		appYa.currentTrackId = "777";
		appYa.syncVibePlayer();

		const downloadBtn = vibePlayer.querySelector(
			'[data-appya-download="vibe-player"]',
		);
		assert.ok(downloadBtn, "Vibe download button must exist");
		assert.ok(
			downloadBtn.classList.contains("yandex-vibe-download-button"),
			"Must have yandex-vibe-download-button class",
		);
		assert.equal(downloadBtn.dataset.appyaTrackId, "777");

		const playlistBtn = vibePlayer.querySelector(
			'[data-appya-vibe-action="add-to-playlist"]',
		);
		assert.ok(playlistBtn, "Playlist button must exist");
		assert.ok(
			playlistBtn.classList.contains("yandex-vibe-playlist-button"),
			"Must have yandex-vibe-playlist-button class",
		);
		assert.equal(
			playlistBtn.getAttribute("aria-label"),
			"Добавить текущий трек в плейлист",
		);

		// Playlist button must be before dislike button
		assert.equal(
			vibePlayer.childNodes.indexOf(playlistBtn) <
				vibePlayer.childNodes.indexOf(dislikeBtn),
			true,
			"Playlist button must precede dislike button for symmetry",
		);

		// Download button must be before context menu button
		assert.equal(
			vibePlayer.childNodes.indexOf(downloadBtn) <
				vibePlayer.childNodes.indexOf(contextMenu),
			true,
			"Download button must precede context menu",
		);
	});

	test("Vibe playlist opens after the outer menu finishes setting focus", async () => {
		const vibePlayer = new MockElement("SECTION", {
			className: "VibePlayerBar_root__click",
		});
		const contextMenuBtn = new MockElement("BUTTON", {
			attributes: { "data-test-id": "VIBE_CONTEXT_MENU_BUTTON" },
			id: "vibe_ctx_btn",
		});
		contextMenuBtn.setAttribute("aria-haspopup", "menu");
		contextMenuBtn.setAttribute("aria-label", "Действия");
		const stationButton = new MockElement("BUTTON", {attributes: {
			"data-test-id": "VIBE_PAGE_CONTEXT_MENU_BUTTON", "aria-haspopup": "menu", "aria-label": "Действия",
		}});
		stationButton.addEventListener("click", () => assert.fail("Station menu does not own the current track"));
		vibePlayer.appendChild(stationButton);
		vibePlayer.appendChild(contextMenuBtn);
		document.body.appendChild(vibePlayer);

		const frames = [];
		window.requestAnimationFrame = (callback) => frames.push(callback);
		const nextFrame = () => frames.splice(0).forEach((callback) => callback());
		let outerMenuFocused = false;
		let contextMenuOpened = false;
		contextMenuBtn.addEventListener("click", () => {
			contextMenuOpened = true;
			window.requestAnimationFrame(() => {
				window.requestAnimationFrame(() => { outerMenuFocused = true; });
			});
			// Before focus settles, a mounted submenu can immediately dismiss itself.
			const menu = new MockElement("DIV", { id: "native_vibe_menu" });
			menu.setAttribute("role", "menu");
			menu.setAttribute("data-test-id", "VIBE_CONTEXT_MENU");
			const menuItem = new MockElement("BUTTON");
			menuItem.setAttribute("role", "menuitem");
			menuItem.setAttribute("data-test-id", "TRACK_CONTEXT_MENU_ADD_TO_PLAYLIST_BUTTON");
			menuItem.textContent = "Добавить в плейлист";
			menuItem.setAttribute("aria-expanded", "false");
			menuItem.addEventListener("click", () => {
				nativeItemClicked = true;
				assert.ok(outerMenuFocused, "The outer focus manager must run before opening the submenu");
				menuItem.setAttribute("aria-expanded", "true");
				const panel = new MockElement("DIV", {attributes: {role: "dialog"}});
				panel.appendChild(new MockElement("DIV", {attributes: {"data-test-id": "TRACK_SUBMENU"}}));
				document.body.appendChild(panel);
			});
			menu.appendChild(menuItem);
			document.body.appendChild(menu);
		});

		let nativeItemClicked = false;
		const playlistBtn = appYa.createVibePlaylistButton(
			vibePlayer,
			contextMenuBtn,
		);
		await playlistBtn.click();
		assert.equal(nativeItemClicked, false);
		nextFrame();
		assert.equal(nativeItemClicked, false);
		nextFrame();

		assert.equal(
			contextMenuOpened,
			true,
			"Context menu button was triggered",
		);
		assert.ok(document.querySelector('[role="dialog"][data-appya-vibe-playlist-menu]'));
		assert.equal(
			nativeItemClicked,
			true,
			"Native 'Добавить в плейлист' menu item was clicked",
		);
	});

	test("Regression: Fullscreen player download button", () => {
		const fsControls = new MockElement("DIV", {
			className: "FullscreenPlayerDesktopControls_root__test",
		});
		const queueBtn = new MockElement("BUTTON", {
			className: "FullscreenPlayerDesktopControls_playQueueButton__test",
		});
		queueBtn.setAttribute("aria-label", "Очередь");
		fsControls.appendChild(queueBtn);
		document.body.appendChild(fsControls);

		appYa.currentTrackId = "888123";
		appYa.syncFullscreenPlayer();

		const btn = fsControls.querySelector(
			'[data-appya-download="fullscreen-player"]',
		);
		assert.ok(btn, "Fullscreen download button must be created");
		assert.equal(btn.dataset.appyaTrackId, "888123");
		assert.ok(
			btn.classList.contains("yandex-fullscreen-download-button"),
			"Must have yandex-fullscreen-download-button class",
		);
	});

	test("Regression: applyNativeButtonClasses semantic class blacklist", () => {
		const targetBtn = new MockElement("BUTTON");
		const refBtn = new MockElement("BUTTON", {
			className: [
				"trailerIcon",
				"likeIcon",
				"contextMenu",
				"pinControl",
				"menuControl",
				"pinOrDonationControl",
				"playControl",
				"dislikeIcon",
				"favoriteIcon",
				"playQueueButton",
				"likeButton",
				"menuButton",
				"moreButton",
				"queueButton",
				"Button_selected__123",
				"Button_active__456",
				"Button-disabled",
				"Button_checked__789",
				"Button_focused__abc",
				"Button_important__def",
				"Button_visible__ghi",
				"Button_hidden__jkl",
				"CommonControlsBar_item__valid",
				"CommonControlsBar_otherInvalid__bad",
				"CustomValidStyleClass",
			].join(" "),
		});

		appYa.applyNativeButtonClasses(targetBtn, refBtn, { surface: "track" });

		assert.ok(
			targetBtn.classList.contains("CustomValidStyleClass"),
			"Valid custom class preserved",
		);
		assert.ok(
			targetBtn.classList.contains("CommonControlsBar_item__valid"),
			"CommonControlsBar_item__ preserved",
		);
		assert.ok(
			!targetBtn.classList.contains(
				"CommonControlsBar_otherInvalid__bad",
			),
			"Non-item CommonControlsBar removed",
		);
		assert.ok(
			!targetBtn.classList.contains("trailerIcon"),
			"trailerIcon blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("likeIcon"),
			"likeIcon blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("contextMenu"),
			"contextMenu blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("pinControl"),
			"pinControl blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("playControl"),
			"playControl blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("dislikeIcon"),
			"dislikeIcon blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("playQueueButton"),
			"playQueueButton blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("Button_selected__123"),
			"selected modifier blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("Button_active__456"),
			"active modifier blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("Button-disabled"),
			"disabled modifier blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("Button_checked__789"),
			"checked modifier blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("Button_focused__abc"),
			"focused modifier blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("Button_important__def"),
			"important modifier blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("Button_visible__ghi"),
			"visible modifier blacklisted",
		);
		assert.ok(
			!targetBtn.classList.contains("Button_hidden__jkl"),
			"hidden modifier blacklisted",
		);
	});

	test("Regression 1-6: Vibe recommendations grid class, Swiper disable and no destroy", () => {
		const vibePage = new MockElement("DIV", {
			className: "VibePage_root__test",
		});
		const root = new MockElement("DIV", {
			className: "WheelDesktop_root__vibe",
		});
		vibePage.appendChild(root);
		document.body.appendChild(vibePage);

		let mousewheelDisabled = false;
		let keyboardDisabled = false;
		let swiperDisabled = false;
		let destroyCalled = false;

		const swiperInstanceA = {
			mousewheel: {
				disable: () => {
					mousewheelDisabled = true;
				},
			},
			keyboard: {
				disable: () => {
					keyboardDisabled = true;
				},
			},
			allowTouchMove: true,
			disable: () => {
				swiperDisabled = true;
			},
			destroy: () => {
				destroyCalled = true;
			},
		};

		root.swiper = swiperInstanceA;
		appYa.syncVibeRecommendationsGrid();

		// 1. Grid class added
		assert.ok(
			root.classList.contains("yandex-vibe-grid"),
			"Root must receive yandex-vibe-grid class",
		);
		// 5. Swiper disabled
		assert.equal(mousewheelDisabled, true, "mousewheel disabled");
		assert.equal(keyboardDisabled, true, "keyboard disabled");
		assert.equal(
			root.swiper.allowTouchMove,
			false,
			"allowTouchMove set to false",
		);
		assert.equal(swiperDisabled, true, "swiper.disable() called");
		// 6. swiper.destroy() is NOT called
		assert.equal(
			destroyCalled,
			false,
			"swiper.destroy() must NEVER be called",
		);
		assert.equal(root.__appYaDisabledSwiper, swiperInstanceA);
	});

	test("Regression: replacement Swiper instance A -> B is disabled", () => {
		const vibePage = new MockElement("DIV", {
			className: "VibePage_root__rep",
		});
		const root = new MockElement("DIV", {
			className: "WheelDesktop_root__replacement",
		});
		vibePage.appendChild(root);
		document.body.appendChild(vibePage);

		const swiperA = {
			mousewheel: { disable: () => {} },
			keyboard: { disable: () => {} },
			allowTouchMove: true,
			disable: () => {},
		};
		root.swiper = swiperA;
		appYa.syncVibeRecommendationsGrid();
		assert.equal(root.__appYaDisabledSwiper, swiperA);

		// React rerender: Swiper instance replaced
		let bDisabled = false;
		const swiperB = {
			mousewheel: { disable: () => {} },
			keyboard: { disable: () => {} },
			allowTouchMove: true,
			disable: () => {
				bDisabled = true;
			},
		};
		root.swiper = swiperB;
		appYa.syncVibeRecommendationsGrid();

		assert.equal(bDisabled, true, "New Swiper instance B was disabled");
		assert.equal(root.__appYaDisabledSwiper, swiperB);
	});

	test("Regression 7-10: Slide deduplication by href, data-swiper-slide-index, and unique items", () => {
		const vibePage = new MockElement("DIV", {
			className: "VibePage_root__dedup",
		});
		const root = new MockElement("SECTION", {
			className: "WheelDesktop_root__dedup VibePage_wheel__dedup",
		});
		vibePage.appendChild(root);
		document.body.appendChild(vibePage);

		// Slide 1: unique href /album/101
		const slide1 = new MockElement("DIV", {
			className: "WheelDesktop_slide__1",
		});
		const link1 = new MockElement("A", { href: "/album/101" });
		slide1.appendChild(link1);
		root.appendChild(slide1);

		// Slide 2: duplicate href /album/101
		const slide2 = new MockElement("DIV", {
			className: "WheelDesktop_slide__2",
		});
		const link2 = new MockElement("A", { href: "/album/101" });
		slide2.appendChild(link2);
		root.appendChild(slide2);

		// Slide 3: unique track href /track/202
		const slide3 = new MockElement("DIV", {
			className: "WheelDesktop_slide__3",
		});
		const link3 = new MockElement("A", { href: "/track/202" });
		slide3.appendChild(link3);
		root.appendChild(slide3);

		// Slide 4: swiper index duplicate
		const slide4 = new MockElement("DIV", {
			className: "WheelDesktop_slide__4",
		});
		slide4.setAttribute("data-swiper-slide-index", "5");
		root.appendChild(slide4);

		// Slide 5: same swiper index duplicate
		const slide5 = new MockElement("DIV", {
			className: "WheelDesktop_slide__5",
		});
		slide5.setAttribute("data-swiper-slide-index", "5");
		root.appendChild(slide5);

		// Slide 6: Shimmer skeleton slide
		const slide6 = new MockElement("DIV", {
			className: "WheelDesktop_slide__shimmer",
		});
		const shimmer = new MockElement("DIV", {
			className: "WheelDesktopItemShimmer_root__test",
		});
		slide6.appendChild(shimmer);
		root.appendChild(slide6);

		appYa.syncVibeRecommendationsGrid();

		// Slide 1 is first: NOT hidden
		assert.equal(
			slide1.classList.contains("yandex-vibe-grid-duplicate"),
			false,
			"First unique href slide must NOT be duplicate",
		);
		// Slide 2 has same href: IS hidden
		assert.equal(
			slide2.classList.contains("yandex-vibe-grid-duplicate"),
			true,
			"Second duplicate href slide must receive duplicate class",
		);

		// Slide 3 is unique: NOT hidden
		assert.equal(
			slide3.classList.contains("yandex-vibe-grid-duplicate"),
			false,
			"Unique track slide must NOT be duplicate",
		);

		// Slide 4 is first with swiper index 5: NOT hidden
		assert.equal(
			slide4.classList.contains("yandex-vibe-grid-duplicate"),
			false,
			"First swiper index slide must NOT be duplicate",
		);
		// Slide 5 has same swiper index: IS hidden
		assert.equal(
			slide5.classList.contains("yandex-vibe-grid-duplicate"),
			true,
			"Second swiper index slide must receive duplicate class",
		);

		// Slide 6 is shimmer, should not have duplicate class
		assert.equal(
			slide6.classList.contains("yandex-vibe-grid-duplicate"),
			false,
			"Shimmer slide is not tagged as duplicate",
		);
	});

	test("A formerly visible Vibe grid can still be closed without an invisible reopen button", async () => {
		localStorage.setItem("appYa_vibe_grid_closed", "false");
		const renderer = require.resolve("../mod/renderer.js");
		delete require.cache[renderer];
		delete window.__APPYA_DESKTOP_INITIALIZED__;
		appYa = require(renderer);

		const vibePage = new MockElement("DIV", { className: "VibePage_root__close_test" });
		const root = new MockElement("SECTION", { className: "VibePage_wheel__close_test" });
		vibePage.appendChild(root);
		document.body.appendChild(vibePage);

		appYa.syncVibeRecommendationsGrid();
		const close = root.querySelector("[data-appya-vibe-grid-close]");
		assert.match(close.innerHTML, /<svg/);
		appYa.syncVibeRecommendationsGrid();
		assert.equal(root.querySelectorAll("[data-appya-vibe-grid-close]").length, 1);
		await close.click();
		assert.ok(root.classList.contains("yandex-vibe-grid-hidden"));
		assert.equal(localStorage.getItem("appYa_vibe_grid_closed"), "true");
		assert.equal(root.querySelector("[data-appya-vibe-grid-close]"), null);
		assert.equal(vibePage.querySelector("[data-appya-vibe-grid-reopen]"), null);

		const remounted = new MockElement("SECTION", { className: "VibePage_wheel__remount" });
		root.remove();
		vibePage.appendChild(remounted);
		appYa.syncVibeRecommendationsGrid();
		assert.ok(remounted.classList.contains("yandex-vibe-grid-hidden"));
		assert.equal(remounted.querySelector("[data-appya-vibe-grid-close]"), null);
	});

	test("Regression 16-17: No wheel-to-horizontal conversion and standard vertical scroll", () => {
		const vibePage = new MockElement("DIV", {
			className: "VibePage_root__scroll",
		});
		const root = new MockElement("DIV", {
			className: "WheelDesktop_root__scroll",
		});
		vibePage.appendChild(root);
		document.body.appendChild(vibePage);

		appYa.syncVibeRecommendationsGrid();

		// 16. No wheel event listener attached that translates deltaY to scrollLeft
		const wheelListeners = root.eventListeners["wheel"] || [];
		assert.equal(
			wheelListeners.length,
			0,
			"No horizontal wheel translation listener attached",
		);

		// 17. Standard vertical scroll is not preventDefaulted
		let prevented = false;
		const event = {
			type: "wheel",
			deltaY: 100,
			deltaX: 0,
			preventDefault: () => {
				prevented = true;
			},
		};
		root.dispatchEvent(event);
		assert.equal(
			prevented,
			false,
			"Vertical wheel event must not be intercepted or prevented",
		);
	});

	test("Regression: Skeleton Vibe Wheel rule in styles.css", () => {
		const fs = require("node:fs");
		const stylesPath = path.resolve(__dirname, "../../css/yandex.css");
		const content = fs.readFileSync(stylesPath, "utf-8");

		assert.ok(
			content.includes('[class*="VibePage_wheel__"]'),
			"Must contain VibePage_wheel__ rule",
		);
		assert.ok(
			content.includes('[class*="WheelDesktopItemShimmer_root__"]'),
			"Must target WheelDesktopItemShimmer_root__",
		);
		assert.ok(
			content.includes("display: none !important"),
			"Must hide skeleton shimmer slide",
		);
	});

	test("Regression: Vibe remount after unmount", () => {
		const vibePlayer1 = new MockElement("SECTION", {
			className: "VibePlayerBar_root__mount1",
		});
		document.body.appendChild(vibePlayer1);
		appYa.syncVibePlayer();
		assert.ok(
			vibePlayer1.querySelector('[data-appya-download="vibe-player"]'),
		);

		// Unmount
		vibePlayer1.remove();

		// Mount fresh Vibe player
		const vibePlayer2 = new MockElement("SECTION", {
			className: "VibePlayerBar_root__mount2",
		});
		document.body.appendChild(vibePlayer2);
		appYa.syncVibePlayer();
		assert.ok(
			vibePlayer2.querySelector('[data-appya-download="vibe-player"]'),
			"New vibe player received download button cleanly",
		);
	});

	test("Regression: Settings capsule single instance and placement not in player/timeline", () => {
		const header = new MockElement("HEADER", {
			className: "HeaderDesktop_userControls__capsule",
		});
		const bottomPlayer = new MockElement("DIV", {
			className: "PlayerBarDesktop_root__capsule",
		});
		const timeline = new MockElement("DIV", {
			className: "ProgressBar_root__capsule",
		});
		bottomPlayer.appendChild(timeline);

		document.body.appendChild(header);
		document.body.appendChild(bottomPlayer);

		// Multiple sync calls
		appYa.syncSettingsButton();
		appYa.syncSettingsButton();

		const triggers = document.querySelectorAll(".appYa-settings-trigger");
		assert.equal(triggers.length, 1, "Single instance of settings capsule");

		const trigger = triggers[0];
		assert.equal(
			trigger.parentElement,
			header,
			"Must be child of header area",
		);
		assert.equal(
			bottomPlayer.contains(trigger),
			false,
			"Must NOT be inside player",
		);
		assert.equal(
			timeline.contains(trigger),
			false,
			"Must NOT be inside timeline",
		);
	});

	test("Regression: SPA navigation", () => {
		// Set URL to an album page
		global.window.location = {
			href: "https://music.yandex.ru/album/12345",
			pathname: "/album/12345",
		};
		let albumInfo = appYa.getCurrentCollectionInfo();
		assert.equal(albumInfo.type, "album");
		assert.equal(albumInfo.id, "12345");

		// Navigate to a playlist page
		global.window.location = {
			href: "https://music.yandex.ru/users/testuser/playlists/67890",
			pathname: "/users/testuser/playlists/67890",
		};
		let playlistInfo = appYa.getCurrentCollectionInfo();
		assert.equal(playlistInfo.type, "playlist");
		assert.equal(playlistInfo.id, "67890");
		assert.equal(playlistInfo.owner, "testuser");
	});

	test("Going back to My Wave keeps the playing track ID without a new playback event", async () => {
		const navigate = (pathname, surface) => {
			window.location = { href: `https://music.yandex.ru${pathname}`, pathname };
			document.body.appendChild(surface);
			notifyDocumentMutation();
		};
		const createVibePlayer = () => new MockElement("SECTION", { className: "VibePlayerBar_root__test" });
		const selector = '[data-appya-download="vibe-player"]';
		const audio = new HTMLMediaElement("AUDIO");
		audio.currentSrc = "https://media.example/audio.123/mp3";
		const artist = new MockElement("MAIN");
		artist.appendChild(new MockElement("A", { href: "/album/8/track/999" }));

		const firstVibe = createVibePlayer();
		navigate("/", firstVibe);
		audio.play();
		audio.dispatchEvent({ type: "play" });
		assert.equal(firstVibe.querySelector(selector).dataset.appyaTrackId, "123");

		firstVibe.remove();
		navigate("/artist/42", artist);
		artist.remove();
		const returnedVibe = createVibePlayer();
		navigate("/", returnedVibe);

		const button = returnedVibe.querySelector(selector);
		assert.equal(button.dataset.appyaTrackId, "123", "the same playing track survives the new player DOM");
		await button.click();
		assert.equal(appYa.lastDownloadedTrackId, "123");

		audio.currentSrc = "https://media.example/audio.456/aac";
		audio.dispatchEvent({ type: "loadstart" });
		assert.equal(button.dataset.appyaTrackId, "456");
		await button.click();
		assert.equal(appYa.lastDownloadedTrackId, "456");
	});

	test("Static CSS Assertions: Fullscreen Vibe Canvas & Recommendations Grid Rules", () => {
		const fs = require("node:fs");
		const stylesPath = path.resolve(__dirname, "../../css/yandex.css");
		const content = fs.readFileSync(stylesPath, "utf-8");

		// 1. Canvas geometry: strictly full-screen 100dvw x 100dvh, inset: 0
		assert.ok(
			content.includes("width: 100dvw !important;"),
			"Canvas wrapper must have width: 100dvw !important;",
		);
		assert.ok(
			content.includes("height: 100dvh !important;"),
			"Canvas wrapper must have height: 100dvh !important;",
		);
		assert.ok(
			content.includes("inset: 0 !important;"),
			"Canvas wrapper must have inset: 0 !important;",
		);
		assert.ok(
			!content.includes(
				"width: calc(100dvw - var(--appya-navbar-offset))",
			),
			"Must NOT retain calc(100dvw - navbar-offset) for Vibe canvas/animation in desktop!",
		);
		assert.ok(
			content.includes('[class*="VibeWidgetAnimation_root__"] canvas'),
			"Must target canvas inside VibeWidgetAnimation",
		);
		assert.ok(
			content.includes("object-fit: cover !important;"),
			"Canvas element must visually cover entire space",
		);

		// 2. Wheel Grid layout assertions
		assert.ok(
			content.includes("display: grid !important;"),
			"Wheel wrapper must enforce display: grid",
		);
		assert.ok(
			content.includes("grid-template-columns:"),
			"Wheel wrapper must enforce grid-template-columns",
		);
		assert.ok(
			content.includes("overflow-y: auto !important;"),
			"Wheel must enforce overflow-y: auto",
		);
		assert.ok(
			content.includes("transform: none !important;"),
			"Transforms must be reset on wheel wrapper and slides",
		);
		assert.ok(
			content.includes("opacity: 1 !important;"),
			"Opacity must be reset to 1 on slides",
		);
		assert.ok(
			content.includes('[class*="WheelDesktopItemShimmer_root__"]'),
			"Skeleton shimmer must be targeted and hidden in wheel",
		);
	});

	test("The renderer syncs the Vibe recommendations through its UI coordinator", () => {
		const vibePage = new MockElement("DIV", { className: "VibePage_root__sync_test" });
		const root = new MockElement("DIV", { className: "WheelDesktop_root__sync_test" });
		vibePage.appendChild(root);
		document.body.appendChild(vibePage);
		appYa.syncDownloadControls();
		assert.ok(root.classList.contains("yandex-vibe-grid"));
	});

	test("Settings use a real header without creating a floating button for invalid containers", () => {
		const bottom = new MockElement("DIV", { className: "HeaderDesktop_controls__bottom" });
		bottom.setBoundingClientRect({ top: 600, width: 300, height: 50 });
		document.body.appendChild(bottom);
		appYa.syncSettingsButton();
		assert.equal(document.querySelector(".appYa-settings-trigger"), null);

		const header = new MockElement("DIV", { className: "HeaderDesktop_userControls__test" });
		header.setBoundingClientRect({ top: 20, width: 300, height: 50 });
		document.body.appendChild(header);
		appYa.syncSettingsButton();
		assert.equal(document.querySelector(".appYa-settings-trigger")?.parentElement, header);
	});

	test("Regression: syncVibeRecommendationsGrid specifically targets VibePage wheel and ignores outside wheels", () => {
		const outsideWheel = new MockElement("DIV", {
			className: "WheelDesktop_root__outside",
		});
		document.body.appendChild(outsideWheel);

		const vibePage = new MockElement("DIV", {
			className: "VibePage_root__test",
		});
		const vibeWheel = new MockElement("DIV", {
			className: "VibePage_wheel__test",
		});
		const vibeWheelRoot = new MockElement("DIV", {
			className: "WheelDesktop_root__inside_vibe",
		});
		vibeWheel.appendChild(vibeWheelRoot);
		vibePage.appendChild(vibeWheel);
		document.body.appendChild(vibePage);

		appYa.syncVibeRecommendationsGrid();

		assert.ok(
			vibeWheelRoot.classList.contains("yandex-vibe-native-scroll"),
			"Vibe Wheel must receive native scroll class",
		);
		assert.equal(
			outsideWheel.classList.contains("yandex-vibe-native-scroll"),
			false,
			"Outside wheel must NOT be touched",
		);
	});

	test("Regression: syncVibePlayer maintains both playlist and download buttons without early return", () => {
		const vibePlayer = new MockElement("SECTION", {
			className: "VibePlayerBar_root__test_idempotent",
		});
		const likeBtn = new MockElement("BUTTON", {
			className: "LikeButton_root__test",
		});
		likeBtn.setAttribute("aria-label", "Нравится");
		const dislikeBtn = new MockElement("BUTTON", {
			className: "DislikeButton_root__test",
		});
		dislikeBtn.setAttribute("aria-label", "Не нравится");
		const contextMenu = new MockElement("BUTTON", {
			className: "ContextMenu_root__test",
		});
		contextMenu.setAttribute("aria-haspopup", "menu");
		contextMenu.setAttribute("aria-label", "Контекст");

		vibePlayer.appendChild(dislikeBtn);
		vibePlayer.appendChild(likeBtn);
		vibePlayer.appendChild(contextMenu);
		document.body.appendChild(vibePlayer);

		// First sync
		appYa.syncVibePlayer();

		const playlistBtn = vibePlayer.querySelector(
			'[data-appya-vibe-action="add-to-playlist"]',
		);
		const downloadBtn = vibePlayer.querySelector(
			'[data-appya-download="vibe-player"]',
		);

		assert.ok(playlistBtn, "Playlist button must exist");
		assert.ok(downloadBtn, "Download button must exist");

		// Second sync - must be completely idempotent, no duplicates, no skips
		appYa.syncVibePlayer();

		const playlistBtns = vibePlayer.querySelectorAll(
			'[data-appya-vibe-action="add-to-playlist"]',
		);
		const downloadBtns = vibePlayer.querySelectorAll(
			'[data-appya-download="vibe-player"]',
		);

		assert.equal(playlistBtns.length, 1, "Exactly 1 playlist button");
		assert.equal(downloadBtns.length, 1, "Exactly 1 download button");
	});

	test("Vibe Radio Modal: opens 3-column modal with deduplicated stations and dispatches click", () => {
		const wheelRoot = new MockElement("DIV", {
			className: "WheelDesktop_root__modal_test",
		});

		// 3 stations, including duplicates and shimmer
		const slide1 = new MockElement("DIV", {
			className: "WheelDesktop_slide__1",
		});
		slide1.setAttribute("data-id", "station-pop");
		const text1 = new MockElement("SPAN");
		text1.textContent = "Это поп!";
		slide1.appendChild(text1);
		let slide1Clicked = false;
		slide1.addEventListener("click", () => {
			slide1Clicked = true;
		});

		// Duplicate of slide 1
		const slide2 = new MockElement("DIV", {
			className: "WheelDesktop_slide__2",
		});
		slide2.setAttribute("data-id", "station-pop");
		const text2 = new MockElement("SPAN");
		text2.textContent = "Это поп!";
		slide2.appendChild(text2);

		// Station 2
		const slide3 = new MockElement("DIV", {
			className: "WheelDesktop_slide__3",
		});
		slide3.setAttribute("data-id", "station-rock");
		const text3 = new MockElement("SPAN");
		text3.textContent = "Рок";
		slide3.appendChild(text3);

		// Shimmer slide (should be skipped)
		const shimmerSlide = new MockElement("DIV", {
			className: "WheelDesktop_slide__shimmer",
		});
		const shimmer = new MockElement("DIV", {
			className: "WheelDesktopItemShimmer_root__test",
		});
		shimmerSlide.appendChild(shimmer);

		wheelRoot.appendChild(slide1);
		wheelRoot.appendChild(slide2);
		wheelRoot.appendChild(slide3);
		wheelRoot.appendChild(shimmerSlide);
		document.body.appendChild(wheelRoot);

		// Open modal
		appYa.openVibeRadioModal();

		const overlay = document.querySelector(".yandex-radio-modal-overlay");
		assert.ok(overlay, "Radio modal overlay must be rendered");

		const grid = overlay.querySelector(".yandex-radio-modal-grid");
		assert.ok(grid, "Radio modal grid must exist");

		const items = grid.querySelectorAll(".yandex-radio-item");
		assert.equal(
			items.length,
			2,
			"Only 2 unique stations must be rendered (duplicates & shimmer filtered)",
		);

		// Click the first station item
		items[0].click();
		assert.equal(
			slide1Clicked,
			true,
			"Native slide item click must be dispatched",
		);
		assert.equal(
			document.querySelector(".yandex-radio-modal-overlay"),
			null,
			"Modal overlay must be removed after selection",
		);
	});

	test("Vibe Radio Modal: Navbar recommendations button navigates to main page when on another page", async () => {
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

		// Current active page is Collection
		const collNav = new MockElement("LI", {
			className: "NavbarDesktop_item__test",
			attributes: { "aria-current": "page" },
		});
		const collLink = new MockElement("A", { href: "/collection" });
		collLink.textContent = "Коллекция";
		collNav.appendChild(collLink);
		navGroup.appendChild(collNav);

		document.body.appendChild(navGroup);

		global.window.location = {
			pathname: "/collection",
			href: "https://music.yandex.ru/collection",
		};

		appYa.syncDownloadControls();

		const recsItem = navGroup.querySelector(".yandex-nav-vibe-recs");
		assert.ok(recsItem, "Navbar recommendations item must be inserted");

		// Click recommendations item while on /collection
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
		const closeBtn = modal.querySelector(".yandex-radio-modal-close");
		if (closeBtn) closeBtn.click();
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

	test("Vibe Radio Modal: Dynamic population when slides arrive after route transition", async () => {
		document.body.innerHTML = "";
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
		const wheelRoot = new MockElement("DIV", {
			className: "WheelDesktop_root__test",
		});
		const slide1 = new MockElement("DIV", {
			className: "WheelDesktop_slide__1",
		});
		const link1 = new MockElement("A", { href: "/vibe" });
		const title1 = new MockElement("SPAN", {});
		title1.textContent = "Моя волна";
		link1.appendChild(title1);
		slide1.appendChild(link1);
		wheelRoot.appendChild(slide1);

		const slide2 = new MockElement("DIV", {
			className: "WheelDesktop_slide__2",
		});
		const link2 = new MockElement("A", { href: "/vibe/calm" });
		const title2 = new MockElement("SPAN", {});
		title2.textContent = "Спокойное";
		link2.appendChild(title2);
		slide2.appendChild(link2);
		wheelRoot.appendChild(slide2);

		document.body.appendChild(wheelRoot);

		// Await next polling interval tick (runs at 100ms)
		await new Promise((resolve) => setTimeout(resolve, 150));

		const items = document.querySelectorAll(".yandex-radio-item");
		assert.equal(items.length, 2, "Items must be populated dynamically");
		assert.equal(
			grid.querySelector(".yandex-radio-modal-empty"),
			null,
			"Loading state must be cleared after population",
		);

		const closeBtn = modal.querySelector(".yandex-radio-modal-close");
		if (closeBtn) closeBtn.click();
	});

	test("Missing native stations show an empty state and leave no stale modal listeners", async () => {
		let tick;
		const realInterval = global.setInterval;
		const realClear = global.clearInterval;
		global.setInterval = (fn) => { tick = fn; return 1; };
		global.clearInterval = () => {};
		const unrelated = new MockElement("DIV", { className: "swiper-slide" });
		unrelated.textContent = "Карточка с другой страницы";
		document.body.appendChild(unrelated);
		const initialKeyListeners = window._listeners.keydown?.length ?? 0;
		try {
			appYa.openVibeRadioModal();
			for (let i = 0; i < 50; i++) tick();
			await Promise.resolve();
			assert.equal(document.querySelectorAll(".yandex-radio-item").length, 0);
			assert.match(document.querySelector(".yandex-radio-modal-empty").textContent, /Станции не загрузились/);
			assert.equal(window._listeners.keydown.length, initialKeyListeners + 1);
			appYa.closeVibeRadioModal();
			assert.equal(window._listeners.keydown.length, initialKeyListeners);
			assert.equal(document.querySelector(".yandex-radio-modal-overlay"), null);
		} finally {
			appYa.closeVibeRadioModal();
			global.setInterval = realInterval;
			global.clearInterval = realClear;
		}
	});

	test("Navbar: Settings item placed under Collection item and toggles active state", async t => {
		document.body.innerHTML = "";

		// Isolate the navbar adapter. The compiled Vue dialog is exercised with a real DOM.
		const previous = global.loadAppYaUI;
		t.after(() => {
			if (previous) global.loadAppYaUI = previous;
			else delete global.loadAppYaUI;
		});
		global.loadAppYaUI = () => ({
			openSettings({ bridge, sync }) {
				assert.equal(bridge, global.window.appYaDesktop);
				const root = new MockElement("DIV", { className: "appYa-modal-overlay" });
				const close = new MockElement("BUTTON", { className: "appYa-modal-close" });
				close.addEventListener("click", () => { root.remove(); sync(); });
				root.appendChild(close);
				document.body.appendChild(root);
				sync();
			},
		});

		const navGroup = new MockElement("UL", {
			className: "NavbarDesktop_navigationGroup__test",
		});

		const vibeNav = new MockElement("LI", {
			className: "NavbarDesktop_item__test",
		});
		const vibeLink = new MockElement("A", { href: "/" });
		vibeLink.textContent = "Моя волна";
		vibeNav.appendChild(vibeLink);
		navGroup.appendChild(vibeNav);

		const collNav = new MockElement("LI", {
			className: "NavbarDesktop_item__test",
		});
		const collLink = new MockElement("A", { href: "/collection" });
		collLink.textContent = "Коллекция";
		collNav.appendChild(collLink);
		navGroup.appendChild(collNav);

		document.body.appendChild(navGroup);

		// Synchronize settings button
		appYa.syncSettingsButton();

		const settingsItem = navGroup.querySelector(".appYa-nav-settings");
		assert.ok(settingsItem, "Settings item must be placed in navbar");
		assert.equal(
			collNav.nextSibling,
			settingsItem,
			"Settings item must be situated directly under Collection item",
		);
		assert.ok(
			settingsItem.classList.contains("appYa-settings-trigger"),
			"Must retain appYa-settings-trigger class",
		);
		assert.match(
			settingsItem.textContent,
			/AppYa/,
			"Item text must contain AppYa",
		);
		assert.ok(settingsItem.querySelector("svg"), "Must render SVG icon");

		// Multiple sync calls should be idempotent
		appYa.syncSettingsButton();
		assert.equal(
			navGroup.querySelectorAll(".appYa-nav-settings").length,
			1,
			"Must remain exactly 1 settings item in navbar",
		);

		// Click to open modal
		await settingsItem.click();

		const modal = document.querySelector(".appYa-modal-overlay");
		assert.ok(modal, "Settings modal must be opened");
		assert.ok(
			settingsItem.classList.contains("appYa-nav-settings-active"),
			"Navbar item should have active class when modal is open",
		);
		assert.equal(
			settingsItem.getAttribute("aria-current"),
			"page",
			"aria-current must be page when modal is open",
		);

		// Close modal
		const closeBtn = modal.querySelector(".appYa-modal-close");
		if (closeBtn) closeBtn.click();

		assert.equal(document.querySelector(".appYa-modal-overlay"), null);
		assert.equal(
			settingsItem.classList.contains("appYa-nav-settings-active"),
			false,
			"Active class must be removed when modal closes",
		);
		assert.equal(
			settingsItem.getAttribute("aria-current"),
			"false",
			"aria-current must be false when modal closes",
		);
	});

	test("Space hotkey interception: isTextEditingTarget and findPlaybackToggle logic", () => {
		const textInput = new MockElement("INPUT", {
			attributes: { type: "text" },
		});
		const buttonInput = new MockElement("INPUT", {
			attributes: { type: "button" },
		});
		const textarea = new MockElement("TEXTAREA");
		const contentEditable = new MockElement("DIV", {
			attributes: { contenteditable: "true" },
		});
		const normalDiv = new MockElement("DIV");

		assert.equal(
			appYa.isTextEditingTarget(textInput),
			true,
			"Text input must be editing target",
		);
		assert.equal(
			appYa.isTextEditingTarget(textarea),
			true,
			"Textarea must be editing target",
		);
		assert.equal(
			appYa.isTextEditingTarget(contentEditable),
			true,
			"ContentEditable must be editing target",
		);
		assert.equal(
			appYa.isTextEditingTarget(buttonInput),
			false,
			"Button input is not editing target",
		);
		assert.equal(
			appYa.isTextEditingTarget(normalDiv),
			false,
			"Normal div is not editing target",
		);

		// findPlaybackToggle
		const playerSection = new MockElement("SECTION", {
			attributes: { "aria-label": "Плеер" },
		});
		const playBtn = new MockElement("BUTTON", {
			attributes: { "aria-label": "Воспроизведение" },
		});
		playerSection.appendChild(playBtn);
		document.body.appendChild(playerSection);

		const found = appYa.findPlaybackToggle();
		assert.equal(found, playBtn, "Must find play/pause toggle button");
	});

	test("Space hotkey interception: global window keydown triggers playback click", () => {
		// Reset installation flag to test fresh install in this environment
		globalThis.__appYaSpacePlayPauseInstalled = false;
		appYa.installSpacePlayPauseHotkey();

		let clicked = false;
		const playerSection = new MockElement("SECTION", {
			attributes: { "aria-label": "Плеер" },
		});
		const pauseBtn = new MockElement("BUTTON", {
			attributes: { "aria-label": "Пауза" },
		});
		pauseBtn.addEventListener("click", () => {
			clicked = true;
		});
		playerSection.appendChild(pauseBtn);
		document.body.appendChild(playerSection);

		const keydownListeners = global.window._listeners?.["keydown"] || [];
		assert.ok(
			keydownListeners.length > 0,
			"Window keydown listener must be registered",
		);

		// Space on text input should NOT click playback
		const textInput = new MockElement("INPUT", {
			attributes: { type: "text" },
		});
		for (const listener of keydownListeners) {
			listener({
				code: "Space",
				key: " ",
				target: textInput,
				repeat: false,
				preventDefault: () => {},
				stopPropagation: () => {},
				stopImmediatePropagation: () => {},
			});
		}
		assert.equal(
			clicked,
			false,
			"Space in text input must not toggle playback",
		);

		// Space on normal element should click playback
		let prevented = false;
		for (const listener of keydownListeners) {
			listener({
				code: "Space",
				key: " ",
				target: document.body,
				repeat: false,
				preventDefault: () => {
					prevented = true;
				},
				stopPropagation: () => {},
				stopImmediatePropagation: () => {},
			});
		}
		assert.equal(
			clicked,
			true,
			"Space on normal element must toggle playback",
		);
		assert.equal(prevented, true, "Space event must be prevented");
	});

	test("Vibe Player: Equalizer button is injected alongside playlist and download buttons", () => {
		const vibePlayer = new MockElement("SECTION", {
			className: "VibePlayerBar_root__eq_test",
		});
		const likeBtn = new MockElement("BUTTON", { className: "LikeBtn" });
		likeBtn.setAttribute("aria-label", "Нравится");
		const dislikeBtn = new MockElement("BUTTON", {
			className: "DislikeBtn",
		});
		dislikeBtn.setAttribute("aria-label", "Не нравится");
		const contextMenu = new MockElement("BUTTON", { className: "CtxMenu" });
		contextMenu.setAttribute("aria-haspopup", "menu");
		contextMenu.setAttribute("aria-label", "Действия");

		vibePlayer.appendChild(dislikeBtn);
		vibePlayer.appendChild(likeBtn);
		vibePlayer.appendChild(contextMenu);
		document.body.appendChild(vibePlayer);

		appYa.syncVibePlayer();

		const eqBtn = vibePlayer.querySelector(
			'[data-appya-vibe-action="equalizer"]',
		);
		assert.ok(eqBtn, "Equalizer button must exist in VibePlayer");
		assert.equal(eqBtn.getAttribute("aria-label"), "Настройки звука");
		assert.equal(eqBtn.getAttribute("title"), "Эквалайзер");
		assert.ok(eqBtn.classList.contains("yandex-vibe-equalizer-button"));

		const playlistBtn = vibePlayer.querySelector(
			'[data-appya-vibe-action="add-to-playlist"]',
		);
		assert.ok(playlistBtn, "Playlist button must exist in VibePlayer");

		const downloadBtn = vibePlayer.querySelector(
			'[data-appya-download="vibe-player"]',
		);
		assert.ok(downloadBtn, "Download button must exist in VibePlayer");

		// Equalizer button toggle
		let modalToggled = false;
		global.window.appYaEqualizer = {
			toggleDesktopModal: () => {
				modalToggled = true;
			},
		};
		eqBtn.click();
		assert.equal(
			modalToggled,
			true,
			"Clicking equalizer button must toggle equalizer modal",
		);
	});
});

test("Space and taskbar ignore row controls and aria-disabled player toggles", t => {
	const dom = require("../../js/sites/yandex/player-dom.js");
	const keys = require("../../js/sites/yandex/keyboard.js");
	const old = global.document;
	t.after(() => { global.document = old; });
	const button = { getAttribute: name => name === "aria-disabled" ? "true" : null };
	const row = { closest: () => ({}), querySelector: () => button };
	global.document = { querySelector: () => button, querySelectorAll: () => [row] };
	assert.equal(keys.findPlaybackToggle(), null);
	assert.equal(dom.findControls(document), null);
	const bar = { querySelector: selector => selector.includes("PAUSE_BUTTON") ? button : null };
	document.querySelectorAll = () => [row, bar];
	assert.equal(keys.findPlaybackToggle(), null);
	button.getAttribute = () => null;
	assert.equal(keys.findPlaybackToggle(), button);
	assert.equal(dom.findControls(document).playing, true);
});
