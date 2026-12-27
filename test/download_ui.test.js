const { test, describe, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const vm = require("node:vm");

function loadPageModules() {
	const rootDir = path.resolve(__dirname, "..");
	const order = [
		"js/core/icons.js",
		"js/core/media.js",
		"js/core/ui.js",
		"js/core/job-state.js",
		"js/sites/yandex/download-common.js",
		"js/sites/yandex/equalizer.js",
		"js/sites/yandex/player-ui.js",
		"js/sites/yandex/main.js",
	];
	globalThis.appYa = {};
	delete globalThis.__APPYA_YANDEX_EQUALIZER_INITIALIZED__;
	for (const rel of order) {
		const fullPath = path.resolve(rootDir, rel);
		const code = fs.readFileSync(fullPath, "utf8");
		vm.runInThisContext(code, { filename: fullPath });
	}
	return globalThis.appYa;
}

// DOM simulation for unit testing UI insertion, classes, and sync behavior
class MockElement {
	constructor(tagName, props = {}) {
		this.tagName = tagName.toUpperCase();
		this.className = props.className || "";
		this.id = props.id || "";
		this.attributes = new Map();
		this.dataset = {};
		this.childNodes = [];
		this.parentNode = null;
		this.disabled = false;
		this.style = {
			setProperty: (prop, val) => {
				this.style[prop] = val;
			},
			getPropertyValue: (prop) => this.style[prop] || "",
			removeProperty: (prop) => {
				delete this.style[prop];
			},
		};
		this.eventListeners = {};

		if (props.attributes) {
			for (const [k, v] of Object.entries(props.attributes)) {
				this.setAttribute(k, v);
			}
		}
		if (props.href) {
			this.href = props.href;
			this.attributes.set("href", props.href);
		}
		if (this.id && global.document && global.document._registerElement) {
			global.document._registerElement(this.id, this);
		}
	}

	getBoundingClientRect() {
		return { top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 };
	}

	get parentElement() {
		return this.parentNode;
	}

	get firstChild() {
		return this.childNodes[0] || null;
	}

	get firstElementChild() {
		return this.childNodes.find((c) => c.tagName) || null;
	}

	get children() {
		return this.childNodes.filter((c) => c.tagName);
	}

	get nextSibling() {
		if (!this.parentNode) return null;
		const idx = this.parentNode.childNodes.indexOf(this);
		return idx !== -1 && idx + 1 < this.parentNode.childNodes.length
			? this.parentNode.childNodes[idx + 1]
			: null;
	}

	get textContent() {
		if (this._textContent !== undefined) return this._textContent;
		let text = "";
		for (const child of this.childNodes) {
			text += child.textContent || "";
		}
		return text;
	}

	set textContent(val) {
		this._textContent = val;
		this.childNodes = [];
	}

	get innerHTML() {
		return this._innerHTML || "";
	}

	set innerHTML(html) {
		this._innerHTML = html;
		this.childNodes = [];
		if (!html) return;
		parseHtmlInto(html, this);
	}

	get classList() {
		const el = this;
		const getClasses = () =>
			(el.className || "").trim().split(/\s+/).filter(Boolean);
		return {
			contains: (c) => getClasses().includes(c),
			add: (...classes) => {
				const set = new Set(getClasses());
				classes.forEach((c) => {
					if (c) set.add(c);
				});
				el.className = Array.from(set).join(" ");
			},
			remove: (...classes) => {
				const set = new Set(getClasses());
				classes.forEach((c) => set.delete(c));
				el.className = Array.from(set).join(" ");
			},
			toggle: (c, force) => {
				const enabled = force === undefined ? !getClasses().includes(c) : Boolean(force);
				if (enabled) el.classList.add(c);
				else el.classList.remove(c);
				return enabled;
			},
			forEach: (fn) => getClasses().forEach(fn),
			[Symbol.iterator]: function* () {
				for (const c of getClasses()) yield c;
			},
		};
	}

	getAttribute(name) {
		return this.attributes.has(name) ? this.attributes.get(name) : null;
	}

	setAttribute(name, val) {
		this.attributes.set(name, String(val));
		if (name.startsWith("data-")) {
			const key = name
				.slice(5)
				.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
			this.dataset[key] = String(val);
		}
		if (name === "id") {
			this.id = String(val);
			if (global.document && global.document._registerElement) {
				global.document._registerElement(this.id, this);
			}
		}
		if (name === "class") {
			this.className = String(val);
		}
		if (name === "href") {
			this.href = String(val);
		}
	}

	removeAttribute(name) {
		this.attributes.delete(name);
	}

	appendChild(child) {
		if (child.parentNode) child.parentNode.removeChild(child);
		child.parentNode = this;
		this.childNodes.push(child);
		return child;
	}

	insertBefore(newNode, refNode) {
		if (!refNode) return this.appendChild(newNode);
		const idx = this.childNodes.indexOf(refNode);
		if (idx === -1) {
			throw new Error(
				"NotFoundError: Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.",
			);
		}
		if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
		newNode.parentNode = this;
		this.childNodes.splice(idx, 0, newNode);
		return newNode;
	}

	removeChild(child) {
		const idx = this.childNodes.indexOf(child);
		if (idx !== -1) {
			this.childNodes.splice(idx, 1);
			child.parentNode = null;
		}
		return child;
	}

	remove() {
		if (this.parentNode) {
			this.parentNode.removeChild(this);
		}
	}

	contains(node) {
		if (!node) return false;
		let curr = node;
		while (curr) {
			if (curr === this) return true;
			curr = curr.parentNode;
		}
		return false;
	}

	addEventListener(event, handler) {
		if (!this.eventListeners[event]) this.eventListeners[event] = [];
		this.eventListeners[event].push(handler);
	}

	dispatchEvent(event) {
		const handlers = this.eventListeners[event.type || event] || [];
		handlers.forEach((h) => h(event));
		return true;
	}

	async click() {
		const handlers = this.eventListeners["click"] || [];
		for (const h of handlers) {
			let stopped = false;
			let prevented = false;
			await h({
				stopPropagation: () => {
					stopped = true;
				},
				preventDefault: () => {
					prevented = true;
				},
			});
		}
	}

	closest(selector) {
		let curr = this;
		while (curr) {
			if (curr._matches(selector)) return curr;
			curr = curr.parentNode;
		}
		return null;
	}

	_matches(selector) {
		const parts = selector.split(",").map((s) => s.trim());
		for (const sel of parts) {
			if (sel.includes('[class*="')) {
				const match = sel.match(/\[class\*="([^"]+)"\]/);
				if (
					match &&
					this.className &&
					this.className.includes(match[1])
				)
					return true;
			}
			if (sel.includes('[role="')) {
				const match = sel.match(/\[role="([^"]+)"\]/);
				if (match && this.getAttribute("role") === match[1])
					return true;
			}
			if (sel.startsWith("section") && this.tagName === "SECTION")
				return true;
			if (sel === "[data-track-id]" && this.dataset.trackId) return true;
			if (sel.startsWith("div") && this.tagName === "DIV") return true;
		}
		return false;
	}

	querySelector(selector) {
		const matches = this.querySelectorAll(selector);
		return matches.length > 0 ? matches[0] : null;
	}

	querySelectorAll(selector) {
		const results = [];
		const selectors = selector.split(",").map((s) => s.trim());

		const testSingleMatch = (el, sel) => {
			const idMatch = sel.match(/#([a-zA-Z0-9_\-]+)/);
			if (idMatch && el.id !== idMatch[1]) return false;

			const tagMatch = sel.match(/^([a-zA-Z0-9_\-]+)/);
			if (tagMatch) {
				const expectedTag = tagMatch[1].toUpperCase();
				if (el.tagName !== expectedTag) return false;
			}
			const classSelector = sel.match(/^\.([a-zA-Z0-9_-]+)/);
			if (classSelector && !el.classList.contains(classSelector[1]))
				return false;

			if (sel.includes(":not([data-appya-download])")) {
				if (el.dataset && el.dataset.appyaDownload) return false;
			}
			for (const [, attrName] of sel.matchAll(/\[([a-zA-Z0-9_-]+)\]/g)) {
				if (attrName.startsWith("data-")) {
					const key = attrName
						.slice(5)
						.replace(/-([a-z])/g, (_, letter) =>
							letter.toUpperCase(),
						);
					if (
						!el.attributes?.has(attrName) &&
						!(key in (el.dataset || {}))
					)
						return false;
				}
			}

			const classMatches = sel.matchAll(/\[class\*="([^"]+)"\]/g);
			for (const m of classMatches) {
				if (!el.className || !el.className.includes(m[1])) return false;
			}

			const dDownload = sel.match(/\[data-appya-download="([^"]+)"\]/);
			if (
				dDownload &&
				(!el.dataset || el.dataset.appyaDownload !== dDownload[1])
			) {
				return false;
			}

			const dVibeAction = sel.match(
				/\[data-appya-vibe-action="([^"]+)"\]/,
			);
			if (
				dVibeAction &&
				el.getAttribute("data-appya-vibe-action") !== dVibeAction[1] &&
				(!el.dataset || el.dataset.appyaVibeAction !== dVibeAction[1])
			) {
				return false;
			}

			if (
				sel.includes("[data-appya-track-id]") &&
				(!el.dataset || !el.dataset.appyaTrackId)
			) {
				return false;
			}

			const dMenu = sel.match(/\[data-yandex-download-menu="([^"]+)"\]/);
			if (
				dMenu &&
				(!el.dataset || el.dataset.appyaDownloadMenu !== dMenu[1])
			) {
				return false;
			}

			if (
				sel.includes("[data-yandex-download-menu]") &&
				(!el.dataset || !el.dataset.appyaDownloadMenu)
			) {
				return false;
			}

			const testId = sel.match(/\[data-test-id="([^"]+)"\]/);
			if (testId && el.getAttribute("data-test-id") !== testId[1]) return false;

			const roleMatch = sel.match(/\[role="([^"]+)"\]/);
			if (roleMatch && el.getAttribute("role") !== roleMatch[1]) {
				return false;
			}

			const hrefMatch = sel.match(/\[(?:xlink\\:)?href\*="([^"]+)"\]/);
			if (hrefMatch) {
				const href =
					el.getAttribute("href") ||
					el.getAttribute("xlink:href") ||
					el.href ||
					"";
				if (!href.includes(hrefMatch[1])) return false;
			}

			const labelMatch = sel.match(/\[aria-label\*="([^"]+)"/i);
			if (labelMatch) {
				const label = el.getAttribute("aria-label");
				if (
					!label ||
					!label.toLowerCase().includes(labelMatch[1].toLowerCase())
				) {
					return false;
				}
			}
			const exactLabelMatch = sel.match(/\[aria-label="([^"]+)"\]/i);
			if (
				exactLabelMatch &&
				el.getAttribute("aria-label") !== exactLabelMatch[1]
			) {
				return false;
			}

			const haspopupMatch = sel.match(/\[aria-haspopup="([^"]+)"\]/);
			if (
				haspopupMatch &&
				el.getAttribute("aria-haspopup") !== haspopupMatch[1]
			) {
				return false;
			}

			const controlsMatch = sel.match(/\[aria-controls="([^"]+)"\]/);
			if (
				controlsMatch &&
				el.getAttribute("aria-controls") !== controlsMatch[1]
			) {
				return false;
			}

			return true;
		};

		const testMatch = (el) => {
			for (const sel of selectors) {
				if (testSingleMatch(el, sel)) return true;
			}
			return false;
		};

		const traverse = (node) => {
			for (const child of node.childNodes) {
				if (testMatch(child)) results.push(child);
				traverse(child);
			}
		};

		traverse(this);
		return results;
	}
}

function parseHtmlInto(html, parent) {
	const stack = [parent];
	const tagRegex =
		/<(\/)?([a-zA-Z0-9_\-:]+)((?:\s+[^=>\s\/]+(?:=(?:"[^"]*"|'[^']*'|[^>\s]+))?)*)\s*(\/?)>|([^<]+)/g;
	let match;
	while ((match = tagRegex.exec(html)) !== null) {
		const [full, isClosing, tagName, attrString, isSelfClosing, text] =
			match;
		if (text) {
			const trimmed = text.trim();
			if (trimmed) {
				const textNode = new MockElement("SPAN");
				textNode.textContent = trimmed;
				stack[stack.length - 1].appendChild(textNode);
			}
		} else if (isClosing) {
			if (
				stack.length > 1 &&
				stack[stack.length - 1].tagName.toLowerCase() ===
					tagName.toLowerCase()
			) {
				stack.pop();
			}
		} else {
			const el = new MockElement(tagName);
			const attrRegex =
				/([a-zA-Z0-9_\-:]+)(?:=(?:"([^"]*)"|'([^']*)'|([^>\s]+)))?/g;
			let aMatch;
			while ((aMatch = attrRegex.exec(attrString)) !== null) {
				const name = aMatch[1];
				const val =
					aMatch[2] !== undefined
						? aMatch[2]
						: aMatch[3] !== undefined
							? aMatch[3]
							: aMatch[4] !== undefined
								? aMatch[4]
								: "";
				el.setAttribute(name, val);
			}
			stack[stack.length - 1].appendChild(el);
			const voidTags = ["IMG", "BR", "HR", "INPUT", "USE"];
			if (!isSelfClosing && !voidTags.includes(el.tagName)) {
				stack.push(el);
			}
		}
	}
}

describe("Universal Native Download UI Tests", () => {
	let mockDoc;
	let appYa;
	let elementsById;
	let dispatchedEvents;

	beforeEach(() => {
		elementsById = new Map();
		dispatchedEvents = [];
		const windowListeners = new Map();

		mockDoc = new MockElement("HTML");
		const body = new MockElement("BODY");
		mockDoc.appendChild(body);

		global.document = {
			createElement: (tag) => new MockElement(tag),
			getElementById: (id) => elementsById.get(id) || null,
			querySelector: (sel) => mockDoc.querySelector(sel),
			querySelectorAll: (sel) => mockDoc.querySelectorAll(sel),
			addEventListener: () => {},
			removeEventListener: () => {},
			body: body,
			_registerElement: (id, el) => elementsById.set(id, el),
		};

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

		global.CSS = {
			escape: (s) =>
				s.replace(/([ #;?%&,.+*~\':"!^$[\]()=>|\/@])/g, "\\$1"),
		};

		global.CustomEvent = class {
			constructor(type, init = {}) {
				this.type = type;
				this.detail = init.detail;
			}
		};

		global.KeyboardEvent = class {
			constructor(type, init = {}) {
				this.type = type;
				this.key = init.key;
				this.code = init.code;
			}
		};

		const mockStorage = new Map();
		global.localStorage = {
			getItem: (key) => mockStorage.get(key) || null,
			setItem: (key, val) => mockStorage.set(key, String(val)),
			removeItem: (key) => mockStorage.delete(key),
			clear: () => mockStorage.clear(),
		};

		appYa = loadPageModules();

		appYa.lastDownloadedTrackId = null;
		appYa.downloadTrackById = async function (trackId) {
			if (!trackId) throw new Error("No trackId");
			appYa.lastDownloadedTrackId = trackId;
			return true;
		};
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

		location.pathname = "/users/user/playlists/1000";
		appYa.notifyStateChange("aYa_page", {
			location: { pathname: "/users/user/playlists/1000" },
			playlist: {
				meta: { title: "Favorites" },
				items: [{ id: "101" }, { id: "102" }],
			},
		});
		dispatchedEvents.length = 0;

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
		assert.equal(dispatchedEvents.length, 1);
		assert.equal(dispatchedEvents[0].type, "appYa:download-request");
		assert.equal(dispatchedEvents[0].detail.type, "playlist");
		assert.deepEqual(dispatchedEvents[0].detail.trackIds, ["101", "102"]);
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

		location.pathname = "/album/999";
		appYa.notifyStateChange("aYa_page", {
			location: { pathname: "/album/999" },
			album: {
				meta: { title: "New Horizons", year: 2024 },
				items: [{ id: "201" }, { id: "202" }, { id: "203" }],
			},
		});
		dispatchedEvents.length = 0;

		appYa.syncCollectionHeader();

		const btn = albumHeader.querySelector('[data-appya-download="album"]');
		assert.ok(btn, "Album download button must exist");
		assert.equal(btn.getAttribute("aria-label"), "Скачать альбом");

		await btn.click();
		assert.equal(dispatchedEvents.length, 1);
		assert.equal(dispatchedEvents[0].detail.type, "album");
		assert.deepEqual(dispatchedEvents[0].detail.trackIds, [
			"201",
			"202",
			"203",
		]);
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
			'[data-yandex-download-menu="track"]',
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
			'[data-yandex-download-menu="track"]',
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
			'[data-yandex-download-menu="track"]',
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
			'[data-yandex-download-menu="track"]',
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
		const item = menu.querySelector('[data-yandex-download-menu="track"]');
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
			container1.querySelectorAll("[data-yandex-download-menu]").length,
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
			container2.querySelectorAll("[data-yandex-download-menu]").length,
			1,
		);
		assert.equal(
			container2.querySelector("[data-yandex-download-menu]").dataset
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

		location.pathname = "/album/777";
		appYa.notifyStateChange("aYa_page", {
			location: { pathname: "/album/777" },
			album: {
				meta: { title: "Greatest Hits", year: 2025 },
				items: [{ id: "701" }, { id: "702" }],
			},
		});
		dispatchedEvents.length = 0;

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
			'[data-yandex-download-menu="album"]',
		);
		assert.ok(downloadItem, "'Скачать альбом' must exist");
		assert.equal(
			downloadItem.parentElement,
			itemsContainer,
			"Must be child of itemsContainer",
		);
		assert.ok(downloadItem.textContent.includes("Скачать альбом"));

		await downloadItem.click();
		assert.equal(dispatchedEvents.length, 1);
		assert.equal(dispatchedEvents[0].detail.type, "album");
		assert.deepEqual(dispatchedEvents[0].detail.trackIds, ["701", "702"]);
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

		location.pathname = "/users/user/playlists/3";
		appYa.notifyStateChange("aYa_page", {
			location: { pathname: "/users/user/playlists/3" },
			playlist: {
				meta: { title: "Road Trip" },
				items: [{ id: "801" }, { id: "802" }],
			},
		});
		dispatchedEvents.length = 0;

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
			'[data-yandex-download-menu="playlist"]',
		);
		assert.ok(downloadItem, "'Скачать плейлист' must exist");
		assert.equal(downloadItem.parentElement, itemsContainer);
		assert.ok(downloadItem.textContent.includes("Скачать плейлист"));

		await downloadItem.click();
		assert.equal(dispatchedEvents.length, 1);
		assert.equal(dispatchedEvents[0].detail.type, "playlist");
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
			'[data-yandex-download-menu="player"]',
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
			'[data-yandex-download-menu="track"]',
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
			'[data-yandex-download-menu="track"]',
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
			const svg = appYa.icons.get(name);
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
		const vm = require("node:vm");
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

	test("Test 62: Auth card in popup includes auth-actions with gap and popup buttons have spacing", () => {
		const css = fs.readFileSync(
			path.resolve(__dirname, "../html/popup.css"),
			"utf8",
		);
		assert.match(css, /\.auth-actions\s*\{[^}]*gap:\s*8px/);
		assert.match(css, /\.auth-card\s+\.button\s*\{[^}]*flex-grow:\s*1/);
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
		await switchBtn.click();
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
