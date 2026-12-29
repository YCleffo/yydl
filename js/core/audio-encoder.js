(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const checkAbort = (signal) => {
		if (signal?.aborted) throw Object.assign(new Error("Download cancelled"), { name: "AbortError" });
	};
	const isMp3 = (bytes) =>
		(bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) === 0x02);

	async function encodePcm(audio, { signal, onProgress } = {}) {
		if (!globalThis.lamejs?.Mp3Encoder) throw new Error("MP3-кодировщик не загружен");
		if (!audio.length || ![1, 2].includes(audio.numberOfChannels))
			throw new Error("Неподдерживаемое количество аудиоканалов");
		const encoder = new globalThis.lamejs.Mp3Encoder(audio.numberOfChannels, audio.sampleRate, 192);
		const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
		const pcm = channels.map(() => new Int16Array(1152));
		const chunks = [];
		let lastYield = Date.now();
		for (let offset = 0; offset < audio.length; offset += 1152) {
			checkAbort(signal);
			const count = Math.min(1152, audio.length - offset);
			for (let n = 0; n < channels.length; n++) {
				const channel = channels[n];
				if (count < 1152) pcm[n] = pcm[n].subarray(0, count);
				const block = pcm[n];
				for (let i = 0; i < block.length; i++) {
					const value = Math.max(-1, Math.min(1, channel[offset + i]));
					block[i] = Math.round(value * (value < 0 ? 32768 : 32767));
				}
			}
			const data = encoder.encodeBuffer(pcm[0], pcm[1]);
			if (data.length) chunks.push(new Uint8Array(data));
			if (Date.now() - lastYield > 40) {
				onProgress?.(Math.min(99, Math.floor((offset + count) / audio.length * 100)));
				await new Promise((resolve) => setTimeout(resolve, 0));
				lastYield = Date.now();
			}
		}
		const tail = encoder.flush();
		if (tail.length) chunks.push(new Uint8Array(tail));
		const result = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
		let offset = 0;
		for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
		if (!isMp3(result)) throw new Error("Не удалось создать MP3");
		onProgress?.(100);
		return result.buffer;
	}
	async function prepareAudioBytes(buffer, options = {}) {
		checkAbort(options.signal);
		const input = ArrayBuffer.isView(buffer) ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) : new Uint8Array(buffer);
		const bytes = await core.stripId3(input);
		if (isMp3(bytes)) return buffer;
		options.onProgress?.(0);
		// Decode the source to PCM before encoding a real MP3 stream.
		const Context = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
		if (!Context) throw new Error("Аудиодекодер недоступен в этом браузере");
		const context = new Context(2, 1, 44100);
		// Web Audio takes ownership. The download runner can give up its original
		// buffer here, while callers retaining their input still get a copy.
		const encoded = options.consume && !bytes.byteOffset && bytes.length === bytes.buffer.byteLength
			? bytes.buffer : bytes.slice().buffer;
		const audio = await context.decodeAudioData(encoded);
		checkAbort(options.signal);
		return encodePcm(audio, options);
	}
	core.audioEncoder = { prepareAudioBytes, encodePcm };
})();
