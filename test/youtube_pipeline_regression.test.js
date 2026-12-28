const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
function runInContext(source, context, options) {
	if (
		source.includes("globalThis.appYaYoutubeMedia = youtubeMedia") &&
		!context.appYaSourceCatalog
	)
		vm.runInContext(
			fs.readFileSync(
				path.join(root, "js/generated/source-catalog.js"),
				"utf8",
			),
			context,
		);
	if (
		source.includes("globalThis.appYaYoutubeMedia = youtubeMedia") &&
		!context.appYaCore?.sources
	) {
		vm.runInContext(
			fs.readFileSync(path.join(root, "js/core/sources.js"), "utf8"),
			context,
			{ filename: "js/core/sources.js" },
		);
	}
	if (source.includes('"appYa_media_jobs"') && !context.appYaCore?.jobState) {
		vm.runInContext(
			fs.readFileSync(path.join(root, "js/core/job-state.js"), "utf8"),
			context,
			{ filename: "js/core/job-state.js" },
		);
	}
	if (
		source.includes("globalThis.appYaYoutubeMedia = youtubeMedia") &&
		!context.appYaCore?.urlPolicy
	) {
		vm.runInContext(
			fs.readFileSync(path.join(root, "js/core/url-policy.js"), "utf8"),
			context,
			{ filename: "js/core/url-policy.js" },
		);
	}
	return vm.runInContext(source, context, options);
}

function createMinimalFmp4() {
	const makeBox = (type, payload) => {
		const size = 8 + payload.length;
		const buf = new Uint8Array(size);
		buf[0] = (size >>> 24) & 0xff;
		buf[1] = (size >>> 16) & 0xff;
		buf[2] = (size >>> 8) & 0xff;
		buf[3] = size & 0xff;
		for (let i = 0; i < 4; i++) buf[4 + i] = type.charCodeAt(i);
		buf.set(payload, 8);
		return buf;
	};
	const writeU32 = (buf, offset, val) => {
		buf[offset] = (val >>> 24) & 0xff;
		buf[offset + 1] = (val >>> 16) & 0xff;
		buf[offset + 2] = (val >>> 8) & 0xff;
		buf[offset + 3] = val & 0xff;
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

	// Video moov + trak (track_id = 1)
	const mvhd = makeBox("mvhd", new Uint8Array(100));
	const vTrex = makeBox("trex", new Uint8Array(24));
	writeU32(vTrex, 12, 1);
	const vMvex = makeBox("mvex", vTrex);
	const vTkhd = makeBox("tkhd", new Uint8Array(84));
	writeU32(vTkhd, 20, 1);
	const vHdlr = makeBox(
		"hdlr",
		new Uint8Array([
			0, 0, 0, 0, 0, 0, 0, 0, 0x76, 0x69, 0x64, 0x65, 0, 0, 0, 0, 0, 0, 0,
			0, 0,
		]),
	);
	const vMdia = makeBox("mdia", vHdlr);
	const vTrak = makeBox("trak", concat(vTkhd, vMdia));
	const vMoov = makeBox("moov", concat(mvhd, vMvex, vTrak));

	const vTfhd = makeBox("tfhd", new Uint8Array(20));
	writeU32(vTfhd, 12, 1);
	const vTraf = makeBox("traf", vTfhd);
	const vMoof = makeBox("moof", vTraf);
	const vMdat = makeBox("mdat", new Uint8Array(64));
	const videoBytes = concat(ftyp, vMoov, vMoof, vMdat);

	// Audio moov + trak (track_id = 1 initially, muxer renumbers to 2)
	const aTrex = makeBox("trex", new Uint8Array(24));
	writeU32(aTrex, 12, 1);
	const aMvex = makeBox("mvex", aTrex);
	const aTkhd = makeBox("tkhd", new Uint8Array(84));
	writeU32(aTkhd, 20, 1);
	const aHdlr = makeBox(
		"hdlr",
		new Uint8Array([
			0, 0, 0, 0, 0, 0, 0, 0, 0x73, 0x6f, 0x75, 0x6e, 0, 0, 0, 0, 0, 0, 0,
			0, 0,
		]),
	);
	const aMdia = makeBox("mdia", aHdlr);
	const aTrak = makeBox("trak", concat(aTkhd, aMdia));
	const aMoov = makeBox("moov", concat(mvhd, aMvex, aTrak));

	const aTfhd = makeBox("tfhd", new Uint8Array(20));
	writeU32(aTfhd, 12, 1);
	const aTraf = makeBox("traf", aTfhd);
	const aMoof = makeBox("moof", aTraf);
	const aMdat = makeBox("mdat", new Uint8Array(32));
	const audioBytes = concat(ftyp, aMoov, aMoof, aMdat);

	return { videoBytes, audioBytes };
}

test("Regression: Full YouTube production flow preserves merge contract and invokes tab muxing without video-only fallback", async () => {
	let chromeDownloadsCalled = false;
	const tabMessages = [];

	const dummyChrome = {
		downloads: {
			download(opts, cb) {
				chromeDownloadsCalled = true;
				if (cb) cb(999);
			},
			search(q, cb) {
				cb([]);
			},
		},
		tabs: {
			query(q, cb) {
				cb([
					{
						id: 101,
						url: "https://www.youtube.com/watch?v=mkbhdvideo1",
					},
				]);
			},
			sendMessage(tabId, msg, cb) {
				tabMessages.push({ tabId, msg });
				cb({ success: true });
			},
		},
		storage: {
			local: {
				get: async () => ({}),
				set: async () => {},
			},
		},
		runtime: {
			sendMessage(msg, cb) {
				if (cb) cb({ success: true });
			},
			lastError: null,
		},
	};

	const bgContext = vm.createContext({
		chrome: dummyChrome,
		console,
		URL,
		Date,
		setTimeout,
		clearTimeout,
	});

	// Load core modules into background context
	runInContext(
		fs.readFileSync(path.join(root, "js/core/media.js"), "utf8"),
		bgContext,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/sources.js"), "utf8"),
		bgContext,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/media.js"), "utf8"),
		bgContext,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/background/media-jobs.js"), "utf8"),
		bgContext,
	);
	runInContext(fs.readFileSync(path.join(root, "js/core/download-queue.js"), "utf8"), bgContext);
	runInContext(
		fs.readFileSync(
			path.join(root, "js/background/download-manager.js"),
			"utf8",
		),
		bgContext,
	);

	// Validate task in core
	const taskFromPage = {
		source: "youtube",
		entityId: "mkbhdvideo1",
		kind: "video",
		formatId: "137",
		url: "https://rr1---sn-4g5edn6e.googlevideo.com/videoplayback?itag=137",
		audioUrl:
			"https://rr1---sn-4g5edn6e.googlevideo.com/videoplayback?itag=140",
		audioFormatId: "140",
		audioMime: "audio/mp4",
		audioContainer: "mp4",
		requiresMerge: true,
		processors: [{ type: "mux" }],
		filename: "Creator - Title - 1080p.mp4",
		pageUrl: "https://www.youtube.com/watch?v=mkbhdvideo1",
		title: "Title",
		author: "Creator",
	};

	const validatedTask =
		bgContext.appYaCore.validateDownloadTask(taskFromPage);

	// Verify contract is intact
	assert.equal(validatedTask.requiresMerge, true);
	assert.equal(validatedTask.audioUrl, taskFromPage.audioUrl);
	assert.equal(validatedTask.audioFormatId, "140");
	assert.equal(validatedTask.audioContainer, "mp4");

	// Enqueue in downloadManager with tabId
	const accepted = bgContext.downloadManager.enqueue(validatedTask, 101);
	assert.equal(accepted, 1);

	// Wait for queue processing to trigger downloadMediaTask
	await new Promise((r) => setTimeout(r, 60));

	// Tab message must be sent with all merge fields intact
	const downloadMsg = tabMessages.find(
		(m) => m.msg.action === "appya.download-via-tab",
	);
	assert.ok(downloadMsg, "Tab download-via-tab message must have been sent");
	assert.equal(downloadMsg.msg.action, "appya.download-via-tab");
	assert.equal(downloadMsg.msg.job.requiresMerge, true);
	assert.equal(downloadMsg.msg.job.audioUrl, taskFromPage.audioUrl);
	assert.equal(downloadMsg.msg.job.audioFormatId, "140");

	// chrome.downloads.download must NOT have been called for adaptive video
	assert.equal(
		chromeDownloadsCalled,
		false,
		"Must not silently call chrome.downloads for adaptive merge",
	);
});

test("Regression: Tab mux failure causes task failure and NEVER falls back to video-only download", async () => {
	let chromeDownloadsCalled = false;
	let failedError = null;

	const dummyChrome = {
		downloads: {
			download(opts, cb) {
				chromeDownloadsCalled = true;
				if (cb) cb(999);
			},
			search(q, cb) {
				cb([]);
			},
		},
		tabs: {
			query(q, cb) {
				cb([
					{
						id: 101,
						url: "https://www.youtube.com/watch?v=mkbhdvideo1",
					},
				]);
			},
			sendMessage(tabId, msg, cb) {
				// Tab reports failure during merge
				cb({ success: false, error: "Muxer exploded" });
			},
		},
		storage: {
			local: {
				get: async () => ({}),
				set: async () => {},
			},
		},
		runtime: { sendMessage() {}, lastError: null },
	};

	const bgContext = vm.createContext({
		chrome: dummyChrome,
		console,
		URL,
		Date,
		setTimeout,
		clearTimeout,
	});

	runInContext(
		fs.readFileSync(path.join(root, "js/core/sources.js"), "utf8"),
		bgContext,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/url-policy.js"), "utf8"),
		bgContext,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/media.js"), "utf8"),
		bgContext,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/media.js"), "utf8"),
		bgContext,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/background/media-jobs.js"), "utf8"),
		bgContext,
	);
	runInContext(fs.readFileSync(path.join(root, "js/core/download-queue.js"), "utf8"), bgContext);
	runInContext(
		fs.readFileSync(
			path.join(root, "js/background/download-manager.js"),
			"utf8",
		),
		bgContext,
	);

	bgContext.mediaJobTracker.fail = async (task, err) => {
		failedError = err;
	};

	const task = {
		source: "youtube",
		entityId: "mkbhdvideo1",
		kind: "video",
		formatId: "137",
		url: "https://rr1---sn-4g5edn6e.googlevideo.com/videoplayback?itag=137",
		audioUrl:
			"https://rr1---sn-4g5edn6e.googlevideo.com/videoplayback?itag=140",
		requiresMerge: true,
		filename: "Creator - Title - 1080p.mp4",
		pageUrl: "https://www.youtube.com/watch?v=mkbhdvideo1",
	};

	await assert.rejects(async () => {
		await bgContext.downloadManager.downloadMediaTask(task, 101);
	}, /Muxer exploded/);

	assert.equal(
		chromeDownloadsCalled,
		false,
		"Must not silently fallback to chrome.downloads",
	);
	assert.ok(failedError, "mediaJobTracker.fail must have been called");
});

test("Regression: validateDownloadTask validates googlevideo audioUrl and rejects untrusted audioUrl", () => {
	const coreContext = vm.createContext({ console, URL });
	runInContext(
		fs.readFileSync(path.join(root, "js/core/sources.js"), "utf8"),
		coreContext,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/url-policy.js"), "utf8"),
		coreContext,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/media.js"), "utf8"),
		coreContext,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/media.js"), "utf8"),
		coreContext,
	);

	const valid = coreContext.appYaCore.validateDownloadTask({
		source: "youtube",
		entityId: "mkbhdvideo1",
		kind: "video",
		formatId: "137",
		url: "https://rr1---sn-4g5edn6e.googlevideo.com/videoplayback?itag=137",
		audioUrl:
			"https://rr1---sn-4g5edn6e.googlevideo.com/videoplayback?itag=140",
		audioFormatId: "140",
		requiresMerge: true,
		pageUrl: "https://www.youtube.com/watch?v=mkbhdvideo1",
	});
	assert.equal(
		valid.audioUrl,
		"https://rr1---sn-4g5edn6e.googlevideo.com/videoplayback?itag=140",
	);
	assert.equal(valid.requiresMerge, true);

	// Malicious host pretending to be googlevideo
	const malicious = coreContext.appYaCore.validateDownloadTask({
		source: "youtube",
		entityId: "mkbhdvideo1",
		kind: "video",
		formatId: "137",
		url: "https://rr1---sn-4g5edn6e.googlevideo.com/videoplayback?itag=137",
		audioUrl: "https://googlevideo.com.attacker.evil/audio.mp4",
		requiresMerge: true,
		pageUrl: "https://www.youtube.com/watch?v=mkbhdvideo1",
	});
	assert.equal(malicious, null, "Must reject untrusted audioUrl host");

	// Non-HTTPS audio URL
	const insecure = coreContext.appYaCore.validateDownloadTask({
		source: "youtube",
		entityId: "mkbhdvideo1",
		kind: "video",
		formatId: "137",
		url: "https://rr1---sn-4g5edn6e.googlevideo.com/videoplayback?itag=137",
		audioUrl:
			"http://rr1---sn-4g5edn6e.googlevideo.com/videoplayback?itag=140",
		requiresMerge: true,
		pageUrl: "https://www.youtube.com/watch?v=mkbhdvideo1",
	});
	assert.equal(insecure, null, "Must reject non-HTTPS audioUrl");
});

test("Regression: MP4 video selects MP4 audio; WebM video never pairs with MP4 audio for mux", () => {
	const ytContext = vm.createContext({ console, URL });
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/media.js"), "utf8"),
		ytContext,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/format-planner.js"), "utf8"),
		ytContext,
	);
	const planner = ytContext.appYaCore.formatPlanner;

	const audioList = [
		{
			id: "251",
			kind: "audio",
			container: "webm",
			mime: "audio/webm; codecs=opus",
			bitrate: 160000,
			url: "https://r.googlevideo.com/audio_webm",
		},
		{
			id: "140",
			kind: "audio",
			container: "mp4",
			mime: "audio/mp4; codecs=mp4a.40.2",
			audioCodec: "mp4a.40.2",
			bitrate: 128000,
			url: "https://r.googlevideo.com/audio_mp4",
		},
		{
			id: "139",
			kind: "audio",
			container: "mp4",
			mime: "audio/mp4; codecs=mp4a.40.2",
			audioCodec: "mp4a.40.2",
			bitrate: 48000,
			url: "https://r.googlevideo.com/audio_mp4_low",
		},
	];

	// MP4 video selects best MP4 audio (itag 140, not 251 webm)
	const mp4Video = {
		id: "137",
		kind: "video",
		container: "mp4",
		mime: "video/mp4",
		height: 1080,
		url: "https://r.googlevideo.com/v1080",
	};
	const selectedAudio = planner.selectAudio(mp4Video, {
		representations: audioList,
	});
	assert.equal(selectedAudio.id, "140");
	assert.equal(selectedAudio.container, "mp4");

	// WebM video must NOT select MP4 audio and must be unavailable until a WebM muxer exists
	const webmVideo = {
		id: "313",
		kind: "video",
		container: "webm",
		mime: "video/webm",
		height: 2160,
		url: "https://r.googlevideo.com/v2160",
	};
	const webmAudio = planner.selectAudio(webmVideo, {
		representations: audioList,
	});
	assert.equal(
		webmAudio,
		null,
		"WebM video must not be paired with audio for MP4 muxer",
	);

	const capability = planner.capability(webmVideo, {
		representations: audioList,
	});
	assert.equal(capability.canDownload, false);
	assert.equal(capability.requiresMerge, true);
	assert.ok(capability.reason);
});

test("Regression: Missing moov or unsupported input throws explicit error instead of returning raw videoBytes", () => {
	const muxContext = vm.createContext({ console, TextEncoder });
	runInContext(
		fs.readFileSync(path.join(root, "js/core/mp4-muxer.js"), "utf8"),
		muxContext,
	);
	const muxer = muxContext.appYaMp4;

	// Non-ISO-BMFF
	assert.throws(() => {
		muxer.muxMp4(
			new Uint8Array([1, 2, 3, 4, 5]),
			new Uint8Array([1, 2, 3, 4, 5]),
		);
	}, /не является валидным контейнером ISO-BMFF/);

	// ISO-BMFF without moov box
	const rawFtyp = new Uint8Array([
		0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0,
	]);
	assert.throws(() => {
		muxer.muxMp4(rawFtyp.buffer, rawFtyp.buffer);
	}, /заголовок moov не найден/);
});

test("Regression: Output of fMP4 mux contains distinct video and audio tracks with valid IDs", () => {
	const muxContext = vm.createContext({ console, TextEncoder, Uint8Array });
	runInContext(
		fs.readFileSync(path.join(root, "js/core/mp4-muxer.js"), "utf8"),
		muxContext,
	);
	const muxer = muxContext.appYaMp4;

	const { videoBytes, audioBytes } = createMinimalFmp4();
	const muxed = muxer.muxMp4(videoBytes.buffer, audioBytes.buffer, {
		title: "Production Video",
		author: "Author",
		publishDate: "2026-10-15",
		description: "Description test",
	});

	assert.ok(ArrayBuffer.isView(muxed));
	assert.ok(muxed.byteLength > videoBytes.byteLength);

	// Verify structure: must contain moov, moof, mdat, and tracks 1 & 2
	assert.equal(muxer.verifyMuxedStructure(muxed), true);
});

test("Regression: long YouTube fragments become alternating video and audio runs", () => {
	const muxContext = vm.createContext({ console, TextEncoder, Uint8Array });
	runInContext(
		fs.readFileSync(path.join(root, "js/core/mp4-muxer.js"), "utf8"),
		muxContext,
	);
	const muxer = muxContext.appYaMp4;
	const writeU32 = (bytes, offset, value) => {
		bytes[offset] = value >>> 24;
		bytes[offset + 1] = value >>> 16;
		bytes[offset + 2] = value >>> 8;
		bytes[offset + 3] = value;
	};
	const readU32 = (bytes, offset) =>
		((bytes[offset] << 24) |
			(bytes[offset + 1] << 16) |
			(bytes[offset + 2] << 8) |
			bytes[offset + 3]) >>>
		0;
	const join = (...parts) => {
		const out = new Uint8Array(
			parts.reduce((size, part) => size + part.length, 0),
		);
		let offset = 0;
		for (const part of parts) {
			out.set(part, offset);
			offset += part.length;
		}
		return out;
	};
	const box = (type, payload) => {
		const out = new Uint8Array(payload.length + 8);
		writeU32(out, 0, out.length);
		for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
		out.set(payload, 8);
		return out;
	};
	const { videoBytes, audioBytes } = createMinimalFmp4();
	const makeLongInput = (source, marker) => {
		const moof = muxer
			.parseBoxes(source)
			.find((item) => item.type === "moof");
		const tfhd = new Uint8Array(12);
		writeU32(tfhd, 0, 0x020008); // moof-relative data, default duration
		writeU32(tfhd, 4, 1);
		writeU32(tfhd, 8, 500); // 1000 Hz fallback timescale
		const tfdt = new Uint8Array(8);
		const trun = new Uint8Array(28);
		writeU32(trun, 0, 0x000201); // data offset and sample sizes
		writeU32(trun, 4, 4);
		for (let i = 0; i < 4; i++) writeU32(trun, 12 + i * 4, 2);
		const traf = box(
			"traf",
			join(box("tfhd", tfhd), box("tfdt", tfdt), box("trun", trun)),
		);
		const fragment = box(
			"moof",
			join(box("mfhd", new Uint8Array(8)), traf),
		);
		const trunBox = muxer
			.parseBoxes(
				fragment,
				muxer.parseBoxes(fragment, 8)[1].payloadOffset,
				muxer.parseBoxes(fragment, 8)[1].offset +
					muxer.parseBoxes(fragment, 8)[1].size,
			)
			.find((item) => item.type === "trun");
		writeU32(fragment, trunBox.payloadOffset + 8, fragment.length + 8);
		return join(
			source.subarray(0, moof.offset),
			fragment,
			box(
				"mdat",
				new Uint8Array([marker, 1, marker, 2, marker, 3, marker, 4]),
			),
		);
	};
	const output = muxer.muxMp4(
		makeLongInput(videoBytes, 0x76).buffer,
		makeLongInput(audioBytes, 0x61).buffer,
	);
	const rootBoxes = muxer.parseBoxes(output);
	const fragments = rootBoxes.filter((item) => item.type === "moof");
	assert.equal(fragments.length, 8);
	assert.equal(muxer.verifyMuxedStructure(output), true);
	for (let i = 0; i < fragments.length; i++) {
		const moof = fragments[i];
		const traf = muxer
			.parseBoxes(output, moof.payloadOffset, moof.offset + moof.size)
			.find((item) => item.type === "traf");
		const children = muxer.parseBoxes(
			output,
			traf.payloadOffset,
			traf.offset + traf.size,
		);
		const tfhd = children.find((item) => item.type === "tfhd");
		const tfdt = children.find((item) => item.type === "tfdt");
		const trun = children.find((item) => item.type === "trun");
		const mdat = rootBoxes[rootBoxes.indexOf(moof) + 1];
		assert.equal(
			readU32(output, tfhd.payloadOffset + 4),
			i % 2 === 0 ? 1 : 2,
		);
		assert.equal(
			readU32(output, tfdt.payloadOffset + 4),
			Math.floor(i / 2) * 500,
		);
		assert.equal(readU32(output, trun.payloadOffset + 4), 1);
		assert.equal(readU32(output, trun.payloadOffset + 8), moof.size + 8);
		assert.equal(mdat.type, "mdat");
		assert.equal(output[mdat.payloadOffset], i % 2 === 0 ? 0x76 : 0x61);
		assert.equal(output[mdat.payloadOffset + 1], Math.floor(i / 2) + 1);
	}
});

test("Regression: Thumbnail candidates are unified and fallback includes high-resolution candidates", () => {
	const ytContext = vm.createContext({ console, URL });
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/media.js"), "utf8"),
		ytContext,
	);
	const yt = ytContext.appYaYoutubeMedia;

	const candidates = yt.buildThumbnailCandidates("testVideo123");
	assert.ok(candidates.length >= 6);

	const urls = candidates.map((c) => c.url);
	assert.ok(urls.some((u) => u.includes("maxresdefault.jpg")));
	assert.ok(urls.some((u) => u.includes("sddefault.jpg")));
	assert.ok(urls.some((u) => u.includes("hqdefault.jpg")));
	assert.ok(urls.some((u) => u.includes("maxresdefault.webp")));

	// Candidates must be strictly trusted ytimg URLs
	for (const candidate of candidates) {
		assert.equal(yt.isTrustedThumbnailUrl(candidate.url), true);
	}
});

test("Regression: supported MP4 4K outranks lower qualities and is paired with MP4 audio", () => {
	const ytContext = vm.createContext({ console, URL });
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/media.js"), "utf8"),
		ytContext,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/format-planner.js"), "utf8"),
		ytContext,
	);
	const planner = ytContext.appYaCore.formatPlanner;
	const formats = [
		{
			id: "401",
			kind: "video",
			container: "mp4",
			mime: "video/mp4",
			height: 2160,
			quality: "2160p",
			hasVideo: true,
			hasAudio: false,
			url: "https://r.googlevideo.com/401",
		},
		{
			id: "137",
			kind: "video",
			container: "mp4",
			mime: "video/mp4",
			height: 1080,
			quality: "1080p",
			hasVideo: true,
			hasAudio: false,
			url: "https://r.googlevideo.com/137",
		},
	];
	const audios = [
		{
			id: "140",
			kind: "audio",
			container: "mp4",
			mime: "audio/mp4",
			bitrate: 128000,
			url: "https://r.googlevideo.com/140",
		},
	];
	const ranked = planner.list({
		kind: "video",
		representations: formats,
		metadata: { adaptiveFormats: audios },
	});
	assert.equal(ranked[0].height, 2160);
	assert.equal(ranked[0].capability.canDownload, true);
	assert.equal(ranked[0].capability.requiresMerge, true);
	assert.equal(ranked[0].capability.audio.id, "140");
	assert.match(planner.label(ranked[0]), /4K/);
});

test("Regression: Popup and page adapter produce identical format ranking and labels", () => {
	const ytContext = vm.createContext({ console, URL });
	runInContext(
		fs.readFileSync(path.join(root, "js/sites/youtube/media.js"), "utf8"),
		ytContext,
	);
	runInContext(
		fs.readFileSync(path.join(root, "js/core/format-planner.js"), "utf8"),
		ytContext,
	);
	const planner = ytContext.appYaCore.formatPlanner;

	const formats = [
		{
			id: "18",
			kind: "video",
			container: "mp4",
			height: 360,
			qualityLabel: "360p",
			hasVideo: true,
			hasAudio: true,
			url: "https://r.googlevideo.com/18",
		},
		{
			id: "137",
			kind: "video",
			container: "mp4",
			height: 1080,
			qualityLabel: "1080p",
			hasVideo: true,
			hasAudio: false,
			url: "https://r.googlevideo.com/137",
		},
		{
			id: "313",
			kind: "video",
			container: "webm",
			height: 2160,
			qualityLabel: "2160p",
			hasVideo: true,
			hasAudio: false,
			url: "https://r.googlevideo.com/313",
		},
	];
	const audios = [
		{
			id: "140",
			kind: "audio",
			container: "mp4",
			mime: "audio/mp4",
			bitrate: 128000,
			url: "https://r.googlevideo.com/140",
		},
	];

	const ranked = planner.list({
		kind: "video",
		representations: formats,
		metadata: { adaptiveFormats: audios },
	});
	assert.equal(ranked[0].height, 1080);
	assert.equal(ranked[0].container, "mp4");
	assert.match(planner.label(ranked[0]), /1080p/);

	assert.equal(ranked[1].height, 360);
	assert.equal(ranked[1].container, "mp4");
	assert.match(planner.label(ranked[1]), /360p/);

	assert.equal(ranked[2].height, 2160);
	assert.equal(ranked[2].container, "webm");
	assert.match(planner.label(ranked[2]), /4K/);
});
