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
	const EQ_PREAMP_MIN_DB = -25;
	const EQ_PREAMP_MAX_DB = 20;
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
	const EQ_BAND_Q = 1 / (Math.pow(2, 0.25) - Math.pow(2, -0.25));

	// Self-contained module loaded on the audio thread, without eval or Node access.
	function registerPeakLimiter() {
		class AppYaPeakLimiter extends AudioWorkletProcessor {
			static get parameterDescriptors() {
				return [{ name: "enabled", defaultValue: 1, minValue: 0, maxValue: 1, automationRate: "k-rate" }];
			}

			constructor() {
				super();
				this.delay = Math.ceil(sampleRate * 0.005);
				this.length = this.delay + 1;
				this.buffers = [new Float32Array(this.length), new Float32Array(this.length)];
				this.peaks = new Float32Array(this.length);
				this.indices = new Float64Array(this.length);
				this.head = 0;
				this.count = 0;
				this.frame = 0;
				this.gain = 1;
				this.ceiling = Math.pow(10, -1 / 20);
				this.attack = Math.exp(-1 / (sampleRate * 0.0005));
				this.release = Math.exp(-1 / (sampleRate * 0.12));
				this.reportFrames = 0;
				this.minGain = 1;
			}

			process(inputs, outputs, parameters) {
				const input = inputs[0];
				const output = outputs[0];
				if (!output?.length) return true;
				const enabled = parameters.enabled[0] >= 0.5;
				for (let i = 0; i < output[0].length; i++) {
					const oldest = this.frame - this.delay;
					while (this.count && this.indices[this.head] < oldest) {
						this.head = (this.head + 1) % this.length;
						this.count--;
					}
					const write = this.frame % this.length;
					let peak = 0;
					for (let ch = 0; ch < output.length; ch++) {
						const value = input?.[ch]?.[i] ?? 0;
						const finite = Number.isFinite(value) ? value : 0;
						this.buffers[ch][write] = finite;
						peak = Math.max(peak, Math.abs(finite));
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
					const coefficient = target < this.gain ? this.attack : this.release;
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
					this.minGain = Math.min(this.minGain, gain);
					this.frame++;
				}
				this.reportFrames += output[0].length;
				if (this.reportFrames >= sampleRate / 10) {
					this.port.postMessage({ reductionDb: -20 * Math.log10(Math.max(1e-12, this.minGain)) });
					this.reportFrames = 0;
					this.minGain = 1;
				}
				return true;
			}
		}
		registerProcessor("appya-peak-limiter", AppYaPeakLimiter);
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

	function resolveEqBandQ() {
		// These twenty centers are half an octave apart. Broad Q=1.12 filters
		// compounded three +15 dB bass sliders into about +33 dB of gain.
		return EQ_BAND_Q;
	}

	// RBJ peaking biquad transfer function: estimate the actual combined gain
	// across the whole audible spectrum, including overlapping +/- EQ bands.
	// Unlike summing the slider values, this follows the digital filter response
	// at the current AudioContext's sampling rate and Nyquist frequency.
	function calculateEqPeakBoostDb(gainsDb, sampleRate) {
		const sr = Number.isFinite(sampleRate) && sampleRate >= 8000
			? sampleRate : 48000;
		const nyquist = sr / 2;
		const coefficients = [];
		for (let i = 0; i < EQ_BAND_FREQUENCIES_HZ.length; i++) {
			const gainDb = clamp(gainsDb?.[i] ?? 0, EQ_BAND_MIN_DB, EQ_BAND_MAX_DB);
			if (Math.abs(gainDb) < 0.0001) continue;
			const frequency = Math.min(EQ_BAND_FREQUENCIES_HZ[i], nyquist);
			const omega = 2 * Math.PI * frequency / sr;
			const q = resolveEqBandQ();
			const alpha = Math.sin(omega) / (2 * q);
			const a = Math.pow(10, gainDb / 40);
			coefficients.push({
				b0: 1 + alpha * a,
				b1: -2 * Math.cos(omega),
				b2: 1 - alpha * a,
				a0: 1 + alpha / a,
				a1: -2 * Math.cos(omega),
				a2: 1 - alpha / a,
			});
		}
		if (!coefficients.length) return 0;
		let peakDb = 0;
		const samples = 384;
		for (let i = 0; i <= samples; i++) {
			// Logarithmic samples for accurate low-bass coverage, plus DC/Nyquist.
			const hz = i === 0 ? 0 : i === samples ? nyquist
				: 20 * Math.pow(nyquist / 20, (i - 1) / (samples - 1));
			const omega = 2 * Math.PI * hz / sr;
			const cos1 = Math.cos(omega);
			const sin1 = Math.sin(omega);
			const cos2 = 2 * cos1 * cos1 - 1;
			const sin2 = 2 * sin1 * cos1;
			let totalDb = 0;
			for (const c of coefficients) {
				const nr = c.b0 + c.b1 * cos1 + c.b2 * cos2;
				const ni = c.b1 * sin1 + c.b2 * sin2;
				const dr = c.a0 + c.a1 * cos1 + c.a2 * cos2;
				const di = c.a1 * sin1 + c.a2 * sin2;
				const numerator = nr * nr + ni * ni;
				const denominator = dr * dr + di * di;
				if (numerator > 0 && denominator > 0) {
					totalDb += 10 * Math.log10(numerator / denominator);
				}
			}
			peakDb = Math.max(peakDb, totalDb);
		}
		return peakDb;
	}

	function calculateEffectivePreamp(settings, sampleRate) {
		if (!settings.enabled) return {
			effectivePreampDb: 0, safetyCompDb: 0, eqCompensationDb: 0,
			peakBoostDb: 0,
		};
		const userPreampDb = clamp(settings.preampDb ?? 0, EQ_PREAMP_MIN_DB, EQ_PREAMP_MAX_DB);
		const gains = settings.bandsEnabled ? settings.bands : ZERO_BANDS;
		const peakBoostDb = calculateEqPeakBoostDb(gains, sampleRate);
		return {
			// Manual gain must remain manual; only actual audio peaks are limited.
			effectivePreampDb: userPreampDb,
			safetyCompDb: 0,
			eqCompensationDb: 0,
			peakBoostDb,
		};
	}

	const origConnect =
		(typeof AudioNode !== "undefined" && AudioNode.prototype?.connect) ||
		function () {};
	let isCreatingInternalFilter = false;

	function setAudioParam(param, val, time = 0, ramp = 0.04) {
		if (!param) return;
		if (typeof param.setTargetAtTime === "function")
			param.setTargetAtTime(val, time, ramp);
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

	function neutralizeNativeFilter(filter) {
		if (!filter?.gain) return;
		try {
			filter.gain.value = 0;
			const zero = function () {
				filter.gain.value = 0;
				return this;
			};
			const noop = function () {
				return this;
			};
			filter.gain.setValueAtTime = zero;
			filter.gain.setTargetAtTime = zero;
			filter.gain.linearRampToValueAtTime = noop;
			filter.gain.exponentialRampToValueAtTime = noop;
			filter.gain.setValueCurveAtTime = noop;
			try {
				Object.defineProperty(filter.gain, "value", {
					get: () => 0,
					set: () => {},
					configurable: true,
					enumerable: true,
				});
			} catch (_) {}
		} catch (_) {}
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
				neutralizeNativeFilter(filter);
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
					band.Q.value = resolveEqBandQ();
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
					`(${registerPeakLimiter.toString()})();`,
				], { type: "text/javascript" }));
				await this.context.audioWorklet.addModule(moduleUrl);
				if (this.context.state === "closed") return;
				const limiter = new AudioWorkletNode(this.context, "appya-peak-limiter", {
					numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
					channelCount: 2, channelCountMode: "explicit", channelInterpretation: "speakers",
				});
				const settings = appYa.equalizer.getSettingsSnapshot();
				limiter.parameters.get("enabled").value = settings.enabled && settings.dynamicsEnabled ? 1 : 0;
				limiter.onprocessorerror = () => this.useNativeLimiter(new Error("Audio processor stopped"));
				limiter.port.onmessage = ({ data }) => {
					if (Number.isFinite(data?.reductionDb)) {
						this.reductionDb = Math.max(0, data.reductionDb);
						publish("protection");
					}
				};
				this.limiterNode = limiter;
				this.internalNodes.add(limiter);
				origConnect.call(limiter, this.context.destination);
				origConnect.call(this.outputGainNode, limiter);
				this.outputGainNode.disconnect(this.nativeLimiterNode);
				this.nativeLimiterNode.disconnect();
				this.limiterMode = "worklet";
				this.applySettings(settings);
			} catch (error) {
				this.useNativeLimiter(error);
			} finally {
				if (moduleUrl) URL.revokeObjectURL(moduleUrl);
				publish("protection");
			}
		}

		useNativeLimiter(error) {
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

		applySettings(settings) {
			const time = this.context.currentTime || 0;
			const rampTime = 0.04;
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

			const gains = Array.isArray(settings.bands)
				? settings.bands
				: ZERO_BANDS;
			const activeBandGains =
				enabled && bandsEnabled ? gains : ZERO_BANDS;
			const meta = calculateEffectivePreamp({
				...settings,
				bandsEnabled: bandsEnabled,
			}, this.context.sampleRate);
			const { effectivePreampDb } = meta;

			setAudioParam(
				this.preampGainNode?.gain,
				enabled ? dbToGain(effectivePreampDb) : 0.0,
				time,
				rampTime,
			);
			for (let i = 0; i < this.bandNodes.length; i++) {
				const node = this.bandNodes[i];
				if (!node) continue;
				const targetGain =
					activeBandGains[i] !== undefined
						? clamp(
								activeBandGains[i],
								EQ_BAND_MIN_DB,
								EQ_BAND_MAX_DB,
							)
						: 0;
				setAudioParam(node.gain, targetGain, time, rampTime);
				setAudioParam(
					node.Q,
					resolveEqBandQ(),
					time,
					rampTime,
				);
			}

			if (this.limiterMode === "worklet") {
				setAudioParam(this.limiterNode.parameters.get("enabled"), dynamicsEnabled ? 1 : 0, time, rampTime);
			} else {
				applyCompressorProfile(
					this.limiterNode,
					dynamicsEnabled ? LIMITER_ACTIVE_PROFILE : LIMITER_BYPASS_PROFILE,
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
			getOrCreateChain(this).media = mediaElement;
			return source;
		};
	}

	appYa.equalizer = {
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

			if (typeof document !== "undefined") {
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

		getAudioProtectionStatus(sampleRate = 48000) {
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
			return reduction >= 0.1 ? `Сдерживание пиков: ${formatDb(-reduction)}` : "Защита включена · потолок −1 дБ";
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
				bands: this.bands,
				presetId: this.presetId,
			};
		},

		connectMediaElement(audio) {
			if (!(audio instanceof HTMLMediaElement)) return;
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
			this.effectivePreampDb = calculateEffectivePreamp(snapshot, 48000).effectivePreampDb;
			for (const chain of allChainsList) {
				const meta = chain.applySettings(snapshot);
				if (meta) this.effectivePreampDb = meta.effectivePreampDb;
			}
		},

		loadSettings() {
			try {
				const raw = localStorage.getItem(STORAGE_KEY);
				if (raw) {
					const data = JSON.parse(raw);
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
			try {
				localStorage.setItem(
					STORAGE_KEY,
					JSON.stringify({
						settingsVersion: 2,
						enabled: this.enabled,
						bandsEnabled: this.bandsEnabled,
						dynamicsEnabled: this.dynamicsEnabled,
						preampDb: this.preampDb,
						bands: this.bands,
						presetId: this.presetId,
						userPresets: this.presets.filter((p) => !p.system),
					}),
				);
			} catch (_) {}
		},

		_updateAndSync(detectPreset = false) {
			if (detectPreset) this.detectMatchingPreset();
			this.saveSettings();
			this.applyAudioSettings();
			publish("settings");
		},

		setBand(index, val) {
			const idx = Number(index);
			if (!Number.isInteger(idx) || idx < 0 || idx >= this.bands.length) return;
			this.bands[idx] = clamp(val, EQ_BAND_MIN_DB, EQ_BAND_MAX_DB);
			this._updateAndSync(true);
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
