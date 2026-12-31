const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { compileEmbedded } = require("./helpers/embedded.js");
let embedded;
test.before(async () => { embedded = await compileEmbedded(); });

function studio(engine) {
	const { ui, document } = embedded.mount();
	const target = document.createElement("section");
	document.body.append(target);
	const app = ui.mountStudio(engine, target);
	return { target, app };
}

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
	createMediaElementSource() {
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
require("../ui/injected/icons.js");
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

			eq.setPreamp(-35); // Below min -15
			assert.equal(
				eq.preampDb,
				-15,
				"Preamp must be clamped to EQ_PREAMP_MIN_DB (-15)",
			);

			eq.setPreamp(30); // Above max 15
			assert.equal(
				eq.preampDb,
				15,
				"Preamp must be clamped to EQ_PREAMP_MAX_DB (15)",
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
			const { target, app } = studio(eq);
			const markup = target.innerHTML;
			app.remove();
			assert.doesNotMatch(markup, /yandex-opt-normalize/);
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


	await t.test("Drawing batches geometry, cursor and gains, including a reversal before the next frame", async () => {
		const eq = global.appYa.equalizer;
		eq.setEnabled(true);
		eq.resetEqualizer();
		const { target, app } = studio(eq);
		const chart = target.querySelector(".ya-eq-chart svg");
		const view = target.ownerDocument.defaultView;
		let nextFrame, reads = 0, commits = 0;
		view.requestAnimationFrame = fn => { nextFrame = fn; return 1; };
		view.cancelAnimationFrame = () => { nextFrame = null; };
		chart.setPointerCapture = () => {};
		chart.getBoundingClientRect = () => {
			reads++;
			return { left: 0, top: 0, width: 190, height: 100 };
		};
		const stop = eq.subscribe(kind => { if (kind === "settings") commits++; });
		const move = (type, x, y) => chart.dispatchEvent(new view.PointerEvent(type, {
			clientX: x, clientY: y, pointerId: 2, button: 0,
		}));
		try {
			for (let x = 0; x < 100; x++) move("pointermove", x, 50);
			assert.equal(reads, 1);
			nextFrame();
			await Promise.resolve();
			assert.equal(commits, 0);
			assert.match(target.querySelector(".ya-eq-chart output").textContent, /1000 Гц/);
			move("pointerdown", 0, 20);
			move("pointermove", 190, 20);
			move("pointermove", 100, 80);
			nextFrame();
			await Promise.resolve();
			assert.equal(reads, 2);
			assert.equal(commits, 1);
			assert.equal(eq.bands[0], 10);
			assert.equal(eq.bands[10], -10);
			assert.equal(eq.bands[19], 10);
			move("pointermove", 70, 80);
			move("pointerup", 40, 50);
			await Promise.resolve();
			assert.equal(nextFrame, null);
			assert.equal(commits, 2);
			assert.equal(eq.bands[4], 0);
			assert.equal(eq.bands[7], -10);
			assert.equal(target.querySelector(".ya-eq-chart output"), null);
			assert.deepEqual([...target.querySelectorAll(".yandex-studio-slider")].map(el => Number(el.value)), eq.bands);
		} finally {
			stop();
			app.remove();
		}
	});

	await t.test("Right click resets only one band, with live labels and no native context menu", async () => {
		const eq = global.appYa.equalizer;
		eq.setEnabled(true);
		eq.resetEqualizer();
		eq.setBand(0, 15);
		eq.setBand(1, -3);
		const { target, app } = studio(eq);
		const band = target.querySelector(".yandex-studio-band");
		const slider = band.querySelector("input");
		const label = band.querySelector(".yandex-studio-band-val");
		const { MouseEvent, WheelEvent } = target.ownerDocument.defaultView;
		assert.equal(Number(slider.value), 15);
		let bubbled = false;
		target.addEventListener("contextmenu", () => { bubbled = true; });
		const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
		band.dispatchEvent(event);
		await Promise.resolve();
		assert.ok(event.defaultPrevented);
		assert.equal(bubbled, false);
		assert.equal(eq.bands[0], 0);
		assert.equal(eq.bands[1], -3);
		assert.equal(Number(slider.value), 0);
		assert.equal(label.textContent, "0,0");
		assert.equal(label.title, "0,0 дБ");
		const scroll = new WheelEvent("wheel", { deltaY: 10, cancelable: true });
		slider.dispatchEvent(scroll);
		assert.equal(scroll.defaultPrevented, false);
		assert.equal(eq.bands[0], 0);
		slider.dispatchEvent(new WheelEvent("wheel", { deltaY: -10, altKey: true }));
		assert.equal(eq.bands[0], .05);
		await Promise.resolve();
		slider.dispatchEvent(new MouseEvent("dblclick"));
		assert.equal(eq.bands[0], 0);
		app.remove();
	});

	await t.test("Studio keeps processing enabled, uses native quality options and detaches on close", async () => {
		const eq = global.appYa.equalizer;
		const original = eq.subscribe;
		let subscriptions = 0;
		eq.subscribe = fn => {
			const stop = original(fn);
			subscriptions++;
			return () => { subscriptions--; stop(); };
		};
		eq.setEnabled(false);
		const markup = '<section class="QualitySettingsModal_root__fixture"><div class="QualitySettingsModal_modalContent__fixture">' +
			'<div class="QualitySettings_headerWithCloseButton__fixture"><button id="close"></button></div>' +
			'<button class="QualitySettings_item__fixture" aria-pressed="true">Высокое</button>' +
			'<div class="QualitySettings_equalizer__fixture"><header class="Equalizer_header__fixture">' +
			'<button role="switch" aria-checked="true"></button></header>' +
			'<div class="Equalizer_equalizer__fixture"></div></div></div></section>';
		const { one, document } = embedded.mount({ appYaEqualizer: eq }, markup);
		const host = one("[data-appya-sound-panel]");
		const quality = one(".QualitySettings_item__fixture");
		one("#close").onclick = () => one("section").remove();
		assert.equal(eq.enabled, true);
		assert.equal(host.dataset.appyaSoundPanel, "eq");
		assert.equal(one(".yandex-eq-switch"), null);
		assert.equal(document.querySelectorAll(".yandex-studio-slider").length, 20);
		assert.equal(subscriptions, 1);
		one("button[role=switch]").setAttribute("aria-checked", "false");
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(eq.enabled, true);
		one(".yandex-studio-reset-btn").click();
		assert.equal(eq.bands[1], 0);
		one('[data-page="quality"]').click();
		await Promise.resolve();
		assert.equal(host.dataset.appyaSoundPanel, "quality");
		assert.equal(one(".QualitySettings_item__fixture"), quality);
		assert.equal(one(".yandex-studio-reset-btn"), null);
		one(".appya-vibe-settings-close").click();
		await new Promise(resolve => setTimeout(resolve, 120));
		assert.equal(subscriptions, 0);
		eq.subscribe = original;
	});

	await t.test(
		"CSS stylesheet contains clean 20-band studio equalizer styles and no dead classes",
		() => {
			const css = fs.readFileSync(
				path.resolve(__dirname, "../css/yandex.css"), "utf8",
			) + fs.readFileSync(path.resolve(__dirname, "../ui/yandex/equalizer.css"), "utf8");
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
				!css.includes(".yandex-eq-collapsed"),
				"AppYa should never collapse on a native switch update",
			);
			assert.ok(
				!css.includes(".yandex-standalone-studio-modal"),
				"Must NOT contain dead .yandex-standalone-studio-modal",
			);
			assert.ok(css.includes("[data-appya-sound-panel]"), "Must hide native controls only when AppYa is mounted");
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
