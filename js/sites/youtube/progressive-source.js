import {
	BufferSource,
	BufferTarget,
	Conversion,
	Input,
	MP4,
	Mp4OutputFormat,
	Output,
} from "mediabunny";

async function remux(bytes) {
	const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	const input = new Input({ formats: [MP4], source: new BufferSource(source) });
	if (!await input.getPrimaryVideoTrack() || !await input.getPrimaryAudioTrack())
		throw new Error("MP4 must contain video and audio before finalizing");

	const output = new Output({
		format: new Mp4OutputFormat({ fastStart: "in-memory" }),
		target: new BufferTarget(),
	});
	const conversion = await Conversion.init({
		input,
		output,
		copy: { mode: "forced" },
	});
	if (!conversion.isValid)
		throw new Error("MP4 cannot be finalized without re-encoding");
	await conversion.execute();

	const result = new Uint8Array(output.target.buffer);
	const verified = new Input({ formats: [MP4], source: new BufferSource(result) });
	if (!await verified.getPrimaryVideoTrack() || !await verified.getPrimaryAudioTrack())
		throw new Error("Finalized MP4 is missing video or audio");
	const boxes = globalThis.appYaMp4?.parseBoxes?.(result) || [];
	const moov = boxes.find((box) => box.type === "moov");
	const mdat = boxes.find((box) => box.type === "mdat");
	if (!moov || !mdat || moov.offset > mdat.offset ||
		boxes.some((box) => box.type === "moof"))
		throw new Error("Finalized MP4 is not a progressive file");
	return result;
}

async function extractAudio(bytes, { signal, title, author } = {}) {
	const input = new Input({ formats: [MP4], source: new BufferSource(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)) });
	try {
		if (!await input.getPrimaryAudioTrack()) throw new Error("В этом видео нет аудиодорожки");
		const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
		const conversion = await Conversion.init({ input, output, video: { discard: true }, copy: { mode: "forced" } });
		if (!conversion.isValid) throw new Error("Аудиодорожка не поддерживает сохранение в M4A");
		const abort = () => conversion.cancel().catch(() => {});
		if (signal?.aborted) throw new DOMException("Download cancelled", "AbortError");
		signal?.addEventListener("abort", abort, { once: true });
		try { await conversion.execute(); } finally { signal?.removeEventListener("abort", abort); }
		if (signal?.aborted) throw new DOMException("Download cancelled", "AbortError");
		const result = new Uint8Array(output.target.buffer);
		const verified = new Input({ formats: [MP4], source: new BufferSource(result) });
		try {
			if (!await verified.getPrimaryAudioTrack() || await verified.getPrimaryVideoTrack()) throw new Error("Не удалось извлечь отдельную аудиодорожку");
		} finally { verified.dispose(); }
		return globalThis.appYaMp4?.injectMetadata?.(result, { title, author }) || result;
	} finally { input.dispose(); }
}

globalThis.appYaMediaProcessing = { extractAudio };
globalThis.appYaYoutubeProgressive = { remux, extractAudio };
