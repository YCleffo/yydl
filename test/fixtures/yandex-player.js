function dataKey(name) {
	return name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

// DOM simulation for unit testing UI insertion, classes, and sync behavior
class MockElement {
	constructor(tagName, props = {}) {
		this.tagName = tagName.toUpperCase();
		this.className = props.className || "";
		this.id = props.id || "";
		this.nodeType = 1;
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
			removeProperty: (prop) => { delete this.style[prop]; },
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

		for (const [name, value] of Object.entries(props.attributes || {})) this.setAttribute(name, value);
		if (props.href) this.setAttribute("href", props.href);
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

	get nodeValue() {
		return this.nodeType === 3 ? this.textContent : null;
	}

	set nodeValue(value) {
		if (this.nodeType === 3) this.textContent = value;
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
		if (name.startsWith("data-")) return this.dataset[dataKey(name)] ?? null;
		return this.attributes.get(name) ?? null;
	}

	setAttribute(name, val) {
		this.attributes.set(name, String(val));
		if (name.startsWith("data-")) this.dataset[dataKey(name)] = String(val);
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
		if (name.startsWith("data-")) delete this.dataset[dataKey(name)];
	}

	append(...nodes) {
		for (const node of nodes) {
			if (typeof node === "string") {
				const text = new MockElement("span");
				text.nodeType = 3;
				text.textContent = node;
				this.appendChild(text);
			} else this.appendChild(node);
		}
	}

	appendChild(child) {
		if (this._textContent === "") delete this._textContent;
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
			await h({ stopPropagation() {}, preventDefault() {} });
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
			if (sel.includes(":not([data-appya-download])") && el.dataset.appyaDownload) return false;
			sel = sel.replace(":not([data-appya-download])", "");
			const id = sel.match(/#([a-zA-Z0-9_-]+)/);
			if (id && el.id !== id[1]) return false;
			const tagMatch = sel.match(/^([a-zA-Z0-9_\-]+)/);
			if (tagMatch) {
				const expectedTag = tagMatch[1].toUpperCase();
				if (el.tagName !== expectedTag) return false;
			}


			if (sel.includes(":not(:disabled)") && el.disabled) return false;
			for (const [, name] of sel.matchAll(/\.([a-zA-Z0-9_-]+)/g))
				if (!el.classList.contains(name)) return false;
			for (const [, name, partial, value, insensitive] of sel.matchAll(/\[([\w-]+)(?:(\*?)="([^"]*)"(\s+i)?)?\]/g)) {
				const actual = name === "class" ? el.className : el.getAttribute(name);
				if (actual == null) return false;
				if (value === undefined) continue;
				const ignoreCase = insensitive?.trim() === "i";
				const left = ignoreCase ? actual.toLowerCase() : actual;
				const right = ignoreCase ? value.toLowerCase() : value;
				if (partial ? !left.includes(right) : left !== right) return false;
			}
			const hrefMatch = sel.match(/\[xlink\\:href\*="([^"]+)"\]/);
			if (hrefMatch && !el.getAttribute("xlink:href")?.includes(hrefMatch[1])) return false;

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
		const [, isClosing, tagName, attrString, isSelfClosing, text] =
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
function setupPlayerDom() {
	const elementsById = new Map();
	const mockDoc = new MockElement("HTML");
	const body = new MockElement("BODY");
	mockDoc.appendChild(body);
	global.document = {
		createElement: (tag) => new MockElement(tag),
		createElementNS: (_ns, tag) => new MockElement(tag),
		createTextNode: (text) => Object.assign(new MockElement("#text"), { nodeType: 3, textContent: text }),
		createComment: () => Object.assign(new MockElement("#comment"), { nodeType: 8 }),
		getElementById: (id) => elementsById.get(id) || null,
		querySelector: (sel) => mockDoc.querySelector(sel),
		querySelectorAll: (sel) => mockDoc.querySelectorAll(sel),
		addEventListener: () => {},
		removeEventListener: () => {},
		body,
		_registerElement: (id, el) => elementsById.set(id, el),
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
	return mockDoc;
}

module.exports = { MockElement, setupPlayerDom };
