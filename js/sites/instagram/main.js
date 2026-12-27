(() => {
	"use strict";
	if (globalThis.__appYaInstagramCaptureV2Installed) return;
	globalThis.__appYaInstagramCaptureV2Installed = true;

	async function appYaResolveInstagramMainWorld(pageRef) {
		const ref = pageRef && typeof pageRef === "object" ? pageRef : null;
		if (!ref?.id)
			return {
				bindings: [],
				rootMeta: null,
				diagnostics: { reason: "missing-ref" },
			};

		const bestImage = (item) =>
			bestCandidate([
				...(Array.isArray(item?.image_versions2?.candidates)
					? item.image_versions2.candidates
					: []),
				...(Array.isArray(item?.thumbnail_resources)
					? item.thumbnail_resources
					: []),
				...(trustedMediaUrl(item?.display_url)
					? [
							{
								url: item.display_url,
								width: item?.dimensions?.width,
								height: item?.dimensions?.height,
							},
						]
					: []),
				...(trustedMediaUrl(item?.display_uri)
					? [
							{
								url: item.display_uri,
								width: item?.original_width,
								height: item?.original_height,
							},
						]
					: []),
				...(trustedMediaUrl(item?.thumbnail_src)
					? [{ url: item.thumbnail_src }]
					: []),
			]);
		const bestVideo = (item) => {
			const versions = Array.isArray(item?.video_versions)
				? item.video_versions
				: [];
			const candidate = bestCandidate(
				versions.map((v) => ({
					url: v?.url,
					width: v?.width,
					height: v?.height,
					bitrate: v?.bandwidth || v?.bitrate,
				})),
			);
			if (candidate) return candidate;
			for (const key of [
				"video_url",
				"playback_url",
				"playbackUrl",
				"contentUrl",
				"src",
			]) {
				if (trustedMediaUrl(item?.[key]))
					return {
						url: item[key],
						width: item?.original_width || item?.width,
						height: item?.original_height || item?.height,
					};
			}
			return null;
		};
		const bindingFromItem = (item) => {
			if (!item || typeof item !== "object") return null;
			const video = bestVideo(item);
			const image = bestImage(item);
			const representations = representationsFor(item);
			const shortcode = String(
				item.code || item.shortcode || ref.hints?.shortcode || "",
			);
			const sourceId = String(item.pk || item.id || item.media_id || "");
			if (video)
				return {
					kind: "video",
					url: video.url,
					width:
						Number(video.width) ||
						Number(item.original_width) ||
						Number(item.width) ||
						0,
					height:
						Number(video.height) ||
						Number(item.original_height) ||
						Number(item.height) ||
						0,
					poster: image?.url || null,
					sourceId,
					shortcode,
					...(representations.length ? { representations } : {}),
				};
			if (image)
				return {
					kind: "image",
					url: image.url,
					width:
						Number(image.width) ||
						Number(item.original_width) ||
						Number(item.width) ||
						0,
					height:
						Number(image.height) ||
						Number(item.original_height) ||
						Number(item.height) ||
						0,
					poster: null,
					sourceId,
					shortcode,
				};
			return null;
		};
		const extractBindings = (root) => {
			if (!root || typeof root !== "object") return [];
			if (ref.surface === "story") {
				const storyItems = Array.isArray(root.items)
					? root.items
					: Array.isArray(root.reel?.items)
						? root.reel.items
						: Array.isArray(root.reels_media?.[0]?.items)
							? root.reels_media[0].items
							: Array.isArray(root.data?.reels_media?.[0]?.items)
								? root.data.reels_media[0].items
								: null;
				if (storyItems?.length) {
					const requested = Number(ref.activeItemIndex);
					const index =
						Number.isInteger(requested) && requested >= 0
							? Math.min(requested, storyItems.length - 1)
							: 0;
					const selected =
						bindingFromItem(storyItems[index]) ||
						storyItems.map(bindingFromItem).find(Boolean);
					if (selected) return [selected];
				}
			}
			const carousel = Array.isArray(root.carousel_media)
				? root.carousel_media
				: Array.isArray(root.edge_sidecar_to_children?.edges)
					? root.edge_sidecar_to_children.edges
							.map((edge) => edge?.node)
							.filter(Boolean)
					: null;
			return (carousel?.length ? carousel : [root])
				.map(bindingFromItem)
				.filter(Boolean);
		};
		const rootMeta = (root) =>
			root && typeof root === "object"
				? {
						code:
							String(root.code || root.shortcode || "").slice(
								0,
								160,
							) || undefined,
						pk:
							String(root.pk || root.id || "").slice(0, 160) ||
							undefined,
						user: root.user?.username
							? {
									username: String(root.user.username).slice(
										0,
										160,
									),
								}
							: undefined,
						owner: root.owner?.username
							? {
									username: String(root.owner.username).slice(
										0,
										160,
									),
								}
							: undefined,
						caption: root.caption?.text
							? { text: String(root.caption.text).slice(0, 5000) }
							: undefined,
						taken_at: Number(root.taken_at) || undefined,
					}
				: null;
		const identityMatches = (obj) => {
			const id = String(ref.id);
			const hinted = ref.hints?.shortcode
				? String(ref.hints.shortcode)
				: null;
			for (const key of [
				"code",
				"shortcode",
				"id",
				"pk",
				"media_id",
				"highlight_id",
				"reel_id",
			]) {
				const value = obj?.[key];
				if (value == null) continue;
				const raw = String(value);
				const variants = [
					raw,
					raw.split("_")[0],
					raw.replace(/^(?:highlight|reel|story)[:_-]/i, ""),
				];
				if (id !== "reels" && variants.includes(id)) return true;
				if (hinted && variants.includes(hinted)) return true;
			}
			if (Array.isArray(ref.hints?.cacheIdentities)) {
				const rawPk = String(obj?.pk || obj?.id || "");
				if (
					rawPk &&
					ref.hints.cacheIdentities.some(
						(cid) =>
							cid === rawPk ||
							String(cid).startsWith(rawPk) ||
							rawPk.startsWith(String(cid)),
					)
				)
					return true;
			}
			return false;
		};
		const parseHref = (href) => {
			try {
				const u = new URL(href, location.href);
				let m = u.pathname.match(
					/^\/(?:p|reel|reels)\/([^/?#]+)(?:\/|$)/i,
				);
				if (m) return m[1];
				m = u.pathname.match(/^\/stories\/[^/?#]+\/([^/?#]+)(?:\/|$)/i);
				return m?.[1] || null;
			} catch (_) {
				return null;
			}
		};
		let hintedMedia = null;
		if (
			(ref.surface === "story" ||
				ref.surface === "reel" ||
				ref.surface === "reels_feed" ||
				ref.surface === "post") &&
			ref.activeDomSource
		) {
			for (const element of Array.from(
				document.querySelectorAll?.("video, img") || [],
			)) {
				const source = String(
					element.currentSrc ||
						element.src ||
						element.getAttribute?.("src") ||
						"",
				);
				if (source !== String(ref.activeDomSource)) continue;
				if (ref.activeKind === "video" && element.tagName !== "VIDEO")
					continue;
				if (ref.activeKind === "image" && element.tagName !== "IMG")
					continue;
				hintedMedia = element;
				break;
			}
		}

		let scope = document;
		for (const article of Array.from(
			document.querySelectorAll?.("article") || [],
		)) {
			const hit = Array.from(
				article.querySelectorAll?.("a[href]") || [],
			).some(
				(a) =>
					parseHref(a.getAttribute("href") || a.href || "") ===
					String(ref.id),
			);
			if (hit) {
				scope = article;
				break;
			}
		}
		if (scope === document && hintedMedia) {
			const parentArticle = hintedMedia.closest?.("article");
			if (parentArticle) scope = parentArticle;
		}

		// Inspect React props only around the visible media node.
		const findReactMediaRoot = (
			mediaNode,
			accept,
			maxAncestors,
			maxDepth,
		) => {
			const seen = new WeakSet();
			const inspectValue = (value, depth = 0) => {
				if (
					!value ||
					typeof value !== "object" ||
					depth > maxDepth ||
					seen.has(value)
				)
					return null;
				seen.add(value);
				try {
					if (accept(value)) return value;
				} catch (_) {}
				let keys;
				try {
					keys = Reflect.ownKeys(value);
				} catch (_) {
					return null;
				}
				for (const key of keys) {
					if (
						[
							"stateNode",
							"_owner",
							"alternate",
							"return",
							"child",
							"sibling",
						].includes(String(key))
					)
						continue;
					let child;
					try {
						child = value[key];
					} catch (_) {
						continue;
					}
					if (
						!child ||
						typeof child !== "object" ||
						(typeof Node !== "undefined" && child instanceof Node)
					)
						continue;
					const match = inspectValue(child, depth + 1);
					if (match) return match;
				}
				return null;
			};
			for (
				let node = mediaNode, depth = 0;
				node && depth < maxAncestors;
				node = node.parentElement, depth++
			) {
				let props;
				try {
					props = Object.getOwnPropertyNames(node);
				} catch (_) {
					continue;
				}
				for (const key of props) {
					if (
						!/^__(?:reactProps|reactFiber|reactInternalInstance|reactContainer)\$/i.test(
							key,
						) &&
						!/^__react/i.test(key)
					)
						continue;
					let value;
					try {
						value = node[key];
					} catch (_) {
						continue;
					}
					let match = inspectValue(value);
					if (match) return match;
					if (!/reactFiber|reactInternalInstance/i.test(key))
						continue;
					for (
						let fiber = value, hop = 0;
						fiber && hop < 25;
						hop++, fiber = fiber.return
					) {
						for (const field of [
							"memoizedProps",
							"pendingProps",
							"memoizedState",
						]) {
							try {
								match = inspectValue(fiber[field]);
							} catch (_) {
								continue;
							}
							if (match) return match;
						}
					}
				}
			}
			return null;
		};

		if (ref.surface === "story") {
			const volume = document.querySelector?.(
				'[role="slider"][aria-label="Регулировать громкость"], [role="slider"][aria-label="Adjust volume"], [role="slider"][aria-valuemax="100"]',
			);
			let storyScope = null;
			const anchors = hintedMedia ? [hintedMedia, volume] : [volume];
			for (const anchor of anchors) {
				for (
					let node = anchor, depth = 0;
					node && depth < 14;
					node = node.parentElement, depth++
				) {
					if (
						!node.querySelector?.("video, img") &&
						node !== hintedMedia
					)
						continue;
					try {
						const rect = node.getBoundingClientRect?.();
						if (
							rect &&
							rect.width >= 240 &&
							rect.height >= 320 &&
							rect.width <= 950
						) {
							storyScope = node;
							break;
						}
					} catch (_) {}
				}
				if (storyScope) break;
			}
			scope =
				storyScope ||
				document.querySelector?.('[role="dialog"]') ||
				document;
		}

		let exactRoot = null;
		const mediaRoots = [];
		const seen = new WeakSet();
		let visited = 0;
		const inspect = (value, depth = 0) => {
			if (
				!value ||
				typeof value !== "object" ||
				depth > 18 ||
				visited > 70000
			)
				return;
			if (seen.has(value)) return;
			seen.add(value);
			visited++;
			try {
				if (identityMatches(value) && !exactRoot) exactRoot = value;
				if (
					Array.isArray(value.video_versions) ||
					trustedMediaUrl(value.video_url) ||
					Array.isArray(value.carousel_media)
				)
					mediaRoots.push(value);
			} catch (_) {}
			let keys;
			try {
				keys = Reflect.ownKeys(value);
			} catch (_) {
				return;
			}
			for (const key of keys) {
				if (visited > 70000) break;
				const name = String(key);
				if (
					name === "stateNode" ||
					name === "_owner" ||
					name === "alternate"
				)
					continue;
				let child;
				try {
					child = value[key];
				} catch (_) {
					continue;
				}
				if (!child || typeof child !== "object") continue;
				if (typeof Node !== "undefined" && child instanceof Node)
					continue;
				inspect(child, depth + 1);
			}
		};

		if (ref.surface === "story") {
			const visibleMedia = Array.from(
				scope.querySelectorAll?.("video, img") || [],
			)
				.filter((element) => {
					try {
						const rect = element.getBoundingClientRect?.();
						return (
							rect &&
							rect.width >= 180 &&
							rect.height >= 260 &&
							(rect.width || 0) * (rect.height || 0) >= 80000
						);
					} catch (_) {
						return false;
					}
				})
				.sort((a, b) => {
					try {
						const ar = a.getBoundingClientRect?.();
						const br = b.getBoundingClientRect?.();
						return (
							(br?.width || 0) * (br?.height || 0) -
							(ar?.width || 0) * (ar?.height || 0)
						);
					} catch (_) {
						return 0;
					}
				});
			const activeMedia = hintedMedia || visibleMedia[0] || null;
			const wantedKind =
				activeMedia?.tagName === "VIDEO"
					? "video"
					: activeMedia?.tagName === "IMG"
						? "image"
						: null;
			exactRoot = findReactMediaRoot(
				activeMedia,
				(value) =>
					extractBindings(value).some(
						(binding) => !wantedKind || binding.kind === wantedKind,
					),
				9,
				12,
			);
		}

		if (["reel", "reels_feed", "post"].includes(ref.surface)) {
			let targetVideo =
				hintedMedia && hintedMedia.tagName === "VIDEO"
					? hintedMedia
					: scope !== document
						? scope.querySelector?.("video")
						: null;
			if (!targetVideo && scope === document) {
				const videos = Array.from(
					document.querySelectorAll?.("video") || [],
				)
					.filter((v) => {
						try {
							const r = v.getBoundingClientRect?.();
							return (
								r &&
								r.width >= 180 &&
								r.height >= 240 &&
								r.bottom > 0 &&
								r.top < (innerHeight || 10000)
							);
						} catch (_) {
							return false;
						}
					})
					.sort((a, b) => {
						try {
							const ar = a.getBoundingClientRect();
							const br = b.getBoundingClientRect();
							const vh =
								innerHeight ||
								document.documentElement?.clientHeight ||
								0;
							const aCenter = (ar.top + ar.bottom) / 2;
							const bCenter = (br.top + br.bottom) / 2;
							return (
								Math.abs(aCenter - vh / 2) -
								Math.abs(bCenter - vh / 2)
							);
						} catch (_) {
							return 0;
						}
					});
				targetVideo = videos[0] || null;
			}

			if (targetVideo) {
				exactRoot = findReactMediaRoot(
					targetVideo,
					(value) =>
						(identityMatches(value) ||
							(ref.surface === "reels_feed" &&
								(!ref.id || ref.id === "reels"))) &&
						(Array.isArray(value.video_versions) ||
							trustedMediaUrl(value.video_url) ||
							typeof value.video_dash_manifest === "string"),
					12,
					14,
				);
			}
		}

		const nodes = [
			scope,
			...Array.from(
				scope.querySelectorAll?.("video, img, a[href], section, div") ||
					[],
			).slice(0, 1200),
		];
		for (const node of nodes) {
			let props = [];
			try {
				props = Object.getOwnPropertyNames(node);
			} catch (_) {}
			for (const key of props) {
				if (
					!/^__(?:reactProps|reactFiber|reactInternalInstance|reactContainer)\$/i.test(
						key,
					) &&
					!/^__react/i.test(key)
				)
					continue;
				try {
					inspect(node[key], 0);
				} catch (_) {}
			}
			if (exactRoot && extractBindings(exactRoot).length) break;
		}

		if (!exactRoot && ref.surface !== "reels_feed") {
			for (const script of Array.from(
				document.querySelectorAll?.(
					'script[type="application/json"], script[type="application/ld+json"]',
				) || [],
			)) {
				const text = String(script.textContent || "").trim();
				if (
					!text ||
					text.length > 12_000_000 ||
					!text.includes(String(ref.id)) ||
					!/^[\[{]/.test(text)
				)
					continue;
				try {
					inspect(JSON.parse(text), 0);
				} catch (_) {}
				if (exactRoot) break;
			}
		}

		let bindings = exactRoot ? extractBindings(exactRoot) : [];
		if (
			!exactRoot &&
			!["story", "reels_feed"].includes(ref.surface) &&
			!bindings.some((b) => b.kind === "video")
		) {
			const candidates = [];
			for (const root of mediaRoots) {
				for (const binding of extractBindings(root))
					if (binding.kind === "video") candidates.push(binding);
			}
			const dedup = new Map();
			for (const item of candidates)
				if (trustedMediaUrl(item.url) && !dedup.has(item.url))
					dedup.set(item.url, item);
			if (dedup.size) bindings = Array.from(dedup.values()).slice(0, 20);
		}

		if (
			!bindings.some((b) => b.kind === "video") &&
			["reel", "post"].includes(ref.surface) &&
			typeof fetch === "function" &&
			typeof DOMParser !== "undefined"
		) {
			const pages = [
				new URL(
					`/p/${encodeURIComponent(String(ref.id))}/embed/captioned/`,
					location.origin,
				).href,
				new URL(
					`/reel/${encodeURIComponent(String(ref.id))}/embed/captioned/`,
					location.origin,
				).href,
				new URL(
					`/p/${encodeURIComponent(String(ref.id))}/`,
					location.origin,
				).href,
				new URL(
					`/reel/${encodeURIComponent(String(ref.id))}/`,
					location.origin,
				).href,
			];
			for (const pageUrl of pages) {
				try {
					const response = await fetch(pageUrl, {
						credentials: "include",
						cache: "no-store",
						redirect: "follow",
						headers: { Accept: "text/html,application/xhtml+xml" },
					});
					if (!response?.ok) continue;
					const text = await response.text();
					if (!text || text.length > 15_000_000) continue;
					const parsed = new DOMParser().parseFromString(
						text,
						"text/html",
					);
					const readMeta = (name) =>
						parsed.querySelector?.(`meta[property="${name}"]`)
							?.content ||
						parsed.querySelector?.(`meta[name="${name}"]`)
							?.content ||
						"";
					const directVideo =
						readMeta("og:video:secure_url") ||
						readMeta("og:video") ||
						parsed
							.querySelector?.("video[src]")
							?.getAttribute?.("src") ||
						"";
					const poster =
						readMeta("og:image") ||
						parsed
							.querySelector?.("video[poster]")
							?.getAttribute?.("poster") ||
						"";
					if (trustedMediaUrl(directVideo)) {
						bindings = [
							{
								kind: "video",
								url: directVideo,
								width: Number(readMeta("og:video:width")) || 0,
								height:
									Number(readMeta("og:video:height")) || 0,
								poster: trustedMediaUrl(poster) ? poster : null,
								sourceId: "html",
							},
						];
						break;
					}
					for (const script of Array.from(
						parsed.querySelectorAll?.("script") || [],
					)) {
						const scriptText = script.textContent || "";
						if (
							!scriptText.includes("video_url") &&
							!scriptText.includes(".mp4")
						)
							continue;
						const videoMatch =
							scriptText.match(/"video_url"\s*:\s*"([^"]+)"/i) ||
							scriptText.match(
								/(https:\/\/[^"'\s\\]+?\.mp4[^"'\s\\]*)/i,
							);
						if (videoMatch) {
							const candidateUrl = videoMatch[1]
								.replace(/\\u0026/g, "&")
								.replace(/\\/g, "");
							if (trustedMediaUrl(candidateUrl)) {
								bindings = [
									{
										kind: "video",
										url: candidateUrl,
										width: 0,
										height: 0,
										poster: trustedMediaUrl(poster)
											? poster
											: null,
										sourceId: "html-script",
									},
								];
								break;
							}
						}
					}
					if (bindings.some((b) => b.kind === "video")) break;
				} catch (_) {}
			}
		}

		const hasBlobVideo = Array.from(
			scope.querySelectorAll?.("video") || [],
		).some((video) => {
			const src = String(
				video.currentSrc ||
					video.src ||
					video.getAttribute?.("src") ||
					"",
			);
			if (!src.startsWith("blob:")) return false;
			try {
				const r = video.getBoundingClientRect();
				return (r.width || 0) * (r.height || 0) > 10000;
			} catch (_) {
				return true;
			}
		});
		if (
			hasBlobVideo &&
			!bindings.some((b) => b.kind === "video") &&
			ref.surface !== "reels_feed"
		) {
			let entries = [];
			try {
				entries = performance.getEntriesByType("resource") || [];
			} catch (_) {}
			for (let i = entries.length - 1; i >= 0; i--) {
				const entry = entries[i];
				const url = String(entry?.name || "");
				if (!trustedMediaUrl(url)) continue;
				const lower = url.toLowerCase();
				const type = String(entry?.initiatorType || "").toLowerCase();
				const looksVideo =
					type === "video" ||
					/\.mp4(?:[?#]|$)|\/o1\/v\/|\/v\/t2\/|video/.test(lower) ||
					/(?:[?&](?:bytestart|byteend)=)/.test(lower);
				if (!looksVideo) continue;
				const cleanUrl = url
					.replace(
						/([?&])(?:bytestart|byteend)=\d+(&|$)/gi,
						(m, p1, p2) => (p2 === "&" ? p1 : ""),
					)
					.replace(/[?&]$/, "");
				bindings = [
					{
						kind: "video",
						url: cleanUrl,
						width: 0,
						height: 0,
						poster: null,
						sourceId: "performance",
					},
				];
				break;
			}
		}

		const unique = [];
		const urls = new Set();
		for (const binding of bindings) {
			if (
				!binding ||
				!trustedMediaUrl(binding.url) ||
				urls.has(binding.url)
			)
				continue;
			urls.add(binding.url);
			unique.push(binding);
		}
		return {
			bindings: unique.slice(0, 30),
			rootMeta: rootMeta(exactRoot),
			diagnostics: {
				visited,
				roots: mediaRoots.length,
				exact: Boolean(exactRoot),
				blob: hasBlobVideo,
			},
		};
	}

	globalThis.appYaResolveInstagramMainWorld = appYaResolveInstagramMainWorld;

	const CHANNEL_FROM_EXTENSION = "appya-instagram-extension";
	const CHANNEL_FROM_PAGE = "appya-instagram-page";
	const MAX_RECORDS = 240;
	const records = [];
	const recordKeys = new Map();

	function trustedMediaUrl(value) {
		try {
			const url = new URL(String(value || ""), location.href);
			if (url.protocol !== "https:") return false;
			const host = url.hostname.toLowerCase();
			return (
				host === "cdninstagram.com" ||
				host.endsWith(".cdninstagram.com") ||
				host === "fbcdn.net" ||
				host.endsWith(".fbcdn.net")
			);
		} catch (_) {
			return false;
		}
	}

	function scoreCandidate(candidate) {
		return (
			(Number(candidate?.width) || 0) *
				(Number(candidate?.height) || 0) ||
			Number(candidate?.bandwidth || candidate?.bitrate) ||
			0
		);
	}

	function bestCandidate(list) {
		return (
			(Array.isArray(list) ? list : [])
				.filter((item) => trustedMediaUrl(item?.url))
				.sort((a, b) => scoreCandidate(b) - scoreCandidate(a))[0] ||
			null
		);
	}

	function bestPoster(item) {
		const list = [
			...(Array.isArray(item?.image_versions2?.candidates)
				? item.image_versions2.candidates
				: []),
			...(Array.isArray(item?.thumbnail_resources)
				? item.thumbnail_resources
				: []),
		];
		if (trustedMediaUrl(item?.display_url))
			list.push({
				url: item.display_url,
				width: item?.dimensions?.width,
				height: item?.dimensions?.height,
			});
		return bestCandidate(list)?.url || null;
	}

	function representationsFor(item) {
		const out = [];
		const seen = new Set();
		for (const [index, v] of (Array.isArray(item?.video_versions)
			? item.video_versions
			: []
		).entries()) {
			if (!trustedMediaUrl(v?.url) || seen.has(v.url)) continue;
			seen.add(v.url);
			const height =
				Number(v.height) || Number(item.original_height) || 0;
			const width = Number(v.width) || Number(item.original_width) || 0;
			const qualityEdge =
				width && height ? Math.min(width, height) : height || width;
			out.push({
				id: `ig-direct-${qualityEdge || index + 1}-${index + 1}`,
				role: "muxed",
				kind: "video",
				url: String(v.url),
				mime: "video/mp4",
				container: "mp4",
				ext: "mp4",
				width,
				height,
				bitrate: Number(v.bandwidth || v.bitrate) || 0,
				quality: qualityEdge ? `${qualityEdge}p` : undefined,
				hasVideo: true,
				hasAudio: true,
				delivery: "direct",
			});
		}
		return out;
	}

	function imageRepresentationsFor(item) {
		const out = [];
		const seen = new Set();
		const candidates = [
			...(Array.isArray(item?.image_versions2?.candidates)
				? item.image_versions2.candidates
				: []),
			...(Array.isArray(item?.thumbnail_resources)
				? item.thumbnail_resources
				: []),
		];
		if (trustedMediaUrl(item?.display_url))
			candidates.push({
				url: item.display_url,
				width: item?.dimensions?.width,
				height: item?.dimensions?.height,
			});
		if (trustedMediaUrl(item?.display_uri))
			candidates.push({
				url: item.display_uri,
				width: item?.original_width,
				height: item?.original_height,
			});
		for (const [index, candidate] of candidates.entries()) {
			if (!trustedMediaUrl(candidate?.url) || seen.has(candidate.url))
				continue;
			seen.add(candidate.url);
			const width =
				Number(candidate.width) || Number(item?.original_width) || 0;
			const height =
				Number(candidate.height) || Number(item?.original_height) || 0;
			out.push({
				id: `ig-image-${width || 0}x${height || 0}-${index + 1}`,
				role: "image",
				kind: "image",
				url: String(candidate.url),
				mime: "image/jpeg",
				container: "jpg",
				ext: "jpg",
				width,
				height,
				delivery: "direct",
			});
		}
		return out.sort(
			(a, b) =>
				(b.width || 0) * (b.height || 0) -
				(a.width || 0) * (a.height || 0),
		);
	}

	function normalizeId(value) {
		const raw = String(value || "").trim();
		if (!raw) return "";
		return raw.split("_")[0].replace(/^(?:highlight|reel|story)[:_-]/i, "");
	}

	function addRecord(item, context = {}) {
		if (!item || typeof item !== "object") return;
		const versions = Array.isArray(item.video_versions)
			? item.video_versions
			: [];
		const videoRepresentations = representationsFor(item);
		let video = bestCandidate(versions);
		if (!video) {
			const adaptiveVideo = videoRepresentations
				.filter(
					(rep) => rep.kind === "video" && trustedMediaUrl(rep.url),
				)
				.sort(
					(a, b) =>
						(Number(b.height) || 0) - (Number(a.height) || 0) ||
						(Number(b.bitrate) || 0) - (Number(a.bitrate) || 0),
				)[0];
			if (adaptiveVideo) video = adaptiveVideo;
		}
		if (!video) {
			for (const key of [
				"video_url",
				"playback_url",
				"playbackUrl",
				"contentUrl",
				"src",
			]) {
				if (trustedMediaUrl(item?.[key])) {
					video = {
						url: item[key],
						width: item.original_width || item.width,
						height: item.original_height || item.height,
					};
					break;
				}
			}
		}

		const imageRepresentations = context.allowImage
			? imageRepresentationsFor(item)
			: [];
		const bestImage = imageRepresentations[0] || null;
		if (!video?.url && !bestImage?.url) return;

		const sourceId = normalizeId(
			item.pk || item.id || item.media_id || context.sourceId,
		);
		const containerId = normalizeId(
			context.containerId || context.highlightId || context.reelId,
		);
		const username = String(
			item.user?.username ||
				item.owner?.username ||
				context.username ||
				"",
		).slice(0, 160);
		const isVideo = Boolean(video?.url);
		const record = {
			kind: isVideo ? "video" : "image",
			url: String(isVideo ? video.url : bestImage.url),
			width:
				Number(isVideo ? video.width : bestImage.width) ||
				Number(item.original_width) ||
				Number(item.width) ||
				0,
			height:
				Number(isVideo ? video.height : bestImage.height) ||
				Number(item.original_height) ||
				Number(item.height) ||
				0,
			poster: isVideo ? bestPoster(item) : null,
			sourceId,
			containerId,
			username,
			shortcode: String(
				item.code || item.shortcode || context.shortcode || "",
			).slice(0, 160),
			representations: isVideo
				? videoRepresentations
				: imageRepresentations,
			itemIndex: Number.isInteger(context.itemIndex)
				? context.itemIndex
				: null,
			capturedAt: Date.now(),
			pagePath: String(location.pathname || ""),
			requestUrl: String(context.requestUrl || "").slice(0, 2048),
			origin: String(context.origin || "json"),
		};
		const key = `${record.kind}|${record.sourceId}|${record.containerId}|${record.shortcode}|${record.itemIndex ?? ""}|${record.url}`;
		const existing = recordKeys.get(key);
		if (existing) {
			Object.assign(existing, record);
			return;
		}
		record.__key = key;
		records.push(record);
		recordKeys.set(key, record);
		while (records.length > MAX_RECORDS) {
			const removed = records.shift();
			if (removed)
				recordKeys.delete(
					removed.__key ||
						`${removed.kind}|${removed.sourceId}|${removed.containerId}|${removed.shortcode}|${removed.itemIndex ?? ""}|${removed.url}`,
				);
		}
	}

	function scanJson(root, requestUrl = "") {
		if (!root || typeof root !== "object") return;
		const stack = [
			{ value: root, context: { requestUrl, origin: "json" } },
		];
		let visited = 0;
		while (stack.length && visited++ < 160000) {
			const { value, context } = stack.pop();
			if (!value || typeof value !== "object") continue;
			if (Array.isArray(value)) {
				for (let i = value.length - 1; i >= 0; i--) {
					if (value[i] && typeof value[i] === "object")
						stack.push({ value: value[i], context });
				}
				continue;
			}

			const localUsername = String(
				value.user?.username ||
					value.owner?.username ||
					context.username ||
					"",
			);
			const localContainerId = normalizeId(
				value.highlight_id ||
					value.reel_id ||
					value.reel?.id ||
					context.containerId,
			);
			const localShortcode = String(
				value.code || value.shortcode || context.shortcode || "",
			);
			const localContext = {
				...context,
				username: localUsername,
				containerId: localContainerId,
				shortcode: localShortcode,
			};

			if (
				Array.isArray(value.video_versions) ||
				typeof value.video_dash_manifest === "string" ||
				trustedMediaUrl(value.video_url) ||
				trustedMediaUrl(value.playback_url) ||
				trustedMediaUrl(value.playbackUrl)
			) {
				addRecord(value, localContext);
			} else if (
				(Number(value.media_type) === 1 || localShortcode) &&
				(Array.isArray(value.image_versions2?.candidates) ||
					trustedMediaUrl(value.display_url) ||
					trustedMediaUrl(value.display_uri))
			) {
				addRecord(value, { ...localContext, allowImage: true });
			}

			if (
				Array.isArray(value.carousel_media) &&
				value.carousel_media.length <= 100
			) {
				const containerId = normalizeId(
					value.id || value.pk || localContext.containerId,
				);
				const shortcode = String(
					value.code ||
						value.shortcode ||
						localContext.shortcode ||
						"",
				);
				for (let i = 0; i < value.carousel_media.length; i++) {
					const child = value.carousel_media[i];
					if (!child || typeof child !== "object") continue;
					addRecord(child, {
						...localContext,
						containerId,
						shortcode,
						itemIndex: i,
						allowImage: true,
					});
				}
			}

			// Story/reel payloads usually expose the active media in an items[] array. Preserve
			// the parent reel/highlight id and item index so the isolated-world adapter can pick
			// the exact visible segment instead of a preloaded neighbour.
			if (Array.isArray(value.items) && value.items.length <= 500) {
				const containerId = normalizeId(
					value.highlight_id ||
						value.reel_id ||
						value.id ||
						value.pk ||
						localContext.containerId,
				);
				const username = String(
					value.user?.username ||
						value.owner?.username ||
						localContext.username ||
						"",
				);
				for (let i = 0; i < value.items.length; i++) {
					const child = value.items[i];
					if (!child || typeof child !== "object") continue;
					addRecord(child, {
						...localContext,
						containerId,
						username,
						itemIndex: i,
						allowImage: true,
					});
				}
			}

			for (const child of Object.values(value)) {
				if (child && typeof child === "object")
					stack.push({ value: child, context: localContext });
			}
		}
	}

	async function inspectFetchResponse(response, requestUrl) {
		try {
			const url = String(response?.url || requestUrl || "");
			const type = String(
				response?.headers?.get?.("content-type") || "",
			).toLowerCase();
			const len = Number(response?.headers?.get?.("content-length") || 0);
			const sameInstagram = (() => {
				try {
					return /(^|\.)instagram\.com$/i.test(
						new URL(url, location.href).hostname,
					);
				} catch (_) {
					return false;
				}
			})();
			if (
				!sameInstagram ||
				(!type.includes("json") && !/\/(?:api|graphql)\//i.test(url))
			)
				return;
			if (len > 12_000_000) return;
			const text = await response.clone().text();
			if (
				!text ||
				text.length > 12_000_000 ||
				(!text.includes("video_versions") &&
					!text.includes("video_dash_manifest") &&
					!text.includes("video_url") &&
					!text.includes("playback_url") &&
					!text.includes("carousel_media") &&
					!text.includes("image_versions2"))
			)
				return;
			if (!/^[\s]*[\[{]/.test(text)) return;
			scanJson(JSON.parse(text), url);
		} catch (_) {}
	}

	try {
		const originalFetch = globalThis.fetch;
		if (typeof originalFetch === "function") {
			globalThis.fetch = function appYaInstagramFetchCapture(...args) {
				const requestUrl = String(args?.[0]?.url || args?.[0] || "");
				const promise = originalFetch.apply(this, args);
				Promise.resolve(promise)
					.then((response) =>
						inspectFetchResponse(response, requestUrl),
					)
					.catch(() => {});
				return promise;
			};
			try {
				Object.defineProperty(globalThis.fetch, "name", {
					value: originalFetch.name || "fetch",
				});
			} catch (_) {}
		}
	} catch (_) {}

	try {
		const proto = globalThis.XMLHttpRequest?.prototype;
		if (proto) {
			const originalOpen = proto.open;
			const originalSend = proto.send;
			proto.open = function appYaInstagramXhrOpen(method, url, ...rest) {
				this.__appYaCaptureUrl = String(url || "");
				return originalOpen.call(this, method, url, ...rest);
			};
			proto.send = function appYaInstagramXhrSend(...args) {
				if (!this.__appYaCaptureBound) {
					this.__appYaCaptureBound = true;
					this.addEventListener("load", () => {
						try {
							const url = String(
								this.responseURL ||
									this.__appYaCaptureUrl ||
									"",
							);
							const type = String(
								this.getResponseHeader?.("content-type") || "",
							).toLowerCase();
							if (
								!type.includes("json") &&
								!/\/(?:api|graphql)\//i.test(url)
							)
								return;
							let data = null;
							if (this.responseType === "json")
								data = this.response;
							else if (
								!this.responseType ||
								this.responseType === "text"
							) {
								const text = String(this.responseText || "");
								if (
									!text ||
									text.length > 12_000_000 ||
									(!text.includes("video_versions") &&
										!text.includes("video_dash_manifest") &&
										!text.includes("video_url") &&
										!text.includes("playback_url") &&
										!text.includes("carousel_media") &&
										!text.includes("image_versions2"))
								)
									return;
								data = JSON.parse(text);
							}
							if (data) scanJson(data, url);
						} catch (_) {}
					});
				}
				return originalSend.apply(this, args);
			};
		}
	} catch (_) {}

	function inspectScript(script) {
		try {
			if (!script || script.tagName !== "SCRIPT") return;
			const type = String(
				script.type || script.getAttribute?.("type") || "",
			).toLowerCase();
			if (type !== "application/json" && type !== "application/ld+json")
				return;
			const text = String(script.textContent || "").trim();
			if (
				!text ||
				text.length > 12_000_000 ||
				(!text.includes("video_versions") &&
					!text.includes("video_dash_manifest") &&
					!text.includes("video_url") &&
					!text.includes("carousel_media") &&
					!text.includes("image_versions2"))
			)
				return;
			if (!/^[\[{]/.test(text)) return;
			scanJson(JSON.parse(text), "inline-json");
		} catch (_) {}
	}

	try {
		const scanExisting = () => {
			for (const script of Array.from(
				document.querySelectorAll?.(
					'script[type="application/json"],script[type="application/ld+json"]',
				) || [],
			))
				inspectScript(script);
		};
		if (document.readyState === "loading")
			document.addEventListener("DOMContentLoaded", scanExisting, {
				once: true,
			});
		else scanExisting();
		const observer = new MutationObserver((mutations) => {
			for (const mutation of mutations) {
				for (const node of Array.from(mutation.addedNodes || [])) {
					if (node?.tagName === "SCRIPT") inspectScript(node);
					for (const script of Array.from(
						node?.querySelectorAll?.(
							'script[type="application/json"],script[type="application/ld+json"]',
						) || [],
					))
						inspectScript(script);
				}
			}
		});
		observer.observe(document.documentElement || document, {
			childList: true,
			subtree: true,
		});
	} catch (_) {}

	try {
		const captureResource = (entry) => {
			const url = String(entry?.name || "");
			if (!trustedMediaUrl(url)) return;
			const lower = url.toLowerCase();
			if (!/\.mp4(?:[?#]|$)|\/o1\/v\/|video/.test(lower)) return;
			const fake = { video_url: url, id: "" };
			addRecord(fake, { requestUrl: url, origin: "resource" });
		};
		for (const entry of performance.getEntriesByType?.("resource") || [])
			captureResource(entry);
		const observer = new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) captureResource(entry);
		});
		observer.observe({ type: "resource", buffered: true });
	} catch (_) {}

	globalThis.addEventListener("message", (event) => {
		if (event.source !== globalThis) return;
		const data = event.data;
		if (
			!data ||
			data.source !== CHANNEL_FROM_EXTENSION ||
			data.type !== "snapshot" ||
			!data.requestId
		)
			return;
		const cutoff = Date.now() - 20 * 60 * 1000;
		const payload = records
			.filter((record) => record.capturedAt >= cutoff)
			.slice(-MAX_RECORDS)
			.map((record) => {
				const { __key, ...publicRecord } = record;
				return publicRecord;
			});
		globalThis.postMessage(
			{
				source: CHANNEL_FROM_PAGE,
				type: "snapshot",
				requestId: String(data.requestId),
				records: payload,
			},
			"*",
		);
	});
})();
