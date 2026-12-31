"use strict";
(() => {
	if (globalThis.__APPYA_YANDEX_EQUALIZER_INITIALIZED__) return;
	globalThis.__APPYA_YANDEX_EQUALIZER_INITIALIZED__ = true;
	const appYa = (globalThis.appYa ||= {});
	const listeners = new Set();
	function publish(type) {
		for (const listener of listeners) listener(type);
	}

	const EQ_BAND_FREQUENCIES_HZ = [
		31, 43, 63, 87, 125, 175, 250, 350, 500, 700, 1000, 1400, 2000, 2800,
		4000, 5600, 8000, 11200, 16000, 22000,
	];
	const EQ_BAND_LABELS = [
		"31",
		"43",
		"63",
		"87",
		"125",
		"175",
		"250",
		"350",
		"500",
		"700",
		"1k",
		"1.4k",
		"2k",
		"2.8k",
		"4k",
		"5.6k",
		"8k",
		"11.2k",
		"16k",
		"22k",
	];
	const EQ_BAND_MIN_DB = -15;
	const EQ_BAND_MAX_DB = 15;
	const EQ_PREAMP_MIN_DB = -15;
	const EQ_PREAMP_MAX_DB = 15;
	const STORAGE_KEY = "aYa_equalizer_studio_settings";

	const ZERO_BANDS = Object.freeze(Array.from({ length: 20 }, () => 0));

	const SYSTEM_PRESETS = Object.freeze([
		{
			id: "system-flat",
			name: "Без изменений",
			bands: ZERO_BANDS,
			preamp: 0,
			system: true,
		},
		{
			id: "system-bass",
			name: "Басы +",
			bands: [
				7, 6, 5, 4, 3, 2, 1, 0, -1, -2, -2, -2, -3, -3, -4, -4, -4, -4,
				-5, -5,
			],
			preamp: 0,
			system: true,
		},
		{
			id: "system-treble",
			name: "Верхи +",
			bands: [
				-5, -5, -4, -4, -3, -3, -2, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 7,
				8, 8,
			],
			preamp: 0,
			system: true,
		},
		{
			id: "system-vocal",
			name: "Вокал",
			bands: [
				-3, -3, -2, -1, 0, 1, 2, 3, 4, 4, 3, 2, 1, 0, -1, -2, -2, -3,
				-3, -3,
			],
			preamp: 0,
			system: true,
		},
		{
			id: "system-rock",
			name: "Рок",
			bands: [
				5, 4, 3, 2, 1, 0, -1, -1, 0, 1, 2, 3, 4, 5, 5, 4, 3, 2, 1, 0,
			],
			preamp: 0,
			system: true,
		},
		{
			id: "system-electro",
			name: "Электро",
			bands: [
				6, 5, 4, 2, 1, 0, -1, -1, 0, 2, 3, 4, 5, 4, 3, 2, 1, 1, 2, 3,
			],
			preamp: 0,
			system: true,
		},
		{
			id: "system-classical",
			name: "Классика",
			bands: [0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 1, 1, 2, 3, 3, 2, 1, 0, 0, 0],
			preamp: 0,
			system: true,
		},
		{
			id: "system-voice",
			name: "Речь",
			bands: [
				-6, -5, -4, -3, -2, -1, 0, 2, 4, 5, 5, 4, 3, 2, 1, 0, -1, -2,
				-3, -4,
			],
			preamp: 0,
			system: true,
		},
	]);

	// Native fallback while the audio-thread look-ahead limiter is loading.
	const LIMITER_ACTIVE_PROFILE = Object.freeze({
		threshold: -3,
		knee: 0,
		ratio: 20,
		attack: 0,
		release: 0.1,
	});
	const LIMITER_BYPASS_PROFILE = Object.freeze({
		threshold: 0,
		knee: 0,
		ratio: 1,
		attack: 0,
		release: 0.1,
	});
	const EQ_BAND_Q = 2;
	const NARROW_Q = 1 / (2 ** 0.25 - 2 ** -0.25);

	// One self-contained DSP implementation for the audio thread and the
	// compatibility processor in browsers that restrict worklet modules.
	function soundProcessor(ProcessorBase, sampleRate) {
		// Fractional-delay taps share a single dry history per channel.
		class Delay {
			constructor(seconds) {
				this.samples = new Float32Array(Math.ceil(sampleRate * seconds) + 4);
				this.index = 0;
			}
			push(x) {
				this.samples[this.index] = x;
				if (++this.index === this.samples.length) this.index = 0;
			}
			read(seconds) {
				const a = this.samples;
				let p = this.index - 1 - seconds * sampleRate;
				if (p < 0) p += a.length;
				const i = Math.floor(p);
				return a[i] + (p - i) * (a[i + 1 === a.length ? 0 : i + 1] - a[i]);
			}
		}

		// K-weighting for the gated, track-length loudness estimate.
		class Weighting {
			constructor(f, q, v, mid) {
				const k = Math.tan(Math.PI * f / sampleRate);
				const d = 1 + k / q + k * k;
				this.b0 = v ? (v + mid * k / q + k * k) / d : 1;
				this.b1 = v ? 2 * (k * k - v) / d : -2;
				this.b2 = v ? (v - mid * k / q + k * k) / d : 1;
				this.a1 = 2 * (k * k - 1) / d;
				this.a2 = (1 - k / q + k * k) / d;
				this.z1 = this.z2 = 0;
			}
			run(x) {
				const y = this.b0 * x + this.z1;
				this.z1 = this.z2 + this.b1 * x - this.a1 * y;
				this.z2 = this.b2 * x - this.a2 * y;
				return y;
			}
		}
		const linear = db => 10 ** (db / 20);
		class Channel {
			constructor(side) {
				this.side = side;
				this.history = new Delay(0.08);
				this.echo = new Delay(0.31);
				this.combs = [0.0297, 0.0371, 0.0411, 0.0437].map(t => new Delay(t + side * 0.001));
				this.shelf = new Weighting(1681.97445, 0.707175, 1.584865, 1.25872);
				this.hp = new Weighting(38.13547, 0.500327);
				this.low = this.high = 0;
				this.lowRate = 1 - Math.exp(-2 * Math.PI * 140 / sampleRate);
				this.highRate = 1 - Math.exp(-2 * Math.PI * 4200 / sampleRate);
			}
			energy(x) {
				const v = this.hp.run(this.shelf.run(x));
				return v * v;
			}
			render(x, p) {
				const history = this.history;
				history.push(x);
				if (p.shiftMix > 0) {
					// Two grains with complementary Hann windows; read speed
					// varies independently of the media element's playhead.
					const a = p.phase;
					const b = a < 0.5 ? a + 0.5 : a - 0.5;
					const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * a);
					const shifted = w * history.read(a * 0.055) + (1 - w) * history.read(b * 0.055);
					x += (shifted - x) * p.shiftMix;
				}
				if (p.flanger || p.chorus) {
					const time = p.frame / sampleRate;
					const sign = this.side ? -1 : 1;
					if (p.flanger) x += p.flanger * (history.read(0.003 + 0.0026 * sign * Math.sin(time * 1.6)) - x);
					if (p.chorus) x += p.chorus * (history.read(0.021 + 0.004 * sign * Math.sin(time * 4.4)) - x);
				}
				if (p.echo) {
					const delayed = this.echo.read(this.side ? 0.29 : 0.245);
					this.echo.push(x + delayed * 0.35);
					x += p.echo * delayed;
				}
				if (p.reverb) {
					let wet = 0;
					for (let i = 0; i < this.combs.length; i++) {
						const comb = this.combs[i];
						const reflected = comb.samples[comb.index];
						comb.push(x + reflected * (0.78 - i * 0.04));
						wet += reflected;
					}
					x += (wet * 0.3 - x * 0.4) * p.reverb;
				}
				this.low += this.lowRate * (x - this.low);
				this.high += this.highRate * (x - this.high);
				return x + this.low * p.bass + (x - this.high) * p.treble;
			}
		}
		class AppYaPeakLimiter extends ProcessorBase {
			static get parameterDescriptors() {
				return [{ name: "enabled", defaultValue: 1, minValue: 0, maxValue: 1, automationRate: "k-rate" }];
			}

			constructor(options) {
				super();
				this.channels = [new Channel(0), new Channel(1)];
				this.phase = this.shiftMix = this.outputPeak = 0;
				this.gainUp = 1 - Math.exp(-1 / (sampleRate * 0.35));
				this.gainDown = 1 - Math.exp(-1 / (sampleRate * 0.015));
				this.configure(options?.processorOptions || {
					ceiling: -1, level: 1, inputLevel: 1, normalization: "off",
					echo: 0, reverb: 0, chorus: 0, flanger: 0, width: 0, bass: 0, pitch: 0, balance: 0,
				});
				this.port.onmessage = ({ data }) => this.configure(data);

				this.delay = Math.ceil(sampleRate * 0.005);
				this.length = this.delay + 1;
				this.buffers = [new Float32Array(this.length), new Float32Array(this.length)];
				this.peaks = new Float32Array(this.length);
				this.indices = new Float64Array(this.length);
				this.head = 0;
				this.count = 0;
				this.frame = 0;
				this.gain = 1;
				this.slowRelease = Math.exp(-1 / (sampleRate * 0.25));
				this.attack = Math.exp(-1 / (sampleRate * 0.0005));
				this.release = Math.exp(-1 / (sampleRate * 0.12));
				this.reportFrames = 0;
				this.minGain = 1;
			}

			configure(s) {
				const old = this.settings;
				this.settings = s;
				// Use a short sample-clock ramp for coefficients outside
				// AudioParam automation. Retarget from the current value.
				const p = this.frame ? {} : this;
				this.ceiling = linear(s.ceiling);
				const tone = s.loudness ? 1 - s.level : 0;
				p.bass = linear(s.bass * 0.12 + tone * 8) - 1;
				p.treble = linear(tone * 3) - 1;
				p.chorus = s.chorus * 0.0045;
				p.flanger = s.flanger * 0.005;
				p.echo = s.echo * 0.007;
				p.reverb = s.reverb * 0.01;
				p.phaseStep = (1 - 2 ** (s.pitch / 12)) / (sampleRate * 0.055);
				p.sideGain = 1 + s.width / 100;
				p.centerGain = s.suppressVoice ? 0 : 1;
				p.leftGain = Math.min(1, 1 - s.balance / 100);
				p.rightGain = Math.min(1, 1 + s.balance / 100);
				if (p !== this) {
					this.destination = p;
					this.glideFrames = Math.ceil(sampleRate * .012);
				}
				if (!old || old.track !== s.track || old.normalization !== s.normalization || old.scan !== s.scan) {
					this.peak = this.energy = this.samples = this.total = this.blocks = 0;
					this.trackPeak = 0;
					if (!old || old.track !== s.track) this.levelGain = 1;
					this.targetGain = 1;
					this.lufs = null;
				}
				if (old && old.track !== s.track) {
					for (const c of this.channels) {
						c.history.samples.fill(0);
						c.echo.samples.fill(0);
						for (const comb of c.combs) comb.samples.fill(0);
					}
				}
				this.normalize();
			}
			glide() {
				const p = this.destination;
				const a = 1 / this.glideFrames--;
				this.bass += (p.bass - this.bass) * a;
				this.treble += (p.treble - this.treble) * a;
				this.leftGain += (p.leftGain - this.leftGain) * a;
				this.rightGain += (p.rightGain - this.rightGain) * a;
				this.sideGain += (p.sideGain - this.sideGain) * a;
				this.centerGain += (p.centerGain - this.centerGain) * a;
				this.phaseStep += (p.phaseStep - this.phaseStep) * a;
				this.chorus += (p.chorus - this.chorus) * a;
				this.flanger += (p.flanger - this.flanger) * a;
				if (this.glideFrames === 0) {
					for (const c of this.channels) {
						if (this.echo && !p.echo) c.echo.samples.fill(0);
						if (this.reverb && !p.reverb) for (const comb of c.combs) comb.samples.fill(0);
					}
				}
				this.echo += (p.echo - this.echo) * a;
				this.reverb += (p.reverb - this.reverb) * a;
			}
			normalize() {
				const s = this.settings;
				let db = 0;
				this.origin = "off";
				if (s.normalization === "peak") {
					if (this.trackPeak > 0.001) {
						db = Math.max(s.gainMin, Math.min(s.gainMax, s.target - 20 * Math.log10(this.trackPeak)));
						this.origin = "peak";
					}
				} else if (s.normalization === "replay") {
					if (s.useTags && Number.isFinite(s.tagDb)) {
						db = s.tagDb + s.tagPreamp;
						this.origin = "tag";
					} else if (s.scan && this.lufs !== null) {
						db = -18 - this.lufs + s.scanPreamp;
						this.origin = "scan";
					} else {
						db = s.replayDefault;
						this.origin = "default";
					}
				}
				this.targetGain = linear(Math.max(-25, Math.min(20, db)));
			}
			measure(l, r) {
				const s = this.settings;
				if (s.normalization === "off" || s.inputLevel <= 0) return;
				// Do not undo the listener's volume setting. Measure before
				// master attenuation and remove any media-element attenuation.
				l /= s.inputLevel;
				r /= s.inputLevel;
				this.peak = Math.max(this.peak, Math.abs(l), Math.abs(r));
				if (s.normalization === "replay" && s.scan) {
					this.energy += this.channels[0].energy(l) + this.channels[1].energy(r);
				}
				if (++this.samples < 0.4 * sampleRate) return;
				this.trackPeak = Math.max(this.trackPeak, this.peak);
				const block = this.energy / this.samples;
				if (block > 1.17e-7 && (!this.blocks || block > this.total / this.blocks * 0.1)) {
					this.total += block;
					this.blocks++;
					this.lufs = -0.691 + 10 * Math.log10(this.total / this.blocks);
				}
				this.peak = this.energy = this.samples = 0;
				this.normalize();
			}

			process(inputs, outputs, parameters) {
				const input = inputs[0];
				const output = outputs[0];
				if (!output?.length) return true;
				const enabled = parameters.enabled[0] >= 0.5;
				for (let i = 0; i < output[0].length; i++) {
					if (this.glideFrames) this.glide();
					const oldest = this.frame - this.delay;
					while (this.count && this.indices[this.head] < oldest) {
						this.head = (this.head + 1) % this.length;
						this.count--;
					}
					const write = this.frame % this.length;
					let l = input?.[0]?.[i] || 0;
					let r = input?.[1]?.[i] ?? l;
					if (!Number.isFinite(l)) l = 0;
					if (!Number.isFinite(r)) r = 0;
					this.measure(l, r);
					this.levelGain += (this.targetGain - this.levelGain) * (this.targetGain < this.levelGain ? this.gainDown : this.gainUp);
					this.phase += this.phaseStep;
					this.phase -= Math.floor(this.phase);
					this.shiftMix = Math.max(0, Math.min(1, this.shiftMix + (this.phaseStep ? 100 : -100) / sampleRate));
					if (input?.length === 2 && (this.centerGain !== 1 || this.sideGain !== 1)) {
						const mid = (l + r) * 0.5 * this.centerGain;
						const side = (l - r) * 0.5 * this.sideGain;
						l = mid + side;
						r = mid - side;
					}
					this.buffers[0][write] = this.channels[0].render(l, this) * this.leftGain * this.levelGain;
					this.buffers[1][write] = this.channels[1].render(r, this) * this.rightGain * this.levelGain;
					let peak = 0;
					for (let ch = 0; ch < output.length; ch++) {
						const b = this.buffers[ch];
						peak = Math.max(peak, Math.abs(b[write]));
						// Estimate inter-sample excursions at the halfway point.
						if (enabled) {
							const n = write + this.length;
							const mid = (9 * (b[(n - 1) % this.length] + b[(n - 2) % this.length]) -
								b[write] - b[(n - 3) % this.length]) / 16;
							peak = Math.max(peak, Math.abs(mid));
						}
					}
					while (this.count) {
						const tail = (this.head + this.count - 1) % this.length;
						if (this.peaks[tail] > peak) break;
						this.count--;
					}
					const tail = (this.head + this.count) % this.length;
					this.peaks[tail] = peak;
					this.indices[tail] = this.frame;
					this.count++;
					const windowPeak = this.peaks[this.head];
					const target = enabled && windowPeak > this.ceiling ? this.ceiling / windowPeak : 1;
					const coefficient = target < this.gain ? this.attack : this.gain < 0.4 ? this.slowRelease : this.release;
					this.gain = target + coefficient * (this.gain - target);
					const read = (this.frame + 1) % this.length;
					let delayedPeak = 0;
					for (let ch = 0; ch < output.length; ch++) {
						delayedPeak = Math.max(delayedPeak, Math.abs(this.buffers[ch][read]));
					}
					// Common stereo gain also bounds isolated transients exactly.
					const gain = enabled ? Math.min(this.gain, this.ceiling / Math.max(this.ceiling, delayedPeak)) : 1;
					for (let ch = 0; ch < output.length; ch++) {
						output[ch][i] = this.buffers[ch][read] * gain;
					}
					this.outputPeak = Math.max(this.outputPeak, delayedPeak * gain);
					this.minGain = Math.min(this.minGain, gain);
					this.frame++;
				}
				this.reportFrames += output[0].length;
				if (this.reportFrames >= sampleRate / 10) {
					this.port.postMessage({
						reductionDb: -20 * Math.log10(Math.max(1e-12, this.minGain)),
						peakDb: 20 * Math.log10(Math.max(1e-6, this.outputPeak)),
						normalizationDb: 20 * Math.log10(this.levelGain),
						lufs: this.lufs, origin: this.origin,
					});
					this.outputPeak = 0;
					this.reportFrames = 0;
					this.minGain = 1;
				}
				return true;
			}
		}
		return AppYaPeakLimiter;
	}

	const clamp = (val, min, max) => {
		const num = Number(val);
		return Number.isFinite(num) ? Math.max(min, Math.min(max, num)) : 0;
	};

	const dbToGain = (db) => Math.pow(10, (Number(db) || 0) / 20);

	const formatDb = val => {
		const rounded = Math.round((Number(val) || 0) * 10) / 10;
		if (rounded === 0) return "0,0 дБ";
		const sign = rounded > 0 ? "+" : "";
		return `${sign}${rounded.toFixed(1).replace(".", ",")} дБ`;
	};

	// Invert the summed digital peaking responses at the 20 control points.
	// The warped frequency ratio also accounts for the asymmetric top octave.
	const designs = new Map();
	function designEqualizer(gains, rate) {
		const sr = Number.isFinite(rate) && rate >= 8000 ? rate : 48000;
		const key = sr + ":" + gains.join(",");
		if (designs.has(key)) return designs.get(key);
		const frequencies = EQ_BAND_FREQUENCIES_HZ;
		const count = frequencies.filter(f => f < sr / 2).length;
		// Keep the response smooth across groups of sliders. Only narrow
		// the filters when adjacent controls request steep opposite changes.
		const steepness = Math.max(...gains.slice(1, count).map((v, i) => Math.abs(v - gains[i])));
		const baseQ = EQ_BAND_Q + (NARROW_Q - EQ_BAND_Q) * clamp((steepness - 8) / 12, 0, 1);
		const q = frequencies.map(f => {
			const w = 2 * Math.PI * f / sr;
			return Math.max(0.35, baseQ * Math.sin(w) / w);
		});
		const warp = hz => Math.tan(Math.PI * hz / sr);
		const centers = frequencies.slice(0, count).map(warp);
		const factors = hz => {
			const x = warp(hz);
			return centers.map((center, i) => (q[i] * (x / center - center / x)) ** 2);
		};
		const matrix = frequencies.slice(0, count).map(factors);
		const db = [...ZERO_BANDS];
		const linear = centers.map(() => 1);
		function response(row) {
			let sum = 0;
			for (let i = 0; i < count; i++) {
				const a = linear[i];
				if (a !== 1) sum += 10 * Math.log10((row[i] + a) / (row[i] + 1 / a));
			}
			return sum;
		}
		// Gauss-Seidel, diagonal sensitivity is exactly 1 dB/dB. Limit the
		// internal gains as well, including for alternating extreme settings.
		for (let pass = 0; pass < 12; pass++) {
			let error = 0;
			for (let i = 0; i < count; i++) {
				const delta = gains[i] - response(matrix[i]);
				error = Math.max(error, Math.abs(delta));
				db[i] = clamp(db[i] + delta, -30, 30);
				linear[i] = dbToGain(db[i]);
			}
			if (error < 0.0001) break;
		}
		const curve = [];
		let peakBoostDb = 0;
		// Include exact band centers, not just a uniform frequency sweep.
		for (let i = 0; i < frequencies.length; i++) {
			const start = frequencies[i];
			const end = frequencies[i + 1];
			for (let j = 0; j < (end ? 16 : 1); j++) {
				const hz = j ? start * (end / start) ** (j / 16) : start;
				const value = hz < sr / 2 ? response(factors(hz)) : 0;
				peakBoostDb = Math.max(peakBoostDb, value);
				curve.push(value);
			}
		}
		const design = { key, sr, count, q, db, curve, peakBoostDb };
		// The UI and the two decks may use different sample rates.
		if (designs.size >= 8) designs.delete(designs.keys().next().value);
		designs.set(key, design);
		return design;
	}

	function calculateEffectivePreamp(settings, sampleRate) {
		const gains = settings.enabled && settings.bandsEnabled ? settings.bands : ZERO_BANDS;
		const { peakBoostDb } = designEqualizer(gains, sampleRate);
		const manual = settings.enabled ? clamp(settings.preampDb, EQ_PREAMP_MIN_DB, EQ_PREAMP_MAX_DB) : 0;
		const reserve = settings.enabled && settings.sound.autoHeadroom
			? Math.max(0, peakBoostDb + manual - settings.sound.ceiling) : 0;
		return {
			effectivePreampDb: manual - reserve,
			safetyCompDb: reserve,
			eqCompensationDb: reserve,
			peakBoostDb,
		};
	}

	const SOUND_PAGES = {
		general: {
			echo: 0, reverb: 0, flanger: 0, chorus: 0, bass: 0, width: 0,
			speed: 100, tempo: 100, pitch: 0, balance: 0, suppressVoice: false,
			fadePause: true, fadeSeek: true,
		},
		eq: { ceiling: -1, autoHeadroom: false },
		volume: {
			master: 100, smooth: true, logarithmic: true, loudness: false,
			normalization: "off", target: 0, gainMin: -25, gainMax: 20,
			replayDefault: 0, scan: true, scanPreamp: 0, useTags: true, tagPreamp: 0, tagSource: "track",
		},
		mix: {
			mixing: true, autoNext: true, pauseNext: false,
			manualCross: true, manualOverlap: 1000, manualOut: true, manualOutMs: 1000,
			manualIn: true, manualInMs: 1000, autoMode: "cross", gapMs: 1000, autoOverlap: 1000,
			autoIn: true, autoInMs: 1000, autoOut: true, autoOutMs: 1000,
		},
	};
	const defaults = Object.freeze(Object.assign({}, ...Object.values(SOUND_PAGES)));
	const limits = {
		balance: [-100, 100], speed: [50, 150], tempo: [50, 150], pitch: [-12, 12],
		ceiling: [-6, 0], target: [-20, 0], gainMin: [-25, 0], gainMax: [0, 20],
		replayDefault: [-20, 20], scanPreamp: [-20, 20], tagPreamp: [-20, 20],
	};
	const choices = {
		normalization: ["off", "peak", "replay"], tagSource: ["track", "album"],
		autoMode: ["none", "gap", "cross"],
	};
	function validateSound(key, value) {
		const fallback = defaults[key];
		if (typeof fallback === "boolean") return typeof value === "boolean" ? value : fallback;
		if (typeof fallback === "string") return choices[key].includes(value) ? value : fallback;
		const range = limits[key] || (/(Ms|Overlap)$/.test(key) ? [50, 15000] : [0, 100]);
		return Number.isFinite(value) ? clamp(value, ...range) : fallback;
	}
	function volumeGain(x, log) {
		return log ? (100 ** x - 1) / 99 : x;
	}


	const origConnect =
		(typeof AudioNode !== "undefined" && AudioNode.prototype?.connect) ||
		function () {};
	let isCreatingInternalFilter = false;

	// Only owned filter/level parameters. Never cache the transport's
	// scheduled fades or the analyser's separate start gate.
	const targets = new WeakMap();
	function setAudioParam(param, val, time = 0, ramp = 0.04) {
		if (!param || !Number.isFinite(val) || targets.get(param) === val) return;
		if (targets.has(param)) {
			if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(time);
			else if (param.cancelScheduledValues) {
				const current = param.value;
				param.cancelScheduledValues(time);
				param.setValueAtTime?.(current, time);
			}
		}
		targets.set(param, val);
		if (ramp && param.setTargetAtTime) param.setTargetAtTime(val, time, ramp);
		else if (param.setValueAtTime) param.setValueAtTime(val, time);
		else param.value = val;
	}

	function applyCompressorProfile(node, profile, time, ramp) {
		if (!node) return;
		setAudioParam(node.threshold, profile.threshold, time, ramp);
		setAudioParam(node.knee, profile.knee, time, ramp);
		setAudioParam(node.ratio, profile.ratio, time, ramp);
		setAudioParam(node.attack, profile.attack, time, ramp);
		setAudioParam(node.release, profile.release, time, ramp);
	}

	function lockNativeGain(node, value) {
		const gain = node?.gain;
		if (!gain) return;
		try {
			gain.cancelScheduledValues?.(0);
			gain.value = value;
			const hold = function () { return this; };
			for (const name of ["setValueAtTime", "setTargetAtTime", "linearRampToValueAtTime",
				"exponentialRampToValueAtTime", "setValueCurveAtTime"]) gain[name] = hold;
			Object.defineProperty(gain, "value", {
				get: () => value, set: () => {}, configurable: true, enumerable: true,
			});
		} catch (_) {}
	}

	// Sonata wires its own preset as MediaElement -> preamp -> lowshelf.
	// Match both edges regardless of connect order. Never pin the main
	// volume, an analyser tap, our transition gains or the lyrics start gate.
	const sourceGains = new WeakSet();
	const shelfInputs = new WeakSet();
	const nativeFilters = new WeakSet();
	function recognizePreamp(node, destination) {
		if (typeof GainNode === "undefined") return;
		if (destination instanceof GainNode && node.mediaElement?.__appYaSourceNode === node) {
			sourceGains.add(destination);
			if (shelfInputs.has(destination)) lockNativeGain(destination, 1);
		}
		if (node instanceof GainNode && nativeFilters.has(destination) && destination.type === "lowshelf") {
			shelfInputs.add(node);
			if (sourceGains.has(node)) lockNativeGain(node, 1);
		}
	}

	for (const proto of new Set(
		[
			typeof BaseAudioContext !== "undefined" &&
				BaseAudioContext.prototype,
			typeof AudioContext !== "undefined" && AudioContext.prototype,
			globalThis.webkitAudioContext?.prototype,
		].filter(Boolean),
	)) {
		if (proto.createBiquadFilter) {
			const orig = proto.createBiquadFilter;
			proto.createBiquadFilter = function () {
				const filter = orig.apply(this, arguments);
				if (isCreatingInternalFilter) {
					filter.__appYaInternal = true;
					return filter;
				}
				nativeFilters.add(filter);
				lockNativeGain(filter, 0);
				return filter;
			};
		}
	}

	class EqualizerProcessingChain {
		constructor(context) {
			this.context = context;
			this.internalNodes = new Set();

			this.inputGainNode = context.createGain();
			this.bypassGainNode = context.createGain();
			this.bypassGainNode.gain.value = 0;
			this.preampGainNode = context.createGain();

			isCreatingInternalFilter = true;
			try {
				this.bandNodes = EQ_BAND_FREQUENCIES_HZ.map((freq) => {
					const band = context.createBiquadFilter();
					band.__appYaInternal = true;
					band.type = "peaking";
					band.frequency.value = freq;
					band.Q.value = EQ_BAND_Q;
					band.gain.value = 0;
					this.internalNodes.add(band);
					return band;
				});
			} finally {
				isCreatingInternalFilter = false;
			}

			this.volumeGainNode = context.createGain();
			this.limiterNode = context.createDynamicsCompressor();
			this.nativeLimiterNode = this.limiterNode;
			applyCompressorProfile(this.limiterNode, LIMITER_ACTIVE_PROFILE, 0, 0);

			this.processedMixGainNode = context.createGain();
			this.processedMixGainNode.gain.value = 1;
			this.outputGainNode = context.createGain();

			for (const node of [
				this.inputGainNode,
				this.bypassGainNode,
				this.preampGainNode,
				this.volumeGainNode,
				this.limiterNode,
				this.processedMixGainNode,
				this.outputGainNode,
			]) {
				this.internalNodes.add(node);
			}

			origConnect.call(this.inputGainNode, this.bypassGainNode);
			origConnect.call(this.bypassGainNode, this.outputGainNode);
			origConnect.call(this.inputGainNode, this.preampGainNode);
			[
				this.preampGainNode,
				...this.bandNodes,
				this.volumeGainNode,
				this.processedMixGainNode,
				this.outputGainNode,
				this.limiterNode,
				context.destination,
			].reduce((a, b) => {
				origConnect.call(a, b);
				return b;
			});
			this.reductionDb = 0;
			this.limiterMode = "loading";
			this.ready = this.installPeakLimiter();
		}

		async installPeakLimiter() {
			let moduleUrl;
			try {
				if (!this.context.audioWorklet || typeof AudioWorkletNode === "undefined") {
					throw new Error("AudioWorklet is unavailable");
				}
				moduleUrl = URL.createObjectURL(new Blob([
					`registerProcessor('appya-peak-limiter', (${soundProcessor.toString()})(AudioWorkletProcessor, sampleRate));`,
				], { type: "text/javascript" }));
				await this.context.audioWorklet.addModule(moduleUrl);
				if (this.context.state === "closed") return;
				const settings = appYa.equalizer.getSettingsSnapshot();
				const limiter = new AudioWorkletNode(this.context, "appya-peak-limiter", {
					processorOptions: this.processorSettings(settings),
					numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
					channelCount: 2, channelCountMode: "max", channelInterpretation: "speakers",
				});
				limiter.parameters.get("enabled").value = settings.enabled && settings.dynamicsEnabled ? 1 : 0;
				limiter.onprocessorerror = () => this.useNativeLimiter(new Error("Audio processor stopped"));
				limiter.port.onmessage = ({ data }) => this.report(data);
				this.limiterNode = limiter;
				this.internalNodes.add(limiter);
				origConnect.call(limiter, this.context.destination);
				origConnect.call(this.outputGainNode, limiter);
				this.outputGainNode.disconnect(this.nativeLimiterNode);
				this.nativeLimiterNode.disconnect();
				this.limiterMode = "worklet";
				this.applySettings(settings);
			} catch (error) {
				if (this.context.state !== "closed") this.installCompatibilityProcessor(error);
			} finally {
				if (moduleUrl) URL.revokeObjectURL(moduleUrl);
				publish("protection");
			}
		}

		report(data) {
			if (!Number.isFinite(data?.reductionDb)) return;
			this.meters = data;
			this.reductionDb = Math.max(0, data.reductionDb);
			publish("protection");
		}

		// Some music pages disallow blob: scripts. Keep their content policy
		// intact and process the same stereo blocks via Web Audio callbacks.
		installCompatibilityProcessor(error) {
			const ctx = this.context;
			if (!ctx.createScriptProcessor || this.limiterNode !== this.nativeLimiterNode) {
				this.useNativeLimiter(error);
				return;
			}
			try {
				// This callback shares the UI thread. At 48 kHz a 2048-frame
				// block underruns on the first studio layout. Allow ~85 ms
				// here only. The worklet still runs at the native quantum.
				const size = ctx.sampleRate > 96000 ? 16384 : ctx.sampleRate > 48000 ? 8192 : 4096;
				const node = ctx.createScriptProcessor(size, 2, 2);
				const settings = appYa.equalizer.getSettingsSnapshot();
				const report = data => this.report(data);
				const Processor = soundProcessor(class {
					constructor() { this.port = { postMessage: report }; }
				}, ctx.sampleRate);
				const processor = new Processor({ processorOptions: this.processorSettings(settings) });
				const params = { enabled: [1] };
				const input = [[null, null]], output = [[null, null]];
				node.onaudioprocess = event => {
					try {
						for (let ch = 0; ch < 2; ch++) {
							input[0][ch] = event.inputBuffer.getChannelData(ch);
							output[0][ch] = event.outputBuffer.getChannelData(ch);
						}
						processor.process(input, output, params);
					} catch (failure) {
						node.onaudioprocess = null;
						this.useNativeLimiter(failure);
					}
				};
				this.compatibility = { params, processor };
				this.limiterNode = node;
				this.internalNodes.add(node);
				origConnect.call(node, ctx.destination);
				origConnect.call(this.outputGainNode, node);
				this.outputGainNode.disconnect(this.nativeLimiterNode);
				this.nativeLimiterNode.disconnect();
				this.limiterMode = "compatibility";
				this.applySettings(settings);
			} catch (failure) {
				this.useNativeLimiter(failure);
			}
		}

		useNativeLimiter(error) {
			this.compatibility = null;
			if (this.limiterNode !== this.nativeLimiterNode) {
				try { this.outputGainNode.disconnect(this.limiterNode); } catch (_) {}
				this.limiterNode.disconnect();
				this.limiterNode = this.nativeLimiterNode;
				origConnect.call(this.outputGainNode, this.limiterNode);
				origConnect.call(this.limiterNode, this.context.destination);
			}
			this.limiterMode = "fallback";
			if (appYa.equalizer) this.applySettings(appYa.equalizer.getSettingsSnapshot());
			globalThis.console?.warn("[AppYa/equalizer] Peak limiter fallback:", error.message);
			publish("protection");
		}

		isInternalNode(node) {
			return (
				this.internalNodes.has(node) || Boolean(node?.__appYaInternal)
			);
		}

		connectMedia(audio) {
			if (this.media === audio) return;
			this.media = audio;
			this.appliedRate = undefined;
			if (!audio?.addEventListener) return;
			const refresh = () => {
				if (this.media === audio && this.context.state !== "closed")
					this.applySettings(appYa.equalizer.getSettingsSnapshot());
			};
			const playing = () => {
				connectTransport();
				refresh();
			};
			audio.addEventListener("loadstart", () => {
				this.track = (this.track || 0) + 1;
				this.meters = null;
				refresh();
			});
			audio.addEventListener("volumechange", refresh);
			audio.addEventListener("ratechange", refresh);
			audio.addEventListener("playing", playing);
			audio.addEventListener("loadedmetadata", playing);
			this.context.addEventListener?.("statechange", () => {
				if (this.context.state === "closed") allChainsList.delete(this);
			});
			refresh();
		}

		setRate(s) {
			const audio = this.media;
			if (!audio || !Number.isFinite(audio.playbackRate)) return;
			if (this.appliedRate === audio.playbackRate && this.speed === s.speed && this.tempo === s.tempo) return;
			this.speed = s.speed;
			this.tempo = s.tempo;
			if (this.appliedRate !== audio.playbackRate) {
				this.sourceRate = audio.playbackRate;
				this.sourcePitch = audio.preservesPitch;
			}
			const speedOnly = s.speed !== 100 && s.tempo === 100;
			const rate = clamp(this.sourceRate * s.speed * s.tempo / 10000, 0.25, 4);
			const preserve = speedOnly ? false : s.tempo !== 100 ? true : this.sourcePitch;
			if (audio.preservesPitch !== preserve) audio.preservesPitch = preserve;
			if (audio.playbackRate !== rate) audio.playbackRate = rate;
			this.appliedRate = audio.playbackRate;
		}

		processorSettings(settings) {
			const s = settings.enabled ? settings.sound : defaults;
			const input = this.media?.volume ?? 1;
			// Sonata's slider already uses .01 ** (1 - x). Recover the position
			// once so switching to a linear scale doesn't stack two curves.
			const position = input > 0 ? clamp(1 + Math.log10(input) / 2, 0, 1) : 0;
			const master = volumeGain(s.master / 100, s.logarithmic);
			const mediaGain = this.media && transport?.owns(this.media) ? volumeGain(position, s.logarithmic) : input;
			const multiplier = settings.enabled && input > 0 ? master * mediaGain / input : 1;
			const level = input * multiplier;
			const tag = s.tagSource === "track" ? "trackGain" : "albumGain";
			const meta = transport?.metadata(this.media);
			const tagDb = parseFloat(meta?.replayGain?.[tag] ?? meta?.[tag] ?? this.media?.dataset?.[tag]);
			return {
				...s, level, multiplier, inputLevel: level, track: this.track || 0, tagDb,
				pitch: s.pitch + (s.tempo !== 100 ? 12 * Math.log2(s.speed / 100) : 0),
			};
		}

		applySettings(settings) {
			const time = this.context.currentTime || 0;
			const rampTime = 0.012;
			const enabled = Boolean(settings.enabled);
			const bandsEnabled = enabled && Boolean(settings.bandsEnabled);
			const dynamicsEnabled =
				enabled && Boolean(settings.dynamicsEnabled);

			setAudioParam(
				this.bypassGainNode?.gain,
				enabled ? 0.0 : 1.0,
				time,
				rampTime,
			);
			setAudioParam(
				this.processedMixGainNode?.gain,
				enabled ? 1.0 : 0.0,
				time,
				rampTime,
			);

			const design = designEqualizer(bandsEnabled ? settings.bands : ZERO_BANDS, this.context.sampleRate);
			const meta = calculateEffectivePreamp(settings, this.context.sampleRate);
			const { effectivePreampDb } = meta;
			const fx = this.processorSettings(settings);
			this.setRate(fx);
			const master = this.volumeGainNode.gain;
			setAudioParam(master, fx.multiplier, time, fx.smooth ? 0.012 : 0);

			setAudioParam(
				this.preampGainNode?.gain,
				enabled ? dbToGain(effectivePreampDb) : 0.0,
				time,
				rampTime,
			);
			for (let i = 0; i < this.bandNodes.length; i++) {
				const node = this.bandNodes[i];
				if (!node) continue;
				setAudioParam(node.gain, design.db[i], time, rampTime);
				setAudioParam(node.Q, design.q[i], time, rampTime);
			}

			const changed = this.lastLimiter !== this.limiterNode || !this.lastFX ||
				Object.keys(fx).some(key => !Object.is(this.lastFX[key], fx[key]));
			this.lastLimiter = this.limiterNode;
			this.lastFX = fx;
			if (this.compatibility) {
				if (changed) this.compatibility.processor.configure(fx);
				this.compatibility.params.enabled[0] = Number(dynamicsEnabled);
			} else if (this.limiterMode === "worklet") {
				if (changed) this.limiterNode.port.postMessage?.(fx);
				setAudioParam(this.limiterNode.parameters.get("enabled"), dynamicsEnabled ? 1 : 0, time, rampTime);
			} else {
				applyCompressorProfile(
					this.limiterNode,
					dynamicsEnabled ? { ...LIMITER_ACTIVE_PROFILE, threshold: fx.ceiling - 2 } : LIMITER_BYPASS_PROFILE,
					time,
					rampTime,
				);
			}
			return meta;
		}
	}

	const activeChains = new WeakMap();
	const allChainsList = new Set();

	function getOrCreateChain(context) {
		if (!context) return null;
		let chain = activeChains.get(context);
		if (!chain) {
			chain = new EqualizerProcessingChain(context);
			activeChains.set(context, chain);
			allChainsList.add(chain);
			if (appYa.equalizer)
				chain.applySettings(appYa.equalizer.getSettingsSnapshot());
		}
		return chain;
	}

	if (typeof AudioNode !== "undefined" && AudioNode.prototype?.connect) {
		AudioNode.prototype.connect = function (
			destination,
			outputIndex,
			inputIndex,
		) {
			recognizePreamp(this, destination);
			const isDest =
				destination &&
				((typeof AudioDestinationNode !== "undefined" &&
					destination instanceof AudioDestinationNode) ||
					destination === this.context?.destination);
			if (isDest && this.context) {
				const chain = getOrCreateChain(this.context);
				if (chain && !chain.isInternalNode(this)) {
					origConnect.call(
						this,
						chain.inputGainNode,
						outputIndex,
						inputIndex,
					);
					return destination;
				}
			}
			return origConnect.apply(this, arguments);
		};
	}

	if (
		typeof AudioContext !== "undefined" &&
		AudioContext.prototype?.createMediaElementSource
	) {
		const origCreateMediaSource =
			AudioContext.prototype.createMediaElementSource;
		AudioContext.prototype.createMediaElementSource = function (
			mediaElement,
		) {
			if (
				mediaElement?.__appYaSourceNode &&
				mediaElement.__appYaSourceContext === this
			) {
				return mediaElement.__appYaSourceNode;
			}
			const source = origCreateMediaSource.apply(this, arguments);
			if (mediaElement) {
				mediaElement.__appYaSourceNode = source;
				mediaElement.__appYaSourceContext = this;
			}
			getOrCreateChain(this).connectMedia(mediaElement);
			return source;
		};
	}

	function currentChain() {
		let fallback;
		for (const chain of allChainsList) {
			if (chain.context.state === "closed") continue;
			if (chain.media && !chain.media.paused && !chain.media.ended) return chain;
			fallback = chain;
		}
		return fallback;
	}

	// Each Sonata deck owns an AudioContext. Use the input gain solely for
	// transitions. The lyrics start gate owns the output gain, and recording
	// still sees the untouched MediaElementAudioSourceNode.
	let transport;
	function connectTransport() {
		if (typeof document === "undefined") return;
		try {
			const player = globalThis.appYaYandexDom?.soundPlayer?.(document);
			if (player) appYa.equalizer.bindPlayer(player);
		} catch (error) {
			globalThis.console?.warn("[AppYa/equalizer] Transport unavailable", error.message);
		}
	}

	const elementOf = deck => deck?.currentAudioElement?.value;
	const chainOf = deck => activeChains.get(elementOf(deck)?.__appYaSourceContext);
	function fade(deck, value, ms = 0, holdMs = 0, from) {
		const chain = chainOf(deck);
		if (!chain) return;
		const param = chain.inputGainNode.gain;
		const now = chain.context.currentTime;
		// A new deck may resolve play() before the next render quantum.
		// AudioParam.value can still contain the old gain in that case.
		const initial = from ?? param.value;
		if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(now);
		else param.cancelScheduledValues?.(now);
		if (!ms || initial === value || !param.linearRampToValueAtTime) {
			if (param.setValueAtTime) param.setValueAtTime(value, now);
			else param.value = value;
			return;
		}
		// Piecewise equal-power crossfade. Scheduled on the audio clock so
		// background timer throttling never changes the envelope.
		param.setValueAtTime(initial, now);
		if (holdMs) param.setValueAtTime(initial, now + holdMs / 1000);
		for (let i = 1; i <= 32; i++) {
			const t = i / 32;
			// Ease the angle, preserving sin² + cos² = 1 throughout
			// the overlap and zero slope at the two boundaries.
			const angle = t * t * (3 - 2 * t) * Math.PI / 2;
			const gain = value === 0 ? initial * Math.cos(angle)
				: initial + (1 - initial) * Math.sin(angle);
			param.linearRampToValueAtTime(i === 32 ? value : gain, now + (holdMs + t * ms) / 1000);
		}
	}

	function createMixer(player) {
		if (!player?.firstMediaPlayer || !player.secondMediaPlayer || !player.state?.event ||
			!player.ticker?.clearInterval || !["play", "startTimeTracking", "swapCurrentMediaPlayer",
				"pause", "resume", "stop"].every(key => typeof player[key] === "function")) return null;
		const saved = new Map();
		const current = () => player.currentMediaPlayer;
		const original = (key, ...args) => saved.get(key).call(player, ...args);
		let settings, active = false, outgoing, stopTimer, timer, waiting, requested, fadingOut, held;
		let revision = 0, warm, pendingWarm;
		// Give the idle deck a short head start using only Sonata's own
		// queue, media provider and cache. Never play, seek or swap to prime it.
		function prepareNext(next, pair, overlap, left) {
			if (!pair?.entity || !next?.preloadSrc || pendingWarm || outgoing || waiting ||
				left <= overlap || left > overlap + 10000 || !elementOf(next)?.paused ||
				(globalThis.navigator?.connection?.saveData) ||
				(next.state?.preloadingStatus?.value && next.state.preloadingStatus.value !== "idle")) return;
			const id = pair.entity.id ?? pair.entity.data?.id ?? pair.entity;
			const position = pair.positionSec ?? 0;
			if (warm?.deck === next && warm.id === id && warm.position === position) return;
			warm = { deck: next, id, position };
			const token = pendingWarm = warm;
			try {
				const task = next.preloadSrc({ entity: pair.entity, positionSec: pair.positionSec,
					bufferGoal: clamp(Math.ceil(overlap / 1000) + 2, 3, 8) });
				Promise.resolve(task).catch(() => {}).finally(() => {
					if (pendingWarm === token) pendingWarm = null;
				});
			} catch { pendingWarm = null; }
		}
		function restoreEnd() {
			if (held) {
				elementOf(held)?.removeEventListener?.("ended", holdAtEnd);
				if (held === current()) held.onEnd?.();
				held = null;
			}
		}
		function holdAtEnd() {
			if (held === current()) Promise.resolve(held.pause()).catch(() => {});
		}
		function syncEnd() {
			if (held !== current() || settings.autoNext || !active) restoreEnd();
			if (!held && active && !settings.autoNext && current()?.offEnd && elementOf(current())?.addEventListener) {
				held = current();
				held.offEnd();
				elementOf(held).addEventListener("ended", holdAtEnd);
			}
		}
		function finishOutgoing() {
			clearTimeout(stopTimer);
			const deck = outgoing;
			outgoing = null;
			if (deck && deck !== current()) {
				fade(deck, 0);
				Promise.resolve(deck.stop({ triggerAfterMediaEndPlaying: false })).catch(() => {});
			}
		}
		function cancel() {
			revision++;
			waiting?.();
			finishOutgoing();
			requested = fadingOut = null;
			fade(current(), 1, 15);
		}
		function wait(ms) {
			return new Promise(resolve => {
				const timeout = setTimeout(done, ms);
				function done() {
					clearTimeout(timeout);
					waiting = null;
					resolve();
				}
				waiting = done;
			});
		}
		function tick() {
			const deck = current();
			const audio = elementOf(deck);
			if (!active || !settings.mixing || !audio || audio.paused || audio.ended || audio.seeking ||
				!Number.isFinite(audio.duration) || audio.duration <= 0 || !chainOf(deck) || waiting ||
				player.currentContextEntityPair?.canBePlayedOnlyWithCrossing) return;
			const left = (audio.duration - audio.currentTime) * 1000 / (audio.playbackRate || 1);
			const limit = audio.duration * 450 / (audio.playbackRate || 1);
			const overlap = Math.min(limit, settings.autoOverlap);
			const next = deck === player.firstMediaPlayer ? player.secondMediaPlayer : player.firstMediaPlayer;
			const pair = player.nextContextEntityPair;
			const canMix = settings.autoNext && !settings.pauseNext && settings.autoMode === "cross" &&
				pair && !pair.canBePlayedOnlyWithCrossing;
			if (canMix) prepareNext(next, pair, overlap, left);
			const cross = canMix && chainOf(next) && chainOf(next) !== chainOf(deck);
			if (left > Math.max(overlap, settings.autoOutMs) + 200) {
				if (fadingOut) fade(deck, 1, 40);
				requested = fadingOut = null;
			}
			if (cross && fadingOut === deck) {
				fade(deck, 1, 60);
				fadingOut = null;
			}
			if (cross && left <= overlap && requested !== deck) {
				requested = deck;
				// Ask the queue for its real next item, respecting shuffle and repeat.
				player.state.event.value = "ShouldAutomoveForward";
			} else if (!cross && settings.autoOut && left <= Math.min(limit, settings.autoOutMs) && !fadingOut) {
				fadingOut = deck;
				fade(deck, 0, Math.max(0, left));
			}
		}

		async function play(args) {
			const pair = args?.currentContextEntityPair;
			if (!active || !pair || pair.canBePlayedOnlyWithCrossing || !current() || !chainOf(current())) {
				cancel();
				return original("play", args);
			}
			const s = settings;
			const old = current();
			const audio = elementOf(old);
			const auto = pair.lastChangeMethod === "autoMoveForward" || (!pair.lastChangeMethod && requested === old);
			const pause = auto && s.pauseNext;
			const prefix = auto ? "auto" : "manual";
			const duration = s[prefix + "Overlap"];
			const outMs = s.mixing && s[prefix + "Out"] ? s[prefix + "OutMs"] : 0;
			const inMs = s.mixing && s[prefix + "In"] && !pause ? s[prefix + "InMs"] : 0;
			const wasPlaying = audio && !audio.paused && !audio.ended && chainOf(old);
			const cross = s.mixing && !pause && wasPlaying &&
				(auto ? s.autoMode === "cross" : s.manualCross);
			const gap = s.mixing && auto && s.autoMode === "gap" && !pause ? s.gapMs : 0;
			const next = old === player.firstMediaPlayer ? player.secondMediaPlayer : player.firstMediaPlayer;
			const overlap = cross && chainOf(next) && chainOf(next) !== chainOf(old);
			cancel();
			const token = revision;
			warm = pendingWarm = null;
			player.ticker.clearInterval();
			if (gap || (!auto && !overlap && wasPlaying && outMs)) {
				fade(old, 0, gap ? 0 : outMs);
				await wait(gap || outMs);
				if (token !== revision) return;
			}
			restoreEnd();
			player.currentContextEntityPair = pair;
			player.nextContextEntityPair = args.nextContextEntityPair || null;
			if (overlap) {
				outgoing = old;
				player.swapCurrentMediaPlayer();
			}
			const deck = current();
			syncEnd();
			fade(deck, inMs || pause ? 0 : 1);
			try {
				const result = await deck.play({ entity: pair.entity, positionSec: pair.positionSec });
				if (token !== revision) return result;
				let attack = inMs;
				if (overlap) {
					// play() may resolve late. Never spend the rest of a full fade
					// bringing up a new track after the old one has ended.
					const remaining = (audio.duration - audio.currentTime) * 1000 / (audio.playbackRate || 1);
					const length = Number.isFinite(remaining) ? clamp(remaining, 0, duration) : duration;
					if (outMs) fade(old, 0, Math.min(length, outMs), Math.max(0, length - outMs));
					if (inMs) attack = Math.min(inMs, Math.max(20, length));
					stopTimer = setTimeout(finishOutgoing, length);
				} else if (auto && s.autoMode === "cross" && !wasPlaying) {
					attack = Math.min(attack, 25);
				}
				if (pause) await deck.pause();
				if (token === revision) fade(deck, 1, pause ? 0 : attack, 0, attack ? 0 : undefined);
				return result;
			} catch (error) {
				if (token === revision) cancel();
				throw error;
			}
		}

		function wrap(key, fn) {
			if (typeof player[key] !== "function") return;
			saved.set(key, player[key]);
			player[key] = fn;
		}
		function attach() {
			if (active) return;
			active = true;
			player.ticker.clearInterval();
			player.stopCrossing?.();
			wrap("startTimeTracking", (pair, next) => {
				if (pair?.canBePlayedOnlyWithCrossing) return original("startTimeTracking", pair, next);
				player.ticker.clearInterval();
				player.nextContextEntityPair = next || null;
			});
			wrap("play", play);
			for (const key of ["stop", "interrupt"]) wrap(key, (...args) => {
				cancel();
				restoreEnd();
				return original(key, ...args);
			});
			for (const key of ["pause", "resume", "togglePause", "setProgress"]) wrap(key, async (...args) => {
				const deck = current();
				const seeking = key === "setProgress";
				const paused = elementOf(deck)?.paused;
				const starting = key === "resume" || (key === "togglePause" && paused);
				cancel();
				const token = revision;
				const ms = seeking ? (settings.fadeSeek ? 35 : 0) : (settings.fadePause ? 90 : 0);
				if (ms && !starting && !paused && chainOf(deck)) {
					fade(deck, 0, ms);
					await wait(ms);
					if (token !== revision) return;
				}
				if (starting && ms) fade(deck, 0);
				try { return await original(key, ...args); }
				finally { if (token === revision) fade(deck, 1, ms, 0, starting && ms ? 0 : undefined); }
			});
			timer = setInterval(tick, 40);
		}
		function dispose() {
			if (!active) return;
			active = false;
			warm = pendingWarm = null;
			clearInterval(timer);
			cancel();
			restoreEnd();
			for (const [key, fn] of saved) player[key] = fn;
			fade(player.firstMediaPlayer, 1, 15);
			fade(player.secondMediaPlayer, 1, 15);
			if (player.currentContextEntityPair)
				player.startTimeTracking(player.currentContextEntityPair, player.nextContextEntityPair);
		}
		return {
			player, dispose,
			owns: audio => [player.firstMediaPlayer, player.secondMediaPlayer].some(d => elementOf(d) === audio),
			metadata: audio => elementOf(current()) === audio ? player.currentContextEntityPair?.entity?.data : null,
			update(snapshot) {
				const previous = settings;
				settings = snapshot.sound;
				if (!snapshot.enabled) return dispose();
				attach();
				if (previous && Object.keys(SOUND_PAGES.mix).some(k => previous[k] !== settings[k])) cancel();
				syncEnd();
			},
		};
	}

	appYa.equalizer = {
		sound: { ...defaults },
		defaults,
		setSound(key, value) {
			if (!Object.hasOwn(defaults, key)) return;
			const validated = validateSound(key, value);
			if (validated === this.sound[key]) return;
			this.sound[key] = validated;
			this._updateAndSync();
		},
		resetPage(page) {
			if (!Object.hasOwn(SOUND_PAGES, page)) return;
			Object.assign(this.sound, SOUND_PAGES[page]);
			if (page === "eq") {
				this.bandsEnabled = this.dynamicsEnabled = true;
				this.resetEqualizer();
			} else this._updateAndSync();
		},
		connectTransport,
		bindPlayer(player) {
			if (player === transport?.player || !chainOf(player?.currentMediaPlayer)) return;
			const mixer = createMixer(player);
			if (!mixer) return;
			transport?.dispose();
			transport = mixer;
			this.applyAudioSettings();
			publish("protection");
		},
		getMeters() {
			const chain = currentChain();
			return {
				...chain?.meters, rate: chain?.context.sampleRate || 48000,
				mode: chain?.limiterMode, mixer: Boolean(transport),
				masterDb: 20 * Math.log10(volumeGain(this.sound.master / 100, this.sound.logarithmic)),
			};
		},
		getCurve() {
			const sr = currentChain()?.context.sampleRate || 48000;
			return designEqualizer(this.enabled && this.bandsEnabled ? this.bands : ZERO_BANDS, sr).curve;
		},

		frequencies: EQ_BAND_FREQUENCIES_HZ,
		labels: EQ_BAND_LABELS,
		enabled: true,
		bandsEnabled: true,
		dynamicsEnabled: true,
		preampDb: 0,
		bands: [...ZERO_BANDS],
		presetId: "system-flat",
		presets: [...SYSTEM_PRESETS],
		effectivePreampDb: 0,
		formatDb,
		bandRange: { min: EQ_BAND_MIN_DB, max: EQ_BAND_MAX_DB },
		preampRange: { min: EQ_PREAMP_MIN_DB, max: EQ_PREAMP_MAX_DB },

		init() {
			this.loadSettings();
			this.applyAudioSettings();
			if (typeof window !== "undefined") window.addEventListener?.("pagehide", () => {
				if (this.saveTimer) this.saveSettings();
			});

			if (typeof document !== "undefined") {
				connectTransport();
				const unlock = () => {
					for (const chain of allChainsList) {
						if (chain.context?.state === "suspended")
							chain.context.resume().catch(() => {});
					}
				};
				if (typeof document.addEventListener === "function") {
					document.addEventListener("click", unlock, {
						passive: true,
						once: true,
					});
					document.addEventListener("keydown", unlock, {
						passive: true,
						once: true,
					});
				}
				if (typeof document.querySelectorAll === "function") {
					document
						.querySelectorAll("audio")
						.forEach((a) => this.connectMediaElement(a));
				}
			}
		},

		getAudioProtectionStatus(sampleRate = currentChain()?.context.sampleRate || 48000) {
			return calculateEffectivePreamp(this.getSettingsSnapshot(), sampleRate);
		},

		whenAudioReady() {
			return Promise.all([...allChainsList].map((chain) => chain.ready));
		},

		getProtectionLabel() {
			if (!this.enabled) return "Эквалайзер выключен";
			if (!this.dynamicsEnabled) return "Защита от перегруза выключена";
			const chains = [...allChainsList].filter((chain) => chain.context.state !== "closed");
			if (chains.some((chain) => chain.limiterMode === "fallback")) return "Защита: резервный режим";
			if (chains.some((chain) => chain.limiterMode === "loading")) return "Защита запускается…";
			const reduction = Math.max(0, ...chains.map((chain) => chain.reductionDb));
			return reduction >= 0.1 ? `Сдерживание пиков: ${formatDb(-reduction)}` : "Защита включена · потолок " + formatDb(this.sound.ceiling);
		},

		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},

		getSettingsSnapshot() {
			return {
				enabled: this.enabled,
				bandsEnabled: this.bandsEnabled,
				dynamicsEnabled: this.dynamicsEnabled,
				preampDb: this.preampDb,
				sound: { ...this.sound },
				bands: this.bands,
				presetId: this.presetId,
			};
		},

		connectMediaElement(audio) {
			if (!(audio instanceof HTMLMediaElement)) return;
			connectTransport();
			try {
				if (audio.crossOrigin !== "anonymous")
					audio.crossOrigin = "anonymous";
			} catch (_) {}
			setTimeout(() => {
				if (!audio.__appYaSourceNode) {
					const Ctor =
						globalThis.AudioContext ||
						globalThis.webkitAudioContext;
					if (Ctor) {
						try {
							const ctx = new Ctor();
							const source = ctx.createMediaElementSource(audio);
							origConnect.call(
								source,
								getOrCreateChain(ctx).inputGainNode,
							);
						} catch (_) {}
					}
				}
			}, 100);
		},

		// Sonata keeps two detached media elements for crossfading. Prefer the active one.
		getPlaybackOutput(audio) {
			if (audio) {
				const chain = activeChains.get(audio.__appYaSourceContext);
				return chain && chain.context.state !== "closed" ? chain.outputGainNode : null;
			}
			let fallback = null;
			for (const chain of allChainsList) {
				if (chain.context.state !== "running") continue;
				if (chain.media && !chain.media.paused && !chain.media.ended) return chain.outputGainNode;
				if (!chain.media) fallback = chain.outputGainNode;
			}
			return fallback;
		},

		applyAudioSettings() {
			const snapshot = this.getSettingsSnapshot();
			transport?.update(snapshot);
			const active = currentChain();
			if (!active) this.effectivePreampDb = calculateEffectivePreamp(snapshot, 48000).effectivePreampDb;
			for (const chain of allChainsList) {
				if (chain.context.state === "closed") { allChainsList.delete(chain); continue; }
				const meta = chain.applySettings(snapshot);
				if (meta && chain === active) this.effectivePreampDb = meta.effectivePreampDb;
			}
		},

		loadSettings() {
			try {
				const raw = localStorage.getItem(STORAGE_KEY);
				if (raw) {
					const data = JSON.parse(raw);
					for (const key of Object.keys(defaults)) this.sound[key] = validateSound(key, data.sound?.[key]);
					if (typeof data.enabled === "boolean")
						this.enabled = data.enabled;
					if (typeof data.bandsEnabled === "boolean")
						this.bandsEnabled = data.bandsEnabled;
					if (typeof data.dynamicsEnabled === "boolean")
						this.dynamicsEnabled = data.dynamicsEnabled;
					// Old normalization was static attenuation, not track loudness
					// normalization. Migrate either protection to the single limiter.
					if (data.settingsVersion !== 2 && data.normalizeEnabled === true)
						this.dynamicsEnabled = true;
					if (Number.isFinite(data.preampDb))
						this.preampDb = clamp(
							data.preampDb,
							EQ_PREAMP_MIN_DB,
							EQ_PREAMP_MAX_DB,
						);
					if (Array.isArray(data.bands) && data.bands.length === 20) {
						this.bands = data.bands.map((v) =>
							clamp(v, EQ_BAND_MIN_DB, EQ_BAND_MAX_DB),
						);
					}
					if (typeof data.presetId === "string")
						this.presetId = data.presetId;
					if (Array.isArray(data.userPresets)) {
						this.presets = [
							...SYSTEM_PRESETS,
							...data.userPresets.filter(
								(p) => p?.id && !p.system,
							),
						];
					}
				}
			} catch (_) {}
		},

		saveSettings() {
			clearTimeout(this.saveTimer);
			this.saveTimer = null;
			try {
				localStorage.setItem(
					STORAGE_KEY,
					JSON.stringify({
						settingsVersion: 2,
						enabled: this.enabled,
						bandsEnabled: this.bandsEnabled,
						dynamicsEnabled: this.dynamicsEnabled,
						preampDb: this.preampDb,
						sound: { ...this.sound },
						bands: this.bands,
						presetId: this.presetId,
						userPresets: this.presets.filter((p) => !p.system),
					}),
				);
			} catch (_) {}
		},

		_updateAndSync(detectPreset = false) {
			if (detectPreset) this.detectMatchingPreset();
			this.applyAudioSettings();
			// A drag can deliver hundreds of changes. Keep synchronous
			// localStorage writes off the compatibility audio callback.
			if (typeof window === "undefined" || !window.addEventListener) this.saveSettings();
			else {
				clearTimeout(this.saveTimer);
				this.saveTimer = setTimeout(() => this.saveSettings(), 180);
			}
			publish("settings");
		},

		setBand(index, val) {
			this.setBands([[Number(index), val]]);
		},

		setBands(points) {
			let changed = false;
			for (const [i, db] of points) {
				if (!Number.isInteger(i) || i < 0 || i >= this.bands.length) continue;
				const gain = clamp(db, EQ_BAND_MIN_DB, EQ_BAND_MAX_DB);
				if (gain === this.bands[i]) continue;
				this.bands[i] = gain;
				changed = true;
			}
			if (changed) this._updateAndSync(true);
		},

		setPreamp(val) {
			this.preampDb = clamp(val, EQ_PREAMP_MIN_DB, EQ_PREAMP_MAX_DB);
			this._updateAndSync(true);
		},

		setEnabled(val) {
			this.enabled = Boolean(val);
			this._updateAndSync();
		},
		setBandsEnabled(val) {
			this.bandsEnabled = Boolean(val);
			this._updateAndSync();
		},
		setDynamicsEnabled(val) {
			this.dynamicsEnabled = Boolean(val);
			this._updateAndSync();
		},

		applyPreset(presetId) {
			const preset = this.presets.find((p) => p.id === presetId);
			if (!preset) return;
			this.presetId = preset.id;
			this.preampDb = clamp(preset.preamp, EQ_PREAMP_MIN_DB, EQ_PREAMP_MAX_DB);
			this.bands = Array.isArray(preset.bands) && preset.bands.length === ZERO_BANDS.length
				? preset.bands.map(value => clamp(value, EQ_BAND_MIN_DB, EQ_BAND_MAX_DB))
				: [...ZERO_BANDS];
			this._updateAndSync();
		},

		detectMatchingPreset() {
			const match = this.presets.find((p) => {
				if (p.id === "custom") return false;
				if (Math.abs((p.preamp || 0) - this.preampDb) > 0.05)
					return false;
				if (!Array.isArray(p.bands) || p.bands.length !== 20)
					return false;
				for (let i = 0; i < 20; i++) {
					if (Math.abs(p.bands[i] - this.bands[i]) > 0.05)
						return false;
				}
				return true;
			});
			this.presetId = match ? match.id : "custom";
		},

		getPresetName() {
			const preset = this.presets.find((p) => p.id === this.presetId);
			return preset ? preset.name : "Своя настройка";
		},

		saveCustomPreset(name) {
			const trimmed =
				String(name || "")
					.trim()
					.slice(0, 40) || `Пресет ${this.presets.length + 1}`;
			const id = `custom-${Date.now()}`;
			this.presets.push({
				id,
				name: trimmed,
				bands: [...this.bands],
				preamp: this.preampDb,
				system: false,
			});
			this.presetId = id;
			this.saveSettings();
			publish("settings");
		},

		deletePreset(id) {
			const idx = this.presets.findIndex((p) => p.id === id && !p.system);
			if (idx >= 0) {
				this.presets.splice(idx, 1);
				if (this.presetId === id) this.applyPreset("system-flat");
				else {
					this.saveSettings();
					publish("settings");
				}
			}
		},

		resetEqualizer() {
			this.applyPreset("system-flat");
		},
	};

	appYa.equalizer.init();
	globalThis.appYaEqualizer = appYa.equalizer;
	if (typeof module !== "undefined" && module.exports)
		module.exports = appYa.equalizer;
})();
