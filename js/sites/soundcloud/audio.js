(() => {
	const core = globalThis.appYaCore;
	const source = core.sources.get("soundcloud");
	const policy = globalThis.appYaSoundcloudMedia.policy;
	const MAX_BYTES = 256 * 1024 * 1024;
	const checkAbort = (signal) => {
		if (signal?.aborted) throw Object.assign(new Error("Download cancelled"), { name: "AbortError" });
	};
	const checkUrl = (value, base) => {
		const url = new URL(value, base).href;
		if (!policy.validateMediaUrl(url) || !url.startsWith("https:"))
			throw new Error("Недопустимый адрес аудиопотока SoundCloud");
		return url;
	};
	async function fetchDownloadBytes(url, options = {}, depth = 0) {
		checkAbort(options.signal);
		if (depth > 3) throw new Error("Слишком много вложенных HLS-плейлистов");
		// The first response may be a tiny manifest. Its Content-Length is not
		// the audio size and must never advance the track to 98%.
		const bytes = await core.fetchBinaryWithProgress(checkUrl(url), {
			...options, onProgress: (loaded, _total, _complete, attempt) => options.onProgress?.(loaded, 0, false, attempt),
		});
		const prefix = new TextDecoder().decode(new Uint8Array(bytes).subarray(0, 32)).trimStart();
		if (!prefix.startsWith("#EXTM3U")) {
			options.onProgress?.(bytes.byteLength, bytes.byteLength, true, 1);
			return bytes;
		}
		const text = new TextDecoder().decode(bytes);
		if (/#EXT-X-KEY:(?!METHOD=NONE(?:,|\s|$))/i.test(text))
			throw new Error("Зашифрованный поток SoundCloud не поддерживается");
		if (/#EXT-X-BYTERANGE|#EXT-X-MAP:[^\r\n]*BYTERANGE/i.test(text))
			throw new Error("HLS с диапазонами байтов не поддерживается");
		const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
		const variants = lines.filter((line) => !line.startsWith("#"));
		if (text.includes("#EXT-X-STREAM-INF:")) {
			if (!variants.length) throw new Error("Пустой HLS-плейлист SoundCloud");
			return fetchDownloadBytes(checkUrl(variants[0], url), options, depth + 1);
		}
		if (!text.includes("#EXT-X-ENDLIST") || !variants.length)
			throw new Error("Незавершённый HLS-плейлист SoundCloud");
		// Keep MAP changes in their original position, including relative URIs.
		const urls = lines.flatMap((line) => {
			if (line.startsWith("#EXT-X-MAP:")) {
				const uri = line.match(/URI="([^"]+)"/)?.[1];
				if (!uri) throw new Error("Некорректный HLS init-сегмент");
				return [checkUrl(uri, url)];
			}
			return line.startsWith("#") ? [] : [checkUrl(line, url)];
		});
		const chunks = new Array(urls.length);
		const loaded = new Array(urls.length).fill(0);
		const controller = new AbortController();
		const abort = () => controller.abort();
		options.signal?.addEventListener("abort", abort, { once: true });
		if (options.signal?.aborted) abort();
		let size = 0;
		let cursor = 0;
		let completed = 0;
		// Segment counts provide a real completion measure before byte lengths are known.
		// Keep final 100% for the complete assembly, never a single HTTP response.
		const report = () => options.onProgress?.(
			loaded.reduce((sum, value) => sum + value, 0), 0, false, 1,
			{ percent: Math.min(98, Math.floor(completed / urls.length * 98)) },
		);
		const worker = async () => {
			while (cursor < urls.length) {
				checkAbort(controller.signal);
				const index = cursor++;
				const chunk = await core.fetchBinaryWithProgress(urls[index], {
					...options, signal: controller.signal, expectedLength: 0,
					onProgress: (received) => { loaded[index] = received; report(); },
				});
				checkAbort(controller.signal);
				size += chunk.byteLength;
				if (size > MAX_BYTES) throw new Error("Аудио превышает лимит обработки 256 МБ");
				chunks[index] = new Uint8Array(chunk);
				loaded[index] = chunk.byteLength;
				completed++;
				report();
			}
		};
		try {
			await Promise.all(Array.from({ length: Math.min(4, urls.length) }, () => worker().catch((error) => {
				abort();
				throw error;
			})));
		} finally {
			options.signal?.removeEventListener("abort", abort);
		}
		const result = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
		options.onProgress?.(size, size, true, 1);
		return result.buffer;
	}
	const prepareAudioBytes = (...args) => core.audioEncoder.prepareAudioBytes(...args);
	const encodePcm = (...args) => core.audioEncoder.encodePcm(...args);
	source.fetchDownloadBytes = fetchDownloadBytes;
	source.prepareAudioBytes = prepareAudioBytes;
	globalThis.appYaSoundcloudAudio = { fetchDownloadBytes, prepareAudioBytes, encodePcm };
})();
