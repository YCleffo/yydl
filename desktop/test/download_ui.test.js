const { test, describe, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

// DOM simulation for unit testing UI insertion, classes, and sync behavior
class MockElement {
	constructor(tagName, props = {}) {
		this.tagName = tagName.toUpperCase();
		this.className = props.className || "";
		this.id = props.id || "";
		this.nodeType = 1;
		this.attributes = new Map();
		if (props.attributes) {
			for (const [k, v] of Object.entries(props.attributes)) {
				this.attributes.set(k, String(v));
			}
		}
		this.dataset = {};
		this.childNodes = [];
		this.parentNode = null;
		this.disabled = false;
		this.style = {
			setProperty: (prop, val) => {
				this.style[prop] = val;
			},
			...(props.style || {}),
		};
		this._rect = props.rect || {
			top: 10,
			left: 0,
			width: 200,
			height: 40,
			bottom: 50,
			right: 200,
		};
		this.eventListeners = {};
		this.scrollWidth = props.scrollWidth || 0;
		this.clientWidth = props.clientWidth || 0;
		this.scrollLeft = props.scrollLeft || 0;

		if (props.href) this.href = props.href;
		if (this.id && global.document && global.document._registerElement) {
			global.document._registerElement(this.id, this);
		}
	}

	getBoundingClientRect() {
		return this._rect;
	}

	setBoundingClientRect(rect) {
		this._rect = rect;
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

	get previousSibling() {
		if (!this.parentNode) return null;
		const idx = this.parentNode.childNodes.indexOf(this);
		return idx > 0 ? this.parentNode.childNodes[idx - 1] : null;
	}

	get previousElementSibling() {
		if (!this.parentNode) return null;
		const siblings = this.parentNode.childNodes.filter((c) => c.tagName);
		const idx = siblings.indexOf(this);
		return idx > 0 ? siblings[idx - 1] : null;
	}

	get nextElementSibling() {
		if (!this.parentNode) return null;
		const siblings = this.parentNode.childNodes.filter((c) => c.tagName);
		const idx = siblings.indexOf(this);
		return idx !== -1 && idx + 1 < siblings.length
			? siblings[idx + 1]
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
				const enabled = force ?? !el.classList.contains(c);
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
		return this.attributes.get(name) || null;
	}

	setAttribute(name, val) {
		this.attributes.set(name, String(val));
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
			if (sel === "[data-track-id]" && this.dataset.trackId) return true;
			if (sel.startsWith("section") && this.tagName === "SECTION")
				return true;
			if (sel.startsWith("div") && this.tagName === "DIV") return true;
		}
		return false;
	}

	matches(selector) {
		return this._matches(selector);
	}

	querySelector(selector) {
		const matches = this.querySelectorAll(selector);
		return matches.length > 0 ? matches[0] : null;
	}

	querySelectorAll(selector) {
		const results = [];
		const selectors = selector.split(",").map((s) => s.trim());

		const testSingleMatch = (el, sel) => {
			const id = sel.match(/#([a-zA-Z0-9_-]+)/);
			if (id && el.id !== id[1]) return false;
			const tagMatch = sel.match(/^([a-zA-Z0-9_\-]+)/);
			if (tagMatch) {
				const expectedTag = tagMatch[1].toUpperCase();
				if (el.tagName !== expectedTag) return false;
			}

			if (sel.includes(":not([data-appya-download])")) {
				if (el.dataset && el.dataset.appyaDownload) return false;
			}

			const dotMatches = sel.matchAll(/\.([a-zA-Z0-9_\-]+)/g);
			for (const dm of dotMatches) {
				if (!el.classList.contains(dm[1])) return false;
			}

			const classMatches = sel.matchAll(/\[class\*="([^"]+)"\]/g);
			for (const m of classMatches) {
				if (!el.className || !el.className.includes(m[1])) return false;
			}

			const dVibeAction = sel.match(
				/\[data-appya-vibe-action="([^"]+)"\]/,
			);
			if (
				dVibeAction &&
				(!el.dataset || el.dataset.appyaVibeAction !== dVibeAction[1])
			) {
				return false;
			}

			const dDownload = sel.match(/\[data-appya-download="([^"]+)"\]/);
			if (
				dDownload &&
				(!el.dataset || el.dataset.appyaDownload !== dDownload[1])
			) {
				return false;
			}

			if (
				sel.includes("[data-appya-track-id]") &&
				(!el.dataset || !el.dataset.appyaTrackId)
			) {
				return false;
			}

			const dMenu = sel.match(/\[data-appya-download-menu="([^"]+)"\]/);
			if (
				dMenu &&
				(!el.dataset || el.dataset.appyaDownloadMenu !== dMenu[1])
			) {
				return false;
			}

			if (
				sel.includes("[data-appya-download-menu]") &&
				(!el.dataset || !el.dataset.appyaDownloadMenu)
			) {
				return false;
			}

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

			const labelMatch = sel.match(/\[aria-label(\*?)="([^"]+)"/i);
			if (labelMatch) {
				const isSub = labelMatch[1] === "*";
				const expected = labelMatch[2].toLowerCase();
				const label = (
					el.getAttribute("aria-label") || ""
				).toLowerCase();
				if (
					!label ||
					(isSub ? !label.includes(expected) : label !== expected)
				) {
					return false;
				}
			}

			const testIdMatch = sel.match(/\[data-test-id(\*?)="([^"]+)"/i);
			if (testIdMatch) {
				const isSub = testIdMatch[1] === "*";
				const expected = testIdMatch[2].toLowerCase();
				const testId = (
					el.getAttribute("data-test-id") || ""
				).toLowerCase();
				if (
					!testId ||
					(isSub ? !testId.includes(expected) : testId !== expected)
				) {
					return false;
				}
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

			if (sel.includes("[data-appya-vibe-grid-close]")) {
				if (
					!el.getAttribute("data-appya-vibe-grid-close") &&
					(!el.dataset || !el.dataset.appyaVibeGridClose)
				) {
					return false;
				}
			}

			if (sel.includes("[data-appya-vibe-grid-reopen]")) {
				if (
					!el.getAttribute("data-appya-vibe-grid-reopen") &&
					(!el.dataset || !el.dataset.appyaVibeGridReopen)
				) {
					return false;
				}
			}

			if (
				sel.includes("a[href]") ||
				(sel.startsWith("a") && sel.includes("[href]"))
			) {
				if (el.tagName !== "A") return false;
				const href = el.getAttribute("href") || el.href;
				if (!href) return false;
			}

			return true;
		};

		const splitSelectorParts = (sel) => {
			const parts = [];
			let current = "";
			let inBracket = false;
			let inQuote = false;
			let quoteChar = "";
			for (let i = 0; i < sel.length; i++) {
				const ch = sel[i];
				if (inQuote) {
					current += ch;
					if (ch === quoteChar) inQuote = false;
				} else if (ch === '"' || ch === "'") {
					inQuote = true;
					quoteChar = ch;
					current += ch;
				} else if (ch === "[") {
					inBracket = true;
					current += ch;
				} else if (ch === "]") {
					inBracket = false;
					current += ch;
				} else if (/\s/.test(ch)) {
					if (inBracket) {
						current += ch;
					} else {
						if (current.trim()) parts.push(current.trim());
						current = "";
					}
				} else {
					current += ch;
				}
			}
			if (current.trim()) parts.push(current.trim());
			return parts;
		};

		const testMatch = (el) => {
			for (const sel of selectors) {
				const parts = splitSelectorParts(sel);
				if (parts.length === 1) {
					if (testSingleMatch(el, parts[0])) return true;
				} else {
					if (!testSingleMatch(el, parts[parts.length - 1])) continue;
					let curr = el.parentNode;
					let partIdx = parts.length - 2;
					while (curr && partIdx >= 0) {
						if (testSingleMatch(curr, parts[partIdx])) {
							partIdx--;
						}
						curr = curr.parentNode;
					}
					if (partIdx < 0) return true;
				}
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
	let downloadProgress;
	let notifyDocumentMutation;

	beforeEach(() => {
		elementsById = new Map();
		dispatchedEvents = [];
		downloadProgress = null;
		notifyDocumentMutation = null;

		mockDoc = new MockElement("HTML");
		const body = new MockElement("BODY");
		mockDoc.appendChild(body);

		global.document = {
			createElement: (tag) => new MockElement(tag),
			getElementById: (id) => elementsById.get(id) || null,
			querySelector: (sel) => mockDoc.querySelector(sel),
			querySelectorAll: (sel) => mockDoc.querySelectorAll(sel),
			body: body,
			_registerElement: (id, el) => elementsById.set(id, el),
		};

		global.requestAnimationFrame = (cb) => {
			cb();
			return 0; // Synchronous fixture: no frame remains pending.
		};
		global.MutationObserver = class {
			constructor(callback) {
				this.callback = callback;
			}
			observe(target) {
				if (target === body && !notifyDocumentMutation) {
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

		downloadProgress({ jobId: "no-file", type: "single", trackId: "456", status: "completed" });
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

		window.location.pathname = "/users/user/playlists/1000";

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
		assert.equal(dispatchedEvents.length, 0);
		assert.equal(appYa.lastDownloadedCollection.type, "playlist");
		assert.equal(appYa.lastDownloadedCollection.id, "1000");
		// Requirement 2: Renderer MUST NOT send trackIds for collections!
		assert.equal(typeof appYa.lastDownloadedCollection.trackIds, "undefined");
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

		window.location.pathname = "/album/999";

		appYa.syncCollectionHeader();

		const btn = albumHeader.querySelector('[data-appya-download="album"]');
		assert.ok(btn, "Album download button must exist");
		assert.equal(btn.getAttribute("aria-label"), "Скачать альбом");

		await btn.click();
		assert.equal(dispatchedEvents.length, 0);
		assert.equal(appYa.lastDownloadedCollection.type, "album");
		assert.equal(appYa.lastDownloadedCollection.id, "999");
		// Requirement 2: Renderer MUST NOT send trackIds for collections!
		assert.equal(typeof appYa.lastDownloadedCollection.trackIds, "undefined");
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

		window.location.pathname = "/album/777";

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
		assert.equal(dispatchedEvents.length, 0);
		assert.equal(appYa.lastDownloadedCollection.type, "album");
		assert.equal(appYa.lastDownloadedCollection.id, "777");
		// Requirement 2: Renderer MUST NOT send trackIds for collections!
		assert.equal(typeof appYa.lastDownloadedCollection.trackIds, "undefined");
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

		window.location.pathname = "/users/user/playlists/3";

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
		assert.equal(dispatchedEvents.length, 0);
		assert.equal(appYa.lastDownloadedCollection.type, "playlist");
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

	test("Missing native stations show an empty state and leave no stale modal listeners", () => {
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

	test("Navbar: Settings item placed under Collection item and toggles active state", async () => {
		document.body.innerHTML = "";

		global.window.appYaDesktop.getAuthStatus = async () => ({
			authorized: true,
		});
		global.window.appYaDesktop.getSettings = async () => ({
			audioQuality: "lossless",
			downloadCount: 4,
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
