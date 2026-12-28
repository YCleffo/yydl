(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});

	function extractDatePrefix(publishDate) {
		if (!publishDate) return "";
		const str = String(publishDate).trim();
		const isoMatch = str.match(/^(\d{4}-\d{2}-\d{2})/);
		if (isoMatch) return isoMatch[1];
		try {
			const d = new Date(str);
			if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
		} catch (_) {}
		return "";
	}

	function cleanExtension(ext, fallback = "mp4") {
		const raw = String(ext || fallback || "")
			.replace(/^\.+/, "")
			.trim()
			.toLowerCase();
		return core.sanitizeFilename(raw, 12);
	}

	function buildMediaFilename({
		source = "",
		title = "",
		author = "",
		publishDate = null,
		index = 0,
		totalItems = 1,
		quality = null,
		ext = null,
		container = null,
		kind = "video",
		surface = "",
	} = {}) {
		const extension = cleanExtension(
			ext ||
				container ||
				(kind === "image" ? "jpg" : kind === "audio" ? "mp3" : "mp4"),
		);
		const sanitize = (val, max = 120) => core.sanitizeFilename(val, max);
		const dateStr = extractDatePrefix(publishDate);

		const srcKey = String(source || "").toLowerCase();
		const customStrategy = core.sources?.get(srcKey)?.filenameStrategy;

		let base;
		if (typeof customStrategy === "function") {
			base = customStrategy(
				{
					source,
					title,
					author,
					publishDate,
					index,
					totalItems,
					quality,
					ext: extension,
					container,
					kind,
					surface,
				},
				{ extractDatePrefix, cleanExtension, sanitize, maxBaseLength: 119 - extension.length },
			);
		} else {
			// Universal standard formatting
			const cleanAuthor = sanitize(author || "media", 60);
			const cleanTitle = sanitize(title || "", 120);
			const qualPart = quality
				? ` - ${sanitize(String(quality), 24)}`
				: "";
			const datePart = dateStr ? ` (${dateStr})` : "";
			const prefix = cleanAuthor && cleanTitle ? `${cleanAuthor} - ` : "";
			const suffix =
				Number(totalItems) > 1 && index !== null && index !== undefined
					? ` - ${String((Number(index) || 0) + 1).padStart(2, "0")}`
					: "";
			base = `${prefix}${cleanTitle || cleanAuthor}${datePart}${qualPart}${suffix}`;
		}

		if (!base || base === "media") {
			base = dateStr ? `media - ${dateStr}` : "media";
		}

		// Ensure extension is not duplicated at the end of base
		const extPattern = new RegExp(`\\.${extension}$`, "i");
		base = base.replace(extPattern, "");

		return `${base}.${extension}`;
	}

	function buildMediaPath({ outputFolder, numberingTracks, ...values }) {
		const name = buildMediaFilename(values);
		const prefix = numberingTracks && Number.isInteger(values.index) && values.index >= 0
			? `${String(values.index + 1).padStart(2, "0")}. ` : "";
		const folder = outputFolder ? core.sanitizePath(outputFolder) + "/" : "";
		return folder + prefix + name;
	}

	function buildMediaFolder(template = "media/", values = {}) {
		let folder =
			String(template || "media/")
				.trim()
				.replace(/[/\\]+$/, "") || "media";
		const child = values.dir ? core.sanitizePath(values.dir) : "";
		if (!/%[a-z_]+%/i.test(folder)) {
			if (!child) return core.sanitizePath(folder);
			const baseParts = folder.split("/").filter(Boolean);
			const childParts = child.split("/").filter(Boolean);
			if (
				childParts[0]?.toLowerCase() === baseParts.at(-1)?.toLowerCase()
			)
				childParts.shift();
			return core.sanitizePath([...baseParts, ...childParts].join("/"));
		}
		folder = folder.replace(/%([a-z_]+)%/gi, (_match, key) =>
			key.toLowerCase() === "dir"
				? child || "media"
				: core.sanitizeFilename(values[key.toLowerCase()] || "Unknown"),
		);
		return core.sanitizePath(folder);
	}

	core.buildMediaFilename = buildMediaFilename;
	core.buildMediaPath = buildMediaPath;
	core.buildMediaFolder = buildMediaFolder;
})();
