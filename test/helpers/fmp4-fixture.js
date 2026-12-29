function writeU32(buf, offset, value) {
	buf[offset] = (value >>> 24) & 0xff;
	buf[offset + 1] = (value >>> 16) & 0xff;
	buf[offset + 2] = (value >>> 8) & 0xff;
	buf[offset + 3] = value & 0xff;
}

function writeU64(buf, offset, value) {
	const big = BigInt(value);
	writeU32(buf, offset, Number((big >> 32n) & 0xffffffffn));
	writeU32(buf, offset + 4, Number(big & 0xffffffffn));
}

function makeBox(type, payload = new Uint8Array(0)) {
	const out = new Uint8Array(8 + payload.length);
	writeU32(out, 0, out.length);
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	out.set(payload, 8);
	return out;
}

function concat(...arrays) {
	const out = new Uint8Array(
		arrays.reduce((sum, item) => sum + item.length, 0),
	);
	let offset = 0;
	for (const item of arrays) {
		out.set(item, offset);
		offset += item.length;
	}
	return out;
}

function makeSingleTrackFmp4(kind, options = {}) {
	const isAudio = kind === "audio";
	const trackId = options.trackId || 1;
	const movieTimescale = options.movieTimescale || (isAudio ? 44100 : 15360);
	const mediaTimescale = options.mediaTimescale || movieTimescale;
	const sampleDuration = options.sampleDuration || (isAudio ? 1024 : 512);
	const sampleSize = options.sampleSize || (isAudio ? 16 : 32);
	const sampleCount = options.sampleCount || 2;
	const totalDuration = sampleDuration * sampleCount;

	const ftyp = makeBox(
		"ftyp",
		new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]),
	);

	const mvhdPayload = new Uint8Array(100);
	writeU32(mvhdPayload, 12, movieTimescale);
	writeU32(
		mvhdPayload,
		16,
		Math.round((totalDuration * movieTimescale) / mediaTimescale),
	);
	const mvhd = makeBox("mvhd", mvhdPayload);

	const tkhdPayload = new Uint8Array(84);
	writeU32(tkhdPayload, 12, trackId);
	writeU32(
		tkhdPayload,
		20,
		Math.round((totalDuration * movieTimescale) / mediaTimescale),
	);
	const tkhd = makeBox("tkhd", tkhdPayload);

	const mdhdPayload = new Uint8Array(24);
	writeU32(mdhdPayload, 12, mediaTimescale);
	writeU32(mdhdPayload, 16, totalDuration);
	const mdhd = makeBox("mdhd", mdhdPayload);

	const hdlrPayload = new Uint8Array(24);
	const handler = isAudio ? "soun" : "vide";
	for (let i = 0; i < 4; i++) hdlrPayload[8 + i] = handler.charCodeAt(i);
	const hdlr = makeBox("hdlr", hdlrPayload);

	const stsdPayload = new Uint8Array(8);
	writeU32(stsdPayload, 4, 0);
	const stsd = makeBox("stsd", stsdPayload);
	const stbl = makeBox("stbl", stsd);
	const minf = makeBox("minf", stbl);
	const mdia = makeBox("mdia", concat(mdhd, hdlr, minf));
	const trak = makeBox("trak", concat(tkhd, mdia));

	const trexPayload = new Uint8Array(24);
	writeU32(trexPayload, 4, trackId);
	writeU32(trexPayload, 8, 1);
	writeU32(trexPayload, 12, sampleDuration);
	writeU32(trexPayload, 16, sampleSize);
	writeU32(trexPayload, 20, 0);
	const trex = makeBox("trex", trexPayload);
	const mvex = makeBox("mvex", trex);
	const moov = makeBox("moov", concat(mvhd, trak, mvex));

	const tfhdPayload = new Uint8Array(
		options.absoluteBaseDataOffset ? 24 : 16,
	);
	const tfhdFlags =
		(options.absoluteBaseDataOffset ? 0x000001 : 0x020000) |
		0x000002 |
		0x000008 |
		0x000010;
	writeU32(tfhdPayload, 0, tfhdFlags);
	writeU32(tfhdPayload, 4, trackId);
	let tfhdCursor = 8;
	if (options.absoluteBaseDataOffset) {
		writeU64(tfhdPayload, tfhdCursor, 0);
		tfhdCursor += 8;
	}
	writeU32(tfhdPayload, tfhdCursor, 1);
	writeU32(tfhdPayload, tfhdCursor + 4, sampleDuration);
	writeU32(tfhdPayload, tfhdCursor + 8, sampleSize);
	const tfhd = makeBox("tfhd", tfhdPayload);

	const tfdtPayload = new Uint8Array(8);
	writeU32(tfdtPayload, 4, 0);
	const tfdt = makeBox("tfdt", tfdtPayload);

	const trunPayload = new Uint8Array(12);
	writeU32(trunPayload, 0, 0x000001);
	writeU32(trunPayload, 4, sampleCount);
	const trun = makeBox("trun", trunPayload);
	const traf = makeBox("traf", concat(tfhd, tfdt, trun));
	const mfhdPayload = new Uint8Array(8);
	writeU32(mfhdPayload, 4, 1);
	const mfhd = makeBox("mfhd", mfhdPayload);
	const moof = makeBox("moof", concat(mfhd, traf));

	const moofOffset = ftyp.length + moov.length;
	if (options.absoluteBaseDataOffset) {
		const tfhdBoxOffset = 8 + mfhd.length + 8;
		const baseField = tfhdBoxOffset + 8 + 8;
		writeU64(moof, baseField, moofOffset);
	}
	const trunBoxOffset = 8 + mfhd.length + 8 + tfhd.length + tfdt.length;
	const trunDataOffsetField = trunBoxOffset + 8 + 8;
	writeU32(moof, trunDataOffsetField, moof.length + 8);

	const payload = new Uint8Array(sampleSize * sampleCount);
	for (let i = 0; i < payload.length; i++)
		payload[i] = (i * 17 + (isAudio ? 3 : 7)) & 0xff;
	const mdat = makeBox("mdat", payload);
	return concat(ftyp, moov, moof, mdat);
}

function createMinimalFmp4Pair(options = {}) {
	return {
		videoBytes: makeSingleTrackFmp4("video", options.video || {}),
		audioBytes: makeSingleTrackFmp4("audio", options.audio || {}),
	};
}

// The fallback timing path must also accept streams with no mdhd and
// a minimal track header. Some fixtures intentionally omit the handler.
function makeBareFmp4(kind, withHandler = true) {
	const ftyp = makeBox("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]));
	const mvhd = makeBox("mvhd", new Uint8Array(100));
	const trex = makeBox("trex", new Uint8Array(24));
	const tkhd = makeBox("tkhd", new Uint8Array(84));
	const tfhd = makeBox("tfhd", new Uint8Array(20));
	writeU32(trex, 12, 1);
	writeU32(tkhd, 20, 1);
	writeU32(tfhd, 12, 1);
	const handler = new Uint8Array(22);
	handler.set(new TextEncoder().encode(kind === "audio" ? "soun" : "vide"), 8);
	const mdia = withHandler ? makeBox("mdia", makeBox("hdlr", handler)) : new Uint8Array();
	const trak = makeBox("trak", concat(tkhd, mdia));
	const moov = makeBox("moov", concat(mvhd, makeBox("mvex", trex), trak));
	const moof = makeBox("moof", makeBox("traf", tfhd));
	return concat(ftyp, moov, moof, makeBox("mdat", new Uint8Array(kind === "audio" ? 32 : 64)));
}

module.exports = {
	makeBareFmp4, makeBox, concat, writeU32,
	makeSingleTrackFmp4,
	createMinimalFmp4Pair,
};
