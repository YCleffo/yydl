const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("MP3 tagging fails if the ID3 writer is unavailable", () => {
	const context = vm.createContext({ Uint8Array, ArrayBuffer, DataView, TextEncoder });
	vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/core/audio-tagger.js"), "utf8"), context);
	assert.throws(
		() => context.appYaCore.tagAudioBuffer(new Uint8Array([1, 2, 3]), { title: "Track" }, "mp3"),
		(error) => error.code === "ID3_WRITER_UNAVAILABLE",
	);
});

test("FLAC tagging identifies a mismatched stream", () => {
	const context = vm.createContext({ Uint8Array, ArrayBuffer, DataView, TextEncoder });
	vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/core/audio-tagger.js"), "utf8"), context);
	assert.throws(
		() => context.appYaCore.tagAudioBuffer(new Uint8Array([1, 2, 3]), {}, "flac"),
		(error) => error.code === "FLAC_STREAM_INVALID",
	);
});

test("bundled ID3 writer embeds text frames and front cover in MP3 bytes", () => {
	const context = vm.createContext({ Uint8Array, ArrayBuffer, DataView, TextEncoder, Blob, URL });
	for (const file of ["browser-id3-writer.6.0.0.js", "../core/audio-tagger.js"])
		vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/vendor", file), "utf8"), context);
	const cover = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
	const tagged = new Uint8Array(context.appYaCore.tagAudioBuffer(
		new Uint8Array([0xff, 0xfb, 0x90, 0x64]),
		{ title: "Track", artist: "Artist", album: "Album", year: 2026, genre: "Rock", trackNumber: 2, trackTotal: 10, coverData: cover },
		"mp3",
	));
	const text = new TextDecoder("latin1").decode(tagged);
	assert.equal(text.slice(0, 3), "ID3");
	for (const frame of ["TIT2", "TPE1", "TALB", "TYER", "TCON", "TRCK", "APIC"])
		assert.ok(text.includes(frame), `${frame} should be in the file`);
	assert.ok(tagged.findIndex((byte, i) =>
		byte === 0xff && tagged[i + 1] === 0xd8 && tagged[i + 2] === 0xff && tagged[i + 3] === 0xe0
	) > 0, "JPEG cover should be embedded");
});

test("AppYa generic audio tagger", async (t) => {
	const root = path.resolve(__dirname, "..");

	// Mock environment
	let id3WriterConstructed = 0;
	const setFrames = [];
	let tagsAdded = 0;

	class MockID3Writer {
		constructor(uint8Array) {
			id3WriterConstructed++;
			this.buffer = uint8Array.buffer;
			this.arrayBuffer = new ArrayBuffer(uint8Array.byteLength + 64);
		}
		setFrame(frameName, value) {
			setFrames.push({ frameName, value });
		}
		addTag() {
			tagsAdded++;
		}
	}

	const context = vm.createContext({
		globalThis: {},
		Blob: class MockBlob {
			constructor(parts, options) {
				this.parts = parts;
				this.options = options;
			}
		},
		Uint8Array,
		ArrayBuffer,
		DataView,
		TextEncoder,
		ID3Writer: MockID3Writer,
		console,
	});
	context.globalThis = context;

	const taggerCode = fs.readFileSync(
		path.join(root, "js/core/audio-tagger.js"),
		"utf8",
	);
	vm.runInContext(taggerCode, context);

	const core = context.appYaCore;
	assert.ok(core, "appYaCore must exist");
	assert.equal(typeof core.tagAudioBuffer, "function");
	assert.equal(typeof core.createTaggedAudioBlob, "function");

	await t.test(
		"tagAudioBuffer sets standard ID3v2 frames and adds tag",
		() => {
			const rawBytes = new Uint8Array([0x49, 0x44, 0x33, 0x03]);
			const coverBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
			const taggedBuffer = core.tagAudioBuffer(rawBytes, {
				title: "Test Song",
				artist: ["Artist One", "Artist Two"],
				album: "Test Album",
				year: 2026,
				genre: "Rock, Pop",
				trackNumber: 3,
				trackTotal: 10,
				coverData: coverBytes,
			});

			assert.equal(id3WriterConstructed, 1);
			assert.equal(tagsAdded, 1);
			assert.ok(taggedBuffer instanceof ArrayBuffer);

			const frameMap = new Map(
				setFrames.map((f) => [f.frameName, f.value]),
			);
			assert.equal(frameMap.get("TIT2"), "Test Song");
			assert.deepEqual(Array.from(frameMap.get("TPE1")), [
				"Artist One",
				"Artist Two",
			]);
			assert.equal(frameMap.get("TALB"), "Test Album");
			assert.equal(frameMap.get("TYER"), 2026);
			assert.deepEqual(Array.from(frameMap.get("TCON")), ["Rock", "Pop"]);
			assert.equal(frameMap.get("TRCK"), "3/10");
			const apic = frameMap.get("APIC");
			assert.ok(apic);
			assert.equal(apic.type, 3);
			assert.equal(apic.description, "Cover (front)");
		},
	);

	await t.test(
		"createTaggedAudioBlob wraps buffer in audio/mpeg Blob",
		() => {
			const rawBytes = new Uint8Array([1, 2, 3, 4]);
			const blob = core.createTaggedAudioBlob(rawBytes, {
				title: "Single",
			});
			assert.equal(blob.options.type, "audio/mpeg");
		},
	);

	await t.test(
		"FLAC receives Vorbis comments and cover while preserving audio frames",
		() => {
			const raw = new Uint8Array(4 + 4 + 34 + 3);
			raw.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 34]);
			raw.set([1, 2, 3], raw.length - 3);
			const tagged = new Uint8Array(
				core.tagAudioBuffer(
					raw,
					{
						title: "Song",
						artist: "Artist",
						album: "Album",
						trackNumber: 2,
						coverData: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
					},
					"flac",
				),
			);
			assert.deepEqual(
				Array.from(tagged.subarray(0, 4)),
				[0x66, 0x4c, 0x61, 0x43],
			);
			assert.deepEqual(Array.from(tagged.subarray(-3)), [1, 2, 3]);
			const blocks = [];
			let offset = 4;
			while (offset < tagged.length) {
				const header = tagged[offset];
				const length =
					(tagged[offset + 1] << 16) |
					(tagged[offset + 2] << 8) |
					tagged[offset + 3];
				blocks.push({
					type: header & 0x7f,
					data: tagged.subarray(offset + 4, offset + 4 + length),
				});
				offset += 4 + length;
				if (header & 0x80) break;
			}
			assert.deepEqual(
				blocks.map((block) => block.type),
				[0, 4, 6],
			);
			const commentText = new TextDecoder().decode(blocks[1].data);
			assert.match(commentText, /TITLE=Song/);
			assert.match(commentText, /ARTIST=Artist/);
			assert.match(commentText, /TRACKNUMBER=2/);
			assert.match(new TextDecoder().decode(blocks[2].data), /image\/png/);
		},
	);
});
