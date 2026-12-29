(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});

	const isSoundcloudHostname = (host) => {
		const h = String(host || "").toLowerCase();
		return (
			h === "soundcloud.com" ||
			h === "www.soundcloud.com" ||
			h === "m.soundcloud.com"
		);
	};

	const soundcloudPolicy = {
		validatePageUrl(value) {
			try {
				const url = new URL(value);
				return (
					url.protocol === "https:" &&
					isSoundcloudHostname(url.hostname)
				);
			} catch (_) {
				return false;
			}
		},
		validateMediaUrl(value, rep = {}) {
			try {
				const rawUrl = String(value?.url || value || "");
				if (!rawUrl) return false;
				if (rawUrl.startsWith("blob:")) return true;
				const url = new URL(rawUrl);
				if (url.protocol !== "https:") return false;
				const host = url.hostname.toLowerCase();
				const matches = (domain) =>
					core.urlPolicy?.hostMatches
						? core.urlPolicy.hostMatches(host, domain)
						: host === domain || host.endsWith("." + domain);
				if (rep.kind === "image" || rep.role === "image") {
					return matches("sndcdn.com") || matches("soundcloud.com");
				}
				return (
					matches("sndcdn.com") ||
					matches("soundcloud.com") ||
					matches("akamaized.net") ||
					matches("soundcloud.cloud")
				);
			} catch (_) {
				return false;
			}
		},
		validateThumbnailUrl(value) {
			return this.validateMediaUrl(value, {
				kind: "image",
				role: "image",
			});
		},
	};

	function normalizeArtworkUrl(url, size = "t500x500") {
		if (!url || typeof url !== "string") return null;
		// Typical SC artwork: ...-large.jpg or ...-t50x50.jpg -> ...-t500x500.jpg
		return url.replace(/-(?:large|t\d+x\d+)\.([a-z0-9]+)(?=[?#]|$)/i, `-${size}.$1`);
	}

	function rankTranscodings(transcodings) {
		if (!Array.isArray(transcodings)) return [];
		return [...transcodings].sort((a, b) => {
			const score = (t) => {
				const isProg = t?.format?.protocol === "progressive";
				const isHls = t?.format?.protocol === "hls";
				const isMp3 = /^audio\/mpeg(?:;|$)/i.test(t?.format?.mime_type || "");
				const isAac = /audio\/mp4|aac/i.test(t?.format?.mime_type || "");
				if (isProg && isMp3) return 100;
				if (isProg) return 80;
				if (isHls && isAac) return 60;
				if (isHls && isMp3) return 90;
				if (isHls) return 20;
				return 0;
			};
			return score(b) - score(a);
		});
	}

	function selectBestTranscoding(transcodings) {
		const ranked = rankTranscodings(transcodings);
		return ranked[0] || null;
	}

	const soundcloudMedia = {
		policy: soundcloudPolicy,
		normalizeArtworkUrl,
		selectBestTranscoding,
		rankTranscodings,
		isSoundcloudHostname,
	};

	globalThis.appYaSoundcloudMedia = soundcloudMedia;

	if (core && core.sources && !core.sources.has("soundcloud")) {
		core.sources.register({
			id: "soundcloud",
			offscreenProcessing: true,
			validateDeferredRequest: (data) =>
				Boolean(data?.trackId || data?.url),
			urlPolicy: soundcloudPolicy,
			publicMediaUrl({ pageUrl }) {
				if (!soundcloudPolicy.validatePageUrl(pageUrl)) return;
				const { pathname } = new URL(pageUrl);
				if (/^\/[\w-]+\/[\w-]+\/?$/.test(pathname)) return "https://soundcloud.com" + pathname;
			},
			filenameStrategy(params, { sanitize }) {
				const { author, title, kind } = params;
				const prefix = author ? `${sanitize(author, 60)} - ` : "";
				const suffix = kind === "image" || kind === "thumbnail" ? " - cover" : "";
				return sanitize(`${prefix}${title || "track"}`, 160 - suffix.length) + suffix;
			},
			validateTaskSender(task, sender) {
				if (!task || !sender?.tab?.url) return false;
				return (
					soundcloudPolicy.validatePageUrl(sender.tab.url) &&
					soundcloudPolicy.validatePageUrl(task.pageUrl)
				);
			},
		});
	}

	if (typeof module !== "undefined" && module.exports) {
		module.exports = soundcloudMedia;
	}
})();

