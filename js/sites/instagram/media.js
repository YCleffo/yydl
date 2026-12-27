(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const policy = () => core.getUrlPolicy("instagram");
	const scriptIndexCache =
		typeof WeakMap !== "undefined" ? new WeakMap() : new Map();

	function isInstagramUrl(value) {
		try {
			const url = new URL(value, "https://www.instagram.com/");
			return (
				url.protocol === "https:" &&
				/(^|\.)instagram\.com$/i.test(url.hostname)
			);
		} catch (_) {
			return false;
		}
	}

	function parsePageRef(value) {
		try {
			const url = new URL(value, "https://www.instagram.com/");
			if (!/(^|\.)instagram\.com$/i.test(url.hostname)) return null;
			let match = url.pathname.match(
				/^\/reels\/audio\/([^/?#]+)(?:\/|$)/i,
			);
			if (match)
				return {
					source: "instagram",
					surface: "audio",
					id: match[1],
					canonicalPageUrl: `${url.origin}/reels/audio/${match[1]}/`,
				};
			if (/^\/reels\/?$/i.test(url.pathname))
				return {
					source: "instagram",
					surface: "reels_feed",
					id: "reels",
					canonicalPageUrl: `${url.origin}/reels/`,
				};
			match = url.pathname.match(/^\/p\/([^/?#]+)(?:\/|$)/i);
			if (match)
				return {
					source: "instagram",
					surface: "post",
					id: match[1],
					canonicalPageUrl: `${url.origin}/p/${match[1]}/`,
				};
			match = url.pathname.match(/^\/reel\/([^/?#]+)(?:\/|$)/i);
			if (match)
				return {
					source: "instagram",
					surface: "reel",
					id: match[1],
					canonicalPageUrl: `${url.origin}/reel/${match[1]}/`,
				};
			match = url.pathname.match(/^\/reels\/([^/?#]+)(?:\/|$)/i);
			if (match && !/^(?:audio)$/i.test(match[1]))
				return {
					source: "instagram",
					surface: "reel",
					id: match[1],
					canonicalPageUrl: `${url.origin}/reel/${match[1]}/`,
				};
			match = url.pathname.match(
				/^\/stories\/highlights\/([^/?#]+)(?:\/|$)/i,
			);
			if (match)
				return {
					source: "instagram",
					surface: "story",
					storyKind: "highlight",
					highlightId: match[1],
					id: match[1],
					canonicalPageUrl: `${url.origin}/stories/highlights/${match[1]}/`,
				};
			match = url.pathname.match(
				/^\/stories\/([^/?#]+)\/([^/?#]+)(?:\/|$)/i,
			);
			if (match)
				return {
					source: "instagram",
					surface: "story",
					storyKind: "story",
					username: match[1],
					id: match[2],
					canonicalPageUrl: `${url.origin}/stories/${match[1]}/${match[2]}/`,
				};
			return null;
		} catch (_) {
			return null;
		}
	}

	function findPageRefInScope(scope, baseUrl = "https://www.instagram.com/") {
		if (!scope?.querySelectorAll) return null;
		const refs = [];
		for (const anchor of Array.from(
			scope.querySelectorAll("a[href]") || [],
		)) {
			const href = anchor.getAttribute?.("href") || anchor.href || "";
			const ref = parsePageRef(
				href.startsWith("http") ? href : new URL(href, baseUrl).href,
			);
			if (ref) refs.push(ref);
		}
		// Audio links are attribution links inside ordinary Reel/Post cards; they must not
		// redefine the card itself as an audio entity. Audio pages are resolved from location.
		return (
			refs.find((ref) => ref.surface === "reel") ||
			refs.find((ref) => ref.surface === "post") ||
			refs.find((ref) => ref.surface === "story") ||
			null
		);
	}

	function bestSrcsetCandidate(srcset) {
		if (!srcset) return null;
		let best = null;
		for (const part of String(srcset).split(",")) {
			const match = part.trim().match(/^(\S+)\s+(\d+(?:\.\d+)?)(w|x)$/);
			if (!match) continue;
			const score = Number(match[2]) || 0;
			if (!best || score > best.score) best = { url: match[1], score };
		}
		return best?.url || null;
	}

	function trustedMediaUrl(value) {
		return Boolean(value && policy()?.validateMediaUrl?.(value));
	}

	function imageUrl(img) {
		const candidates = [
			bestSrcsetCandidate(img?.getAttribute?.("srcset")),
			img?.currentSrc,
			img?.src,
			img?.getAttribute?.("src"),
		];
		return candidates.find(trustedMediaUrl) || null;
	}

	function videoUrl(video) {
		const candidates = [
			video?.currentSrc,
			video?.src,
			video?.getAttribute?.("src"),
			video?.querySelector?.("source")?.src,
			video?.querySelector?.("source")?.getAttribute?.("src"),
		];
		return candidates.find(trustedMediaUrl) || null;
	}

	function rectArea(element) {
		try {
			const rect = element.getBoundingClientRect();
			return Math.max(0, rect.width || 0) * Math.max(0, rect.height || 0);
		} catch (_) {
			return 0;
		}
	}

	function intrinsicArea(element) {
		return (
			Math.max(
				0,
				Number(
					element?.naturalWidth ||
						element?.videoWidth ||
						element?.width,
				) || 0,
			) *
			Math.max(
				0,
				Number(
					element?.naturalHeight ||
						element?.videoHeight ||
						element?.height,
				) || 0,
			)
		);
	}

	function storyActiveIndex(scope) {
		if (!scope?.querySelectorAll) return null;
		let fallback = null;
		for (const container of Array.from(
			scope.querySelectorAll("div") || [],
		)) {
			const children = Array.from(container.children || []);
			if (children.length < 2 || children.length > 80) continue;
			const active = [];
			for (let i = 0; i < children.length; i++) {
				const child = children[i];
				const nested = Array.from(child.children || []).find((node) => {
					const transform = String(
						node?.style?.transform ||
							node?.getAttribute?.("style") ||
							"",
					);
					return /translateX\(\s*-?\d+(?:\.\d+)?%\s*\)/i.test(
						transform,
					);
				});
				if (nested) active.push(i);
			}
			if (active.length !== 1) continue;
			if (fallback == null) fallback = active[0];
			try {
				const rect = container.getBoundingClientRect?.();
				if (rect && rect.width >= 120 && rect.height <= 24)
					return active[0];
			} catch (_) {}
		}
		return fallback;
	}

	function storyViewerScope(doc) {
		if (!doc?.querySelector)
			return doc?.body || doc?.documentElement || null;
		const volume = doc.querySelector(
			'[role="slider"][aria-label="Регулировать громкость"], [role="slider"][aria-label="Adjust volume"], [role="slider"][aria-valuemax="100"]',
		);
		for (
			let node = volume, depth = 0;
			node && depth < 14;
			node = node.parentElement, depth++
		) {
			if (!node.querySelector?.("video, img")) continue;
			try {
				const rect = node.getBoundingClientRect?.();
				if (
					rect &&
					rect.width >= 240 &&
					rect.height >= 320 &&
					rect.width <= 900
				)
					return node;
			} catch (_) {}
		}
		const media = Array.from(doc.querySelectorAll?.("video, img") || [])
			.filter((element) => {
				try {
					const rect = element.getBoundingClientRect?.();
					return rect && rect.width >= 240 && rect.height >= 320;
				} catch (_) {
					return false;
				}
			})
			.sort((a, b) => rectArea(b) - rectArea(a))[0];
		if (media) {
			for (
				let node = media.parentElement, depth = 0;
				node && depth < 12;
				node = node.parentElement, depth++
			) {
				try {
					const rect = node.getBoundingClientRect?.();
					if (
						rect &&
						rect.width >= 240 &&
						rect.height >= 320 &&
						rect.width <= 900
					)
						return node;
				} catch (_) {}
			}
		}
		return (
			doc.querySelector?.('[role="dialog"]') ||
			doc.querySelector?.("main") ||
			doc.body ||
			doc.documentElement
		);
	}

	function isLikelyContentMedia(element, pageRef) {
		if (!element || element.closest?.(".instagram-ui")) return false;
		if (element.closest?.("header, nav")) return false;
		const layoutArea = rectArea(element);
		// Ignore hidden/preloaded carousel slides. Instagram keeps adjacent media in the DOM;
		// only laid-out media should receive the per-item overlay button.
		if (layoutArea < 10000) return false;
		const area = Math.max(intrinsicArea(element), layoutArea);
		if (element.tagName === "VIDEO") {
			const hasAnySource = Boolean(
				videoUrl(element) ||
				String(
					element.currentSrc ||
						element.src ||
						element.getAttribute?.("src") ||
						"",
				).startsWith("blob:"),
			);
			if (!hasAnySource) return false;
			return pageRef?.surface === "story" ? area >= 80000 : area >= 60000;
		}
		if (element.tagName === "IMG" && !imageUrl(element)) return false;
		if (pageRef?.surface === "story") return area >= 120000;
		return (
			area >= 90000 ||
			(Number(element.naturalWidth) >= 320 &&
				Number(element.naturalHeight) >= 320) ||
			(Number(element.width) >= 320 && Number(element.height) >= 320)
		);
	}

	function findScope(doc, pageRef) {
		if (pageRef?.surface === "story") return storyViewerScope(doc);
		return (
			doc.querySelector?.("main article") ||
			doc.querySelector?.("article") ||
			doc.querySelector?.("main") ||
			doc.body ||
			doc.documentElement
		);
	}

	function getMeta(doc, property, attr = "property") {
		try {
			return (
				doc.querySelector?.(`meta[${attr}="${property}"]`)?.content ||
				""
			);
		} catch (_) {
			return "";
		}
	}

	function findAuthor(scope, doc, pageRef, serializedRoot = null) {
		if (pageRef?.username) return pageRef.username;
		const serializedAuthor =
			serializedRoot?.user?.username || serializedRoot?.owner?.username;
		if (serializedAuthor) return String(serializedAuthor).slice(0, 160);
		const anchors = Array.from(
			scope?.querySelectorAll?.('a[href^="/"]') || [],
		);
		for (const anchor of anchors) {
			const href = anchor.getAttribute?.("href") || "";
			if (!/^\/[A-Za-z0-9._]+\/$/.test(href)) continue;
			const text = String(anchor.textContent || "").trim();
			if (text && !/^(explore|reels|direct)$/i.test(text))
				return text.slice(0, 160);
		}
		const ogTitle = getMeta(doc, "og:title");
		const match = ogTitle.match(/^([^(@•]+?)(?:\s+on Instagram|\s*\(@|:)/i);
		return (match?.[1] || "Instagram").trim().slice(0, 160);
	}

	function detectExt(url, kind) {
		try {
			const ext = new URL(url).pathname
				.match(/\.([a-z0-9]{2,5})(?:$|[/?#])/i)?.[1]
				?.toLowerCase();
			if (
				kind === "image" &&
				["jpg", "jpeg", "png", "webp", "avif"].includes(ext)
			)
				return ext === "jpeg" ? "jpg" : ext;
			if (kind === "video" && ["mp4", "mov", "m4v"].includes(ext))
				return ext;
			if (kind === "audio" && ["m4a", "mp4", "aac"].includes(ext))
				return ext === "mp4" ? "m4a" : ext;
		} catch (_) {}
		if (kind === "audio") return "m4a";
		return kind === "video" ? "mp4" : "jpg";
	}

	function addIdentity(index, value, obj) {
		const string = String(value || "").trim();
		if (!string) return;
		if (!index.has(string)) index.set(string, obj);
		const bare = string.split("_")[0];
		if (bare && !index.has(bare)) index.set(bare, obj);
	}

	function buildScriptIndex(script, text) {
		const cached = scriptIndexCache.get(script);
		if (cached) return cached;
		let root;
		try {
			root = JSON.parse(text);
		} catch (_) {
			const failed = { root: null, index: new Map() };
			scriptIndexCache.set(script, failed);
			return failed;
		}
		const index = new Map();
		const stack = [root];
		let visited = 0;
		while (stack.length && visited++ < 120000) {
			const value = stack.pop();
			if (!value || typeof value !== "object") continue;
			if (!Array.isArray(value)) {
				for (const key of [
					"code",
					"shortcode",
					"id",
					"pk",
					"media_id",
					"audio_asset_id",
					"audio_cluster_id",
				])
					addIdentity(index, value[key], value);
				addIdentity(
					index,
					value.clips_metadata?.original_sound_info?.audio_asset_id,
					value,
				);
				addIdentity(
					index,
					value.clips_metadata?.music_info?.music_asset_info
						?.audio_cluster_id,
					value,
				);
				addIdentity(
					index,
					value.clips_metadata?.music_info?.music_asset_info?.id,
					value,
				);
			}
			if (Array.isArray(value)) {
				for (let i = value.length - 1; i >= 0; i--)
					if (value[i] && typeof value[i] === "object")
						stack.push(value[i]);
			} else {
				for (const child of Object.values(value))
					if (child && typeof child === "object") stack.push(child);
			}
		}
		const result = { root, index };
		scriptIndexCache.set(script, result);
		return result;
	}

	function findSerializedMediaObject(doc, pageRef) {
		if (!pageRef?.id) return null;
		const scripts = Array.from(
			doc.querySelectorAll?.(
				'script[type="application/json"], script[type="application/ld+json"]',
			) || [],
		);
		for (const script of scripts) {
			const text = String(script.textContent || "").trim();
			if (
				!text ||
				text.length > 10_000_000 ||
				!/^[\[{]/.test(text) ||
				!text.includes(String(pageRef.id))
			)
				continue;
			const { index } = buildScriptIndex(script, text);
			const found = index.get(String(pageRef.id));
			if (found) return found;
		}
		return null;
	}

	function bestCandidate(candidates = []) {
		return (
			candidates
				.filter(
					(candidate) => candidate && trustedMediaUrl(candidate.url),
				)
				.sort(
					(a, b) =>
						(Number(b.width) || 0) * (Number(b.height) || 0) -
							(Number(a.width) || 0) * (Number(a.height) || 0) ||
						(Number(b.bitrate) || 0) - (Number(a.bitrate) || 0),
				)[0] || null
		);
	}

	function decodeXmlText(value) {
		return String(value || "")
			.replace(/&amp;/g, "&")
			.replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'")
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">");
	}

	function xmlAttrs(text) {
		const out = {};
		String(text || "").replace(
			/([\w:.-]+)="([^"]*)"/g,
			(_m, key, value) => {
				out[key] = decodeXmlText(value);
				return _m;
			},
		);
		return out;
	}

	function parseDashManifest(manifest) {
		const text = String(manifest || "");
		if (!text.includes("<MPD") || text.length > 3_000_000) return [];
		const reps = [];
		let adaptationMatch;
		const adaptationRe =
			/<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
		while ((adaptationMatch = adaptationRe.exec(text))) {
			const adaptationAttrs = xmlAttrs(adaptationMatch[1]);
			const contentType = String(
				adaptationAttrs.contentType || "",
			).toLowerCase();
			const body = adaptationMatch[2];
			let repMatch;
			const repRe =
				/<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi;
			while ((repMatch = repRe.exec(body))) {
				const attrs = { ...adaptationAttrs, ...xmlAttrs(repMatch[1]) };
				const base =
					repMatch[2].match(/<BaseURL>([\s\S]*?)<\/BaseURL>/i)?.[1] ||
					"";
				const url = decodeXmlText(base).trim();
				if (!trustedMediaUrl(url)) continue;
				const mime = String(
					attrs.mimeType ||
						(contentType === "audio" ? "audio/mp4" : "video/mp4"),
				);
				const isAudio =
					contentType === "audio" || /^audio\//i.test(mime);
				const height = Math.max(0, Number(attrs.height) || 0);
				const width = Math.max(0, Number(attrs.width) || 0);
				const bitrate = Math.max(0, Number(attrs.bandwidth) || 0);
				const codec = String(attrs.codecs || "");
				reps.push(
					isAudio
						? {
								id: String(
									attrs.id || `ig-audio-${reps.length + 1}`,
								).slice(0, 96),
								role: "audio",
								kind: "audio",
								url,
								mime,
								container: "m4a",
								ext: "m4a",
								bitrate,
								contentLength:
									Math.max(
										0,
										Number(attrs.FBContentLength) || 0,
									) || undefined,
								audioCodec: codec || undefined,
								hasVideo: false,
								hasAudio: true,
								delivery: "adaptive",
							}
						: {
								id: String(
									attrs.id ||
										`ig-video-${height || reps.length + 1}`,
								).slice(0, 96),
								role: "video",
								kind: "video",
								url,
								mime,
								container: "mp4",
								ext: "mp4",
								width,
								height,
								bitrate,
								contentLength:
									Math.max(
										0,
										Number(attrs.FBContentLength) || 0,
									) || undefined,
								quality:
									String(
										attrs.FBQualityLabel ||
											(height ? `${height}p` : ""),
									).slice(0, 32) || undefined,
								videoCodec: codec || undefined,
								hasVideo: true,
								hasAudio: false,
								delivery: "adaptive",
								requiresMerge: true,
							},
				);
			}
		}
		return reps;
	}

	function serializedRepresentations(item) {
		if (!item || typeof item !== "object") return [];
		const reps = [];
		const seen = new Set();
		const push = (rep) => {
			if (!rep?.url || !trustedMediaUrl(rep.url) || seen.has(rep.url))
				return;
			seen.add(rep.url);
			reps.push(rep);
		};
		for (const [index, version] of (Array.isArray(item.video_versions)
			? item.video_versions
			: []
		).entries()) {
			if (!trustedMediaUrl(version?.url)) continue;
			const height = Math.max(
				0,
				Number(version.height) || Number(item.original_height) || 0,
			);
			const width = Math.max(
				0,
				Number(version.width) || Number(item.original_width) || 0,
			);
			const qualityEdge =
				width && height ? Math.min(width, height) : height || width;
			push({
				id: `ig-direct-${qualityEdge || index + 1}-${index + 1}`,
				role:
					version.has_audio === true || Boolean(version.audio_codec)
						? "muxed"
						: "video",
				kind: "video",
				url: String(version.url),
				mime: "video/mp4",
				container: "mp4",
				ext: "mp4",
				width,
				height,
				bitrate: Math.max(
					0,
					Number(version.bandwidth || version.bitrate) || 0,
				),
				quality: qualityEdge ? `${qualityEdge}p` : undefined,
				hasVideo: true,
				hasAudio:
					version.has_audio === true || Boolean(version.audio_codec),
				delivery: "direct",
			});
		}
		for (const rep of parseDashManifest(item.video_dash_manifest))
			push(rep);
		for (const rep of directAudioRepresentations(item)) push(rep);
		return reps;
	}

	function directAudioRepresentations(item) {
		const roots = [
			item,
			item?.clips_metadata?.original_sound_info,
			item?.clips_metadata?.music_info,
			item?.clips_metadata?.music_info?.music_asset_info,
		].filter(Boolean);
		const reps = [];
		const seen = new Set();
		for (const root of roots) {
			for (const key of [
				"progressive_download_url",
				"audio_url",
				"audio_asset_url",
				"download_url",
				"playback_url",
			]) {
				const url = root?.[key];
				if (!trustedMediaUrl(url) || seen.has(url)) continue;
				seen.add(url);
				reps.push({
					id: `ig-audio-direct-${reps.length + 1}`,
					role: "audio",
					kind: "audio",
					url: String(url),
					mime: "audio/mp4",
					container: "m4a",
					ext: "m4a",
					bitrate: Math.max(0, Number(root.bitrate) || 0),
					hasVideo: false,
					hasAudio: true,
					delivery: "direct",
				});
			}
		}
		for (const rep of parseDashManifest(item?.video_dash_manifest).filter(
			(rep) => rep.kind === "audio",
		)) {
			if (seen.has(rep.url)) continue;
			seen.add(rep.url);
			reps.push(rep);
		}
		return reps;
	}

	function bestPosterForSerialized(item) {
		const imageCandidates = [
			...(Array.isArray(item?.image_versions2?.candidates)
				? item.image_versions2.candidates
				: []),
			...(Array.isArray(item?.thumbnail_resources)
				? item.thumbnail_resources
				: []),
		];
		return bestCandidate(imageCandidates)?.url || null;
	}

	function bindingFromSerializedItem(item) {
		if (!item || typeof item !== "object") return null;
		const representations = serializedRepresentations(item);
		const videoReps = representations.filter((rep) => rep.kind === "video");
		const primary =
			videoReps
				.slice()
				.sort(
					(a, b) =>
						Number(b.hasAudio) - Number(a.hasAudio) ||
						(b.height || 0) - (a.height || 0) ||
						(b.bitrate || 0) - (a.bitrate || 0),
				)[0] || null;
		const imageCandidates = [
			...(Array.isArray(item.image_versions2?.candidates)
				? item.image_versions2.candidates
				: []),
			...(Array.isArray(item.thumbnail_resources)
				? item.thumbnail_resources
				: []),
			...(item.display_url
				? [
						{
							url: item.display_url,
							width: item.dimensions?.width,
							height: item.dimensions?.height,
						},
					]
				: []),
			...(item.display_uri
				? [
						{
							url: item.display_uri,
							width: item.original_width,
							height: item.original_height,
						},
					]
				: []),
			...(item.thumbnail_src ? [{ url: item.thumbnail_src }] : []),
		];
		const bestImage = bestCandidate(imageCandidates);
		const sourceId = String(item.pk || item.id || "");
		const shortcode = String(item.code || item.shortcode || "");
		if (primary)
			return {
				element: null,
				kind: "video",
				url: primary.url,
				representations,
				width:
					Number(primary.width) || Number(item.original_width) || 0,
				height:
					Number(primary.height) || Number(item.original_height) || 0,
				poster: bestImage?.url || null,
				visibleArea: 0,
				sourceId,
				shortcode,
			};
		if (bestImage)
			return {
				element: null,
				kind: "image",
				url: bestImage.url,
				width:
					Number(bestImage.width) || Number(item.original_width) || 0,
				height:
					Number(bestImage.height) ||
					Number(item.original_height) ||
					0,
				poster: null,
				visibleArea: 0,
				sourceId,
				shortcode,
			};
		const contentUrl =
			typeof item.contentUrl === "string" ? item.contentUrl : null;
		if (contentUrl && trustedMediaUrl(contentUrl)) {
			const isVideo = /video/i.test(
				String(item["@type"] || item.type || ""),
			);
			return {
				element: null,
				kind: isVideo ? "video" : "image",
				url: contentUrl,
				width: Number(item.width) || 0,
				height: Number(item.height) || 0,
				poster:
					typeof item.thumbnailUrl === "string" &&
					trustedMediaUrl(item.thumbnailUrl)
						? item.thumbnailUrl
						: null,
				visibleArea: 0,
				sourceId: String(item.id || ""),
				shortcode,
			};
		}
		return null;
	}

	function audioBindingFromSerializedItem(item) {
		const representations = directAudioRepresentations(item);
		if (!representations.length) return null;
		const best = representations
			.slice()
			.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
		return {
			element: null,
			kind: "audio",
			url: best.url,
			representations,
			width: 0,
			height: 0,
			poster: bestPosterForSerialized(item),
			visibleArea: 0,
			sourceId: String(
				item?.clips_metadata?.original_sound_info?.audio_asset_id ||
					item?.clips_metadata?.music_info?.music_asset_info
						?.audio_cluster_id ||
					item?.pk ||
					item?.id ||
					"",
			),
			shortcode: String(item?.code || item?.shortcode || ""),
		};
	}

	const serializedBindingsCache = new Map();
	function cloneBinding(binding) {
		return binding ? { ...binding } : binding;
	}

	function collectSerializedRecord(doc, pageRef) {
		// A Story/Highlight keeps the same route/entity id while the active story item changes.
		// Never reuse serialized media for stories across those in-place transitions.
		const cacheKey =
			pageRef && pageRef.surface !== "story"
				? `${pageRef.surface}:${pageRef.id}`
				: null;
		const cached = cacheKey ? serializedBindingsCache.get(cacheKey) : null;
		if (cached?.bindings?.length)
			return {
				root: cached.root,
				bindings: cached.bindings.map(cloneBinding),
			};
		const root = findSerializedMediaObject(doc, pageRef);
		if (!root) return { root: null, bindings: [] };
		const carousel = Array.isArray(root.carousel_media)
			? root.carousel_media
			: Array.isArray(root.edge_sidecar_to_children?.edges)
				? root.edge_sidecar_to_children.edges
						.map((edge) => edge?.node)
						.filter(Boolean)
				: null;
		const bindings =
			pageRef?.surface === "audio"
				? [audioBindingFromSerializedItem(root)].filter(Boolean)
				: (carousel?.length ? carousel : [root])
						.map(bindingFromSerializedItem)
						.filter(Boolean);
		if (cacheKey && bindings.length) {
			serializedBindingsCache.set(cacheKey, {
				root,
				bindings: bindings.map(cloneBinding),
			});
			while (serializedBindingsCache.size > 60)
				serializedBindingsCache.delete(
					serializedBindingsCache.keys().next().value,
				);
		}
		return { root, bindings };
	}

	function collectSerializedBindings(doc, pageRef) {
		return collectSerializedRecord(doc, pageRef).bindings;
	}

	function collectMetaBinding(doc, pageRef) {
		const video =
			getMeta(doc, "og:video") || getMeta(doc, "og:video:secure_url");
		if (pageRef.surface === "reel" && trustedMediaUrl(video))
			return {
				element: null,
				kind: "video",
				url: video,
				width: Number(getMeta(doc, "og:video:width")) || 0,
				height: Number(getMeta(doc, "og:video:height")) || 0,
				poster: trustedMediaUrl(getMeta(doc, "og:image"))
					? getMeta(doc, "og:image")
					: null,
				visibleArea: 0,
			};
		const image = getMeta(doc, "og:image");
		if (trustedMediaUrl(image))
			return {
				element: null,
				kind: "image",
				url: image,
				width: Number(getMeta(doc, "og:image:width")) || 0,
				height: Number(getMeta(doc, "og:image:height")) || 0,
				poster: null,
				visibleArea: 0,
			};
		if (trustedMediaUrl(video))
			return {
				element: null,
				kind: "video",
				url: video,
				width: 0,
				height: 0,
				poster: trustedMediaUrl(image) ? image : null,
				visibleArea: 0,
			};
		return null;
	}

	function activeSlideIndex(scope) {
		try {
			const current = scope?.querySelector?.(
				'[aria-current="step"][aria-label*="slide" i]',
			);
			const match = String(
				current?.getAttribute?.("aria-label") || "",
			).match(/(\d+)/);
			if (match) return Math.max(0, Number(match[1]) - 1);
		} catch (_) {}
		return null;
	}

	function carouselExpectedCount(scope) {
		if (!scope?.querySelectorAll) return null;
		// Prefer explicit/semantic slide indicators when Instagram exposes them.
		try {
			const semantic = Array.from(
				scope.querySelectorAll(
					'[aria-label*="slide" i], [aria-label*="слайд" i]',
				) || [],
			);
			const numbered = semantic
				.map((node) =>
					Number(
						String(node.getAttribute?.("aria-label") || "").match(
							/(\d+)/,
						)?.[1] || 0,
					),
				)
				.filter((n) => n > 0);
			if (numbered.length >= 2) return Math.max(...numbered);
		} catch (_) {}

		// Current desktop carousel renders one tiny empty DIV per item (for example `_acnb`).
		// Do not rely on that class name: locate the repeated leaf-dot group near carousel navigation.
		let nav = null;
		try {
			nav =
				scope.querySelector?.(
					'button[aria-label="Далее"], button[aria-label="Next"], button[aria-label="Назад"], button[aria-label="Previous"]',
				) || null;
		} catch (_) {}
		if (!nav) return null;
		let root = nav.parentElement || scope;
		for (let depth = 0; root?.parentElement && depth < 7; depth++) {
			const hasMedia = Boolean(root.querySelector?.("img, video"));
			const hasList = Boolean(root.querySelector?.("ul"));
			if (hasMedia && hasList) break;
			root = root.parentElement;
		}
		let best = 0;
		for (const container of Array.from(
			root?.querySelectorAll?.("div") || [],
		)) {
			const children = Array.from(container.children || []);
			if (children.length < 2 || children.length > 30) continue;
			if (
				!children.every(
					(child) =>
						child?.tagName === "DIV" &&
						!(child.textContent || "").trim() &&
						(child.children?.length || 0) === 0,
				)
			)
				continue;
			let common = null;
			for (const child of children) {
				const tokens = new Set(
					String(child.className || "")
						.split(/\s+/)
						.filter(Boolean),
				);
				if (!tokens.size) {
					common = new Set();
					break;
				}
				common =
					common == null
						? tokens
						: new Set(
								[...common].filter((token) =>
									tokens.has(token),
								),
							);
			}
			if (!common?.size) continue;
			try {
				const rect = container.getBoundingClientRect?.();
				if (
					rect &&
					(rect.width || rect.height) &&
					((rect.height || 0) > 40 || (rect.width || 0) > 420)
				)
					continue;
			} catch (_) {}
			best = Math.max(best, children.length);
		}
		return best >= 2 ? best : null;
	}

	function collectBindingsFromScope(scope, pageRef) {
		const elements = Array.from(
			scope?.querySelectorAll?.("video, img") || [],
		).filter((el) => isLikelyContentMedia(el, pageRef));
		const bindings = [];
		const seen = new Set();
		for (const element of elements) {
			const kind = element.tagName === "VIDEO" ? "video" : "image";
			const url =
				kind === "video" ? videoUrl(element) : imageUrl(element);
			const domSource = String(
				element.currentSrc ||
					element.src ||
					element.getAttribute?.("src") ||
					"",
			);
			const dedupeKey = url || `${kind}:${domSource || bindings.length}`;
			if (seen.has(dedupeKey)) continue;
			seen.add(dedupeKey);
			const width =
				Number(
					element.videoWidth || element.naturalWidth || element.width,
				) || 0;
			const height =
				Number(
					element.videoHeight ||
						element.naturalHeight ||
						element.height,
				) || 0;
			const poster =
				kind === "video" && trustedMediaUrl(element.poster)
					? element.poster
					: null;
			const sourceId = url ? mediaAssetKey(url) : "";
			bindings.push({
				element,
				kind,
				url,
				domSource,
				width,
				height,
				poster,
				visibleArea: rectArea(element),
				sourceId,
			});
		}
		if (pageRef?.surface === "story" && bindings.length > 1) {
			bindings.sort(
				(a, b) =>
					b.visibleArea - a.visibleArea ||
					b.width * b.height - a.width * a.height,
			);
			return bindings.slice(0, 1);
		}
		return bindings;
	}

	function mediaAssetKey(value) {
		if (!value || !trustedMediaUrl(value)) return "";
		try {
			const url = new URL(value);
			return `${url.hostname.toLowerCase()}${url.pathname}`;
		} catch (_) {
			return "";
		}
	}

	function associateDom(serializedBindings, domBindings, scope) {
		const all = serializedBindings.map(cloneBinding);
		const visible = [];
		const used = new Set();
		const activeIndex = activeSlideIndex(scope);
		for (const dom of domBindings
			.slice()
			.sort((a, b) => (b.visibleArea || 0) - (a.visibleArea || 0))) {
			let index = -1;
			const domKey = mediaAssetKey(dom.url);
			if (domKey)
				index = all.findIndex(
					(item, i) =>
						!used.has(i) && mediaAssetKey(item.url) === domKey,
				);
			if (
				index < 0 &&
				activeIndex != null &&
				all[activeIndex]?.kind === dom.kind &&
				!used.has(activeIndex)
			)
				index = activeIndex;
			if (index < 0) {
				const candidates = all
					.map((item, i) => ({ item, i }))
					.filter(
						({ item, i }) => item.kind === dom.kind && !used.has(i),
					);
				if (candidates.length === 1 || all.length === 1)
					index = candidates[0]?.i ?? 0;
			}
			if (index < 0) continue;
			used.add(index);
			all[index] = {
				...all[index],
				element: dom.element,
				visibleArea: dom.visibleArea,
				...(dom.width
					? { width: Math.max(all[index].width || 0, dom.width) }
					: {}),
				...(dom.height
					? { height: Math.max(all[index].height || 0, dom.height) }
					: {}),
			};
			visible.push(all[index]);
		}
		return { all, visible };
	}

	function buildEntity(
		doc,
		scope,
		pageRef,
		rawBindings,
		serializedRoot,
		allowMetaFallback,
	) {
		if (!rawBindings.length && allowMetaFallback) {
			const metaBinding = collectMetaBinding(doc, pageRef);
			if (metaBinding) rawBindings = [metaBinding];
		}
		if (!rawBindings.length) return null;
		const author = findAuthor(scope, doc, pageRef, serializedRoot);
		const serializedCaption =
			serializedRoot?.caption?.text ||
			serializedRoot?.edge_media_to_caption?.edges?.[0]?.node?.text ||
			"";
		let description = String(serializedCaption || "").trim();
		if (!description && scope?.querySelectorAll) {
			for (const container of Array.from(
				scope.querySelectorAll(
					'h1, span[dir="auto"], div[dir="auto"]',
				) || [],
			)) {
				const text = String(container.textContent || "").trim();
				if (!text || text === author || text.length < 3) continue;
				// Compact reaction/view counters are interface text, never captions.
				if (/^[\d\s.,\u00a0]+(?:тыс\.?|млн\.?|млрд\.?|[kmкм]|million|billion)?(?:\s*(?:likes?|views?|comments?|просмотр\S*|лайк\S*|коммент\S*|отмет\S*))?$/i.test(text)) continue;
				if (
					/^(?:Нравится|Комментировать|Поделиться|Сохранить|Репост|Подписаться|ещё|more|like|reply)$/i.test(
						text,
					)
				)
					continue;
				if (
					/^\d[\d\s]*(?:отмет[^\s]*|просмотр[^\s]*|комментар[^\s]*|лайк[^\s]*)$/i.test(
						text,
					)
				)
					continue;
				const clean = text
					.replace(new RegExp(`^${author}\\s*`, "i"), "")
					.trim();
				if (clean && clean.length > description.length)
					description = clean;
			}
		}
		if (!description && allowMetaFallback) {
			description = String(
				getMeta(doc, "og:description") ||
					getMeta(doc, "description", "name") ||
					"",
			).slice(0, 5000);
		}
		const rawTitle = String(
			serializedCaption ||
				description ||
				(allowMetaFallback ? getMeta(doc, "og:title") : "") ||
				`${author} — ${pageRef.surface === "reel" || pageRef.surface === "reels_feed" ? "Reel" : "Instagram"} ${pageRef.id}`,
		)
			.replace(/\s*[•|]\s*Instagram.*$/i, "")
			.trim();
		let title = (rawTitle || `${author} — ${pageRef.surface}`).slice(
			0,
			300,
		);
		let entityAuthor = author;
		if (pageRef.surface === "audio") {
			const original =
				serializedRoot?.clips_metadata?.original_sound_info;
			const music = serializedRoot?.clips_metadata?.music_info;
			title = String(
				original?.original_audio_title ||
					music?.music_asset_info?.title ||
					music?.music_asset_info?.display_artist ||
					"Instagram audio",
			).slice(0, 300);
			entityAuthor = String(
				original?.ig_artist?.username ||
					music?.music_asset_info?.display_artist ||
					author ||
					"Instagram",
			).slice(0, 160);
		}
		const rawDate =
			serializedRoot?.taken_at ||
			serializedRoot?.taken_at_timestamp ||
			serializedRoot?.device_timestamp;
		const domTime =
			scope
				?.querySelector?.("time[datetime]")
				?.getAttribute?.("datetime") ||
			doc
				?.querySelector?.("time[datetime]")
				?.getAttribute?.("datetime") ||
			"";
		let publishDate = "";
		if (rawDate) {
			const num = Number(rawDate);
			if (num > 0) {
				try {
					publishDate = new Date(
						num * (num > 1e11 ? 1 : 1000),
					).toISOString();
				} catch (_) {}
			}
		}
		if (!publishDate && domTime) {
			try {
				publishDate = new Date(domTime).toISOString();
			} catch (_) {}
		}
		const compactIdentity = (value) => {
			const text = String(value || "");
			let hash = 2166136261;
			for (let i = 0; i < text.length; i++) {
				hash ^= text.charCodeAt(i);
				hash = Math.imul(hash, 16777619);
			}
			return (hash >>> 0).toString(16).padStart(8, "0");
		};
		const items = rawBindings.map((binding, index) => {
			const repId = `${binding.kind}-${index + 1}`;
			const representation =
				binding.kind === "video"
					? {
							id: repId,
							role: binding.hasAudio === true ? "muxed" : "video",
							kind: "video",
							url: binding.url,
							mime: "video/mp4",
							container: "mp4",
							ext: detectExt(binding.url, "video"),
							width: binding.width,
							height: binding.height,
							hasVideo: true,
							hasAudio: binding.hasAudio === true,
							delivery: "direct",
						}
					: binding.kind === "audio"
						? {
								id: repId,
								role: "audio",
								kind: "audio",
								url: binding.url,
								mime: "audio/mp4",
								container: "m4a",
								ext: "m4a",
								hasVideo: false,
								hasAudio: true,
								delivery: "direct",
							}
						: {
								id: repId,
								role: "image",
								kind: "image",
								url: binding.url,
								mime: `image/${detectExt(binding.url, "image") === "jpg" ? "jpeg" : detectExt(binding.url, "image")}`,
								container: detectExt(binding.url, "image"),
								ext: detectExt(binding.url, "image"),
								width: binding.width,
								height: binding.height,
								delivery: "direct",
							};
			const representations =
				Array.isArray(binding.representations) &&
				binding.representations.length
					? binding.representations
					: [representation];
			const storyIdentity =
				binding.sourceId ||
				binding.url ||
				binding.domSource ||
				`${index + 1}`;
			const itemId =
				pageRef.surface === "story"
					? `${pageRef.id}:${compactIdentity(storyIdentity)}`
					: `${pageRef.id}:${index + 1}`;
			binding.itemId = itemId;
			return {
				id: itemId,
				index,
				kind: binding.kind,
				embedVideoMetadata: false,
				representations,
				thumbnails: binding.poster
					? [
							{
								url: binding.poster,
								width: binding.width,
								height: binding.height,
								source: "poster",
							},
						]
					: [],
			};
		});
		const type =
			items.length > 1
				? "gallery"
				: items[0].kind === "video"
					? "video"
					: items[0].kind === "audio"
						? "audio"
						: "image";
		const thumbnail =
			items[0].kind === "image"
				? items[0].representations[0].url
				: items[0].thumbnails[0]?.url;
		return (
			core.normalizeMediaEntity({
				source: "instagram",
				type,
				surface: pageRef.surface,
				id: pageRef.id,
				pageUrl: pageRef.canonicalPageUrl,
				title,
				author: entityAuthor,
				description,
				...(publishDate ? { publishDate } : {}),
				...(thumbnail
					? {
							thumbnail,
							thumbnails: [
								{
									url: thumbnail,
									width:
										items[0].representations[0].width || 0,
									height:
										items[0].representations[0].height || 0,
									source: "page",
								},
							],
						}
					: {}),
				items,
			}) || null
		);
	}

	function resolveScope(doc, scope, pageRef, options = {}) {
		if (!pageRef || !doc || !scope)
			return { pageRef, entity: null, bindings: [] };
		const domBindings = collectBindingsFromScope(scope, pageRef);
		const serialized = collectSerializedRecord(doc, pageRef);
		let entityBindings;
		let uiBindings;
		if (serialized.bindings.length) {
			const associated = associateDom(
				serialized.bindings,
				domBindings,
				scope,
			);
			entityBindings = associated.all;
			uiBindings = associated.visible;
		} else {
			entityBindings = domBindings.filter((binding) =>
				trustedMediaUrl(binding.url),
			);
			uiBindings = entityBindings;
		}
		const entity = buildEntity(
			doc,
			scope,
			pageRef,
			entityBindings,
			serialized.root,
			Boolean(options.allowMetaFallback),
		);
		if (!entity) return { pageRef, entity: null, bindings: [] };
		for (const binding of entityBindings) {
			if (!binding.itemId) {
				const index = entityBindings.indexOf(binding);
				binding.itemId = entity.items[index]?.id || null;
			}
		}
		const byElement = uiBindings
			.map((binding) => {
				const index = entityBindings.findIndex(
					(candidate) =>
						candidate === binding ||
						candidate.url === binding.url ||
						(candidate.sourceId &&
							candidate.sourceId === binding.sourceId),
				);
				return {
					...binding,
					itemId: entity.items[index]?.id || binding.itemId || null,
				};
			})
			.filter((binding) => binding.element && binding.itemId);
		return {
			pageRef,
			entity,
			bindings: byElement,
			allBindings: entityBindings,
		};
	}

	function resolveExternal(doc, scope, pageRef, payload = {}) {
		if (!pageRef || !doc || !scope)
			return { pageRef, entity: null, bindings: [] };
		const external = (
			Array.isArray(payload.bindings) ? payload.bindings : []
		)
			.map((binding) => ({
				element: null,
				kind:
					binding?.kind === "video"
						? "video"
						: binding?.kind === "audio"
							? "audio"
							: "image",
				url: trustedMediaUrl(binding?.url) ? String(binding.url) : null,
				representations: Array.isArray(binding?.representations)
					? binding.representations
							.filter((rep) => trustedMediaUrl(rep?.url))
							.map((rep) => ({ ...rep }))
					: undefined,
				width: Math.max(0, Number(binding?.width) || 0),
				height: Math.max(0, Number(binding?.height) || 0),
				poster: trustedMediaUrl(binding?.poster)
					? String(binding.poster)
					: null,
				visibleArea: 0,
				sourceId: String(binding?.sourceId || ""),
				shortcode: String(binding?.shortcode || ""),
			}))
			.filter((binding) => binding.url);
		if (!external.length) return { pageRef, entity: null, bindings: [] };
		const domBindings = collectBindingsFromScope(scope, pageRef);
		const associated = associateDom(external, domBindings, scope);
		const entityBindings = associated.all;
		const entity = buildEntity(
			doc,
			scope,
			pageRef,
			entityBindings,
			payload.rootMeta || null,
			false,
		);
		if (!entity) return { pageRef, entity: null, bindings: [] };
		for (let i = 0; i < entityBindings.length; i++)
			entityBindings[i].itemId = entity.items[i]?.id || null;
		const bindings = associated.visible
			.map((binding) => {
				const index = entityBindings.findIndex(
					(candidate) =>
						candidate === binding ||
						candidate.url === binding.url ||
						(candidate.sourceId &&
							candidate.sourceId === binding.sourceId),
				);
				return {
					...binding,
					itemId: entity.items[index]?.id || binding.itemId || null,
				};
			})
			.filter((binding) => binding.element && binding.itemId);
		return { pageRef, entity, bindings, allBindings: entityBindings };
	}

	function resolveDocument(doc, value) {
		const pageRef = parsePageRef(value);
		if (!pageRef || !doc) return { pageRef, entity: null, bindings: [] };
		const scope = findScope(doc, pageRef);
		return resolveScope(doc, scope, pageRef, { allowMetaFallback: true });
	}

	function resolveArticle(doc, article, baseUrl) {
		const pageRef = findPageRefInScope(article, baseUrl);
		if (!pageRef) return { pageRef: null, entity: null, bindings: [] };
		return resolveScope(doc, article, pageRef, {
			allowMetaFallback: false,
		});
	}

	function scopeSignature(scope, pageRef = null) {
		if (!scope?.querySelectorAll) return "";
		const media = Array.from(scope.querySelectorAll("video, img") || [])
			.filter(
				(element) => !pageRef || isLikelyContentMedia(element, pageRef),
			)
			.map((element) =>
				String(
					element.currentSrc ||
						element.src ||
						element.getAttribute?.("src") ||
						"",
				),
			)
			.filter(Boolean)
			.join("|");
		const storyIndex =
			pageRef?.surface === "story" ? storyActiveIndex(scope) : null;
		return `${storyIndex ?? activeSlideIndex(scope) ?? -1}|${media}`;
	}

	globalThis.appYaInstagramMedia = {
		isInstagramUrl,
		parsePageRef,
		findPageRefInScope,
		bestSrcsetCandidate,
		trustedMediaUrl,
		imageUrl,
		videoUrl,
		collectBindings: (doc, pageRef) =>
			collectBindingsFromScope(findScope(doc, pageRef), pageRef),
		collectBindingsFromScope,
		collectSerializedBindings,
		resolveScope,
		resolveExternal,
		resolveDocument,
		resolveArticle,
		detectExt,
		parseDashManifest,
		serializedRepresentations,
		directAudioRepresentations,
		mediaAssetKey,
		activeSlideIndex,
		carouselExpectedCount,
		storyActiveIndex,
		storyViewerScope,
		scopeSignature,
	};

	// Register Instagram URL policy, filename strategy and source definition with Core
	if (core) {
		const { hostMatches, httpsUrl } = core.urlPolicy;

		const instagramPolicy = {
			validatePageUrl(value) {
				const url = httpsUrl(value);
				return Boolean(
					url && core.sources.get("instagram")?.matchesLocation(url),
				);
			},
			validateMediaUrl(value) {
				const url = httpsUrl(value);
				if (!url) return false;
				const host = url.hostname.toLowerCase();
				return (
					hostMatches(host, "cdninstagram.com") ||
					hostMatches(host, "fbcdn.net")
				);
			},
			validateThumbnailUrl(value) {
				return this.validateMediaUrl(value);
			},
		};

		if (!core.sources.has("instagram")) {
			core.sources.register({
				id: "instagram",
				offscreenProcessing: true,
				urlPolicy: instagramPolicy,
				filenameStrategy(params, { sanitize }) {
					const {
						author,
						title,
						publishDate,
						surface,
						kind,
						totalItems,
						index,
					} = params;
					const cleanAuthor = sanitize(author || "Instagram", 60);
					const dateStr = publishDate
						? String(publishDate).slice(0, 10)
						: "";
					let mainPart;
					if (kind === "video") {
						mainPart = sanitize(title || surface || "video", 70);
						if (dateStr) mainPart += ` - ${dateStr}`;
					} else {
						mainPart = dateStr
							? `${sanitize(title || surface || "photo", 50)} - ${dateStr}`
							: sanitize(title || surface || "photo", 70);
					}
					const suffix =
						Number(totalItems) > 1
							? ` - ${String((Number(index) || 0) + 1).padStart(2, "0")}`
							: "";
					return `${cleanAuthor} - ${mainPart}${suffix}`;
				},
				validateTaskSender(task, sender) {
					if (!task || !sender?.tab?.url) return false;
					if (
						!instagramPolicy.validatePageUrl(sender.tab.url) ||
						!instagramPolicy.validatePageUrl(task.pageUrl)
					)
						return false;
					try {
						const senderUrl = new URL(sender.tab.url);
						const taskUrl = new URL(task.pageUrl);
						const senderEntity =
							senderUrl.pathname.match(
								/^\/reels\/audio\/([^/?#]+)(?:\/|$)/i,
							)?.[1] ||
							senderUrl.pathname.match(
								/^\/(?:p|reel)\/([^/?#]+)(?:\/|$)/i,
							)?.[1] ||
							senderUrl.pathname.match(
								/^\/reels\/(?!audio(?:\/|$))([^/?#]+)(?:\/|$)/i,
							)?.[1] ||
							senderUrl.pathname.match(
								/^\/stories\/[^/?#]+\/([^/?#]+)(?:\/|$)/i,
							)?.[1] ||
							null;
						const taskEntity =
							taskUrl.pathname.match(
								/^\/reels\/audio\/([^/?#]+)(?:\/|$)/i,
							)?.[1] ||
							taskUrl.pathname.match(
								/^\/(?:p|reel)\/([^/?#]+)(?:\/|$)/i,
							)?.[1] ||
							taskUrl.pathname.match(
								/^\/reels\/(?!audio(?:\/|$))([^/?#]+)(?:\/|$)/i,
							)?.[1] ||
							taskUrl.pathname.match(
								/^\/stories\/[^/?#]+\/([^/?#]+)(?:\/|$)/i,
							)?.[1] ||
							null;
						if (!taskEntity || taskEntity !== task.entityId)
							return false;
						return senderEntity
							? senderEntity === task.entityId
							: true;
					} catch (_) {
						return false;
					}
				},
			});
		}
	}
})();
