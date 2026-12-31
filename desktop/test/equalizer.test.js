"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { compileEmbedded } = require("../../test/helpers/embedded.js");
let embedded;
require("node:test").before(async () => { embedded = await compileEmbedded("desktop"); });

test("Wave follows five ranges, decays with elapsed time and releases only its own analyser", () => {
	const { createVibeSpectrum } = require("../mod/vibe-spectrum.js");
	const sample = createVibeSpectrum();
	const style = {};
	let writes = 0;
	const badge = { style: { setProperty: (key, value) => { writes++; style[key] = value; } } };
	const heights = () => style["--appya-vu-bars"].split(", ").map(bar => parseFloat(bar.split(" ")[1]));
	const connections = new Set();
	let peak = 255;
	const deck = frequency => ({
		context: {
			state: "running",
			sampleRate: 48000,
			createAnalyser: () => ({
				frequencyBinCount: 512,
				getByteFrequencyData(buffer) {
					buffer.fill(0);
					buffer[Math.round(frequency / 48000 * this.fftSize)] = peak;
				},
			}),
		},
		connect: analyser => connections.add(analyser),
		disconnect: analyser => assert.equal(connections.delete(analyser), true),
	});
	const bass = deck(94);
	sample(badge, bass, 0);
	const initial = writes;
	sample(badge, bass, 50);
	assert.equal(connections.size, 1);
	assert.equal(writes, initial, "steady signal should not touch the DOM");
	assert.deepEqual(heights(), [20, 4, 4, 4, 4]);
	peak = 0;
	sample(badge, bass, 100);
	assert.equal(writes, initial + 1, "all five bar sizes are written in one batch");
	assert.ok(heights()[0] > 12 && heights()[0] < 20);
	sample(badge, bass, 200);
	assert.ok(heights()[0] > 4 && heights()[0] < 12);
	sample(badge, bass, 800);
	assert.deepEqual(heights(), [4, 4, 4, 4, 4]);
	peak = 255;
	sample(badge, deck(6000), 850);
	assert.equal(connections.size, 1);
	assert.deepEqual(heights(), [4, 4, 4, 4, 20]);
	sample(badge, null, 900);
	assert.equal(connections.size, 0);
	assert.equal(style["--appya-vu-bars"], "3px 4px");
	assert.equal(style["--appya-vu-duration"], "280ms");
	const resting = writes;
	sample(badge, null, 1200);
	assert.equal(writes, resting);
});

test("Wave stops ticking behind lyrics, stations and hidden pages, then resumes once", () => {
	const source = fs.readFileSync(path.join(__dirname, "../mod/vibe-spectrum.js"), "utf8");
	let timer, observed, intersect, change, visibility, closed, stations, lyrics, reads = 0;
	const badge = { isConnected: true, style: { setProperty() {} }, closest() {} };
	const motion = { matches: false, addEventListener() {} };
	const document = {
		documentElement: { hasAttribute: () => stations },
		querySelector: () => badge.isConnected ? badge : null,
		getElementById: () => lyrics,
		addEventListener(_name, fn) { visibility = fn; },
	};
	const context = vm.createContext({
		document, performance,
		setTimeout(fn) { assert.equal(timer, undefined); timer = fn; return 1; },
		clearTimeout() { timer = undefined; },
		appYaEqualizer: { getPlaybackOutput() { reads++; return null; } },
		window: {
			IntersectionObserver: class {
				constructor(fn) { intersect = fn; }
				observe(item) { observed = item; }
				disconnect() { observed = null; }
			},
			MutationObserver: class {
				constructor(fn) { change = fn; }
				observe() {}
			},
			matchMedia: () => motion, addEventListener() {},
		},
	});
	vm.runInContext(source, context);
	assert.equal(observed, badge);
	assert.equal(reads, 0);
	intersect([{ target: badge, isIntersecting: true }]);
	assert.equal(reads, 1);
	stations = true;
	change();
	assert.equal(timer, undefined);
	stations = false;
	change();
	assert.equal(reads, 2);
	lyrics = { open: true, addEventListener(_name, fn) { closed = fn; } };
	timer();
	assert.equal(timer, undefined);
	lyrics = null;
	closed();
	assert.equal(reads, 3);
	document.hidden = true;
	visibility();
	assert.equal(timer, undefined);
	document.hidden = false;
	visibility();
	assert.equal(reads, 4);
	badge.isConnected = false;
	context.appYaVibeSpectrum.sync();
	assert.equal(observed, null);
	assert.equal(timer, undefined);
});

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
		setTimeout, clearTimeout, setInterval, clearInterval,
		document,
		localStorage: {
			getItem: (key) => storage.get(key) || null,
			setItem: (key, value) => storage.set(key, value),
		},
	});
	vm.runInContext(script, context);
	return { eq: context.appYaEqualizer, AudioContext, storage };
}

test("desktop equalizer keeps the extension's 20 bands, presets and saved controls", async () => {
	const { eq, storage } = loadEqualizer();
	assert.equal(eq.frequencies.length, 20);
	const { document, one } = embedded.mount({ appYaEqualizer: eq });
	eq.toggleDesktopModal();
	assert.equal(document.querySelectorAll(".yandex-studio-band").length, 20);
	assert.ok(eq.presets.some((preset) => preset.id === "system-bass"));
	eq.saveCustomPreset("<script>alert(1)</script>");
	one(".yandex-studio-preset-trigger").click();
	await Promise.resolve();
	for (const container of [one(".yandex-studio-presets-menu"), one(".yandex-studio-preset-text")]) {
		assert.equal(container.querySelector("script"), null);
		assert.ok(container.textContent.includes("<script>alert(1)</script>"));
	}
	eq.toggleDesktopModal();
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
	const { eq } = loadEqualizer();
	const { one } = embedded.mount({ appYaEqualizer: eq });
	eq.toggleDesktopModal();
	assert.ok(one(".appya-vibe-settings-overlay"));
	assert.ok(one(".yandex-studio-bands-track"));
	one(".appya-vibe-settings-close").click();
	assert.equal(one(".appya-vibe-settings-overlay"), null);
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
	assert.ok(firstBand.gain.value > 6, "internal gain compensates the neighboring cuts");
	assert.ok(Math.abs(eq.getCurve()[0] - 6) < 0.001);
	assert.ok(Math.abs(eq.getCurve()[16]) < 0.001);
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
	assert.equal(meta.effectivePreampDb, 15);
	assert.equal(meta.safetyCompDb, 0);
	assert.ok(Math.abs(eq.effectivePreampDb - meta.effectivePreampDb) < 1e-8);
	const preamp = source.connections[0].connections[1];
	assert.ok(Math.abs(preamp.gain.value - Math.pow(10, 15 / 20)) < 1e-8);
	const { document } = embedded.mount({ appYaEqualizer: eq });
	eq.toggleDesktopModal();
	assert.doesNotMatch(document.body.innerHTML, /yandex-opt-normalize|Фактический Preamp/);
	assert.match(document.body.textContent, /Защита от перегруза/);
	eq.toggleDesktopModal();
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
		assert.equal(eq.effectivePreampDb, 15);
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

test("sound settings persist by page, validate input and preserve the manual preamp", () => {
	const { eq, storage } = loadEqualizer();
	for (let i = 8; i <= 12; i++) eq.setBand(i, 6);
	eq.setPreamp(4);
	eq.setSound("ceiling", -2);
	eq.setSound("autoHeadroom", true);
	assert.ok(eq.effectivePreampDb <= -7.99);
	assert.equal(eq.preampDb, 4);
	eq.setSound("master", 53);
	eq.setSound("pitch", -1);
	eq.setSound("autoMode", "gap");
	eq.setSound("gapMs", 90000);
	eq.setSound("normalization", "invalid");
	eq.setSound("constructor", 12);
	const loaded = loadEqualizer(storage).eq;
	assert.equal(loaded.sound.master, 53);
	assert.equal(loaded.sound.pitch, -1);
	assert.equal(loaded.sound.autoMode, "gap");
	assert.equal(loaded.sound.gapMs, 15000);
	assert.equal(loaded.sound.normalization, "off");
	assert.equal(Object.hasOwn(loaded.sound, "constructor"), false);
	loaded.resetPage("eq");
	assert.equal(loaded.preampDb, 0);
	assert.equal(loaded.sound.autoHeadroom, false);
	assert.equal(loaded.sound.master, 53);
	assert.equal(loaded.sound.autoMode, "gap");
});

function setupMixer() {
	const { eq, AudioContext } = loadEqualizer();
	function makeDeck() {
		const audio = Object.assign(new EventTarget(), {
			paused: true, currentTime: 0, duration: 120, volume: 0.1, playbackRate: 1, preservesPitch: true,
		});
		const ctx = new AudioContext();
		const raw = ctx.createMediaElementSource(audio);
		raw.connect(ctx.destination);
		const input = raw.connections[0];
		const events = [];
		input.gain.value = 1;
		input.gain.setValueAtTime = value => { input.gain.value = value; };
		input.gain.linearRampToValueAtTime = (value, time) => {
			events.push([value, time]);
			input.gain.value = value;
		};
		return {
			audio, events, input, raw, stops: 0, plays: 0,
			currentAudioElement: { value: audio },
			async play({ entity, positionSec }) {
				this.plays++;
				if (entity.fail) throw new Error("unavailable");
				audio.currentTime = positionSec || 0;
				audio.paused = false;
			},
			async pause() { audio.paused = true; },
			async stop(options) {
				assert.equal(options.triggerAfterMediaEndPlaying, false);
				audio.paused = true;
				this.stops++;
			},
			onEnd() { this.end = true; },
			offEnd() { this.end = false; },
		};
	}
	const a = makeDeck(), b = makeDeck();
	a.audio.paused = false;
	const player = {
		firstMediaPlayer: a, secondMediaPlayer: b, currentMediaPlayer: a,
		currentContextEntityPair: { entity: {} }, nextContextEntityPair: { entity: {} },
		state: { event: { value: "" } }, ticker: { clearInterval() {} },
		play() { throw new Error("native mix invoked"); },
		startTimeTracking() {},
		swapCurrentMediaPlayer() { this.currentMediaPlayer = this.currentMediaPlayer === a ? b : a; },
		pause() { return this.currentMediaPlayer.pause(); },
		resume() { this.currentMediaPlayer.audio.paused = false; },
		setProgress(value) { this.currentMediaPlayer.audio.currentTime = value; },
		stop() { this.currentMediaPlayer.audio.paused = true; },
	};
	const native = player.play;
	eq.bindPlayer(player);
	const play = (automatic = false, fail = false) => player.play({
		currentContextEntityPair: {
			entity: { fail }, positionSec: 0, lastChangeMethod: automatic ? "autoMoveForward" : "moveForward",
		}, nextContextEntityPair: { entity: {} },
	});
	return { eq, a, b, player, native, play };
}

test("own two-deck mixer schedules equal-power fades, preserves the raw analyzer and restores the player", async t => {
	const { eq, a, b, player, play, native } = setupMixer();
	t.after(() => eq.setEnabled(false));
	eq.setSound("manualOverlap", 500);
	await play();
	assert.equal(player.currentMediaPlayer, b);
	assert.equal(b.audio.paused, false);
	assert.equal(a.audio.paused, false);
	assert.equal(a.events.at(-1)[1], .5);
	assert.equal(b.events.at(-1)[1], .5);
	assert.ok(Math.abs(a.events.at(-17)[0] - Math.SQRT1_2) < .001);
	assert.equal(a.audio.__appYaSourceNode, a.raw);
	assert.equal(a.audio.volume, .1);
	assert.equal(b.audio.volume, .1);
	await play();
	assert.equal(a.stops, 1);
	assert.equal(player.currentMediaPlayer, a);
	await player.pause();
	assert.equal(b.stops, 1);
	assert.equal(a.audio.paused, true);
	await player.resume();
	await player.setProgress(50);
	assert.equal(a.audio.currentTime, 50);
	assert.equal(a.input.gain.value, 1);
	eq.setEnabled(false);
	assert.equal(player.play, native);
	assert.equal(b.input.gain.value, 1);
});

test("automatic transitions only ask for the next track once and cancel pending starts", async t => {
	const { eq, a, b, player, play } = setupMixer();
	t.after(() => eq.setEnabled(false));
	let requests = 0;
	Object.defineProperty(player.state.event, "value", {
		set(value) { assert.equal(value, "ShouldAutomoveForward"); requests++; },
	});
	a.audio.currentTime = 119.3;
	await new Promise(resolve => setTimeout(resolve, 120));
	assert.equal(requests, 1);
	await play(true);
	assert.equal(player.currentMediaPlayer, b);
	eq.setSound("autoMode", "gap");
	const incoming = play(true);
	player.stop();
	await incoming;
	assert.equal(b.plays, 1);
	assert.equal(a.plays, 0);
	eq.setSound("pauseNext", true);
	await play(true);
	assert.equal(b.audio.paused, true);
	eq.setSound("autoNext", false);
	assert.equal(b.end, false);
	eq.setSound("autoNext", true);
	assert.equal(b.end, true);
});

test("failed incoming deck does not leave a second player running, speed and tempo never compound", async t => {
	const { eq, a, b, play } = setupMixer();
	t.after(() => eq.setEnabled(false));
	eq.setSound("speed", 120);
	assert.equal(a.audio.playbackRate, 1.2);
	assert.equal(a.audio.preservesPitch, false);
	eq.setSound("tempo", 75);
	eq.setBand(9, 4);
	assert.equal(a.audio.playbackRate, .9);
	assert.equal(a.audio.preservesPitch, true);
	await assert.rejects(play(false, true), /unavailable/);
	assert.ok(a.audio.paused && b.audio.paused);
	eq.setEnabled(false);
	assert.equal(a.audio.playbackRate, 1);
	assert.equal(a.audio.preservesPitch, true);
});

test("drawing a batch commits once and changing an EQ band leaves unrelated automation alone", async () => {
	const { eq, AudioContext } = loadEqualizer(new Map(), undefined, { worklet: true });
	const ctx = new AudioContext();
	const source = ctx.createMediaElementSource({});
	source.connect(ctx.destination);
	await eq.whenAudioReady();
	const input = source.connections[0];
	const preamp = input.connections[1];
	let changes = 0, resets = 0, messages = 0;
	eq.subscribe(kind => { if (kind === "settings") changes++; });
	preamp.gain.setTargetAtTime = () => resets++;
	eq.getPlaybackOutput().connections[0].port.postMessage = () => messages++;
	eq.setBands([[1, -15], [8, -3], [17, 15]]);
	eq.setBands([[1, -15], [8, -3], [17, 15]]);
	assert.equal(changes, 1);
	assert.equal(resets, 0);
	assert.equal(messages, 0);
	eq.setSound("balance", 20);
	assert.equal(messages, 1);
});

test("auto mix primes only the idle deck once, follows queue edits and shortens a late fade-in", async t => {
	const { eq, a, b, player, play } = setupMixer();
	t.after(() => eq.setEnabled(false));
	const warmed = [];
	b.preloadSrc = async opts => { warmed.push(opts); throw new Error("not cached"); };
	a.audio.currentTime = 113;
	await new Promise(resolve => setTimeout(resolve, 140));
	assert.equal(warmed.length, 1);
	assert.equal(warmed[0].entity, player.nextContextEntityPair.entity);
	assert.equal(warmed[0].bufferGoal, 3);
	assert.equal(b.plays, 0);
	assert.equal(a.audio.currentTime, 113);
	player.nextContextEntityPair = { entity: { id: "another" } };
	await new Promise(resolve => setTimeout(resolve, 120));
	assert.equal(warmed.length, 2);
	assert.equal(warmed[1].entity.id, "another");
	assert.equal(player.currentMediaPlayer, a);
	a.audio.currentTime = 119.82;
	await play(true);
	for (const deck of [a, b]) assert.ok(Math.abs(deck.events.at(-1)[1] - .18) < 1e-5);
	for (let i = 1; i <= 32; i++)
		assert.ok(Math.abs(a.events.at(-i)[0] ** 2 + b.events.at(-i)[0] ** 2 - 1) < .00001);
});
