(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const checkAbort = (signal) => {
		if (signal?.aborted) throw Object.assign(new Error("Download cancelled"), { name: "AbortError" });
	};
	const isMp3 = (bytes) =>
		(bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
		(bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) === 0x02);

	async function encodePcm(audio, { signal, onProgress } = {}) {
		if (!globalThis.lamejs?.Mp3Encoder) throw new Error("MP3-кодировщик не загружен");
		if (!audio.length || ![1, 2].includes(audio.numberOfChannels))
			throw new Error("Неподдерживаемое количество аудиоканалов");
		const encoder = new globalThis.lamejs.Mp3Encoder(audio.numberOfChannels, audio.sampleRate, 192);
		const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
		const chunks = [];
		let lastYield = Date.now();
		for (let offset = 0; offset < audio.length; offset += 1152) {
			checkAbort(signal);
			const pcm = channels.map((channel) => {
				const block = new Int16Array(Math.min(1152, audio.length - offset));
				for (let i = 0; i < block.length; i++) {
					const value = Math.max(-1, Math.min(1, channel[offset + i]));
					block[i] = Math.round(value * (value < 0 ? 32768 : 32767));
				}
				return block;
			});
			const data = encoder.encodeBuffer(pcm[0], pcm[1]);
			if (data.length) chunks.push(new Uint8Array(data));
			if (Date.now() - lastYield > 40) {
				onProgress?.(Math.min(99, Math.floor((offset + Math.min(1152, audio.length - offset)) / audio.length * 100)));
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
		const bytes = new Uint8Array(buffer);
		if (isMp3(bytes)) return buffer;
		options.onProgress?.(0);
		// Decode the source to PCM before encoding a real MP3 stream.
		const Context = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
		if (!Context) throw new Error("Аудиодекодер недоступен в этом браузере");
		const context = new Context(2, 1, 44100);
		const audio = await context.decodeAudioData(bytes.slice().buffer);
		checkAbort(options.signal);
		return encodePcm(audio, options);
	}
	core.audioEncoder = { prepareAudioBytes, encodePcm };
})();
