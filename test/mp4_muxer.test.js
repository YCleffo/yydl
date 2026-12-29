const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("appYaMp4 builds udta metadata with title, author, date, and description", () => {
	const root = path.resolve(__dirname, "..");
	const context = vm.createContext({
		globalThis: null,
		TextEncoder,
		TextDecoder,
	});
	context.globalThis = context;
	vm.runInContext(
		fs.readFileSync(path.join(root, "js/core/mp4-muxer.js"), "utf8"),
		context,
	);

	const udta = context.appYaMp4.buildUdta({
		title: "Amazing Test Video",
		author: "Cool Channel",
		publishDate: "2024-06-15",
		description: "Full description of the video goes here",
	});

	assert.ok(udta.length > 0, "udta box was constructed");
	const str = new TextDecoder().decode(udta);
	assert.ok(str.includes("udta"), "contains udta box");
	assert.ok(str.includes("meta"), "contains meta box");
	assert.ok(str.includes("ilst"), "contains ilst box");
	assert.ok(str.includes("Amazing Test Video"), "contains title");
	assert.ok(str.includes("Cool Channel"), "contains author");
	assert.ok(str.includes("2024-06-15"), "contains date");
	assert.ok(str.includes("Full description"), "contains description");
});

test("appYaMp4 muxes fragmented MP4 (fMP4) video and audio into a single MP4 with sound track", () => {
	const root = path.resolve(__dirname, "..");
	const context = vm.createContext({
		globalThis: null,
		TextEncoder,
		TextDecoder,
	});
	context.globalThis = context;
	vm.runInContext(
		fs.readFileSync(path.join(root, "js/core/mp4-muxer.js"), "utf8"),
		context,
	);

	const writeU32 = (u8, off, val) => {
		u8[off] = (val >>> 24) & 0xff;
		u8[off + 1] = (val >>> 16) & 0xff;
		u8[off + 2] = (val >>> 8) & 0xff;
		u8[off + 3] = val & 0xff;
	};

	const makeBox = (type, payload = new Uint8Array(0)) => {
		const sz = 8 + payload.length;
		const b = new Uint8Array(sz);
		writeU32(b, 0, sz);
		for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
		b.set(payload, 8);
		return b;
	};

	const concat = (...arrays) => {
		const total = arrays.reduce((acc, a) => acc + a.length, 0);
		const out = new Uint8Array(total);
		let p = 0;
		for (const a of arrays) {
			out.set(a, p);
			p += a.length;
		}
		return out;
	};

	// Construct minimal ftyp
	const ftyp = makeBox(
		"ftyp",
		new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]),
	);

	// Construct video moov: mvhd, mvex (with trex), trak (with tkhd)
	const mvhd = makeBox("mvhd", new Uint8Array(100));
	const vTrex = makeBox("trex", new Uint8Array(24));
	writeU32(vTrex, 12, 1); // track_id = 1
	const vMvex = makeBox("mvex", vTrex);

	const vTkhd = makeBox("tkhd", new Uint8Array(84));
	writeU32(vTkhd, 20, 1); // track_id = 1
	const vTrak = makeBox("trak", vTkhd);
	const vMoov = makeBox("moov", concat(mvhd, vMvex, vTrak));

	// Construct video moof + mdat
	const vTfhd = makeBox("tfhd", new Uint8Array(20));
	writeU32(vTfhd, 12, 1); // track_id = 1
	const vTraf = makeBox("traf", vTfhd);
	const vMoof = makeBox("moof", vTraf);
	const vMdat = makeBox("mdat", new Uint8Array(64));

	const vFile = concat(ftyp, vMoov, vMoof, vMdat);

	// Construct audio moov: mvhd, mvex (with trex), trak (with tkhd)
	const aTrex = makeBox("trex", new Uint8Array(24));
	writeU32(aTrex, 12, 1); // initial track_id = 1
	const aMvex = makeBox("mvex", aTrex);

	const aTkhd = makeBox("tkhd", new Uint8Array(84));
	writeU32(aTkhd, 20, 1); // initial track_id = 1
	const aTrak = makeBox("trak", aTkhd);
	const aMoov = makeBox("moov", concat(mvhd, aMvex, aTrak));

	// Construct audio moof + mdat
	const aTfhd = makeBox("tfhd", new Uint8Array(20));
	writeU32(aTfhd, 12, 1); // initial track_id = 1
	const aTraf = makeBox("traf", aTfhd);
	const aMoof = makeBox("moof", aTraf);
	const aMdat = makeBox("mdat", new Uint8Array(32));

	const aFile = concat(ftyp, aMoov, aMoof, aMdat);

	// Mux together
	const merged = context.appYaMp4.muxMp4(vFile.buffer, aFile.buffer, {
		title: "Muxed Video",
		author: "Author",
		publishDate: "2026-10-15",
	});

	assert.ok(
		merged && merged.byteLength > 0,
		"returns Uint8Array with content",
	);
	assert.ok(
		merged.length > vFile.length,
		"merged length is larger than video file alone",
	);

	// Verify merged boxes
	const boxes = context.appYaMp4.parseBoxes(merged);
	assert.ok(
		boxes.some((b) => b.type === "ftyp"),
		"contains ftyp",
	);
	assert.ok(
		boxes.some((b) => b.type === "moov"),
		"contains moov",
	);
	const moofs = boxes.filter((b) => b.type === "moof");
	assert.equal(
		moofs.length,
		2,
		"contains exactly 2 moof boxes (1 video + 1 audio)",
	);
	const mdats = boxes.filter((b) => b.type === "mdat");
	assert.equal(mdats.length, 2, "contains exactly 2 mdat boxes");
});

test("appYaMp4 rebases absolute tfhd base_data_offset when fMP4 fragments move", () => {
	const root = path.resolve(__dirname, "..");
	const context = vm.createContext({
		globalThis: null,
		TextEncoder,
		TextDecoder,
	});
	context.globalThis = context;
	vm.runInContext(
		fs.readFileSync(path.join(root, "js/core/mp4-muxer.js"), "utf8"),
		context,
	);

	const writeU32 = (u8, off, val) => {
		u8[off] = (val >>> 24) & 0xff;
		u8[off + 1] = (val >>> 16) & 0xff;
		u8[off + 2] = (val >>> 8) & 0xff;
		u8[off + 3] = val & 0xff;
	};
	const writeU64 = (u8, off, val) => {
		const big = BigInt(val);
		writeU32(u8, off, Number((big >> 32n) & 0xffffffffn));
		writeU32(u8, off + 4, Number(big & 0xffffffffn));
	};
	const readU32 = (u8, off) =>
		((u8[off] << 24) |
			(u8[off + 1] << 16) |
			(u8[off + 2] << 8) |
			u8[off + 3]) >>>
		0;
	const readU64 = (u8, off) =>
		(BigInt(readU32(u8, off)) << 32n) | BigInt(readU32(u8, off + 4));
	const makeBox = (type, payload = new Uint8Array(0)) => {
		const box = new Uint8Array(8 + payload.length);
		writeU32(box, 0, box.length);
		for (let i = 0; i < 4; i++) box[4 + i] = type.charCodeAt(i);
		box.set(payload, 8);
		return box;
	};
	const concat = (...arrays) => {
		const out = new Uint8Array(
			arrays.reduce((sum, item) => sum + item.length, 0),
		);
		let offset = 0;
		for (const item of arrays) {
			out.set(item, offset);
			offset += item.length;
		}
		return out;
	};
	const makeInit = () => {
		const mvhd = makeBox("mvhd", new Uint8Array(100));
		const trex = makeBox("trex", new Uint8Array(24));
		writeU32(trex, 12, 1);
		const mvex = makeBox("mvex", trex);
		const tkhd = makeBox("tkhd", new Uint8Array(84));
		writeU32(tkhd, 20, 1);
		const trak = makeBox("trak", tkhd);
		return makeBox("moov", concat(mvhd, mvex, trak));
	};
	const makeTfhdMoof = (baseOffset) => {
		const tfhd = makeBox("tfhd", new Uint8Array(16));
		writeU32(tfhd, 8, 0x00000001); // base-data-offset-present
		writeU32(tfhd, 12, 1);
		writeU64(tfhd, 16, baseOffset);
		return makeBox("moof", makeBox("traf", tfhd));
	};

	const ftyp = makeBox(
		"ftyp",
		new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]),
	);
	const videoMoov = makeInit();
	const audioMoov = makeInit();
	const videoMoofOffset = ftyp.length + videoMoov.length;
	const audioMoofOffset = ftyp.length + audioMoov.length;
	const videoFile = concat(
		ftyp,
		videoMoov,
		makeTfhdMoof(videoMoofOffset),
		makeBox("mdat", new Uint8Array(64)),
	);
	const audioFile = concat(
		ftyp,
		audioMoov,
		makeTfhdMoof(audioMoofOffset),
		makeBox("mdat", new Uint8Array(32)),
	);

	const merged = context.appYaMp4.muxMp4(videoFile.buffer, audioFile.buffer);
	const rootBoxes = context.appYaMp4.parseBoxes(merged);
	const moofs = rootBoxes.filter((box) => box.type === "moof");
	assert.equal(moofs.length, 2);
	for (const moof of moofs) {
		const traf = context.appYaMp4
			.parseBoxes(merged, moof.payloadOffset, moof.offset + moof.size)
			.find((box) => box.type === "traf");
		const tfhd = context.appYaMp4
			.parseBoxes(merged, traf.payloadOffset, traf.offset + traf.size)
			.find((box) => box.type === "tfhd");
		assert.ok(
			readU32(merged, tfhd.payloadOffset) & 0x000001,
			"tfhd keeps base-data-offset-present",
		);
		assert.equal(
			readU64(merged, tfhd.payloadOffset + 8),
			BigInt(moof.offset),
			"absolute base_data_offset points at relocated moof",
		);
	}
});

test("appYaMp4 normalizes audio tkhd/elst movie timeline when YouTube audio/video use different movie timescales", () => {
	const root = path.resolve(__dirname, "..");
	const context = vm.createContext({
		globalThis: null,
		TextEncoder,
		TextDecoder,
	});
	context.globalThis = context;
	vm.runInContext(
		fs.readFileSync(path.join(root, "js/core/mp4-muxer.js"), "utf8"),
		context,
	);

	const writeU32 = (u8, off, val) => {
		u8[off] = (val >>> 24) & 0xff;
		u8[off + 1] = (val >>> 16) & 0xff;
		u8[off + 2] = (val >>> 8) & 0xff;
		u8[off + 3] = val & 0xff;
	};
	const readU32 = (u8, off) =>
		((u8[off] << 24) |
			(u8[off + 1] << 16) |
			(u8[off + 2] << 8) |
			u8[off + 3]) >>>
		0;
	const makeBox = (type, payload = new Uint8Array(0)) => {
		const box = new Uint8Array(8 + payload.length);
		writeU32(box, 0, box.length);
		for (let i = 0; i < 4; i++) box[4 + i] = type.charCodeAt(i);
		box.set(payload, 8);
		return box;
	};
	const concat = (...arrays) => {
		const out = new Uint8Array(
			arrays.reduce((sum, item) => sum + item.length, 0),
		);
		let offset = 0;
		for (const item of arrays) {
			out.set(item, offset);
			offset += item.length;
		}
		return out;
	};
	const makeTrack = ({
		kind,
		timescale,
		mediaDuration,
		trackDuration,
		withEdits = false,
	}) => {
		const tkhd = makeBox("tkhd", new Uint8Array(84));
		writeU32(tkhd, 20, 1);
		writeU32(tkhd, 28, trackDuration);
		const mdhd = makeBox("mdhd", new Uint8Array(24));
		writeU32(mdhd, 20, timescale);
		writeU32(mdhd, 24, mediaDuration);
		const hdlrPayload = new Uint8Array(24);
		const handler = kind === "audio" ? "soun" : "vide";
		for (let i = 0; i < 4; i++) hdlrPayload[8 + i] = handler.charCodeAt(i);
		const hdlr = makeBox("hdlr", hdlrPayload);
		const mdia = makeBox("mdia", concat(mdhd, hdlr));
		const parts = [tkhd];
		if (withEdits) {
			const elstPayload = new Uint8Array(20);
			writeU32(elstPayload, 4, 1);
			writeU32(elstPayload, 8, trackDuration);
			writeU32(elstPayload, 12, 0);
			writeU32(elstPayload, 16, 0x00010000);
			parts.push(makeBox("edts", makeBox("elst", elstPayload)));
		}
		parts.push(mdia);
		return makeBox("trak", concat(...parts));
	};
	const makeFile = ({
		kind,
		movieTimescale,
		duration,
		mediaTimescale,
		withEdits = false,
	}) => {
		const ftyp = makeBox(
			"ftyp",
			new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]),
		);
		const mvhd = makeBox("mvhd", new Uint8Array(100));
		writeU32(mvhd, 20, movieTimescale);
		writeU32(mvhd, 24, duration);
		const trex = makeBox("trex", new Uint8Array(24));
		writeU32(trex, 12, 1);
		const mvex = makeBox("mvex", trex);
		const trak = makeTrack({
			kind,
			timescale: mediaTimescale,
			mediaDuration: duration,
			trackDuration: duration,
			withEdits,
		});
		const moov = makeBox("moov", concat(mvhd, mvex, trak));
		const tfhd = makeBox("tfhd", new Uint8Array(20));
		writeU32(tfhd, 12, 1);
		const moof = makeBox("moof", makeBox("traf", tfhd));
		const mdat = makeBox(
			"mdat",
			new Uint8Array(kind === "audio" ? 32 : 64),
		);
		return concat(ftyp, moov, moof, mdat);
	};

	const video = makeFile({
		kind: "video",
		movieTimescale: 15360,
		duration: 882688,
		mediaTimescale: 15360,
		withEdits: true,
	});
	const audio = makeFile({
		kind: "audio",
		movieTimescale: 44100,
		duration: 2537472,
		mediaTimescale: 44100,
		withEdits: true,
	});
	const merged = context.appYaMp4.muxMp4(video.buffer, audio.buffer);
	const rootBoxes = context.appYaMp4.parseBoxes(merged);
	const moov = rootBoxes.find((box) => box.type === "moov");
	const moovChildren = context.appYaMp4.parseBoxes(
		merged,
		moov.payloadOffset,
		moov.offset + moov.size,
	);
	const mvhd = moovChildren.find((box) => box.type === "mvhd");
	const movieTimescale = readU32(merged, mvhd.payloadOffset + 12);
	const movieDuration = readU32(merged, mvhd.payloadOffset + 16);
	assert.equal(movieTimescale, 15360);
	assert.equal(
		movieDuration,
		883800,
		"mvhd expands to the normalized audio duration",
	);

	const traks = moovChildren.filter((box) => box.type === "trak");
	assert.equal(traks.length, 2);
	const durations = traks.map((trak) => {
		const tkhd = context.appYaMp4
			.parseBoxes(merged, trak.payloadOffset, trak.offset + trak.size)
			.find((box) => box.type === "tkhd");
		return readU32(merged, tkhd.payloadOffset + 20);
	});
	assert.deepEqual(
		Array.from(durations),
		[882688, 883800],
		"audio tkhd is converted from 44.1 kHz movie time to the video movie time",
	);

	const audioTrak = traks[1];
	const edts = context.appYaMp4
		.parseBoxes(
			merged,
			audioTrak.payloadOffset,
			audioTrak.offset + audioTrak.size,
		)
		.find((box) => box.type === "edts");
	const elst = context.appYaMp4
		.parseBoxes(merged, edts.payloadOffset, edts.offset + edts.size)
		.find((box) => box.type === "elst");
	assert.equal(
		readU32(merged, elst.payloadOffset + 8),
		883800,
		"audio edit-list segment duration uses the output movie timescale too",
	);
});

test("appYaMp4 injectMetadata adds udta with description and author to progressive MP4 file", () => {
	const root = path.resolve(__dirname, "..");
	const context = vm.createContext({
		globalThis: null,
		TextEncoder,
		TextDecoder,
	});
	context.globalThis = context;
	vm.runInContext(
		fs.readFileSync(path.join(root, "js/core/mp4-muxer.js"), "utf8"),
		context,
	);

	const writeU32 = (u8, off, val) => {
		u8[off] = (val >>> 24) & 0xff;
		u8[off + 1] = (val >>> 16) & 0xff;
		u8[off + 2] = (val >>> 8) & 0xff;
		u8[off + 3] = val & 0xff;
	};

	const ftyp = new Uint8Array(24);
	writeU32(ftyp, 0, 24);
	ftyp.set([0x66, 0x74, 0x79, 0x70], 4);
	ftyp.set([0x69, 0x73, 0x6f, 0x6d], 8);

	const stco = new Uint8Array(20);
	writeU32(stco, 0, 20);
	stco.set([0x73, 0x74, 0x63, 0x6f], 4);
	writeU32(stco, 8, 0);
	writeU32(stco, 12, 1);
	writeU32(stco, 16, 100);

	const stbl = new Uint8Array(8 + stco.length);
	writeU32(stbl, 0, stbl.length);
	stbl.set([0x73, 0x74, 0x62, 0x6c], 4);
	stbl.set(stco, 8);

	const minf = new Uint8Array(8 + stbl.length);
	writeU32(minf, 0, minf.length);
	minf.set([0x6d, 0x69, 0x6e, 0x66], 4);
	minf.set(stbl, 8);

	const mdia = new Uint8Array(8 + minf.length);
	writeU32(mdia, 0, mdia.length);
	mdia.set([0x6d, 0x64, 0x69, 0x61], 4);
	mdia.set(minf, 8);

	const trak = new Uint8Array(8 + mdia.length);
	writeU32(trak, 0, trak.length);
	trak.set([0x74, 0x72, 0x61, 0x6b], 4);
	trak.set(mdia, 8);

	const oldUdta = new Uint8Array([0, 0, 0, 20, 117, 100, 116, 97, 0, 0, 0, 12, 99, 104, 112, 108, 1, 2, 3, 4]); // udta/chpl
	const moov = new Uint8Array(8 + trak.length + oldUdta.length);
	writeU32(moov, 0, moov.length);
	moov.set([0x6d, 0x6f, 0x6f, 0x76], 4);
	moov.set(trak, 8);
	moov.set(oldUdta, 8 + trak.length);

	const mdat = new Uint8Array(32);
	writeU32(mdat, 0, 32);
	mdat.set([0x6d, 0x64, 0x61, 0x74], 4);

	const initial = new Uint8Array(ftyp.length + moov.length + mdat.length);
	initial.set(ftyp, 0);
	initial.set(moov, ftyp.length);
	initial.set(mdat, ftyp.length + moov.length);

	const fakeCover = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
	const tagged = context.appYaMp4.injectMetadata(initial, {
		title: "Instagram Post",
		author: "dr.lala_seidova",
		album: "Special Album",
		year: 2026,
		genre: "Hip-Hop",
		publishDate: "2026-10-14",
		description: "упс, соринка в глаз попала 😭",
		coverData: fakeCover,
	});

	assert.ok(tagged.length > initial.length);
	const str = new TextDecoder().decode(tagged);
	assert.ok(str.includes("udta"));
	assert.ok(str.includes("dr.lala_seidova"));
	assert.ok(str.includes("Special Album"));
	assert.ok(str.includes("covr"));
	assert.ok(str.includes("Hip-Hop"));
	assert.ok(str.includes("2026-10-14"));
	assert.ok(str.includes("упс, соринка в глаз попала 😭"));
	const updated = context.appYaMp4.injectMetadata(tagged, { title: "Updated", year: 2003, publishDate: "2026-10-14", bpm: 125 });
	const value = Buffer.from(updated).toString("latin1");
	for (const tag of ["udta", "chpl", "covr", "©nam", "©day", "tmpo"]) assert.equal(value.split(tag).length, 2, tag);
	assert.ok(value.includes("chpl\x01\x02\x03\x04"));
	assert.ok(value.includes("Updated"));
	assert.ok(value.includes("2003"));
	assert.ok(!value.includes("2026-10-14"));
	assert.ok(!value.includes("Instagram Post"));
	assert.ok(value.includes("Special Album"));
	assert.ok(value.includes("dr.lala_seidova"));
	assert.ok(Buffer.from(updated).includes(fakeCover));
	const offset = value.indexOf("stco") + 12;
	assert.equal(Buffer.from(updated).readUInt32BE(offset), 100 + updated.length - initial.length);
});

test("appYaMp4 splits and muxes Instagram fMP4 streams with sdtp, first-sample-flags, and default-sample-duration into seamlessly interleaved tracks without audio drops", () => {
	const root = path.resolve(__dirname, "..");
	const context = vm.createContext({
		globalThis: null,
		TextEncoder,
		TextDecoder,
	});
	context.globalThis = context;
	vm.runInContext(
		fs.readFileSync(path.join(root, "js/core/mp4-muxer.js"), "utf8"),
		context,
	);
	const muxer = context.appYaMp4;

	const writeU32 = (u8, off, val) => {
		u8[off] = (val >>> 24) & 0xff;
		u8[off + 1] = (val >>> 16) & 0xff;
		u8[off + 2] = (val >>> 8) & 0xff;
		u8[off + 3] = val & 0xff;
	};
	const makeBox = (type, payload = new Uint8Array(0)) => {
		const sz = 8 + payload.length;
		const b = new Uint8Array(sz);
		writeU32(b, 0, sz);
		for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
		b.set(payload, 8);
		return b;
	};
	const concat = (...arrays) => {
		const total = arrays.reduce((acc, a) => acc + a.length, 0);
		const out = new Uint8Array(total);
		let p = 0;
		for (const a of arrays) {
			out.set(a, p);
			p += a.length;
		}
		return out;
	};

	const ftyp = makeBox(
		"ftyp",
		new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]),
	);

	// Video moov: 1000 Hz timescale
	const vMvhd = makeBox("mvhd", new Uint8Array(100));
	const vTrex = makeBox("trex", new Uint8Array(24));
	writeU32(vTrex, 12, 1);
	const vMvex = makeBox("mvex", vTrex);
	const vTkhd = makeBox("tkhd", new Uint8Array(84));
	writeU32(vTkhd, 20, 1);
	const vMdhd = makeBox("mdhd", new Uint8Array(24));
	writeU32(vMdhd, 12, 1000); // 1000 timescale
	const vMdia = makeBox(
		"mdia",
		concat(vMdhd, makeBox("hdlr"), makeBox("minf", makeBox("vmhd"))),
	);
	const vTrak = makeBox("trak", concat(vTkhd, vMdia));
	const vMoov = makeBox("moov", concat(vMvhd, vMvex, vTrak));

	// Video moof: 4 samples of 500 ticks each (2.0s total > 1.0s target)
	// Sets trun first-sample-flags-present (0x000004), data-offset (0x000001), sample-size (0x000200), duration (0x000100)
	// Also includes sdtp box in traf
	const vTfhd = new Uint8Array(12);
	writeU32(vTfhd, 0, 0x020000); // default-base-is-moof
	writeU32(vTfhd, 4, 1); // track_id = 1
	const vTfdt = new Uint8Array(8); // time = 0

	const vSdtp = new Uint8Array(8); // version/flags(4) + 4 sample dependency bytes
	vSdtp[4] = 0x20; // sync sample
	vSdtp[5] = 0x10;
	vSdtp[6] = 0x10;
	vSdtp[7] = 0x10;

	// trun: flags 0x000305 (data_offset, first_sample_flags, sample_duration, sample_size)
	const vTrun = new Uint8Array(16 + 4 * 8); // ver/flags(4) + count(4) + data_offset(4) + first_sample_flags(4) + 4*(dur, size)
	writeU32(vTrun, 0, 0x000305);
	writeU32(vTrun, 4, 4); // count = 4
	writeU32(vTrun, 8, 0); // data_offset placeholder
	writeU32(vTrun, 12, 0x02000000); // first_sample_flags (keyframe sync)
	for (let i = 0; i < 4; i++) {
		writeU32(vTrun, 16 + i * 8, 500); // duration = 500
		writeU32(vTrun, 20 + i * 8, 10); // size = 10
	}
	const vTraf = makeBox(
		"traf",
		concat(
			makeBox("tfhd", vTfhd),
			makeBox("tfdt", vTfdt),
			makeBox("sdtp", vSdtp),
			makeBox("trun", vTrun),
		),
	);
	const vMoof = makeBox(
		"moof",
		concat(makeBox("mfhd", new Uint8Array(8)), vTraf),
	);
	const vMdat = makeBox("mdat", new Uint8Array(40)); // 4 * 10 = 40 bytes
	const vFile = concat(ftyp, vMoov, vMoof, vMdat);

	// Audio moov: 1000 Hz timescale
	const aMvhd = makeBox("mvhd", new Uint8Array(100));
	const aTrex = makeBox("trex", new Uint8Array(24));
	writeU32(aTrex, 12, 1);
	const aMvex = makeBox("mvex", aTrex);
	const aTkhd = makeBox("tkhd", new Uint8Array(84));
	writeU32(aTkhd, 20, 1);
	const aMdhd = makeBox("mdhd", new Uint8Array(24));
	writeU32(aMdhd, 12, 1000); // 1000 timescale
	const aMdia = makeBox(
		"mdia",
		concat(aMdhd, makeBox("hdlr"), makeBox("minf", makeBox("smhd"))),
	);
	const aTrak = makeBox("trak", concat(aTkhd, aMdia));
	const aMoov = makeBox("moov", concat(aMvhd, aMvex, aTrak));

	// Audio moof: uses default-sample-duration (0x000008) in tfhd, 4 samples of 500 ticks each
	const aTfhd = new Uint8Array(12);
	writeU32(aTfhd, 0, 0x020008); // default-base-is-moof | default-sample-duration
	writeU32(aTfhd, 4, 1);
	writeU32(aTfhd, 8, 500); // default duration = 500
	const aTfdt = new Uint8Array(8);

	// aTrun: flags 0x000201 (data_offset, sample_size)
	const aTrun = new Uint8Array(12 + 4 * 4);
	writeU32(aTrun, 0, 0x000201);
	writeU32(aTrun, 4, 4);
	writeU32(aTrun, 8, 0);
	for (let i = 0; i < 4; i++) {
		writeU32(aTrun, 12 + i * 4, 5); // size = 5
	}
	const aTraf = makeBox(
		"traf",
		concat(
			makeBox("tfhd", aTfhd),
			makeBox("tfdt", aTfdt),
			makeBox("trun", aTrun),
		),
	);
	const aMoof = makeBox(
		"moof",
		concat(makeBox("mfhd", new Uint8Array(8)), aTraf),
	);
	const aMdat = makeBox("mdat", new Uint8Array(20)); // 4 * 5 = 20 bytes
	const aFile = concat(ftyp, aMoov, aMoof, aMdat);

	// Mux together
	const muxed = muxer.muxMp4(vFile.buffer, aFile.buffer, {
		title: "Instagram Reel",
		author: "dr.lala_seidova",
	});

	assert.ok(muxed && muxed.byteLength > 0);
	assert.equal(muxer.verifyMuxedStructure(muxed), true);

	// Verify that long fragments were split into interleaved alternating runs
	const rootBoxes = muxer.parseBoxes(muxed);
	const moofs = rootBoxes.filter((b) => b.type === "moof");
	// 4 samples of 500ms split by targetTicks (500) gives 4 sub-fragments per track = 8 fragments total!
	assert.equal(
		moofs.length,
		8,
		"Video and audio must be split into 8 interleaved sub-fragments",
	);

	// Verify alternating order: Video, Audio, Video, Audio...
	const readU32 = (u8, off) =>
		((u8[off] << 24) |
			(u8[off + 1] << 16) |
			(u8[off + 2] << 8) |
			u8[off + 3]) >>>
		0;
	for (let i = 0; i < moofs.length; i++) {
		const m = moofs[i];
		const traf = muxer
			.parseBoxes(muxed, m.payloadOffset, m.offset + m.size)
			.find((b) => b.type === "traf");
		const tfhd = muxer
			.parseBoxes(muxed, traf.payloadOffset, traf.offset + traf.size)
			.find((b) => b.type === "tfhd");
		const trackId = readU32(muxed, tfhd.payloadOffset + 4);
		assert.equal(
			trackId,
			i % 2 === 0 ? 1 : 2,
			`Fragment ${i} must alternate between video (1) and audio (2)`,
		);
	}
});
