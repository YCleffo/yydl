(() => {
	function readUint32(buf, offset) {
		return (
			((buf[offset] << 24) |
				(buf[offset + 1] << 16) |
				(buf[offset + 2] << 8) |
				buf[offset + 3]) >>>
			0
		);
	}

	function writeUint32(buf, offset, value) {
		buf[offset] = (value >>> 24) & 0xff;
		buf[offset + 1] = (value >>> 16) & 0xff;
		buf[offset + 2] = (value >>> 8) & 0xff;
		buf[offset + 3] = value & 0xff;
	}

	function readUint64(buf, offset) {
		return (
			(BigInt(readUint32(buf, offset)) << 32n) |
			BigInt(readUint32(buf, offset + 4))
		);
	}

	function writeUint64(buf, offset, value) {
		const big = BigInt(value);
		writeUint32(buf, offset, Number((big >> 32n) & 0xffffffffn));
		writeUint32(buf, offset + 4, Number(big & 0xffffffffn));
	}

	function readString(buf, offset, length) {
		let value = "";
		for (let i = 0; i < length; i++)
			value += String.fromCharCode(buf[offset + i]);
		return value;
	}

	function parseBoxes(data, start = 0, end = data.byteLength) {
		const boxes = [];
		let offset = start;
		while (offset + 8 <= end) {
			let size = readUint32(data, offset);
			const type = readString(data, offset + 4, 4);
			let headerSize = 8;
			if (size === 1) {
				if (offset + 16 > end) break;
				const largeSize = readUint64(data, offset + 8);
				if (largeSize > BigInt(Number.MAX_SAFE_INTEGER)) break;
				size = Number(largeSize);
				headerSize = 16;
			} else if (size === 0) {
				size = end - offset;
			}
			if (size < headerSize || offset + size > end) break;
			boxes.push({
				type,
				offset,
				size,
				headerSize,
				payloadOffset: offset + headerSize,
				payloadSize: size - headerSize,
			});
			offset += size;
		}
		return boxes;
	}

	function createMetadataItem(tag, text) {
		const Encoder =
			globalThis.TextEncoder ||
			class {
				encode(value) {
					return new Uint8Array(
						unescape(encodeURIComponent(value || ""))
							.split("")
							.map((char) => char.charCodeAt(0)),
					);
				}
			};
		return metadataData(tag, new Encoder().encode(text || ""), 1);
	}

	function metadataData(tag, bytes, type) {
		const out = new Uint8Array(24 + bytes.length);
		writeUint32(out, 0, out.length);
		for (let i = 0; i < 4; i++) out[4 + i] = tag.charCodeAt(i);
		writeUint32(out, 8, 16 + bytes.length);
		out.set([0x64, 0x61, 0x74, 0x61], 12); // data
		writeUint32(out, 16, type);
		out.set(bytes, 24);
		return out;
	}

	function createImageMetadataItem(bytes) {
		const image = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
		const signature = readUint32(image, 0);
		const type = signature === 0x89504e47 ? 14 : (signature >>> 8) === 0xffd8ff ? 13 : 0;
		return type ? metadataData("covr", image, type) : null;
	}

	function buildUdta(metadata = {}, source, children = []) {
		const items = [];
		const year = /^\d{4}$/.test(metadata.year) ? String(metadata.year) : "";
		const date = year && !String(metadata.publishDate).startsWith(year) ? year : metadata.publishDate;
		for (const [tag, value] of [
			["\xa9nam", metadata.title], ["\xa9ART", metadata.artist || metadata.author],
			["\xa9alb", metadata.album], ["aART", metadata.albumArtist],
			["\xa9day", date], ["\xa9gen", metadata.genre],
			["\xa9wrt", metadata.composer], ["cprt", metadata.copyright], ["purl", metadata.sourceUrl],
		]) if (value) items.push(createMetadataItem(tag, String(value)));
		const track = Number(metadata.trackNumber), total = Number(metadata.trackTotal);
		if (Number.isInteger(track) && track > 0 && track <= 65535) {
			const bytes = new Uint8Array(8);
			const view = new DataView(bytes.buffer);
			view.setUint16(2, track);
			if (Number.isInteger(total) && total >= track && total <= 65535) view.setUint16(4, total);
			items.push(metadataData("trkn", bytes, 0));
		}
		const bpm = Math.round(Number(metadata.bpm));
		if (bpm > 0 && bpm <= 65535) items.push(metadataData("tmpo", new Uint8Array([bpm >>> 8, bpm & 255]), 21));
		if (metadata.description || metadata.comment) {
			const desc = metadata.description || metadata.comment;
			items.push(createMetadataItem("\xa9cmt", desc));
			items.push(createMetadataItem("desc", desc));
		}
		if (metadata.coverData || metadata.coverBytes || metadata.image) {
			const covrItem = createImageMetadataItem(
				metadata.coverData || metadata.coverBytes || metadata.image,
			);
			if (covrItem) items.push(covrItem);
		}
		if (!items.length) return new Uint8Array(0);

		// Merge only the iTunes fields we write. Keep chapters, custom atoms, and separate mdta metadata.
		const replaced = new Set(items.map(item => readString(item, 4, 4)));
		const extras = [], metaExtras = [];
		const slice = box => source.subarray(box.offset, box.offset + box.size);
		for (const udta of children) {
			if (udta.type !== "udta") continue;
			for (const child of parseBoxes(source, udta.payloadOffset, udta.offset + udta.size)) {
				if (child.type !== "meta") {
					extras.push(slice(child));
					continue;
				}
				const fields = parseBoxes(source, child.payloadOffset + 4, child.offset + child.size);
				const handler = fields.find(box => box.type === "hdlr");
				const list = fields.find(box => box.type === "ilst");
				if (!list || !handler || handler.payloadSize < 12 || readString(source, handler.payloadOffset + 8, 4) !== "mdir") {
					extras.push(slice(child));
					continue;
				}
				for (const field of fields) if (field !== list && field !== handler) metaExtras.push(slice(field));
				for (const atom of parseBoxes(source, list.payloadOffset, list.offset + list.size)) {
					if (!replaced.has(atom.type)) items.push(slice(atom));
				}
			}
		}
		const ilst = serializeBox("ilst", items);
		const hdlr = new Uint8Array([
			0x00, 0x00, 0x00, 0x21, 0x68, 0x64, 0x6c, 0x72, 0x00, 0x00, 0x00,
			0x00, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x64, 0x69, 0x72, 0x61, 0x70,
			0x70, 0x6c, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		]);
		const meta = serializeBox("meta", [new Uint8Array(4), hdlr, ilst, ...metaExtras]);
		return serializeBox("udta", [meta, ...extras]);
	}

	function isIsoBmff(bytes) {
		if (!bytes || bytes.byteLength < 16) return false;
		const boxes = parseBoxes(bytes, 0, Math.min(bytes.byteLength, 4096));
		if (!boxes.length) return false;
		return ["ftyp", "moov", "moof", "sidx", "styp"].includes(boxes[0].type);
	}

	function getTrackKind(trakBytes, trakBox) {
		const start = trakBox ? trakBox.payloadOffset : 8;
		const end = trakBox ? trakBox.offset + trakBox.size : trakBytes.length;
		const mdia = parseBoxes(trakBytes, start, end).find(
			(box) => box.type === "mdia",
		);
		if (!mdia) return "unknown";
		const mdiaChildren = parseBoxes(
			trakBytes,
			mdia.payloadOffset,
			mdia.offset + mdia.size,
		);
		const hdlr = mdiaChildren.find((box) => box.type === "hdlr");
		if (hdlr && hdlr.payloadSize >= 12) {
			const handlerType = readString(
				trakBytes,
				hdlr.payloadOffset + 8,
				4,
			);
			if (handlerType === "vide") return "video";
			if (handlerType === "soun") return "audio";
		}
		const minf = mdiaChildren.find((box) => box.type === "minf");
		if (minf) {
			const children = parseBoxes(
				trakBytes,
				minf.payloadOffset,
				minf.offset + minf.size,
			);
			if (children.some((box) => box.type === "vmhd")) return "video";
			if (children.some((box) => box.type === "smhd")) return "audio";
		}
		return "unknown";
	}

	function containsVideo(input) {
		const bytes = ArrayBuffer.isView(input)
			? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
			: new Uint8Array(input);
		const boxes = parseBoxes(bytes);
		const moov = boxes.find(box => box.type === "moov");
		if (!moov || !boxes.some(box => box.type === "mdat" && box.payloadSize)) return false;
		return parseBoxes(bytes, moov.payloadOffset, moov.offset + moov.size)
			.some(box => box.type === "trak" && getTrackKind(bytes, box) === "video");
	}

	function getTrackId(trakBytes, trakBox) {
		const start = trakBox ? trakBox.payloadOffset : 8;
		const end = trakBox ? trakBox.offset + trakBox.size : trakBytes.length;
		const tkhd = parseBoxes(trakBytes, start, end).find(
			(box) => box.type === "tkhd",
		);
		if (!tkhd || tkhd.payloadSize < 20) return 0;
		const version = trakBytes[tkhd.payloadOffset];
		return readUint32(
			trakBytes,
			tkhd.payloadOffset + (version === 1 ? 20 : 12),
		);
	}

	function setTrackId(trakBytes, trackId) {
		const tkhd = parseBoxes(trakBytes, 8, trakBytes.length).find(
			(box) => box.type === "tkhd",
		);
		if (!tkhd) throw new Error("В MP4-треке отсутствует tkhd");
		const version = trakBytes[tkhd.payloadOffset];
		writeUint32(
			trakBytes,
			tkhd.payloadOffset + (version === 1 ? 20 : 12),
			trackId,
		);
	}

	function getTrackTimescale(trakBytes) {
		const mdia = parseBoxes(trakBytes, 8, trakBytes.length).find(
			(box) => box.type === "mdia",
		);
		if (!mdia) return 1000;
		const mdhd = parseBoxes(
			trakBytes,
			mdia.payloadOffset,
			mdia.offset + mdia.size,
		).find((box) => box.type === "mdhd");
		if (!mdhd) return 1000;
		const version = trakBytes[mdhd.payloadOffset];
		return (
			readUint32(
				trakBytes,
				mdhd.payloadOffset + (version === 1 ? 20 : 12),
			) || 1000
		);
	}

	function getMovieTimescale(bytes, moovBox) {
		const mvhd = parseBoxes(
			bytes,
			moovBox.payloadOffset,
			moovBox.offset + moovBox.size,
		).find((box) => box.type === "mvhd");
		if (!mvhd) return 1000;
		const version = bytes[mvhd.payloadOffset];
		return (
			readUint32(bytes, mvhd.payloadOffset + (version === 1 ? 20 : 12)) ||
			1000
		);
	}

	function getMovieDuration(mvhdBytes) {
		if (!mvhdBytes || mvhdBytes.length < 28) return 0;
		const payloadOffset = 8;
		const version = mvhdBytes[payloadOffset];
		return version === 1
			? Number(readUint64(mvhdBytes, payloadOffset + 24))
			: readUint32(mvhdBytes, payloadOffset + 16);
	}

	function setMovieDuration(mvhdBytes, duration) {
		const payloadOffset = 8;
		const version = mvhdBytes[payloadOffset];
		const safe = Math.max(0, Math.round(Number(duration) || 0));
		if (version === 1)
			writeUint64(mvhdBytes, payloadOffset + 24, BigInt(safe));
		else
			writeUint32(
				mvhdBytes,
				payloadOffset + 16,
				Math.min(0xffffffff, safe),
			);
	}

	function getTrackHeaderDuration(trakBytes) {
		const tkhd = parseBoxes(trakBytes, 8, trakBytes.length).find(
			(box) => box.type === "tkhd",
		);
		if (!tkhd) return 0;
		const version = trakBytes[tkhd.payloadOffset];
		return version === 1
			? Number(readUint64(trakBytes, tkhd.payloadOffset + 28))
			: readUint32(trakBytes, tkhd.payloadOffset + 20);
	}

	function setTrackHeaderDuration(trakBytes, duration) {
		const tkhd = parseBoxes(trakBytes, 8, trakBytes.length).find(
			(box) => box.type === "tkhd",
		);
		if (!tkhd) throw new Error("В MP4-треке отсутствует tkhd");
		const version = trakBytes[tkhd.payloadOffset];
		const safe = Math.max(0, Math.round(Number(duration) || 0));
		if (version === 1)
			writeUint64(trakBytes, tkhd.payloadOffset + 28, BigInt(safe));
		else
			writeUint32(
				trakBytes,
				tkhd.payloadOffset + 20,
				Math.min(0xffffffff, safe),
			);
	}

	function scaleDuration(value, fromTimescale, toTimescale) {
		const v = Number(value) || 0;
		const from = Number(fromTimescale) || 0;
		const to = Number(toTimescale) || 0;
		if (v <= 0 || from <= 0 || to <= 0) return 0;
		return Math.max(0, Math.round((v * to) / from));
	}

	function patchEditListTimescale(trakBytes, fromTimescale, toTimescale) {
		if (!fromTimescale || !toTimescale || fromTimescale === toTimescale)
			return;
		const edts = parseBoxes(trakBytes, 8, trakBytes.length).find(
			(box) => box.type === "edts",
		);
		if (!edts) return;
		const elst = parseBoxes(
			trakBytes,
			edts.payloadOffset,
			edts.offset + edts.size,
		).find((box) => box.type === "elst");
		if (!elst || elst.payloadSize < 8) return;
		const version = trakBytes[elst.payloadOffset];
		const entryCount = readUint32(trakBytes, elst.payloadOffset + 4);
		let cursor = elst.payloadOffset + 8;
		for (let i = 0; i < entryCount; i++) {
			if (version === 1) {
				if (cursor + 20 > elst.offset + elst.size) break;
				const oldDuration = Number(readUint64(trakBytes, cursor));
				writeUint64(
					trakBytes,
					cursor,
					BigInt(
						scaleDuration(oldDuration, fromTimescale, toTimescale),
					),
				);
				cursor += 20;
			} else {
				if (cursor + 12 > elst.offset + elst.size) break;
				const oldDuration = readUint32(trakBytes, cursor);
				writeUint32(
					trakBytes,
					cursor,
					Math.min(
						0xffffffff,
						scaleDuration(oldDuration, fromTimescale, toTimescale),
					),
				);
				cursor += 12;
			}
		}
	}

	function buildPlaybackFtyp() {
		const out = new Uint8Array(32);
		writeUint32(out, 0, 32);
		out[4] = 0x66;
		out[5] = 0x74;
		out[6] = 0x79;
		out[7] = 0x70;
		out[8] = 0x69;
		out[9] = 0x73;
		out[10] = 0x6f;
		out[11] = 0x6d; // isom
		writeUint32(out, 12, 0x00000200);
		const brands = ["isom", "iso6", "avc1", "mp41"];
		let cursor = 16;
		for (const brand of brands) {
			for (let i = 0; i < 4; i++) out[cursor + i] = brand.charCodeAt(i);
			cursor += 4;
		}
		return out;
	}

	function getFragmentDecodeTime(moofBytes) {
		for (const traf of parseBoxes(moofBytes, 8, moofBytes.length).filter(
			(box) => box.type === "traf",
		)) {
			const tfdt = parseBoxes(
				moofBytes,
				traf.payloadOffset,
				traf.offset + traf.size,
			).find((box) => box.type === "tfdt");
			if (!tfdt) continue;
			const version = moofBytes[tfdt.payloadOffset];
			return version === 1
				? Number(readUint64(moofBytes, tfdt.payloadOffset + 4))
				: readUint32(moofBytes, tfdt.payloadOffset + 4);
		}
		return 0;
	}

	function patchFragment(
		moofBytes,
		{ originalMoofOffset, outputMoofOffset, trackId, sequenceNumber },
	) {
		const children = parseBoxes(moofBytes, 8, moofBytes.length);
		const mfhd = children.find((box) => box.type === "mfhd");
		if (mfhd && mfhd.payloadSize >= 8)
			writeUint32(moofBytes, mfhd.payloadOffset + 4, sequenceNumber);

		for (const traf of children.filter((box) => box.type === "traf")) {
			const tfhd = parseBoxes(
				moofBytes,
				traf.payloadOffset,
				traf.offset + traf.size,
			).find((box) => box.type === "tfhd");
			if (!tfhd || tfhd.payloadSize < 8) continue;
			const versionAndFlags = readUint32(moofBytes, tfhd.payloadOffset);
			const flags = versionAndFlags & 0x00ffffff;
			writeUint32(moofBytes, tfhd.payloadOffset + 4, trackId);

			// base_data_offset is an absolute file position. Copying a source
			// fragment without rebasing it makes decoders read sample bytes from
			// the old position, producing exactly the visual corruption/silent
			// audio seen in the broken build.
			if (flags & 0x000001) {
				const baseOffsetPosition = tfhd.payloadOffset + 8;
				const oldBase = readUint64(moofBytes, baseOffsetPosition);
				const relative = oldBase - BigInt(originalMoofOffset);
				const rebased = BigInt(outputMoofOffset) + relative;
				if (rebased < 0n)
					throw new Error(
						"Некорректный base_data_offset во фрагменте MP4",
					);
				writeUint64(moofBytes, baseOffsetPosition, rebased);
			} else {
				// If base_data_offset is not present, ensure default-base-is-moof (0x020000)
				// is set in tfhd flags so decoders treat data offsets relative to this moof
				// rather than previous fragment end / file start.
				const updatedFlags = flags | 0x020000;
				writeUint32(
					moofBytes,
					tfhd.payloadOffset,
					(versionAndFlags & 0xff000000) | updatedFlags,
				);
				const trun = parseBoxes(
					moofBytes,
					traf.payloadOffset,
					traf.offset + traf.size,
				).find((box) => box.type === "trun");
				if (trun && trun.payloadSize >= 8) {
					const trunFlags =
						readUint32(moofBytes, trun.payloadOffset) & 0x00ffffff;
					if (trunFlags & 0x000001) {
						writeUint32(
							moofBytes,
							trun.payloadOffset + 8,
							moofBytes.length + 8,
						);
					}
				}
			}
		}
		return moofBytes;
	}

	function getTrexBoxes(bytes, mvexBox) {
		if (!mvexBox) return [];
		return parseBoxes(
			bytes,
			mvexBox.payloadOffset,
			mvexBox.offset + mvexBox.size,
		).filter((box) => box.type === "trex");
	}

	function setTrexTrackId(bytes, trackId) {
		if (bytes.length < 16) throw new Error("Некорректный trex в MP4");
		writeUint32(bytes, 12, trackId);
	}

	function createMvexWithAudioTrex(videoBytes, videoMvexBox, audioTrexBytes) {
		if (!videoMvexBox) throw new Error("В видеопотоке отсутствует mvex");
		const videoMvex = videoBytes.slice(
			videoMvexBox.offset,
			videoMvexBox.offset + videoMvexBox.size,
		);
		const out = new Uint8Array(videoMvex.length + audioTrexBytes.length);
		writeUint32(out, 0, out.length);
		out[4] = 0x6d;
		out[5] = 0x76;
		out[6] = 0x65;
		out[7] = 0x78;
		out.set(videoMvex.subarray(8), 8);
		out.set(audioTrexBytes, videoMvex.length);
		return out;
	}

	function extractFragments(bytes, boxes, trackId, timescale) {
		const fragments = [];
		for (let i = 0; i < boxes.length; i++) {
			const moofBox = boxes[i];
			if (moofBox.type !== "moof") continue;
			let mdatIndex = -1;
			for (let j = i + 1; j < boxes.length; j++) {
				if (boxes[j].type === "moof") break;
				if (boxes[j].type === "mdat") {
					mdatIndex = j;
					break;
				}
			}
			if (mdatIndex < 0)
				throw new Error("Фрагмент MP4 не содержит следующий mdat");
			const mdatBox = boxes[mdatIndex];
			const moof = bytes.slice(
				moofBox.offset,
				moofBox.offset + moofBox.size,
			);
			const tail = bytes.slice(
				moofBox.offset + moofBox.size,
				mdatBox.offset + mdatBox.size,
			);
			const decodeTime = getFragmentDecodeTime(moof);
			fragments.push({
				moof,
				tail,
				originalMoofOffset: moofBox.offset,
				trackId,
				decodeTime,
				timeSec: timescale > 0 ? decodeTime / timescale : 0,
			});
			i = mdatIndex;
		}
		return fragments;
	}

	function joinBytes(parts) {
		const out = new Uint8Array(
			parts.reduce((sum, part) => sum + part.length, 0),
		);
		let offset = 0;
		for (const part of parts) {
			out.set(part, offset);
			offset += part.length;
		}
		return out;
	}

	function wrapBox(type, payload) {
		const out = new Uint8Array(8 + payload.length);
		writeUint32(out, 0, out.length);
		for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
		out.set(payload, 8);
		return out;
	}

	function buildSubTfhd(moof, tfhd, tfhdFlags) {
		const hasBaseOffset = Boolean(tfhdFlags & 0x000001);
		const newFlags = (tfhdFlags & ~0x000001) | 0x020000;
		if (!hasBaseOffset) {
			const out = moof.slice(tfhd.offset, tfhd.offset + tfhd.size);
			const ver = out[8];
			writeUint32(out, 8, (ver << 24) | newFlags);
			return out;
		}
		const out = new Uint8Array(tfhd.size - 8);
		writeUint32(out, 0, out.length);
		out.set([0x74, 0x66, 0x68, 0x64], 4);
		const ver = moof[tfhd.payloadOffset];
		writeUint32(out, 8, (ver << 24) | newFlags);
		out.set(
			moof.subarray(tfhd.payloadOffset + 4, tfhd.payloadOffset + 8),
			12,
		);
		if (tfhd.size > 24) {
			out.set(
				moof.subarray(tfhd.payloadOffset + 16, tfhd.offset + tfhd.size),
				16,
			);
		}
		return out;
	}

	// A source can put 5-15 seconds of one track in a single fragment. Such long
	// video/audio runs make local players alternate between picture and sound.
	// Split only the simple, validated single-trun layout; never guess offsets.
	function splitFragmentForPlayback(fragment, timescale) {
		const { moof, tail } = fragment;
		if (!(timescale > 0)) return [fragment];
		const moofChildren = parseBoxes(moof, 8, moof.length);
		const trafs = moofChildren.filter((box) => box.type === "traf");
		const tailBoxes = parseBoxes(tail);
		if (
			trafs.length !== 1 ||
			tailBoxes.length !== 1 ||
			tailBoxes[0].type !== "mdat"
		)
			return [fragment];
		const traf = trafs[0];
		const children = parseBoxes(
			moof,
			traf.payloadOffset,
			traf.offset + traf.size,
		);
		const tfhd = children.find((box) => box.type === "tfhd");
		const tfdt = children.find((box) => box.type === "tfdt");
		const truns = children.filter((box) => box.type === "trun");
		if (!tfhd || !tfdt || truns.length !== 1) return [fragment];

		const tfdtVersion = moof[tfdt.payloadOffset];
		if (tfdtVersion !== 0 && tfdtVersion !== 1) return [fragment];
		const baseTime =
			tfdtVersion === 1
				? readUint64(moof, tfdt.payloadOffset + 4)
				: BigInt(readUint32(moof, tfdt.payloadOffset + 4));

		const trun = truns[0];
		const tfhdFlags = readUint32(moof, tfhd.payloadOffset) & 0xffffff;
		const trunFlags = readUint32(moof, trun.payloadOffset) & 0xffffff;
		const trunVersion = moof[trun.payloadOffset];

		let tfhdCursor = tfhd.payloadOffset + 8;
		if (tfhdFlags & 0x000001) tfhdCursor += 8;
		if (tfhdFlags & 0x000002) tfhdCursor += 4;
		const defaultDuration =
			tfhdFlags & 0x000008 ? readUint32(moof, tfhdCursor) : 0;
		if (tfhdFlags & 0x000008) tfhdCursor += 4;
		const defaultSampleSize =
			tfhdFlags & 0x000010 ? readUint32(moof, tfhdCursor) : 0;

		const count = readUint32(moof, trun.payloadOffset + 4);
		let trunCursor = trun.payloadOffset + 8;
		const hasDataOffset = Boolean(trunFlags & 0x000001);
		if (hasDataOffset) trunCursor += 4;
		const hasFirstSampleFlags = Boolean(trunFlags & 0x000004);
		const firstSampleFlags = hasFirstSampleFlags
			? readUint32(moof, trunCursor)
			: 0;
		if (hasFirstSampleFlags) trunCursor += 4;
		const entriesStart = trunCursor;

		const hasDuration = Boolean(trunFlags & 0x000100);
		const hasSize = Boolean(trunFlags & 0x000200);
		const hasFlags = Boolean(trunFlags & 0x000400);
		const hasCts = Boolean(trunFlags & 0x000800);
		const entrySize =
			(hasDuration ? 4 : 0) +
			(hasSize ? 4 : 0) +
			(hasFlags ? 4 : 0) +
			(hasCts ? 4 : 0);

		if (
			!count ||
			entriesStart + count * entrySize !== trun.offset + trun.size
		)
			return [fragment];
		if (!hasDuration && !defaultDuration) return [fragment];
		if (!hasSize && !defaultSampleSize) return [fragment];

		const mdat = tailBoxes[0];
		const samples = [];
		let totalSize = 0;
		let totalDuration = 0;
		for (let i = 0; i < count; i++) {
			let cursor = entriesStart + i * entrySize;
			const duration = hasDuration
				? readUint32(moof, cursor)
				: defaultDuration;
			if (hasDuration) cursor += 4;
			const size = hasSize ? readUint32(moof, cursor) : defaultSampleSize;
			if (!duration || !size) return [fragment];
			samples.push({ duration, size });
			totalSize += size;
			totalDuration += duration;
		}

		if (totalSize !== mdat.payloadSize || totalDuration <= timescale)
			return [fragment];

		const sdtp = children.find((box) => box.type === "sdtp");
		const targetTicks = Math.max(1, Math.floor(timescale / 2));
		const result = [];
		let first = 0;
		let sampleByteOffset = 0;
		let elapsed = 0;
		while (first < count) {
			let last = first;
			let chunkDuration = 0;
			let chunkSize = 0;
			do {
				chunkDuration += samples[last].duration;
				chunkSize += samples[last].size;
				last++;
			} while (last < count && chunkDuration < targetTicks);

			const chunkTime = baseTime + BigInt(elapsed);
			if (tfdtVersion === 0 && chunkTime > 0xffffffffn) return [fragment];

			const nextTfdt = moof.slice(tfdt.offset, tfdt.offset + tfdt.size);
			if (tfdtVersion === 1) writeUint64(nextTfdt, 12, chunkTime);
			else writeUint32(nextTfdt, 12, Number(chunkTime));

			const nextTfhd = buildSubTfhd(moof, tfhd, tfhdFlags);

			const subCount = last - first;
			const subHasFirstFlags = first === 0 && hasFirstSampleFlags;
			const subTrunFlags =
				(trunFlags & ~0x000004) |
				0x000001 |
				(subHasFirstFlags ? 0x000004 : 0);
			const subHeaderSize = 16 + 4 + (subHasFirstFlags ? 4 : 0);
			const nextTrun = new Uint8Array(
				subHeaderSize + subCount * entrySize,
			);
			writeUint32(nextTrun, 0, nextTrun.length);
			nextTrun.set([0x74, 0x72, 0x75, 0x6e], 4);
			writeUint32(nextTrun, 8, (trunVersion << 24) | subTrunFlags);
			writeUint32(nextTrun, 12, subCount);
			// nextTrun offset 16 is data_offset placeholder (patched once in nextMoof)
			if (subHasFirstFlags) {
				writeUint32(nextTrun, 20, firstSampleFlags);
			}
			nextTrun.set(
				moof.subarray(
					entriesStart + first * entrySize,
					entriesStart + last * entrySize,
				),
				subHeaderSize,
			);

			let nextSdtp = null;
			if (sdtp && sdtp.payloadSize >= 4 + count) {
				nextSdtp = new Uint8Array(12 + subCount);
				writeUint32(nextSdtp, 0, nextSdtp.length);
				nextSdtp.set([0x73, 0x64, 0x74, 0x70], 4);
				nextSdtp.set(
					moof.subarray(sdtp.payloadOffset, sdtp.payloadOffset + 4),
					8,
				);
				nextSdtp.set(
					moof.subarray(
						sdtp.payloadOffset + 4 + first,
						sdtp.payloadOffset + 4 + last,
					),
					12,
				);
			}

			const trafChildren = [];
			for (const box of children) {
				if (box === tfhd) trafChildren.push(nextTfhd);
				else if (box === tfdt) trafChildren.push(nextTfdt);
				else if (box === trun) trafChildren.push(nextTrun);
				else if (box === sdtp) {
					if (nextSdtp) trafChildren.push(nextSdtp);
				} else {
					trafChildren.push(
						moof.subarray(box.offset, box.offset + box.size),
					);
				}
			}
			const nextTraf = wrapBox("traf", joinBytes(trafChildren));

			const moofChildrenParts = [];
			for (const box of moofChildren) {
				if (box === traf) moofChildrenParts.push(nextTraf);
				else
					moofChildrenParts.push(
						moof.subarray(box.offset, box.offset + box.size),
					);
			}
			const nextMoof = wrapBox("moof", joinBytes(moofChildrenParts));

			// Patch trun data_offset in nextMoof
			const nextTrafBox = parseBoxes(nextMoof, 8, nextMoof.length).find(
				(b) => b.type === "traf",
			);
			const nextTrunBox = parseBoxes(
				nextMoof,
				nextTrafBox.payloadOffset,
				nextTrafBox.offset + nextTrafBox.size,
			).find((b) => b.type === "trun");
			writeUint32(
				nextMoof,
				nextTrunBox.payloadOffset + 8,
				nextMoof.length + 8,
			);

			const nextTail = new Uint8Array(8 + chunkSize);
			writeUint32(nextTail, 0, nextTail.length);
			nextTail.set([0x6d, 0x64, 0x61, 0x74], 4);
			nextTail.set(
				tail.subarray(
					mdat.payloadOffset + sampleByteOffset,
					mdat.payloadOffset + sampleByteOffset + chunkSize,
				),
				8,
			);

			result.push({
				...fragment,
				moof: nextMoof,
				tail: nextTail,
				decodeTime: Number(chunkTime),
				timeSec: Number(chunkTime) / timescale,
			});
			first = last;
			sampleByteOffset += chunkSize;
			elapsed += chunkDuration;
		}
		return result;
	}

	function serializeBox(name, children) {
		const box = new Uint8Array(8 + children.reduce((size, child) => size + child.length, 0));
		writeUint32(box, 0, box.length);
		for (let i = 0; i < 4; i++) box[4 + i] = name.charCodeAt(i);
		let offset = 8;
		for (const child of children) {
			box.set(child, offset);
			offset += child.length;
		}
		return box;
	}

	function buildMergedMoov(
		videoBytes,
		audioBytes,
		videoMoov,
		audioMoov,
		metadata,
	) {
		const videoChildren = parseBoxes(
			videoBytes,
			videoMoov.payloadOffset,
			videoMoov.offset + videoMoov.size,
		);
		const audioChildren = parseBoxes(
			audioBytes,
			audioMoov.payloadOffset,
			audioMoov.offset + audioMoov.size,
		);
		const videoTraks = videoChildren.filter((box) => box.type === "trak");
		const audioTraks = audioChildren.filter((box) => box.type === "trak");
		const videoTrakBox =
			videoTraks.find(
				(box) => getTrackKind(videoBytes, box) === "video",
			) || videoTraks[0];
		const audioTrakBox =
			audioTraks.find(
				(box) => getTrackKind(audioBytes, box) === "audio",
			) || audioTraks[0];
		if (!videoTrakBox) throw new Error("Видеотрек не найден в MP4");
		if (!audioTrakBox) throw new Error("Аудиотрек не найден в MP4");

		const originalVideoTrackId = getTrackId(videoBytes, videoTrakBox) || 1;
		const originalAudioTrackId = getTrackId(audioBytes, audioTrakBox) || 1;
		const outputVideoTrackId = originalVideoTrackId;
		const outputAudioTrackId =
			originalAudioTrackId !== outputVideoTrackId
				? originalAudioTrackId
				: Math.max(2, outputVideoTrackId + 1);

		// Track-header durations (tkhd/elst) use the movie timescale, not the
		// media timescale from mdhd. Separate audio-only and video-only MP4 files
		// frequently use different movie timescales (for example 44100 vs 15360).
		// Copying the audio trak byte-for-byte therefore creates a formally visible
		// AAC track whose playback timeline is wrong in VLC/Windows players.
		const outputMovieTimescale = getMovieTimescale(videoBytes, videoMoov);
		const audioMovieTimescale = getMovieTimescale(audioBytes, audioMoov);
		const videoTrak = videoBytes.slice(
			videoTrakBox.offset,
			videoTrakBox.offset + videoTrakBox.size,
		);
		const audioTrak = audioBytes.slice(
			audioTrakBox.offset,
			audioTrakBox.offset + audioTrakBox.size,
		);
		const sourceVideoTrackDuration = getTrackHeaderDuration(videoTrak);
		const sourceAudioTrackDuration = getTrackHeaderDuration(audioTrak);
		const outputVideoTrackDuration = scaleDuration(
			sourceVideoTrackDuration,
			outputMovieTimescale,
			outputMovieTimescale,
		);
		const outputAudioTrackDuration = scaleDuration(
			sourceAudioTrackDuration,
			audioMovieTimescale,
			outputMovieTimescale,
		);

		setTrackId(audioTrak, outputAudioTrackId);
		if (outputVideoTrackDuration > 0)
			setTrackHeaderDuration(videoTrak, outputVideoTrackDuration);
		if (outputAudioTrackDuration > 0)
			setTrackHeaderDuration(audioTrak, outputAudioTrackDuration);
		patchEditListTimescale(
			audioTrak,
			audioMovieTimescale,
			outputMovieTimescale,
		);

		const audioMvex = audioChildren.find((box) => box.type === "mvex");
		const audioTrexBoxes = getTrexBoxes(audioBytes, audioMvex);
		const matchingAudioTrex =
			audioTrexBoxes.find(
				(box) =>
					readUint32(audioBytes, box.payloadOffset + 4) ===
					originalAudioTrackId,
			) || audioTrexBoxes[0];
		if (!matchingAudioTrex)
			throw new Error("В аудиопотоке отсутствует trex");
		const audioTrex = audioBytes.slice(
			matchingAudioTrex.offset,
			matchingAudioTrex.offset + matchingAudioTrex.size,
		);
		setTrexTrackId(audioTrex, outputAudioTrackId);

		const videoMvex = videoChildren.find((box) => box.type === "mvex");
		const mergedMvex = createMvexWithAudioTrex(
			videoBytes,
			videoMvex,
			audioTrex,
		);
		const metadataBox = buildUdta(metadata, videoBytes, videoChildren);
		const children = [];
		for (const child of videoChildren) {
			if (metadataBox.length && child.type === "udta") continue;
			if (child.type === "mvex") {
				children.push(mergedMvex);
				continue;
			}
			if (child.type === "mvhd") {
				const mvhd = videoBytes.slice(
					child.offset,
					child.offset + child.size,
				);
				const maxTrackDuration = Math.max(
					outputVideoTrackDuration,
					outputAudioTrackDuration,
				);
				if (maxTrackDuration > 0)
					setMovieDuration(mvhd, maxTrackDuration);
				if (mvhd.length >= 4)
					writeUint32(
						mvhd,
						mvhd.length - 4,
						Math.max(outputVideoTrackId, outputAudioTrackId) + 1,
					);
				children.push(mvhd);
				continue;
			}
			if (child.offset === videoTrakBox.offset && child.type === "trak") {
				children.push(videoTrak);
				continue;
			}
			children.push(
				videoBytes.slice(child.offset, child.offset + child.size),
			);
		}
		children.push(audioTrak);
		if (metadataBox.length) children.push(metadataBox);

		const moov = serializeBox("moov", children);
		return {
			moov,
			originalVideoTrackId,
			originalAudioTrackId,
			outputVideoTrackId,
			outputAudioTrackId,
			videoTimescale: getTrackTimescale(videoTrak),
			audioTimescale: getTrackTimescale(audioTrak),
			movieTimescale: outputMovieTimescale,
			videoTrackDuration: outputVideoTrackDuration,
			audioTrackDuration: outputAudioTrackDuration,
		};
	}

	function verifyMuxedStructure(bytes) {
		if (!bytes || bytes.length < 32)
			throw new Error(
				"Результат объединения повреждён: слишком малый размер файла",
			);
		const root = parseBoxes(bytes);
		const moov = root.find((box) => box.type === "moov");
		if (
			!moov ||
			!root.some((box) => box.type === "moof") ||
			!root.some((box) => box.type === "mdat")
		) {
			throw new Error(
				"Результат объединения повреждён: отсутствуют обязательные MP4 боксы",
			);
		}

		const traks = parseBoxes(
			bytes,
			moov.payloadOffset,
			moov.offset + moov.size,
		).filter((box) => box.type === "trak");
		if (traks.length < 2)
			throw new Error("Результат объединения не содержит две дорожки");
		const ids = traks
			.map((trak) => getTrackId(bytes, trak))
			.filter(Boolean);
		if (new Set(ids).size < 2)
			throw new Error(
				"Результат объединения содержит конфликтующие track_id",
			);
		const kinds = traks.map((trak) => getTrackKind(bytes, trak));
		if (kinds.includes("video") && !kinds.includes("audio"))
			throw new Error("Результат объединения не содержит аудиодорожку");
		if (kinds.includes("audio") && !kinds.includes("video"))
			throw new Error("Результат объединения не содержит видеодорожку");

		const mvhdBox = parseBoxes(
			bytes,
			moov.payloadOffset,
			moov.offset + moov.size,
		).find((box) => box.type === "mvhd");
		if (!mvhdBox) throw new Error("Результат объединения не содержит mvhd");
		const mvhdBytes = bytes.slice(
			mvhdBox.offset,
			mvhdBox.offset + mvhdBox.size,
		);
		const movieDuration = getMovieDuration(mvhdBytes);
		if (movieDuration > 0) {
			for (const trak of traks) {
				const trakBytes = bytes.slice(
					trak.offset,
					trak.offset + trak.size,
				);
				const trackDuration = getTrackHeaderDuration(trakBytes);
				if (trackDuration > movieDuration + 2) {
					throw new Error(
						"Результат объединения содержит несовместимую временную шкалу дорожек",
					);
				}
			}
		}

		const idSet = new Set(ids);
		for (const moof of root.filter((box) => box.type === "moof")) {
			for (const traf of parseBoxes(
				bytes,
				moof.payloadOffset,
				moof.offset + moof.size,
			).filter((box) => box.type === "traf")) {
				const tfhd = parseBoxes(
					bytes,
					traf.payloadOffset,
					traf.offset + traf.size,
				).find((box) => box.type === "tfhd");
				if (!tfhd || tfhd.payloadSize < 8) continue;
				const flags =
					readUint32(bytes, tfhd.payloadOffset) & 0x00ffffff;
				const trackId = readUint32(bytes, tfhd.payloadOffset + 4);
				if (idSet.size && !idSet.has(trackId))
					throw new Error(
						"Фрагмент MP4 ссылается на неизвестный track_id",
					);
				if (flags & 0x000001) {
					const base = readUint64(bytes, tfhd.payloadOffset + 8);
					if (base < 0n || base >= BigInt(bytes.length))
						throw new Error(
							"Фрагмент MP4 содержит неверный base_data_offset",
						);
				}
			}
		}
		return true;
	}

	function muxFragmentedMp4(
		videoBytes,
		audioBytes,
		videoBoxes,
		audioBoxes,
		metadata,
	) {
		const videoMoov = videoBoxes.find((box) => box.type === "moov");
		const audioMoov = audioBoxes.find((box) => box.type === "moov");
		const merged = buildMergedMoov(
			videoBytes,
			audioBytes,
			videoMoov,
			audioMoov,
			metadata,
		);

		const videoFragments = extractFragments(
			videoBytes,
			videoBoxes,
			merged.outputVideoTrackId,
			merged.videoTimescale,
		);
		const audioFragments = extractFragments(
			audioBytes,
			audioBoxes,
			merged.outputAudioTrackId,
			merged.audioTimescale,
		);
		if (!videoFragments.length || !audioFragments.length)
			throw new Error(
				"В fragmented MP4 отсутствуют video/audio фрагменты",
			);

		// Fragment order does not change encoded samples. Interleaving by decode
		// time keeps seeking/playback friendly while preserving order per track.
		const fragments = [
			...videoFragments.flatMap((item) =>
				splitFragmentForPlayback(item, merged.videoTimescale),
			),
			...audioFragments.flatMap((item) =>
				splitFragmentForPlayback(item, merged.audioTimescale),
			),
		].sort(
			(a, b) =>
				a.timeSec - b.timeSec ||
				a.trackId - b.trackId ||
				a.decodeTime - b.decodeTime,
		);

		// Do not keep the source `dash` major brand on the final downloadable file.
		// The result is a normal player-facing fragmented MP4, not an isolated DASH
		// representation. A neutral ISO-BMFF brand improves VLC/Windows compatibility.
		const ftyp = buildPlaybackFtyp();

		let outputOffset = ftyp.length + merged.moov.length;
		for (let index = 0; index < fragments.length; index++) {
			const fragment = fragments[index];
			patchFragment(fragment.moof, {
				originalMoofOffset: fragment.originalMoofOffset,
				outputMoofOffset: outputOffset,
				trackId: fragment.trackId,
				sequenceNumber: index + 1,
			});
			outputOffset += fragment.moof.length + fragment.tail.length;
		}

		const totalSize = outputOffset;
		const out = new Uint8Array(totalSize);
		let cursor = 0;
		out.set(ftyp, cursor);
		cursor += ftyp.length;
		out.set(merged.moov, cursor);
		cursor += merged.moov.length;
		for (const fragment of fragments) {
			out.set(fragment.moof, cursor);
			cursor += fragment.moof.length;
			out.set(fragment.tail, cursor);
			cursor += fragment.tail.length;
		}
		return out;
	}

	function muxMp4(videoBuffer, audioBuffer, metadata = {}) {
		if (!videoBuffer || !audioBuffer)
			throw new Error("Не переданы входные буферы video/audio");
		const videoBytes = new Uint8Array(videoBuffer);
		const audioBytes = new Uint8Array(audioBuffer);
		if (!isIsoBmff(videoBytes))
			throw new Error(
				"Входной видеопоток не является валидным контейнером ISO-BMFF / MP4",
			);
		if (!isIsoBmff(audioBytes))
			throw new Error(
				"Входной аудиопоток не является валидным контейнером ISO-BMFF / MP4",
			);

		const videoBoxes = parseBoxes(videoBytes);
		const audioBoxes = parseBoxes(audioBytes);
		const videoMoov = videoBoxes.find((box) => box.type === "moov");
		const audioMoov = audioBoxes.find((box) => box.type === "moov");
		if (!videoMoov)
			throw new Error(
				"Неверный формат MP4: заголовок moov не найден в видеопотоке",
			);
		if (!audioMoov)
			throw new Error(
				"Неверный формат MP4: заголовок moov не найден в аудиопотоке",
			);

		const videoTraks = parseBoxes(
			videoBytes,
			videoMoov.payloadOffset,
			videoMoov.offset + videoMoov.size,
		).filter((box) => box.type === "trak");
		const audioTraks = parseBoxes(
			audioBytes,
			audioMoov.payloadOffset,
			audioMoov.offset + audioMoov.size,
		).filter((box) => box.type === "trak");
		if (!videoTraks.length)
			throw new Error("Входной видеофайл не содержит видеотрек");
		if (!audioTraks.length)
			throw new Error("Входной аудиофайл не содержит аудиотрек");
		const videoKinds = videoTraks.map((trak) =>
			getTrackKind(videoBytes, trak),
		);
		const audioKinds = audioTraks.map((trak) =>
			getTrackKind(audioBytes, trak),
		);
		if (
			videoKinds.includes("audio") &&
			!videoKinds.includes("video") &&
			!videoKinds.includes("unknown")
		)
			throw new Error("Входной видеопоток содержит только аудио");
		if (
			audioKinds.includes("video") &&
			!audioKinds.includes("audio") &&
			!audioKinds.includes("unknown")
		)
			throw new Error("Входной аудиопоток содержит видео вместо аудио");

		if (
			!videoBoxes.some((box) => box.type === "moof") ||
			!audioBoxes.some((box) => box.type === "moof")
		) {
			throw new Error(
				"Этот MP4 не fragmented: безопасное объединение progressive MP4 не поддерживается",
			);
		}

		const out = muxFragmentedMp4(
			videoBytes,
			audioBytes,
			videoBoxes,
			audioBoxes,
			metadata,
		);
		verifyMuxedStructure(out);
		return out;
	}

	function adjustStcoInBox(bytes, start, end, delta) {
		const boxes = parseBoxes(bytes, start, end);
		for (const box of boxes) {
			if (box.type === "stco") {
				if (box.payloadSize >= 8) {
					const count = readUint32(bytes, box.payloadOffset + 4);
					const maxEntries = Math.min(
						count,
						Math.floor((box.payloadSize - 8) / 4),
					);
					for (let i = 0; i < maxEntries; i++) {
						const pos = box.payloadOffset + 8 + i * 4;
						const oldOffset = readUint32(bytes, pos);
						writeUint32(bytes, pos, (oldOffset + delta) >>> 0);
					}
				}
			} else if (box.type === "co64") {
				if (box.payloadSize >= 8) {
					const count = readUint32(bytes, box.payloadOffset + 4);
					const maxEntries = Math.min(
						count,
						Math.floor((box.payloadSize - 8) / 8),
					);
					for (let i = 0; i < maxEntries; i++) {
						const pos = box.payloadOffset + 8 + i * 8;
						const oldOffset = readUint64(bytes, pos);
						writeUint64(bytes, pos, oldOffset + BigInt(delta));
					}
				}
			} else if (["trak", "mdia", "minf", "stbl"].includes(box.type)) {
				adjustStcoInBox(
					bytes,
					box.payloadOffset,
					box.offset + box.size,
					delta,
				);
			}
		}
	}

	function injectMetadata(mp4Bytes, metadata = {}) {
		if (!mp4Bytes || !mp4Bytes.byteLength) return mp4Bytes;
		const bytes =
			mp4Bytes instanceof Uint8Array
				? mp4Bytes
				: new Uint8Array(mp4Bytes);
		const boxes = parseBoxes(bytes, 0, bytes.length);
		const moov = boxes.find((box) => box.type === "moov");
		if (!moov) return bytes;
		const moovChildren = parseBoxes(
			bytes,
			moov.payloadOffset,
			moov.offset + moov.size,
		);
		const udta = buildUdta(metadata, bytes, moovChildren);
		if (!udta.length) return bytes;
		const keepChildren = [];
		for (const child of moovChildren) {
			if (child.type === "udta") continue;
			keepChildren.push(
				bytes.slice(child.offset, child.offset + child.size),
			);
		}
		keepChildren.push(udta);

		const newMoov = serializeBox("moov", keepChildren);
		const delta = newMoov.length - moov.size;
		const mdat = boxes.find((box) => box.type === "mdat");
		const moovPrecedesMdat = mdat && moov.offset < mdat.offset;

		if (delta !== 0 && moovPrecedesMdat) {
			adjustStcoInBox(newMoov, 8, newMoov.length, delta);
		}

		const out = new Uint8Array(bytes.length + delta);
		out.set(bytes.subarray(0, moov.offset), 0);
		out.set(newMoov, moov.offset);
		out.set(
			bytes.subarray(moov.offset + moov.size),
			moov.offset + newMoov.length,
		);
		return out;
	}

	const mp4 = {
		muxMp4,
		buildUdta,
		injectMetadata,
		parseBoxes,
		verifyMuxedStructure,
		isIsoBmff,
		containsVideo,
		getTrackKind,
		getTrackId,
	};

	globalThis.appYaMp4 = mp4;
})();
