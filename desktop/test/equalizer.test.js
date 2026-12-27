"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const script = fs.readFileSync(
	path.join(__dirname, "../../js/sites/yandex/equalizer.js"),
	"utf8",
);

function loadEqualizer(storage = new Map(), document = undefined, { worklet = false, failModule = false } = {}) {
	let Processor;
	const param = () => ({
		value: 0,
		setTargetAtTime(value) {
			this.value = value;
		},
	});
	class AudioNode {
		constructor(context) {
			this.context = context;
			this.connections = [];
		}
		connect(destination) {
			this.connections.push(destination);
			return destination;
		}
		disconnect(destination) {
			this.connections = destination ? this.connections.filter((node) => node !== destination) : [];
		}
	}
	class AudioContext {
		constructor() {
			this.currentTime = 0;
			this.sampleRate = 48000;
			this.state = "running";
			this.destination = new AudioNode(this);
			this.createdCompressors = 0;
			this.createdWaveShapers = 0;
			if (worklet) this.audioWorklet = {
				addModule: async (url) => {
					if (failModule) throw new Error("Module blocked");
					const { resolveObjectURL } = require("node:buffer");
					vm.runInNewContext(await resolveObjectURL(url).text(), {
						sampleRate: this.sampleRate,
						AudioWorkletProcessor: class { constructor() { this.port = { postMessage() {} }; } },
						registerProcessor(_name, ctor) { Processor = ctor; },
					});
				},
			};
		}
		createGain() {
			return Object.assign(new AudioNode(this), { gain: param() });
		}
		createBiquadFilter() {
			return Object.assign(new AudioNode(this), {
				frequency: param(),
				Q: param(),
				gain: param(),
			});
		}
		createDynamicsCompressor() {
			this.createdCompressors++;
			return Object.assign(new AudioNode(this), {
				threshold: param(),
				knee: param(),
				ratio: param(),
				attack: param(),
				release: param(),
			});
		}
		createWaveShaper() {
			this.createdWaveShapers++;
			return new AudioNode(this);
		}
		createMediaElementSource() {
			return new AudioNode(this);
		}
	}
	class AudioWorkletNode extends AudioNode {
		constructor(context) {
			super(context);
			this.parameters = new Map([["enabled", param()]]);
			this.port = {};
			this.processor = new Processor();
			this.processor.port.postMessage = (data) => this.port.onmessage?.({ data });
		}
	}
	const context = vm.createContext({
		AudioNode,
		AudioContext,
		Float32Array,
		AudioWorkletNode,
		URL,
		Blob,
		setTimeout,
		document,
		localStorage: {
			getItem: (key) => storage.get(key) || null,
			setItem: (key, value) => storage.set(key, value),
		},
	});
	vm.runInContext(script, context);
	return { eq: context.appYaEqualizer, AudioContext, storage };
}

test("desktop equalizer keeps the extension's 20 bands, presets and saved controls", () => {
	const { eq, storage } = loadEqualizer();
	assert.equal(eq.frequencies.length, 20);
	assert.equal(
		(eq.createStudioMarkup().match(/data-band-index=/g) || []).length,
		20,
	);
	assert.ok(eq.presets.some((preset) => preset.id === "system-bass"));
	eq.saveCustomPreset("<script>alert(1)</script>");
	const menu = { innerHTML: "", querySelectorAll: () => [] };
	eq.renderPresetMenuItems(menu);
	assert.ok(!menu.innerHTML.includes("<script>"));
	eq.setBand(3, 40);
	assert.equal(eq.bands[3], 15);
	eq.setPreamp(-8);
	eq.setDynamicsEnabled(false);
	const reloaded = loadEqualizer(storage).eq;
	assert.equal(reloaded.bands[3], 15);
	assert.equal(reloaded.preampDb, -8);
	assert.equal(reloaded.dynamicsEnabled, false);
});

test("desktop settings open and close the extension styled equalizer panel", () => {
	let overlay = null;
	const closeButton = {
		addEventListener(_event, handler) {
			this.handler = handler;
		},
		focus() {},
	};
	const document = {
		body: {
			appendChild(node) {
				overlay = node;
			},
		},
		querySelector(selector) {
			return selector === ".appya-vibe-settings-overlay" ? overlay : null;
		},
		querySelectorAll() {
			return [];
		},
		createElement() {
			return {
				querySelector(selector) {
					return selector === ".appya-vibe-settings-close"
						? closeButton
						: null;
				},
				querySelectorAll() {
					return [];
				},
				setAttribute() {},
				appendChild(child) {
					this.child = child;
				},
				addEventListener() {},
				remove() {
					overlay = null;
				},
			};
		},
		addEventListener() {},
		removeEventListener() {},
	};
	const { eq } = loadEqualizer(new Map(), document);
	eq.toggleDesktopModal();
	assert.ok(overlay);
	assert.match(overlay.child.innerHTML, /yandex-studio-bands-track/);
	closeButton.handler();
	assert.equal(overlay, null);
});

test("desktop equalizer inserts the DSP chain into WebAudio playback", () => {
	const { eq, AudioContext } = loadEqualizer();
	const context = new AudioContext();
	const source = context.createMediaElementSource({});
	assert.equal(source.connect(context.destination), context.destination);
	const input = source.connections[0];
	assert.notEqual(input, context.destination);
	const output = eq.getPlaybackOutput();
	assert.equal(output.context, context);
	assert.equal(output.connections[0].connections[0], context.destination);
	context.state = "closed";
	assert.equal(eq.getPlaybackOutput(), null);
	context.state = "running";
	const preamp = input.connections[1];
	const firstBand = preamp.connections[0];
	assert.equal(firstBand.type, "peaking");
	eq.setBand(0, 6);
	assert.equal(firstBand.gain.value, 6);
	eq.setEnabled(false);
	assert.equal(firstBand.gain.value, 0);
});


test("the wallpaper follows the playing element instead of the last preloaded one", () => {
	const { eq, AudioContext } = loadEqualizer();
	const first = { paused: false };
	const second = { paused: true };
	const contexts = [first, second].map((audio) => {
		const context = new AudioContext();
		context.createMediaElementSource(audio).connect(context.destination);
		return context;
	});
	assert.equal(eq.getPlaybackOutput().context, contexts[0]);
	assert.equal(eq.getPlaybackOutput(second).context, contexts[1]);
	first.paused = true;
	second.paused = false;
	assert.equal(eq.getPlaybackOutput().context, contexts[1]);
});

test("boosting bass and manual preamp never triggers static volume cancellation", () => {
	const { eq, AudioContext } = loadEqualizer();
	const context = new AudioContext();
	const source = context.createMediaElementSource({});
	source.connect(context.destination);
	assert.equal(eq.effectivePreampDb, 0, "flat EQ should remain bit-transparent in gain");
	for (let i = 0; i < 3; i++) eq.setBand(i, 15);
	eq.setPreamp(15.1);
	const meta = eq.getAudioProtectionStatus(context.sampleRate);
	assert.ok(meta.peakBoostDb >= 15 && meta.peakBoostDb < 25, "half-octave bands avoid excessive overlap");
	assert.equal(meta.effectivePreampDb, 15.1);
	assert.equal(meta.safetyCompDb, 0);
	assert.ok(Math.abs(eq.effectivePreampDb - meta.effectivePreampDb) < 1e-8);
	const preamp = source.connections[0].connections[1];
	assert.ok(Math.abs(preamp.gain.value - Math.pow(10, 15.1 / 20)) < 1e-8);
	assert.doesNotMatch(eq.createStudioMarkup(), /yandex-opt-normalize|Фактический Preamp/);
	assert.match(eq.createStudioMarkup(), /Защита от перегруза/);
});

test("no boost means no accidental volume penalty; bypass switches are respected", () => {
	const { eq, AudioContext } = loadEqualizer();
	const context = new AudioContext();
	context.createMediaElementSource({}).connect(context.destination);
	eq.setBand(4, -12);
	assert.equal(eq.effectivePreampDb, 0);
	eq.resetEqualizer();
	eq.setPreamp(12);
	assert.equal(eq.effectivePreampDb, 12, "limiter never overwrites manual preamp");
	eq.setDynamicsEnabled(false);
	assert.equal(eq.effectivePreampDb, 12, "explicitly disabled protections are bypassed");
});

test("native fallback retains a connected output and an independent protection switch", () => {
	const { eq, AudioContext } = loadEqualizer();
	const context = new AudioContext();
	const source = context.createMediaElementSource({});
	source.connect(context.destination);
	assert.equal(context.createdCompressors, 1);
	assert.equal(context.createdWaveShapers, 0);
	const input = source.connections[0];
	let node = input.connections[1]; // preamp
	for (let i = 0; i < 24; i++) node = node.connections[0]; // 20 bands + volume + mix + output + limiter
	assert.equal(node.release.value, 0.1);
	assert.equal(node.attack.value, 0);
	assert.equal(node.ratio.value, 20);
	eq.setDynamicsEnabled(false);
	assert.equal(node.ratio.value, 1);
	eq.setDynamicsEnabled(true);
	assert.equal(node.ratio.value, 20);
});

test("old normalization settings migrate to one protection without changing user gains", () => {
	for (const [dynamicsEnabled, normalizeEnabled] of [[false, true], [true, false], [false, false]]) {
		const storage = new Map([["aYa_equalizer_studio_settings", JSON.stringify({
			dynamicsEnabled, normalizeEnabled, preampDb: 15.1, bands: Array(20).fill(3),
		})]]);
		const { eq } = loadEqualizer(storage);
		assert.equal(eq.dynamicsEnabled, dynamicsEnabled || normalizeEnabled);
		assert.equal(eq.effectivePreampDb, 15.1);
		eq.setPreamp(4);
		const saved = JSON.parse(storage.get("aYa_equalizer_studio_settings"));
		assert.equal(saved.settingsVersion, 2);
		assert.equal("normalizeEnabled" in saved, false);
		assert.equal(loadEqualizer(storage).eq.dynamicsEnabled, dynamicsEnabled || normalizeEnabled);
	}
});

async function loadWorklet() {
	const { eq, AudioContext } = loadEqualizer(new Map(), undefined, { worklet: true });
	const context = new AudioContext();
	const source = context.createMediaElementSource({});
	source.connect(context.destination);
	await eq.whenAudioReady();
	const output = source.connections[0].connections[0].connections[0];
	const node = output.connections[0];
	assert.ok(node.processor, "real worklet replaces native fallback");
	return { eq, node, output };
}

function renderLimiter(node, channels) {
	const result = channels.map((samples) => new Float32Array(samples.length));
	for (let offset = 0; offset < channels[0].length; offset += 128) {
		const end = Math.min(offset + 128, channels[0].length);
		const inputs = channels.map((samples) => samples.subarray(offset, end));
		const outputs = result.map((samples) => samples.subarray(offset, end));
		node.processor.process([inputs], [outputs], { enabled: [node.parameters.get("enabled").value] });
	}
	return result;
}

test("look-ahead limiter leaves quiet samples unchanged and links stereo peak reduction", async () => {
	const { eq, node } = await loadWorklet();
	const left = Float32Array.from({ length: 48000 }, (_, i) => (i < 16000 ? 0.1 : 4) * Math.sin(i * 0.1));
	const right = left.map((value) => value * 0.25);
	const [l, r] = renderLimiter(node, [left, right]);
	const ceiling = Math.pow(10, -1 / 20);
	for (let i = 1000; i < l.length; i++) {
		assert.ok(Number.isFinite(l[i]) && Math.abs(l[i]) <= ceiling + 1e-7);
		assert.ok(Math.abs(l[i] * 0.25 - r[i]) < 1e-7, "stereo balance stays unchanged");
		if (i < 15000) assert.equal(l[i], left[i - 240], "no makeup gain below ceiling");
	}
	assert.match(eq.getProtectionLabel(), /Сдерживание пиков/);
});

test("isolated impulses are bounded; protection bypass and EQ bypass stay independent", async () => {
	const { eq, node } = await loadWorklet();
	const input = new Float32Array(6000);
	input[2000] = 100;
	let result = renderLimiter(node, [input, input])[0];
	assert.ok(Math.abs(result[2240] - Math.pow(10, -1 / 20)) < 1e-7);
	eq.setDynamicsEnabled(false);
	result = renderLimiter(node, [input, input])[0];
	assert.equal(result[2240], 100);
	eq.setDynamicsEnabled(true);
	eq.setEnabled(false);
	result = renderLimiter(node, [input, input])[0];
	assert.equal(result[2240], 100);
});

test("worklet load failure keeps fallback audio connected and reports its status", async () => {
	const { eq, AudioContext } = loadEqualizer(new Map(), undefined, { worklet: true, failModule: true });
	const context = new AudioContext();
	context.createMediaElementSource({}).connect(context.destination);
	await eq.whenAudioReady();
	assert.match(eq.getProtectionLabel(), /резервный режим/);
	eq.setPreamp(6);
	assert.equal(eq.effectivePreampDb, 6);
});

test("a worklet runtime error restores the native output instead of leaving silent audio", async () => {
	const { eq, node, output } = await loadWorklet();
	node.onprocessorerror();
	assert.match(eq.getProtectionLabel(), /резервный режим/);
	assert.equal(node.connections.length, 0);
	const fallback = output.connections[0];
	assert.equal(output.connections.length, 1);
	assert.equal(fallback.connections[0], node.context.destination);
	// Exercise protection controls after falling back, too.
	eq.setDynamicsEnabled(false);
	assert.equal(eq.dynamicsEnabled, false);
	assert.equal(fallback.ratio.value, 1);
});

test("sample-rate-aware headroom handles EQ bands close to Nyquist", () => {
	const { eq } = loadEqualizer();
	eq.setBand(19, 15);
	const hiRate = eq.getAudioProtectionStatus(96000);
	const lowRate = eq.getAudioProtectionStatus(32000);
	assert.ok(hiRate.peakBoostDb > 0);
	assert.ok(lowRate.peakBoostDb < 1e-8);
	assert.ok(Number.isFinite(hiRate.effectivePreampDb));
	assert.ok(Number.isFinite(lowRate.effectivePreampDb));
});
