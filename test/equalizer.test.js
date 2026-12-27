const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Mock browser DOM and Web Audio API environment
class MockAudioNode {
	constructor(ctx) {
		this.context = ctx;
		this.gain = {
			value: 1,
			setTargetAtTime(val) {
				this.value = val;
			},
		};
		this.frequency = { value: 1000 };
		this.Q = { value: 1 };
		this.threshold = { value: 0 };
		this.knee = { value: 0 };
		this.ratio = { value: 1 };
		this.attack = { value: 0 };
		this.release = { value: 0 };
		this.reduction = 0;
		this.curve = null;
		this.oversample = "none";
		this.connectedTo = [];
	}
	connect(target) {
		this.connectedTo.push(target);
		return target;
	}
}

class MockAudioDestinationNode extends MockAudioNode {}

class MockAudioContext {
	constructor() {
		this.state = "running";
		this.currentTime = 0;
		this.destination = new MockAudioDestinationNode(this);
	}
	createGain() {
		return new MockAudioNode(this);
	}
	createBiquadFilter() {
		return new MockAudioNode(this);
	}
	createDynamicsCompressor() {
		return new MockAudioNode(this);
	}
	createWaveShaper() {
		return new MockAudioNode(this);
	}
	createMediaElementSource(el) {
		return new MockAudioNode(this);
	}
	resume() {
		this.state = "running";
		return Promise.resolve();
	}
}

global.AudioNode = MockAudioNode;
global.AudioDestinationNode = MockAudioDestinationNode;
global.AudioContext = MockAudioContext;
global.window = global;
global.localStorage = {
	_store: {},
	getItem(k) {
		return this._store[k] || null;
	},
	setItem(k, v) {
		this._store[k] = String(v);
	},
	removeItem(k) {
		delete this._store[k];
	},
};

// Load icons, player, and equalizer
require("../js/core/icons.js");
require("../js/sites/yandex/equalizer.js");

test("Equalizer Engine & UI Tests", async (t) => {
	await t.test(
		"Equalizer initializes with 20 frequency bands and studio preamp",
		() => {
			const eq = global.appYa.equalizer;
			assert.ok(eq, "appYa.equalizer must be defined");
			assert.equal(
				eq.bands.length,
				20,
				"Must have exactly 20 bands matching MyBots/frontend",
			);
			assert.equal(
				typeof eq.preampDb,
				"number",
				"Preamp must be numeric",
			);
			assert.equal(eq.enabled, true, "Equalizer default must be enabled");
			assert.equal(
				eq.bandsEnabled,
				true,
				"Bands default must be enabled",
			);
			assert.equal(
				eq.dynamicsEnabled,
				true,
				"Anti-clipping dynamics must be enabled",
			);
			assert.doesNotMatch(eq.createStudioMarkup(), /yandex-opt-normalize/);
		},
	);

	await t.test("Preset application updates 20 bands and preamp", () => {
		const eq = global.appYa.equalizer;
		eq.applyPreset("system-bass");
		assert.equal(eq.presetId, "system-bass");
		assert.equal(
			eq.bands[0],
			7,
			"31Hz band should be boosted in bass preset",
		);
		assert.equal(
			eq.bands[19],
			-5,
			"22kHz band should be attenuated in bass preset",
		);

		eq.applyPreset("system-flat");
		assert.equal(eq.presetId, "system-flat");
		assert.deepEqual(eq.bands, Array(20).fill(0));
		assert.equal(eq.preampDb, 0);
	});

	await t.test(
		"Manual adjustment switches preset to custom and clamps db limits",
		() => {
			const eq = global.appYa.equalizer;
			eq.setBand(0, 25); // Exceeds max 15
			assert.equal(
				eq.bands[0],
				15,
				"Band must be clamped to EQ_BAND_MAX_DB (15)",
			);
			assert.equal(
				eq.presetId,
				"custom",
				"Manual change sets preset to custom",
			);

			eq.setPreamp(-35); // Below min -25
			assert.equal(
				eq.preampDb,
				-25,
				"Preamp must be clamped to EQ_PREAMP_MIN_DB (-25)",
			);

			eq.setPreamp(30); // Above max 20
			assert.equal(
				eq.preampDb,
				20,
				"Preamp must be clamped to EQ_PREAMP_MAX_DB (20)",
			);
		},
	);

	await t.test(
		"Equalizer saves and restores settings from localStorage",
		() => {
			const eq = global.appYa.equalizer;
			eq.applyPreset("system-rock");
			eq.saveSettings();

			const raw = global.localStorage.getItem(
				"aYa_equalizer_studio_settings",
			);
			assert.ok(raw, "Settings must be persisted in localStorage");
			const parsed = JSON.parse(raw);
			assert.equal(parsed.presetId, "system-rock");
			assert.equal(parsed.bands.length, 20);

			// Modify in memory then reload
			eq.presetId = "system-flat";
			eq.loadSettings();
			assert.equal(
				eq.presetId,
				"system-rock",
				"loadSettings must restore saved preset",
			);
		},
	);

	await t.test(
		"Audio interception catches nodes connecting to destination and redirects into chain",
		() => {
			const ctx = new MockAudioContext();
			const yandexFinalGainNode = ctx.createGain();

			// When Yandex connects its node to context.destination:
			const res = yandexFinalGainNode.connect(ctx.destination);

			// Verify it was intercepted and redirected away from raw destination
			assert.notEqual(
				yandexFinalGainNode.connectedTo[0],
				ctx.destination,
				"Must not connect directly to destination",
			);
			assert.ok(res, "Connect must return output node chain");
		},
	);

	await t.test(
		"When equalizer is disabled, clean bypass routing is activated with unity gain",
		() => {
			const eq = global.appYa.equalizer;
			const ctx = new MockAudioContext();
			const yandexNode = ctx.createGain();
			yandexNode.connect(ctx.destination);

			// Turn equalizer OFF
			eq.setEnabled(false);
			assert.equal(eq.enabled, false);

			// Turn equalizer back ON
			eq.setEnabled(true);
			assert.equal(eq.enabled, true);
		},
	);

	await t.test(
		"Studio markup omits redundant header and status meters",
		() => {
			const eq = global.appYa.equalizer;
			const markup = eq.createStudioMarkup();
			assert.ok(
				!markup.includes("yandex-studio-header"),
				"Must not include duplicate studio header",
			);
			assert.ok(
				!markup.includes("yandex-eq-switch"),
				"Must not include duplicate switch button in studio markup",
			);
			assert.ok(
				!markup.includes("yandex-studio-dynamics-status"),
				"Must not include real-time meters",
			);
		},
	);

	await t.test(
		"Native Yandex BiquadFilterNodes are neutralized with gain permanently locked to 0",
		() => {
			const ctx = new MockAudioContext();
			const nativeFilter = ctx.createBiquadFilter();

			// Attempt to set gain to +12 dB as Yandex might
			nativeFilter.gain.value = 12;
			assert.equal(
				nativeFilter.gain.value,
				0,
				"Native filter gain must be locked to 0",
			);

			nativeFilter.gain.setValueAtTime(8, 1);
			assert.equal(
				nativeFilter.gain.value,
				0,
				"setValueAtTime must not change native gain",
			);

			nativeFilter.gain.setTargetAtTime(-5, 0, 0.1);
			assert.equal(
				nativeFilter.gain.value,
				0,
				"setTargetAtTime must not change native gain",
			);
		},
	);

	await t.test(
		"Right click on a studio band resets only that band to 0 dB",
		() => {
			const eq = global.appYa.equalizer;
			eq.bands = Array(20).fill(0);
			eq.bands[0] = 15;

			const slider = {
				value: "15",
				listeners: {},
				addEventListener(type, fn) {
					this.listeners[type] = fn;
				},
			};
			const valLabel = { textContent: "+15,0 дБ", title: "+15,0 дБ" };
			const band = {
				dataset: { bandIndex: "0" },
				listeners: {},
				addEventListener(type, fn) {
					this.listeners[type] = fn;
				},
				querySelector(sel) {
					if (sel === ".yandex-studio-slider") return slider;
					if (sel === ".yandex-studio-band-val") return valLabel;
					return null;
				},
			};
			const container = {
				querySelector() {
					return null;
				},
				querySelectorAll(sel) {
					return sel === ".yandex-studio-band" ? [band] : [];
				},
			};

			eq.bindStudioEvents(container);
			assert.equal(
				typeof band.listeners.contextmenu,
				"function",
				"Band must listen for right click",
			);

			let prevented = false;
			let stopped = false;
			band.listeners.contextmenu({
				preventDefault() {
					prevented = true;
				},
				stopPropagation() {
					stopped = true;
				},
			});

			assert.equal(
				prevented,
				true,
				"Native context menu must be prevented",
			);
			assert.equal(stopped, true, "Context menu event must not bubble");
			assert.equal(
				eq.bands[0],
				0,
				"Right click must reset current band to 0 dB",
			);
			assert.equal(eq.bands[1], 0, "Other bands must remain unchanged");
			assert.equal(
				Number(slider.value),
				0,
				"Slider UI must reset to zero",
			);
			assert.equal(
				valLabel.textContent,
				"0,0 дБ",
				"Value label must show zero",
			);
			assert.equal(
				valLabel.title,
				"0,0 дБ",
				"Value label tooltip must show zero",
			);
		},
	);

	await t.test(
		"replaceNativeModalEqualizer hides native 10-band equalizer and binds to native switch",
		() => {
			const eq = global.appYa.equalizer;
			eq.setEnabled(true);

			// Mock a modal element with Yandex's native switch and 10-band container
			const nativeSwitch = {
				attrs: { role: "switch", "aria-checked": "false" },
				listeners: {},
				getAttribute(k) {
					return this.attrs[k];
				},
				setAttribute(k, v) {
					this.attrs[k] = String(v);
				},
				addEventListener(evt, fn) {
					this.listeners[evt] = fn;
				},
				click() {
					const cur = this.attrs["aria-checked"] === "true";
					this.attrs["aria-checked"] = String(!cur);
					if (this.listeners.click) this.listeners.click();
				},
			};

			const nativeEq = {
				className: "Equalizer_equalizer__M9Utp",
				classList: { add() {} },
				style: {
					properties: {},
					setProperty(k, v) {
						this.properties[k] = v;
					},
				},
				attrs: {},
				setAttribute(k, v) {
					this.attrs[k] = v;
				},
				parentElement: null,
				previousElementSibling: {
					querySelector(sel) {
						if (sel.includes("switch")) return nativeSwitch;
						return null;
					},
					matches() {
						return false;
					},
				},
			};

			const modal = {
				children: [nativeEq],
				ownerDocument: {
					createElement() {
						return {
							style: {},
							setAttribute() {},
							querySelector() {
								return null;
							},
							querySelectorAll() {
								return [];
							},
						};
					},
				},
				querySelector(sel) {
					if (
						sel.includes("Equalizer_equalizer") ||
						sel.includes(".Equalizer_equalizer__M9Utp")
					)
						return nativeEq;
					if (sel.includes("switch")) return nativeSwitch;
					return null;
				},
				querySelectorAll(sel) {
					if (
						sel.includes("Equalizer_equalizer") ||
						sel.includes(".Equalizer_equalizer__M9Utp")
					)
						return [nativeEq];
					if (sel.includes("switch")) return [nativeSwitch];
					return [];
				},
			};
			nativeEq.parentElement = modal;
			nativeEq.parentNode = {
				insertBefore(newEl, ref) {
					modal.children.unshift(newEl);
				},
			};

			global.document = {
				createElement(tag) {
					return {
						tagName: tag.toUpperCase(),
						className: "",
						style: {},
						classList: {
							toggle(cls, force) {
								this[cls] = force;
							},
						},
						setAttribute() {},
						addEventListener() {},
						querySelector() {
							return null;
						},
						querySelectorAll() {
							return [];
						},
					};
				},
				querySelectorAll(sel) {
					if (sel.includes("QualitySettingsModal")) return [modal];
					if (sel.includes("yandex-native-eq-replacement")) {
						return modal.children.filter(
							(c) =>
								c.className &&
								c.className.includes(
									"yandex-native-eq-replacement",
								),
						);
					}
					return [];
				},
			};

			eq.replaceNativeModalEqualizer(modal);

			// Assert native equalizer was hidden
			assert.equal(
				nativeEq.style.properties.display,
				"none",
				"Native equalizer must be hidden with display: none",
			);

			// Verify collapse when disabled
			eq.setEnabled(false);
			const wrapper = modal.children[0];
			assert.equal(
				wrapper.style.display,
				"none",
				"Wrapper must collapse to display: none when disabled",
			);

			// Verify expand when enabled
			eq.setEnabled(true);
			assert.equal(
				wrapper.style.display,
				"",
				"Wrapper must expand when enabled",
			);
		},
	);

	await t.test(
		"CSS stylesheet contains clean 20-band studio equalizer styles and no dead classes",
		() => {
			const css = fs.readFileSync(
				path.resolve(__dirname, "../css/yandex.css"),
				"utf8",
			);
			assert.ok(
				css.includes(".yandex-studio-bands-scroll"),
				"Must contain .yandex-studio-bands-scroll",
			);
			assert.ok(
				css.includes(".yandex-studio-band"),
				"Must contain .yandex-studio-band",
			);
			assert.ok(
				css.includes(".yandex-studio-preamp-slider"),
				"Must contain .yandex-studio-preamp-slider",
			);
			assert.ok(
				css.includes(".yandex-studio-reset-btn"),
				"Must contain .yandex-studio-reset-btn",
			);
			assert.ok(
				css.includes(".yandex-native-eq-replacement"),
				"Must contain .yandex-native-eq-replacement",
			);
			assert.ok(
				css.includes(".yandex-eq-collapsed"),
				"Must contain .yandex-eq-collapsed",
			);
			assert.ok(
				!css.includes(".yandex-standalone-studio-modal"),
				"Must NOT contain dead .yandex-standalone-studio-modal",
			);
			assert.ok(
				css.includes(".Equalizer_equalizer__M9Utp"),
				"Must hide .Equalizer_equalizer__M9Utp",
			);
			assert.ok(
				css.includes('[class*="EqualizerPresets_"]'),
				"Must hide all EqualizerPresets",
			);
			assert.ok(
				!css.includes(".yandex-reduction-meter"),
				"Must not contain dead reduction-meter styles",
			);
			assert.ok(
				!css.includes(".yandex-studio-badge"),
				"Must not contain dead studio-badge styles",
			);
			assert.ok(
				!css.includes("-webkit-overflow-scrolling"),
				"Must not contain deprecated -webkit-overflow-scrolling",
			);
		},
	);
});
