const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MockElement } = require("./yandex-player.js");

function registerPlayerScenarios(getFixture) {
	let appYa, mockDoc, openCollection, assertCollection;
	beforeEach(() => {
		({ appYa, mockDoc, openCollection, assertCollection } = getFixture());
	});

	test("Station activation centres a distant slide once, restores idle state and honours cancellation", async () => {
		const wheel = new MockElement("DIV", { className: "VibePage_wheel__fixture" });
		const slide = new MockElement("DIV", { className: "swiper-slide" });
		slide.setAttribute("data-swiper-slide-index", "11");
		slide.textContent = "Спокойная музыка";
		let clicks = 0;
		slide.click = () => { clicks++; };
		wheel.appendChild(slide);
		document.body.appendChild(wheel);
		const operations = [];
		wheel.swiper = {
			enabled: true, realIndex: 0,
			disable() { operations.push("off"); this.enabled = false; },
			enable() { operations.push("on"); this.enabled = true; },
			slideToLoop(index, duration) { operations.push([index, duration]); this.realIndex = index; },
		};
		window.requestAnimationFrame = callback => queueMicrotask(callback);
		appYa.syncVibeRecommendationsGrid();
		const [station] = appYa.readStations().stations;
		assert.equal(await station.activate(), true);
		assert.equal(clicks, 1);
		assert.deepEqual(operations, ["off", "on", [11, 0], "off"]);
		wheel.swiper.realIndex = 0;
		let active = true;
		const pending = station.activate(() => active);
		active = false;
		assert.equal(await pending, false);
		assert.equal(wheel.swiper.enabled, false);
		assert.equal(clicks, 1);
	});

	test("applyNativeButtonClasses: excludes trailerIcon, likeIcon, and modifiers, keeps CommonControlsBar_item__", () => {
		const refBtn = new MockElement("BUTTON", {
			className:
				"CommonControlsBar_item__3h3j CommonControlsBar_trailerIcon__ZHSBo CommonControlsBar_active__123",
		});
		const targetBtn = new MockElement("BUTTON");

		appYa.applyNativeButtonClasses(targetBtn, refBtn, { surface: "track" });

		assert.ok(
			targetBtn.classList.contains("CommonControlsBar_item__3h3j"),
			"Generic item class must be preserved",
		);
		assert.ok(
			!targetBtn.classList.contains(
				"CommonControlsBar_trailerIcon__ZHSBo",
			),
			"Semantic trailerIcon must be excluded",
		);
		assert.ok(
			!targetBtn.classList.contains("CommonControlsBar_active__123"),
			"Active state modifier must be excluded",
		);
		assert.ok(
			targetBtn.classList.contains("yandex-track-download-button"),
			"Surface class must be added",
		);
	});

	test("Test 42 (Playlist Track): Controls bar creates track button without trailer class", () => {
		const controls = new MockElement("DIV", {
			className: "CommonControlsBar_controls__abc",
		});
		const trailerBtn = new MockElement("BUTTON", {
			className:
				"CommonControlsBar_item__item1 CommonControlsBar_trailerIcon__ZHSBo",
		});
		trailerBtn.setAttribute("aria-label", "Трейлер");
		const contextMenuWrap = new MockElement("DIV", {
			className: "CommonControlsBar_contextMenuWrapper__cba",
		});

		controls.appendChild(trailerBtn);
		controls.appendChild(contextMenuWrap);

		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__row1",
		});
		const trackLink = new MockElement("A", {
			href: "/track/140536645",
		});

		trackRow.appendChild(trackLink);
		trackRow.appendChild(controls);
		document.body.appendChild(trackRow);

		appYa.syncTrackRows(mockDoc);

		const downloadBtn = controls.querySelector(
			'[data-appya-download="track"]',
		);
		assert.ok(downloadBtn, "Download button must be created");
		assert.equal(downloadBtn.dataset.appyaTrackId, "140536645");
		assert.ok(
			!downloadBtn.classList.contains(
				"CommonControlsBar_trailerIcon__ZHSBo",
			),
			"Must NOT contain trailerIcon",
		);
		assert.ok(
			downloadBtn.classList.contains("CommonControlsBar_item__item1"),
			"Must contain generic item class",
		);
		assert.equal(
			controls.childNodes[1],
			downloadBtn,
			"Must be inserted before context menu",
		);
	});

	test("Test 43 (Album Track): TrackAlbum_controlsBarCell creates track button without trailer class", () => {
		const albumPage = new MockElement("DIV", {
			className: "CommonAlbumPage_root__xyz",
		});
		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__album",
		});
		const link = new MockElement("A", {
			href: "/album/42314509/track/151920623",
		});
		const controlsBarCell = new MockElement("DIV", {
			className:
				"TrackAlbum_controlsBarCell__def CommonControlsBar_controls__cell",
		});
		const trailerBtn = new MockElement("BUTTON", {
			className:
				"CommonControlsBar_item__item1 CommonControlsBar_trailerIcon__ZHSBo",
		});
		trailerBtn.setAttribute("aria-label", "Трейлер");

		controlsBarCell.appendChild(trailerBtn);
		trackRow.appendChild(link);
		trackRow.appendChild(controlsBarCell);
		albumPage.appendChild(trackRow);
		document.body.appendChild(albumPage);

		appYa.syncTrackRows(mockDoc);

		const downloadBtn = controlsBarCell.querySelector(
			'[data-appya-download="track"]',
		);
		assert.ok(downloadBtn, "Download button exists");
		assert.equal(downloadBtn.dataset.appyaTrackId, "151920623");
		assert.ok(
			!downloadBtn.classList.contains(
				"CommonControlsBar_trailerIcon__ZHSBo",
			),
		);
	});

	test("Test 44 (Similar Track Modal): Auto-detected in modal without custom function", () => {
		const modal = new MockElement("DIV", {
			className: "TrackModalSimilarTracks_tracksContainer__modal",
		});
		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__modalRow",
		});
		const link = new MockElement("A", { href: "/track/88776655" });
		const controls = new MockElement("DIV", {
			className: "CommonControlsBar_controls__modalControls",
		});

		trackRow.appendChild(link);
		trackRow.appendChild(controls);
		modal.appendChild(trackRow);
		document.body.appendChild(modal);

		appYa.syncTrackRows(mockDoc);

		const btn = controls.querySelector('[data-appya-download="track"]');
		assert.ok(
			btn,
			"Download button must be automatically created inside modal",
		);
		assert.equal(btn.dataset.appyaTrackId, "88776655");
	});

	test("Test 45 (Playlist Header): PageHeaderPlaylist_mainControls receives download button", async () => {
		const playlistHeader = new MockElement("DIV", {
			className: "PageHeaderPlaylist_mainControls__abc",
		});
		const playBtn = new MockElement("BUTTON", {
			className: "PlayButton_root__1",
		});
		playBtn.setAttribute("aria-label", "Слушать");
		const pinBtn = new MockElement("BUTTON", {
			className: "PageHeaderPlaylist_pinControl__2 GenericBtn",
		});
		pinBtn.setAttribute("aria-label", "Закрепить");

		playlistHeader.appendChild(playBtn);
		playlistHeader.appendChild(pinBtn);
		document.body.appendChild(playlistHeader);

		openCollection("/users/user/playlists/1000", "playlist", { title: "Favorites" }, ["101", "102"]);

		appYa.syncCollectionHeader();

		const btn = playlistHeader.querySelector(
			'[data-appya-download="playlist"]',
		);
		assert.ok(btn, "Playlist download button must exist in header");
		assert.equal(btn.getAttribute("aria-label"), "Скачать плейлист");
		assert.ok(
			!btn.classList.contains("PageHeaderPlaylist_pinControl__2"),
			"Must not copy pinControl semantic class",
		);
		assert.equal(
			playlistHeader.childNodes[1],
			btn,
			"Must be inserted between Play and Pin",
		);

		await btn.click();
		assertCollection("playlist", "1000", ["101", "102"]);
	});

	test("Test 46 (Album Header): CommonPageHeader_controls receives album download button", async () => {
		const albumHeader = new MockElement("DIV", {
			className: "CommonPageHeader_controls__abc",
		});
		const playBtn = new MockElement("BUTTON", {
			className: "PlayBtn",
		});
		const likeBtn = new MockElement("BUTTON", {
			className: "LikeBtn",
		});
		likeBtn.setAttribute("aria-label", "Нравится");
		const pinBtn = new MockElement("BUTTON", {
			className: "PinBtn",
		});
		pinBtn.setAttribute("aria-label", "Закрепить");

		albumHeader.appendChild(playBtn);
		albumHeader.appendChild(likeBtn);
		albumHeader.appendChild(pinBtn);
		document.body.appendChild(albumHeader);

		openCollection("/album/999", "album", { title: "New Horizons", year: 2024 }, ["201", "202", "203"]);

		appYa.syncCollectionHeader();

		const btn = albumHeader.querySelector('[data-appya-download="album"]');
		assert.ok(btn, "Album download button must exist");
		assert.equal(btn.getAttribute("aria-label"), "Скачать альбом");

		await btn.click();
		assertCollection("album", "999", ["201", "202", "203"]);
	});

	test("a recycled album header resets its button when the user opens a different album", async () => {
		const header = new MockElement("DIV", { className: "CommonPageHeader_controls__fixture" });
		document.body.appendChild(header);
		openCollection("/album/123", "album", { title: "First" }, ["11"]);
		appYa.syncCollectionHeader();
		const button = header.querySelector('[data-appya-download="album"]');
		await button.click();
		assertCollection("album", "123", ["11"]);
		openCollection("/album/456", "album", { title: "Second" }, ["22"]);
		appYa.syncCollectionHeader();
		assert.equal(header.querySelector('[data-appya-download="album"]'), button);
		assert.equal(button.disabled, false);
		assert.equal(button.dataset.state, "idle");
		await button.click();
		assertCollection("album", "456", ["22"]);
	});

	test("Test 26 & 27: Real Floating UI DOM with nested wrapper places download item inside itemsContainer", () => {
		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__row",
		});
		const triggerBtn = new MockElement("BUTTON", { id: "_r_trigger_" });
		triggerBtn.setAttribute("aria-haspopup", "menu");
		triggerBtn.setAttribute("aria-controls", "_r_menu_");
		const link = new MockElement("A", { href: "/track/151920623" });
		trackRow.appendChild(link);
		trackRow.appendChild(triggerBtn);
		document.body.appendChild(trackRow);

		const menu = new MockElement("DIV", { id: "_r_menu_" });
		menu.setAttribute("role", "menu");
		menu.setAttribute("aria-labelledby", "_r_trigger_");

		const itemsContainer = new MockElement("DIV", {
			className: "native-menu-items-wrapper",
		});
		menu.appendChild(itemsContainer);

		itemsContainer.innerHTML = `
			<button role="menuitemcheckbox">
				<span>Нравится</span>
			</button>
			<button role="menuitem">
				<span>
					<svg>
						<use href="/icons/sprite.svg#trailer_xxs"></use>
					</svg>
					Трейлер
				</span>
			</button>
			<button role="menuitem">
				<span>
					<svg>
						<use href="/icons/sprite.svg#vibe_xxs"></use>
					</svg>
					Моя волна по треку
				</span>
			</button>
		`;

		document.body.appendChild(menu);

		appYa.syncContextMenus();

		const downloadItem = itemsContainer.querySelector(
			'[data-appya-download-menu="track"]',
		);
		assert.ok(downloadItem, "Download item must exist in itemsContainer");
		assert.equal(
			downloadItem.parentElement,
			itemsContainer,
			"Download item MUST be a child of itemsContainer",
		);
		assert.notEqual(
			downloadItem.parentElement,
			menu,
			"Download item must NOT be a direct child of menu",
		);
	});

	test("Test 28: Insertion order is strictly like -> trailer -> download -> vibe", () => {
		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__row",
		});
		const triggerBtn = new MockElement("BUTTON", {
			id: "_r_order_trigger_",
		});
		triggerBtn.setAttribute("aria-haspopup", "menu");
		const link = new MockElement("A", { href: "/track/151920623" });
		trackRow.appendChild(link);
		trackRow.appendChild(triggerBtn);
		document.body.appendChild(trackRow);

		const menu = new MockElement("DIV", { id: "_r_order_menu_" });
		menu.setAttribute("role", "menu");
		menu.setAttribute("aria-labelledby", "_r_order_trigger_");

		const itemsContainer = new MockElement("DIV", {
			className: "items-wrapper",
		});
		menu.appendChild(itemsContainer);

		itemsContainer.innerHTML = `
			<button role="menuitemcheckbox">
				<span>Нравится</span>
			</button>
			<button role="menuitem">
				<span>
					<svg>
						<use href="/icons/sprite.svg#trailer_xxs"></use>
					</svg>
					Трейлер
				</span>
			</button>
			<button role="menuitem">
				<span>
					<svg>
						<use href="/icons/sprite.svg#vibe_xxs"></use>
					</svg>
					Моя волна по треку
				</span>
			</button>
			<button role="menuitem">
				<span>Играть следующим</span>
			</button>
		`;

		document.body.appendChild(menu);

		appYa.syncContextMenus();

		const children = itemsContainer.children;
		assert.equal(
			children[0].getAttribute("role"),
			"menuitemcheckbox",
			"1st: like checkbox",
		);
		assert.ok(children[1].textContent.includes("Трейлер"), "2nd: trailer");
		assert.ok(
			children[2].textContent.includes("Скачать трек"),
			"3rd: download track",
		);
		assert.equal(children[2].dataset.appyaDownloadMenu, "track");
		assert.ok(children[3].textContent.includes("Моя волна"), "4th: vibe");
		assert.ok(
			children[4].textContent.includes("Играть следующим"),
			"5th: play next",
		);
	});

	test("Test 29: Regression: No NotFoundError when inserting into nested wrapper", () => {
		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__row",
		});
		const triggerBtn = new MockElement("BUTTON", {
			id: "_r_throw_trigger_",
		});
		triggerBtn.setAttribute("aria-haspopup", "menu");
		const link = new MockElement("A", { href: "/track/998877" });
		trackRow.appendChild(link);
		trackRow.appendChild(triggerBtn);
		document.body.appendChild(trackRow);

		const menu = new MockElement("DIV", { id: "_r_throw_menu_" });
		menu.setAttribute("role", "menu");
		menu.setAttribute("aria-labelledby", "_r_throw_trigger_");

		const itemsContainer = new MockElement("DIV", {
			className: "inner-wrapper",
		});
		menu.appendChild(itemsContainer);

		itemsContainer.innerHTML = `
			<button role="menuitem"><span>Трейлер</span></button>
			<button role="menuitem"><span>Моя волна</span></button>
		`;
		document.body.appendChild(menu);

		assert.doesNotThrow(() => {
			appYa.syncContextMenus();
		}, "syncContextMenus must not throw NotFoundError on nested structure");
	});

	test("Test 30: menuitemcheckbox does not break reference selection, insertion, or order", () => {
		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__row",
		});
		const triggerBtn = new MockElement("BUTTON", { id: "_r_chk_trigger_" });
		triggerBtn.setAttribute("aria-haspopup", "menu");
		const link = new MockElement("A", { href: "/track/112233" });
		trackRow.appendChild(link);
		trackRow.appendChild(triggerBtn);
		document.body.appendChild(trackRow);

		const menu = new MockElement("DIV", { id: "_r_chk_menu_" });
		menu.setAttribute("role", "menu");
		menu.setAttribute("aria-labelledby", "_r_chk_trigger_");

		const itemsContainer = new MockElement("DIV", { className: "wrapper" });
		menu.appendChild(itemsContainer);

		// Menu with only checkbox items and generic items (no trailer, no vibe)
		itemsContainer.innerHTML = `
			<button role="menuitemcheckbox">
				<span>Нравится</span>
			</button>
			<button role="menuitemcheckbox">
				<span>Не нравится</span>
			</button>
			<button role="menuitem">
				<span>Поделиться</span>
			</button>
		`;
		document.body.appendChild(menu);

		appYa.syncContextMenus();

		const downloadItem = itemsContainer.querySelector(
			'[data-appya-download-menu="track"]',
		);
		assert.ok(
			downloadItem,
			"Download item must be inserted even when menu has menuitemcheckbox items",
		);
		assert.equal(downloadItem.parentElement, itemsContainer);
	});

	test("Test 31: aria-labelledby properly resolves trigger in track row", async () => {
		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__row",
		});
		const triggerBtn = new MockElement("BUTTON", { id: "_r_lbl_trigger_" });
		triggerBtn.setAttribute("aria-haspopup", "menu");
		const link = new MockElement("A", { href: "/track/554433" });
		trackRow.appendChild(link);
		trackRow.appendChild(triggerBtn);
		document.body.appendChild(trackRow);

		const menu = new MockElement("DIV", { id: "_r_lbl_menu_" });
		menu.setAttribute("role", "menu");
		menu.setAttribute("aria-labelledby", "_r_lbl_trigger_");

		const itemsContainer = new MockElement("DIV");
		menu.appendChild(itemsContainer);
		itemsContainer.innerHTML = `<button role="menuitem"><span>Пункт 1</span></button>`;
		document.body.appendChild(menu);

		appYa.syncContextMenus();

		const item = itemsContainer.querySelector(
			'[data-appya-download-menu="track"]',
		);
		assert.ok(item, "Should resolve track from aria-labelledby");

		await item.click();
		assert.equal(appYa.lastDownloadedTrackId, "554433");
	});

	test("Test 32: aria-controls fallback resolves trigger when aria-labelledby is absent on menu", async () => {
		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__row",
		});
		const triggerBtn = new MockElement("BUTTON", {
			id: "_r_ctrl_trigger_",
		});
		triggerBtn.setAttribute("aria-haspopup", "menu");
		triggerBtn.setAttribute("aria-controls", "_r_menu_no_labelledby_");
		const link = new MockElement("A", { href: "/track/990011" });
		trackRow.appendChild(link);
		trackRow.appendChild(triggerBtn);
		document.body.appendChild(trackRow);

		// Menu WITHOUT aria-labelledby
		const menu = new MockElement("DIV", { id: "_r_menu_no_labelledby_" });
		menu.setAttribute("role", "menu");

		const itemsContainer = new MockElement("DIV");
		menu.appendChild(itemsContainer);
		itemsContainer.innerHTML = `<button role="menuitem"><span>Пункт 1</span></button>`;
		document.body.appendChild(menu);

		appYa.syncContextMenus();

		const item = itemsContainer.querySelector(
			'[data-appya-download-menu="track"]',
		);
		assert.ok(
			item,
			"Fallback to aria-controls on trigger must resolve track context",
		);

		await item.click();
		assert.equal(appYa.lastDownloadedTrackId, "990011");
	});

	test("the same menu follows a recycled track row without downloading the playing track", async () => {
		appYa.currentTrackId = "100";
		const row = new MockElement("DIV", { className: "CommonTrack_root__row" });
		row.dataset.trackId = "200";
		const trigger = new MockElement("BUTTON", { id: "recycled-trigger" });
		row.appendChild(trigger);
		document.body.appendChild(row);
		const menu = new MockElement("DIV", { id: "recycled-menu" });
		menu.setAttribute("role", "menu");
		menu.setAttribute("aria-labelledby", "recycled-trigger");
		menu.innerHTML = '<button role="menuitem"><span>Native</span></button>';
		document.body.appendChild(menu);
		appYa.syncContextMenus();
		const item = menu.querySelector('[data-appya-download-menu="track"]');
		assert.ok(item);
		row.dataset.trackId = "300";
		await item.click();
		assert.equal(appYa.lastDownloadedTrackId, "300");
		assert.equal(appYa.currentTrackId, "100");
	});

	test("Test 33: Reopening menu creates fresh item without duplicate or stale state", () => {
		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__row",
		});
		const triggerBtn = new MockElement("BUTTON", {
			id: "_r_reopen_trigger_",
		});
		triggerBtn.setAttribute("aria-haspopup", "menu");
		const link = new MockElement("A", { href: "/track/334455" });
		trackRow.appendChild(link);
		trackRow.appendChild(triggerBtn);
		document.body.appendChild(trackRow);

		// 1. Open menu #1
		const menu1 = new MockElement("DIV", { id: "_r_menu1_" });
		menu1.setAttribute("role", "menu");
		menu1.setAttribute("aria-labelledby", "_r_reopen_trigger_");
		const container1 = new MockElement("DIV");
		menu1.appendChild(container1);
		container1.innerHTML = `<button role="menuitem"><span>Трейлер</span></button>`;
		document.body.appendChild(menu1);

		appYa.syncContextMenus();
		assert.equal(
			container1.querySelectorAll("[data-appya-download-menu]").length,
			1,
		);

		// 2. Close/remove menu #1 (React destroys portal)
		menu1.remove();

		// 3. Open menu #2 (React creates new portal)
		const menu2 = new MockElement("DIV", { id: "_r_menu2_" });
		menu2.setAttribute("role", "menu");
		menu2.setAttribute("aria-labelledby", "_r_reopen_trigger_");
		const container2 = new MockElement("DIV");
		menu2.appendChild(container2);
		container2.innerHTML = `<button role="menuitem"><span>Трейлер</span></button>`;
		document.body.appendChild(menu2);

		appYa.syncContextMenus();
		assert.equal(
			container2.querySelectorAll("[data-appya-download-menu]").length,
			1,
		);
		assert.equal(
			container2.querySelector("[data-appya-download-menu]").dataset
				.appyaDownloadMenu,
			"track",
		);
	});

	test("Test 34: Album context menu with nested wrapper inserts 'Скачать альбом' in container", async () => {
		const albumHeader = new MockElement("DIV", {
			className: "CommonPageHeader_controls__abc",
		});
		const triggerBtn = new MockElement("BUTTON", {
			id: "_r_album_trigger_",
		});
		triggerBtn.setAttribute("aria-haspopup", "menu");
		albumHeader.appendChild(triggerBtn);
		document.body.appendChild(albumHeader);

		openCollection("/album/777", "album", { title: "Greatest Hits", year: 2025 }, ["701", "702"]);

		const menu = new MockElement("DIV", { id: "_r_album_menu_" });
		menu.setAttribute("role", "menu");
		menu.setAttribute("aria-labelledby", "_r_album_trigger_");

		const itemsContainer = new MockElement("DIV", {
			className: "album-items-wrapper",
		});
		menu.appendChild(itemsContainer);
		itemsContainer.innerHTML = `
			<button role="menuitem"><span>Добавить в коллекцию</span></button>
			<button role="menuitem"><span>Поделиться</span></button>
		`;
		document.body.appendChild(menu);

		appYa.syncContextMenus();

		const downloadItem = itemsContainer.querySelector(
			'[data-appya-download-menu="album"]',
		);
		assert.ok(downloadItem, "'Скачать альбом' must exist");
		assert.equal(
			downloadItem.parentElement,
			itemsContainer,
			"Must be child of itemsContainer",
		);
		assert.ok(downloadItem.textContent.includes("Скачать альбом"));

		await downloadItem.click();
		assertCollection("album", "777", ["701", "702"]);
	});

	test("Test 35: Playlist context menu with nested wrapper inserts 'Скачать плейлист' in container", async () => {
		const playlistHeader = new MockElement("DIV", {
			className: "PageHeaderPlaylist_mainControls__xyz",
		});
		const triggerBtn = new MockElement("BUTTON", {
			id: "_r_playlist_trigger_",
		});
		triggerBtn.setAttribute("aria-haspopup", "menu");
		playlistHeader.appendChild(triggerBtn);
		document.body.appendChild(playlistHeader);

		openCollection("/users/user/playlists/3", "playlist", { title: "Road Trip" }, ["801", "802"]);

		const menu = new MockElement("DIV", { id: "_r_playlist_menu_" });
		menu.setAttribute("role", "menu");
		menu.setAttribute("aria-labelledby", "_r_playlist_trigger_");

		const itemsContainer = new MockElement("DIV", {
			className: "playlist-items-wrapper",
		});
		menu.appendChild(itemsContainer);
		itemsContainer.innerHTML = `
			<button role="menuitem"><span>Сделать публичным</span></button>
			<button role="menuitem"><span>Поделиться</span></button>
		`;
		document.body.appendChild(menu);

		appYa.syncContextMenus();

		const downloadItem = itemsContainer.querySelector(
			'[data-appya-download-menu="playlist"]',
		);
		assert.ok(downloadItem, "'Скачать плейлист' must exist");
		assert.equal(downloadItem.parentElement, itemsContainer);
		assert.ok(downloadItem.textContent.includes("Скачать плейлист"));

		await downloadItem.click();
		assertCollection("playlist", "3", ["801", "802"]);
	});

	test("Test 36: Player context menu with nested wrapper inserts 'Скачать текущий трек'", async () => {
		const playerBar = new MockElement("SECTION", {
			className: "PlayerBarDesktop_root__abc",
		});
		const triggerBtn = new MockElement("BUTTON", {
			id: "_r_player_trigger_",
		});
		triggerBtn.setAttribute("aria-haspopup", "menu");
		playerBar.appendChild(triggerBtn);
		document.body.appendChild(playerBar);

		appYa.currentTrackId = "654321";

		const menu = new MockElement("DIV", { id: "_r_player_menu_" });
		menu.setAttribute("role", "menu");
		menu.setAttribute("aria-labelledby", "_r_player_trigger_");

		const itemsContainer = new MockElement("DIV", {
			className: "player-items-wrapper",
		});
		menu.appendChild(itemsContainer);
		itemsContainer.innerHTML = `
			<button role="menuitemcheckbox"><span>Нравится</span></button>
			<button role="menuitem"><span>Трейлер</span></button>
		`;
		document.body.appendChild(menu);

		appYa.syncContextMenus();

		const downloadItem = itemsContainer.querySelector(
			'[data-appya-download-menu="player"]',
		);
		assert.ok(downloadItem, "Player download menu item must exist");
		assert.equal(downloadItem.parentElement, itemsContainer);
		assert.ok(downloadItem.textContent.includes("Скачать текущий трек"));

		await downloadItem.click();
		assert.equal(appYa.lastDownloadedTrackId, "654321");
	});

	test("Test 37: Real browser DOM structure (_r_29n_, _r_29o_) produces exact native menu position", () => {
		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__exact",
		});
		const controlsWrap = new MockElement("DIV", {
			className: "CommonControlsBar_contextMenuWrapper__exact",
		});
		const trigger = new MockElement("BUTTON", { id: "_r_29o_" });
		trigger.setAttribute("aria-label", "Контекстное меню");
		trigger.setAttribute("aria-haspopup", "menu");
		trigger.setAttribute("aria-expanded", "true");
		trigger.setAttribute("aria-controls", "_r_29n_");
		controlsWrap.appendChild(trigger);
		trackRow.appendChild(controlsWrap);

		// Native row ID in a virtualized list without a link
		trackRow.dataset.trackId = "151920623";
		document.body.appendChild(trackRow);

		// Real Floating UI portal DOM
		const portal = new MockElement("DIV");
		portal.setAttribute("data-floating-ui-portal", "");
		const outer = new MockElement("DIV");
		const menu = new MockElement("DIV", { id: "_r_29n_" });
		menu.setAttribute("role", "menu");
		menu.setAttribute("aria-labelledby", "_r_29o_");

		const innerWrapper = new MockElement("DIV", {
			className: "ggP7WX2_erziDHFOo32s",
		});
		menu.appendChild(innerWrapper);
		outer.appendChild(menu);
		portal.appendChild(outer);
		document.body.appendChild(portal);

		innerWrapper.innerHTML = `
			<button role="menuitemcheckbox">
				<span>Нравится</span>
			</button>
			<button role="menuitem">
				<span>
					<svg>
						<use href="/icons/sprite.svg#trailer_xxs"></use>
					</svg>
					Трейлер
				</span>
			</button>
			<button role="menuitem">
				<span>
					<svg>
						<use href="/icons/sprite.svg#vibe_xxs"></use>
					</svg>
					Моя волна по треку
				</span>
			</button>
			<button role="menuitem">
				<span>Играть следующим</span>
			</button>
		`;

		appYa.syncContextMenus();

		const downloadItem = innerWrapper.querySelector(
			'[data-appya-download-menu="track"]',
		);
		assert.ok(downloadItem, "Track download item must be created");
		assert.equal(
			downloadItem.parentElement,
			innerWrapper,
			"Must be child of ggP7WX2_erziDHFOo32s wrapper",
		);
		assert.ok(downloadItem.textContent.includes("Скачать трек"));

		// Order: like -> trailer -> download -> vibe -> play next
		const children = innerWrapper.children;
		assert.equal(children[1].textContent.trim().includes("Трейлер"), true);
		assert.equal(children[2], downloadItem);
		assert.equal(
			children[3].textContent.trim().includes("Моя волна"),
			true,
		);
	});

	test("Test 38: Uses the native track id when an anchor is absent", () => {
		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__fallback",
		});
		const trigger = new MockElement("BUTTON", { id: "_r_fb_trigger_" });
		trigger.setAttribute("aria-haspopup", "menu");
		trackRow.appendChild(trigger);

		// NO /track/ anchor tag present in trackRow! Use the native track id:
		trackRow.dataset.trackId = "987654321";
		document.body.appendChild(trackRow);

		const menu = new MockElement("DIV", { id: "_r_fb_menu_" });
		menu.setAttribute("role", "menu");
		menu.setAttribute("aria-labelledby", "_r_fb_trigger_");
		const wrapper = new MockElement("DIV");
		menu.appendChild(wrapper);
		wrapper.innerHTML = `<button role="menuitem"><span>Трейлер</span></button>`;
		document.body.appendChild(menu);

		appYa.syncContextMenus();

		const item = wrapper.querySelector(
			'[data-appya-download-menu="track"]',
		);
		assert.ok(
			item,
			"Must resolve the native track id",
		);
	});

	test("Test 51 (Virtualization): Recycled DOM row updates dataset and click uses new trackId", async () => {
		const trackRow = new MockElement("DIV", {
			className: "CommonTrack_root__vRow",
		});
		const link = new MockElement("A", { href: "/track/111" });
		const controls = new MockElement("DIV", {
			className: "CommonControlsBar_controls__vControls",
		});
		trackRow.appendChild(link);
		trackRow.appendChild(controls);
		document.body.appendChild(trackRow);

		appYa.syncTrackRows(mockDoc);
		const btn = controls.querySelector('[data-appya-download="track"]');
		assert.equal(btn.dataset.appyaTrackId, "111");

		// Simulate virtualization recycling the DOM row for track 222
		link.href = "/track/222";
		link.setAttribute("href", "/track/222");

		appYa.syncTrackRows(mockDoc);
		assert.equal(
			btn.dataset.appyaTrackId,
			"222",
			"Must dynamically update trackId",
		);

		await btn.click();
		assert.equal(
			appYa.lastDownloadedTrackId,
			"222",
			"Click must download the new track ID 222",
		);
	});
}

module.exports = { registerPlayerScenarios };
