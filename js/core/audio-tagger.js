(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	function coverMime(bytes) {
		if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
		if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
		if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
		if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
		throw Object.assign(new Error("Unsupported cover image"), { code: "COVER_IMAGE_UNSUPPORTED" });
	}

	function tagFlacBuffer(input, metadata) {
		const bytes =
			input instanceof Uint8Array ? input : new Uint8Array(input);
		if (
			bytes.length < 8 ||
			String.fromCharCode(...bytes.subarray(0, 4)) !== "fLaC"
		)
			throw Object.assign(new Error("Invalid FLAC stream"), { code: "FLAC_STREAM_INVALID" });
		const blocks = [];
		let offset = 4;
		while (offset + 4 <= bytes.length) {
			const header = bytes[offset];
			const length =
				(bytes[offset + 1] << 16) |
				(bytes[offset + 2] << 8) |
				bytes[offset + 3];
			if (offset + 4 + length > bytes.length)
				throw Object.assign(new Error("Invalid FLAC metadata"), { code: "FLAC_STREAM_INVALID" });
			const type = header & 0x7f;
			if (type !== 4 && (type !== 6 || !metadata.coverData))
				blocks.push({
					type,
					data: bytes.slice(offset + 4, offset + 4 + length),
				});
			offset += 4 + length;
			if (header & 0x80) break;
		}
		if (!blocks.length || blocks[0].type !== 0)
			throw Object.assign(new Error("FLAC stream info is missing"), { code: "FLAC_STREAM_INVALID" });
		const encoder = new TextEncoder();
		const comments = [
			["TITLE", metadata.title],
			[
				"ARTIST",
				Array.isArray(metadata.artist)
					? metadata.artist.join(", ")
					: metadata.artist,
			],
			["ALBUM", metadata.album],
			["DATE", metadata.year],
			["GENRE", metadata.genre],
			["TRACKNUMBER", metadata.trackNumber],
			["TRACKTOTAL", metadata.trackTotal],
			["ALBUMARTIST", metadata.albumArtist],
			["COMPOSER", metadata.composer],
			["ORGANIZATION", metadata.publisher],
			["COPYRIGHT", metadata.copyright],
			["ISRC", metadata.isrc],
			["BPM", metadata.bpm],
			["COMMENT", metadata.comment],
			["URL", metadata.sourceUrl],
		]
			.filter(
				([, value]) =>
					value !== null && value !== undefined && value !== "",
			)
			.map(([key, value]) => encoder.encode(`${key}=${value}`));
		const vendor = encoder.encode("AppYa");
		const commentSize =
			4 +
			vendor.length +
			4 +
			comments.reduce((sum, value) => sum + 4 + value.length, 0);
		const comment = new Uint8Array(commentSize);
		const commentView = new DataView(comment.buffer);
		let cursor = 0;
		commentView.setUint32(cursor, vendor.length, true);
		cursor += 4;
		comment.set(vendor, cursor);
		cursor += vendor.length;
		commentView.setUint32(cursor, comments.length, true);
		cursor += 4;
		for (const value of comments) {
			commentView.setUint32(cursor, value.length, true);
			cursor += 4;
			comment.set(value, cursor);
			cursor += value.length;
		}
		blocks.push({ type: 4, data: comment });
		if (metadata.coverData) {
			const cover =
				metadata.coverData instanceof Uint8Array
					? metadata.coverData
					: new Uint8Array(metadata.coverData);
			const mime = encoder.encode(coverMime(cover));
			const picture = new Uint8Array(32 + mime.length + cover.length);
			const view = new DataView(picture.buffer);
			let pos = 0;
			view.setUint32(pos, 3);
			pos += 4;
			view.setUint32(pos, mime.length);
			pos += 4;
			picture.set(mime, pos);
			pos += mime.length;
			pos += 20; // Empty description and unknown dimensions/depth/colors.
			view.setUint32(pos, cover.length);
			pos += 4;
			picture.set(cover, pos);
			blocks.push({ type: 6, data: picture });
		}
		const headerSize =
			4 + blocks.reduce((sum, block) => sum + 4 + block.data.length, 0);
		const output = new Uint8Array(headerSize + bytes.length - offset);
		output.set(bytes.subarray(0, 4));
		let at = 4;
		blocks.forEach((block, index) => {
			if (block.data.length > 0xffffff)
				throw new Error("FLAC metadata is too large");
			output[at++] =
				block.type | (index === blocks.length - 1 ? 0x80 : 0);
			output[at++] = (block.data.length >>> 16) & 0xff;
			output[at++] = (block.data.length >>> 8) & 0xff;
			output[at++] = block.data.length & 0xff;
			output.set(block.data, at);
			at += block.data.length;
		});
		output.set(bytes.subarray(offset), at);
		return output.buffer;
	}

	function tagAudioBuffer(audioBuffer, metadata = {}, container = "mp3", Writer =
		typeof ID3Writer !== "undefined" ? ID3Writer : globalThis.ID3Writer) {
		if (!audioBuffer) return null;
		if (container === "flac") return tagFlacBuffer(audioBuffer, metadata);
		const uint8Data =
			audioBuffer instanceof Uint8Array
				? audioBuffer
				: new Uint8Array(audioBuffer);

		if (Writer) {
			const writer = new Writer(uint8Data);
			for (const [frame, value] of [
				["TIT2", metadata.title], ["TALB", metadata.album], ["TPE2", metadata.albumArtist],
				["TPUB", metadata.publisher], ["TCOP", metadata.copyright], ["WOAS", metadata.sourceUrl],
			]) if (value) writer.setFrame(frame, String(value));
			if (metadata.composer) writer.setFrame("TCOM", [String(metadata.composer)]);
			if (metadata.comment) writer.setFrame("COMM", { language: "und", description: "", text: String(metadata.comment) });
			const isrc = String(metadata.isrc || "").replace(/[-\s]/g, "").toUpperCase();
			if (/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc)) writer.setFrame("TSRC", isrc);
			for (const [frame, value] of [["TLEN", metadata.durationMs], ["TBPM", metadata.bpm]]) {
				const n = Math.round(Number(value));
				if (Number.isSafeInteger(n) && n > 0) writer.setFrame(frame, n);
			}
			if (metadata.artist) {
				const artists = Array.isArray(metadata.artist)
					? metadata.artist.map(String)
					: [String(metadata.artist)];
				writer.setFrame("TPE1", artists);
			}
			if (/^[1-9]\d{3}$/.test(metadata.year)) writer.setFrame("TYER", Number(metadata.year));
			if (metadata.genre) {
				const genres = Array.isArray(metadata.genre)
					? metadata.genre.map(String)
					: String(metadata.genre)
							.split(",")
							.map((s) => s.trim())
							.filter(Boolean);
				if (genres.length > 0) {
					writer.setFrame("TCON", genres);
				}
			}
			if (/^[1-9]\d*$/.test(metadata.trackNumber)) {
				const trackStr =
					/^[1-9]\d*$/.test(metadata.trackTotal) && Number(metadata.trackTotal) >= Number(metadata.trackNumber)
						? `${metadata.trackNumber}/${metadata.trackTotal}`
						: String(metadata.trackNumber);
				writer.setFrame("TRCK", trackStr);
			}
			if (metadata.coverData) {
				const coverBytes =
					metadata.coverData instanceof Uint8Array
						? metadata.coverData
						: new Uint8Array(metadata.coverData);
				coverMime(coverBytes);
				writer.setFrame("APIC", {
					type: 3,
					data: coverBytes,
					description: "Cover (front)",
				});
			}
			writer.addTag();
			return writer.arrayBuffer;
		}

		throw Object.assign(new Error("ID3 writer is unavailable"), {
			code: "ID3_WRITER_UNAVAILABLE",
		});
	}

	function createTaggedAudioBlob(
		audioBuffer,
		metadata = {},
		mimeType = "audio/mpeg",
	) {
		const taggedBuffer = tagAudioBuffer(
			audioBuffer,
			metadata,
			mimeType === "audio/flac" ? "flac" : "mp3",
		);
		const finalBuffer = taggedBuffer || audioBuffer;
		return new Blob([finalBuffer], { type: mimeType });
	}

	core.coverMime = coverMime;
	core.tagAudioBuffer = tagAudioBuffer;
	core.tagFlacBuffer = tagFlacBuffer;
	core.createTaggedAudioBlob = createTaggedAudioBlob;
	if (typeof module !== "undefined" && module.exports) {
		module.exports = { tagAudioBuffer, coverMime };
	}
})();
