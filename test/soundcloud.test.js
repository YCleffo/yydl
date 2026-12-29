const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");

function createTestContext(overrides = {}) {
	const messageListeners = [];
	const context = vm.createContext({
		messageListeners,
		URL,
		URLSearchParams,
		console,
		setTimeout,
		clearTimeout,
		crypto: globalThis.crypto,
		AbortController: globalThis.AbortController,
		Blob: globalThis.Blob,
		TextEncoder: globalThis.TextEncoder,
		TextDecoder: globalThis.TextDecoder,
		chrome: {
			runtime: {
				sendMessage: async () => ({ success: true }),
				onMessage: { addListener(listener) { messageListeners.push(listener); } },
			},
			storage: {
				local: {
					get: async () => ({}),
					set: async () => ({}),
				},
			},
		},
		...overrides,
	});

	const files = [
		"ui/injected/icons.js",
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/core/job-state.js",
		"js/core/format-planner.js",
		"js/core/download-planner.js",
		"js/core/filename-builder.js",
		"js/core/audio-format.js",
		"js/core/download-runner.js",
		"js/extension/download-output.js",
		"js/core/runtime.js",
		"ui/injected/actions.js",
		"ui/injected/soundcloud/controls.js",
		"js/core/media-session.js",
		"js/extension/content-client.js",
		"js/core/mp4-muxer.js",
		"js/core/audio-tagger.js",
		"js/vendor/browser-id3-writer.6.0.0.js",
		"js/sites/soundcloud/media.js",
		"js/vendor/lamejs.1.2.7.js",
		"js/core/audio-encoder.js",
		"js/sites/soundcloud/audio.js",
		"js/sites/soundcloud/main.js",
		"js/sites/soundcloud/background.js",
	];

	for (const file of files) {
		vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, {
			filename: file,
		});
	}

	return context;
}

describe("SoundCloud Integration Tests", () => {
	test("captured playlists hydrate missing IDs once and preserve richer metadata in feed order", async () => {
		const requests = [];
		const ctx = createTestContext({
			fetch: async url => {
				requests.push(new URL(url).searchParams.get("ids"));
				return { ok: true, json: async () => [{ id: 2, title: "Two", media: { transcodings: [] } }] };
			},
		});
		vm.runInContext("globalThis.addEventListener = (name, fn) => { if (name === 'message') globalThis.receive = fn; }", ctx);
		vm.runInContext(fs.readFileSync(path.join(root, "js/sites/soundcloud/main.js"), "utf8"), ctx);
		const main = ctx.appYaSoundcloudMain;
		const send = (type, data) => {
			ctx.event = { source: "yyidl-sc-capture", type, data };
			vm.runInContext("receive({ source: globalThis, data: event })", ctx);
		};
		send("track", { id: 1, title: "One", media: { transcodings: [{}] }, release_year: 1998,
			created_at: "2026-10-12", publisher_metadata: { artist: "Original" }, permalink_url: "https://soundcloud.com/user/one" });
		send("playlist", { id: 8, tracks: [{ id: 1 }, { id: 2 }, { id: "2" }] });
		const playlist = await main.resolvePlaylist("8", "test");
		assert.deepEqual(Array.from(playlist.tracks, track => track.title), ["One", "Two", "Two"]);
		const full = await main.resolveTrack("https://soundcloud.com/user/one?source=test", "test");
		assert.equal(full, playlist.tracks[0]);
		assert.equal(full.publisher_metadata.artist, "Original");
		assert.equal(main.buildTrackMediaEntity(full).items[0].metadata.year, "1998");
		await main.resolvePlaylist("8", "test");
		assert.deepEqual(requests, ["2"]);
		for (let i = 3; i < 1100; i++) send("track", { id: i, title: "T" + i });
		assert.ok(main.trackCache.size <= 1024);
		assert.equal(main.trackCache.has("1"), false);
	});

	test("SoundCloud URL Policy: validates supported URLs and rejects invalid ones", () => {
		const ctx = createTestContext();
		const policy = ctx.appYaSoundcloudMedia.policy;

		// Page URLs
		assert.equal(
			policy.validatePageUrl("https://soundcloud.com/artist/track-name"),
			true,
		);
		assert.equal(
			policy.validatePageUrl(
				"https://www.soundcloud.com/artist/sets/album-name",
			),
			true,
		);
		assert.equal(
			policy.validatePageUrl("https://m.soundcloud.com/artist/track"),
			true,
		);
		assert.equal(policy.validatePageUrl("http://soundcloud.com/track"), false);
		assert.equal(policy.validatePageUrl("https://evil.com/soundcloud.com"), false);
		assert.equal(policy.validatePageUrl("not-a-url"), false);

		// Media URLs
		assert.equal(
			policy.validateMediaUrl(
				"https://cf-media.sndcdn.com/audio/sample.mp3",
			),
			true,
		);
		assert.equal(
			policy.validateMediaUrl(
				"https://media.soundcloud.com/stream/sample.mp3",
			),
			true,
		);
		assert.equal(
			policy.validateMediaUrl(
				"https://sc-audio.akamaized.net/sample.mp3",
			),
			true,
		);
		assert.equal(
			policy.validateMediaUrl(
				"https://playback.media-streaming.soundcloud.cloud/sample/data000.m4s",
			),
			true,
		);
		assert.equal(
			policy.validateMediaUrl("blob:https://soundcloud.com/1234-uuid"),
			true,
		);
		assert.equal(
			policy.validateMediaUrl("https://evil-cdn.com/sample.mp3"),
			false,
		);

		// Thumbnail URLs
		assert.equal(
			policy.validateThumbnailUrl(
				"https://i1.sndcdn.com/artworks-000245852005-6xcqfj-t500x500.jpg",
			),
			true,
		);
		assert.equal(
			policy.validateThumbnailUrl("https://evil.com/image.jpg"),
			false,
		);
	});

	test("SoundCloud Source Registration: registered in core with full capabilities", () => {
		const ctx = createTestContext();
		const core = ctx.appYaCore;
		const source = core.sources.get("soundcloud");

		assert.ok(source, "SoundCloud source must be registered");
		assert.equal(source.id, "soundcloud");
		assert.equal(source.name, "SoundCloud");
		assert.equal(source.capabilities.audio, true);
		assert.equal(source.capabilities.collections, true);
		assert.equal(source.capabilities.image, true);
		assert.equal(source.capabilities.deferredMedia, true);

		// validateTaskSender
		assert.equal(
			source.validateTaskSender(
				{ pageUrl: "https://soundcloud.com/artist/track" },
				{ tab: { url: "https://soundcloud.com/artist/track" } },
			),
			true,
		);
		assert.equal(
			source.validateTaskSender(
				{ pageUrl: "https://soundcloud.com/artist/track" },
				{ tab: { url: "https://another-site.com" } },
			),
			false,
		);
	});

	test("SoundCloud Media Helpers: artwork normalization and transcoding selection", () => {
		const ctx = createTestContext();
		const media = ctx.appYaSoundcloudMedia;

		// Artwork resolution upgrade
		const largeUrl =
			"https://i1.sndcdn.com/artworks-000245852005-6xcqfj-large.jpg";
		const highResUrl = media.normalizeArtworkUrl(largeUrl, "t500x500");
		assert.equal(
			highResUrl,
			"https://i1.sndcdn.com/artworks-000245852005-6xcqfj-t500x500.jpg",
		);

		const originalUrl = media.normalizeArtworkUrl(largeUrl, "original");
		assert.equal(
			originalUrl,
			"https://i1.sndcdn.com/artworks-000245852005-6xcqfj-original.jpg",
		);

		// Transcoding selection
		const transcodings = [
			{
				url: "https://api-v2.soundcloud.com/media/.../stream/hls",
				format: { protocol: "hls", mime_type: "audio/ogg; codecs=opus" },
			},
			{
				url: "https://api-v2.soundcloud.com/media/.../stream/progressive",
				format: { protocol: "progressive", mime_type: "audio/mpeg" },
			},
		];
		const chosen = media.selectBestTranscoding(transcodings);
		assert.equal(chosen.format.protocol, "progressive");
		assert.equal(chosen.format.mime_type, "audio/mpeg");

		// cleanTrackId verification
		const main = ctx.appYaSoundcloudMain;
		assert.equal(
			main.cleanTrackId(
				"https://soundcloud.com/azamat-sandibayev-azabig/33ismastyle-vsxv",
			),
			"https://soundcloud.com/azamat-sandibayev-azabig/33ismastyle-vsxv",
			"Track URLs with leading digits in slug must NOT be truncated to the first number",
		);
		assert.equal(main.cleanTrackId("345606236"), "345606236");
		assert.equal(
			main.cleanTrackId("soundcloud:tracks:345606236"),
			"345606236",
		);
	});

	test("SoundCloud Normalization and Download Planning: single track produces audio-tagged MP3 plan", () => {
		const ctx = createTestContext();
		const core = ctx.appYaCore;
		const main = ctx.appYaSoundcloudMain;

		const mockTrack = {
			id: 345606236,
			title: "Бонни",
			user: { username: "MiyaGi" },
			artwork_url:
				"https://i1.sndcdn.com/artworks-000245852005-6xcqfj-large.jpg",
			release_date: "2017-09-25T00:00:00.000Z",
			genre: "Hip-hop & Rap",
			duration: 172320, bpm: 105, label_name: "Test Label", description: "Notes",
			publisher_metadata: { isrc: "XXABC2400001", writer_composer: "Composer", album_title: "Test Album" },
			permalink_url: "https://soundcloud.com/artist/bonni",
			media: {
				transcodings: [
					{
						url: "https://api-v2.soundcloud.com/media/track/stream/progressive",
						format: { protocol: "progressive", mime_type: "audio/mpeg" },
					},
				],
			},
		};

		const streamUrl = "https://cf-media.sndcdn.com/audio/sample_stream.mp3";
		const rawEntity = main.buildTrackMediaEntity(mockTrack, streamUrl);
		const entity = core.normalizeMediaEntity(rawEntity);

		assert.ok(entity, "Media entity must normalize successfully");
		assert.equal(entity.source, "soundcloud");
		assert.equal(entity.title, "Бонни");
		assert.equal(entity.author, "MiyaGi");
		assert.equal(
			entity.thumbnail,
			"https://i1.sndcdn.com/artworks-000245852005-6xcqfj-t500x500.jpg",
		);

		const task = core.downloadPlanner.plan({
			entity, item: entity.items[0],
			kind: "audio",
		});

		assert.ok(task, "Planner must create valid download task");
		assert.equal(task.source, "soundcloud");
		assert.equal(task.entityId, "345606236");
		assert.equal(task.container, "mp3");
		assert.equal(task.filename, "MiyaGi - Бонни.mp3");
		assert.equal(
			task.coverUrl,
			"https://i1.sndcdn.com/artworks-000245852005-6xcqfj-t500x500.jpg",
		);
		assert.equal(task.processors[0]?.type, "audio-tag");
		assert.equal(task.metadata.title, "Бонни");
		assert.equal(task.metadata.artist, "MiyaGi");
		assert.equal(task.metadata.year, "2017");
		assert.equal(task.metadata.genre, "Hip-hop & Rap");
		assert.equal(task.mime, "audio/mpeg");
		assert.equal(task.metadata.album, "Test Album");
		assert.equal(task.metadata.isrc, "XXABC2400001");
		assert.equal(task.metadata.composer, "Composer");
		assert.equal(task.metadata.publisher, "Test Label");
		assert.equal(task.metadata.durationMs, "172320");
		assert.equal(task.metadata.bpm, "105");
		assert.equal(task.metadata.comment, "Notes");
		assert.equal(task.coverAlternatives[0], mockTrack.artwork_url);
		assert.equal(core.sources.get("soundcloud").publicMediaUrl({ pageUrl: mockTrack.permalink_url + "?secret=skip" }), mockTrack.permalink_url);
	});

	test("SoundCloud Playlist/Album Batch Planning: generates numbered tracks in subfolder", () => {
		const ctx = createTestContext();
		const core = ctx.appYaCore;
		const main = ctx.appYaSoundcloudMain;

		const mockPlaylist = {
			id: 998877,
			title: "Greatest Hits",
			user: { username: "MiyaGi & Эндшпиль" },
			is_album: true,
			artwork_url: "https://i1.sndcdn.com/artworks-album-large.jpg",
			release_date: "2018-05-10T00:00:00.000Z",
			tracks: [
				{
					id: 101,
					title: "Track One",
					user: { username: "MiyaGi & Эндшпиль" },
					artwork_url: "https://i1.sndcdn.com/artworks-1-large.jpg",
					media: {
						transcodings: [
							{
								url: "https://api-v2.soundcloud.com/media/101/progressive",
								format: {
									protocol: "progressive",
									mime_type: "audio/mpeg",
								},
							},
						],
					},
				},
				{
					id: 102,
					title: "Track Two",
					user: { username: "MiyaGi & Эндшпиль" },
					artwork_url: "https://i1.sndcdn.com/artworks-2-large.jpg",
					media: {
						transcodings: [
							{
								url: "https://api-v2.soundcloud.com/media/102/progressive",
								format: {
									protocol: "progressive",
									mime_type: "audio/mpeg",
								},
							},
						],
					},
				},
			],
		};

		const playlistEntity = main.buildPlaylistMediaEntity(mockPlaylist);
		assert.equal(playlistEntity.source, "soundcloud");
		assert.equal(playlistEntity.surface, "album");
		assert.equal(playlistEntity.items.length, 2);
		assert.equal(
			playlistEntity.outputFolder,
			"MiyaGi & Эндшпиль - Greatest Hits",
		);

		// Plan both tracks
		const tasks = playlistEntity.items.map(({ index: idx }) => {
			const trackEntity = main.buildTrackMediaEntity(
				mockPlaylist.tracks[idx],
				`https://cf-media.sndcdn.com/audio/track_${idx + 1}.mp3`,
				{
					albumTitle: playlistEntity.title,
					trackNumber: idx + 1,
					trackTotal: 2,
					index: idx,
				},
			);
			trackEntity.outputFolder = playlistEntity.outputFolder;
			trackEntity.numberingTracks = true;

			return core.downloadPlanner.plan({
				entity: trackEntity,
				item: trackEntity.items[0],
				kind: "audio",
			});
		});

		assert.equal(tasks.length, 2);
		assert.equal(
			tasks[0].filename,
			"MiyaGi & Эндшпиль - Greatest Hits/01. MiyaGi & Эндшпиль - Track One.mp3",
		);
		assert.equal(tasks[0].metadata.trackNumber, "1");
		assert.equal(tasks[0].metadata.trackTotal, "2");
		assert.equal(tasks[0].metadata.album, "Greatest Hits");

		assert.equal(
			tasks[1].filename,
			"MiyaGi & Эндшпиль - Greatest Hits/02. MiyaGi & Эндшпиль - Track Two.mp3",
		);
		assert.equal(tasks[1].metadata.trackNumber, "2");
		assert.equal(tasks[1].metadata.trackTotal, "2");
		assert.equal(tasks[1].metadata.album, "Greatest Hits");
	});

	test("SoundCloud Background Resolver: source.resolveRequest resolves track stream and tags", async () => {
		const ctx = createTestContext();
		const core = ctx.appYaCore;
		const main = ctx.appYaSoundcloudMain;
		const source = core.sources.get("soundcloud");

		// Mock track resolution and media stream resolution
		main.resolveTrack = async () => ({
			id: 345606236,
			title: "Бонни",
			user: { username: "MiyaGi" },
			artwork_url:
				"https://i1.sndcdn.com/artworks-000245852005-6xcqfj-large.jpg",
			release_date: "2017-09-25",
			genre: "Hip-hop & Rap",
			media: {
				transcodings: [
					{
						url: "https://api-v2.soundcloud.com/media/track/stream/progressive",
						format: { protocol: "progressive", mime_type: "audio/mpeg" },
					},
				],
			},
		});

		main.resolveMediaStream = async () => ({
			streamUrl: "https://cf-media.sndcdn.com/audio/sample.mp3",
			mime: "audio/mpeg",
			container: "mp3",
			ext: "mp3",
		});

		const resolved = await source.resolveRequest({
			pageUrl: "https://soundcloud.com/artist/bonni",
			resolverData: {
				trackId: "345606236",
				albumTitle: "Single",
				trackNumber: 1,
				trackTotal: 1,
			},
		});

		assert.ok(resolved);
		assert.equal(
			resolved.url,
			"https://cf-media.sndcdn.com/audio/sample.mp3",
		);
		assert.equal(resolved.formatId, "mp3");
		assert.equal(resolved.filename, "MiyaGi - Бонни.mp3");
		assert.equal(resolved.metadata.title, "Бонни");
		assert.equal(resolved.metadata.artist, "MiyaGi");
		assert.equal(resolved.metadata.album, "Single");
		assert.equal(resolved.metadata.year, "2017");
		assert.equal(resolved.processors[0]?.type, "audio-tag");
	});

	test("SoundCloud Content Adapter UI: injects player button, hero button, playlist button, track row button, and card button", () => {
		class MockElement {
			constructor(tagName) {
				this.tagName = tagName.toUpperCase();
				this.children = [];
				this.dataset = {};
				this._className = "";
				this.attributes = new Map();
				this.parentNode = null;
			}
			get className() {
				return this._className;
			}
			set className(val) {
				this._className = String(val || "");
			}
			get classList() {
				return {
					add: (...classes) => {
						const current = new Set(
							this._className.split(/\s+/).filter(Boolean),
						);
						for (const c of classes) current.add(c);
						this._className = Array.from(current).join(" ");
					},
					remove: (...classes) => {
						const current = new Set(
							this._className.split(/\s+/).filter(Boolean),
						);
						for (const c of classes) current.delete(c);
						this._className = Array.from(current).join(" ");
					},
					has: (c) => this._className.split(/\s+/).includes(c),
					contains: (c) => this._className.split(/\s+/).includes(c),
				};
			}
			get firstChild() {
				return this.children[0] || null;
			}
			appendChild(child) {
				child.parentNode = this;
				this.children.push(child);
				return child;
			}
			insertBefore(child, referenceChild) {
				child.parentNode = this;
				const idx = referenceChild
					? this.children.indexOf(referenceChild)
					: -1;
				if (idx !== -1) {
					this.children.splice(idx, 0, child);
				} else {
					this.children.push(child);
				}
				return child;
			}
			remove() {
				if (this.parentNode) {
					const idx = this.parentNode.children.indexOf(this);
					if (idx !== -1) this.parentNode.children.splice(idx, 1);
					this.parentNode = null;
				}
			}
			setAttribute(k, v) {
				this.attributes.set(k, String(v));
			}
			getAttribute(k) {
				return this.attributes.get(k) || null;
			}
			matches(selector) {
				const commaParts = selector.split(",").map((s) => s.trim());
				for (const p of commaParts) {
					if (p.includes(" > ")) {
						const [parentSel, childSel] = p
							.split(" > ")
							.map((s) => s.trim());
						if (
							this.parentNode &&
							this.parentNode.matches(parentSel) &&
							this.matches(childSel)
						) {
							return true;
						}
					} else if (p.startsWith("a.")) {
						if (
							this.tagName === "A" &&
							this.classList.contains(p.slice(2))
						) {
							return true;
						}
					} else if (p === "a[href]") {
						if (this.tagName === "A" && this.getAttribute("href")) {
							return true;
						}
					} else if (p.startsWith(".")) {
						const cls = p.slice(1).split(":")[0];
						if (this.classList.contains(cls)) return true;
					} else if (p.toUpperCase() === this.tagName) {
						return true;
					} else if (p.startsWith("[data-") && p.endsWith('="true"]')) {
						const key = p.slice(6, -8);
						if (this.dataset[key] === "true") return true;
					}
				}
				return false;
			}
			querySelector(selector) {
				const commaParts = selector.split(",").map((s) => s.trim());
				for (const singleSel of commaParts) {
					const spaceParts = singleSel.split(/\s+/).filter(Boolean);
					if (spaceParts.length > 1) {
						const ancestor = this._findSingle(spaceParts[0]);
						if (ancestor) {
							const descendant = ancestor.querySelector(
								spaceParts.slice(1).join(" "),
							);
							if (descendant) return descendant;
						}
					} else {
						const found = this._findSingle(spaceParts[0]);
						if (found) return found;
					}
				}
				return null;
			}
			_findSingle(simple) {
				for (const child of this.children) {
					if (child.matches(simple)) return child;
					const found = child._findSingle(simple);
					if (found) return found;
				}
				return null;
			}
			querySelectorAll(selector) {
				const commaParts = selector.split(",").map((s) => s.trim());
				const results = [];
				for (const child of this.children) {
					if (commaParts.some((p) => child.matches(p))) {
						results.push(child);
					}
					results.push(...child.querySelectorAll(selector));
				}
				return results;
			}
			addEventListener() {}
			removeEventListener() {}
		}

		class MockDocument extends MockElement {
			constructor() {
				super("document");
				this.documentElement = this;
			}
			createElement(tag) {
				return new MockElement(tag);
			}
		}

		const doc = new MockDocument();
		// Create Player Bar with Queue button and Title Link
		const playerBar = doc.appendChild(doc.createElement("div"));
		playerBar.classList.add("playbackSoundBadge__actions");
		const queueBtn = playerBar.appendChild(doc.createElement("a"));
		queueBtn.classList.add("playbackSoundBadge__showQueue");

		const titleLink = doc.appendChild(doc.createElement("a"));
		titleLink.classList.add("playbackSoundBadge__titleLink");
		titleLink.setAttribute("href", "/artist/playing-track");

		// Stray button in playControls__elements (should be cleaned up)
		const playControls = doc.appendChild(doc.createElement("div"));
		playControls.classList.add("playControls__elements");
		const strayBtn = playControls.appendChild(doc.createElement("button"));
		strayBtn.classList.add("yyidl-sc-player-button");

		// Create Single Track Hero (inside .fullListenHero)
		const heroWrapper = doc.appendChild(doc.createElement("div"));
		heroWrapper.classList.add("fullListenHero");
		const heroSection = heroWrapper.appendChild(doc.createElement("div"));
		heroSection.classList.add("soundActions");

		// Create Tracklist Row
		const trackRow = doc.appendChild(doc.createElement("div"));
		trackRow.classList.add("trackItem");
		const rowActions = trackRow.appendChild(doc.createElement("div"));
		rowActions.classList.add("trackItem__actions");
		const trackTitleLink = trackRow.appendChild(doc.createElement("a"));
		trackTitleLink.classList.add("trackItem__trackTitle");
		trackTitleLink.setAttribute("href", "/artist/track-one");

		// Create Stream Card
		const streamCard = doc.appendChild(doc.createElement("div"));
		streamCard.classList.add("soundList__item");
		const cardActions = streamCard.appendChild(doc.createElement("div"));
		cardActions.classList.add("soundActions");
		const cardTitleLink = streamCard.appendChild(doc.createElement("a"));
		cardTitleLink.classList.add("soundTitle__title");
		cardTitleLink.setAttribute("href", "/artist/stream-track");

		// Create Playable Tile (Library / Discover / Likes)
		const playableTile = doc.appendChild(doc.createElement("div"));
		playableTile.classList.add("playableTile");
		const tileArtwork = playableTile.appendChild(doc.createElement("div"));
		tileArtwork.classList.add("playableTile__artwork");
		const tileHeading = playableTile.appendChild(doc.createElement("a"));
		tileHeading.classList.add("playableTile__mainHeading");
		tileHeading.setAttribute("href", "/artist/tile-track");

		const mockLocation = new URL("https://soundcloud.com/artist/track-one");

		const ctx = createTestContext({
			document: doc,
			location: mockLocation,
		});

		// Load content.js
		vm.runInContext(
			fs.readFileSync(
				path.join(root, "js/sites/soundcloud/content.js"),
				"utf8",
			),
			ctx,
		);

		const adapter = ctx.appYaSites.soundcloud;
		assert.ok(adapter, "SoundCloud adapter must be created");

		// Run syncUi
		adapter.syncUi();

		// 1. Player button injected before queue button
		const playerBtn = playerBar.querySelector(".yyidl-sc-player-button");
		assert.ok(playerBtn, "Player button must be injected into player bar");
		assert.equal(
			playerBar.children.indexOf(playerBtn) <
				playerBar.children.indexOf(queueBtn),
			true,
			"Player button must be inserted before Queue button",
		);
		assert.equal(
			adapter.getPlayingTrackHref(),
			"https://soundcloud.com/artist/playing-track",
		);

		// Stray button in playControls__elements cleaned up
		assert.equal(
			strayBtn.parentNode,
			null,
			"Stray button in playControls__elements must be removed",
		);

		// 2. Hero button injected
		const heroBtn = heroSection.querySelector(".yyidl-sc-hero-button");
		assert.ok(heroBtn, "Hero button must be injected into single track hero");

		// 3. Track row button injected
		const rowBtn = rowActions.querySelector(".yyidl-sc-track-button");
		assert.ok(rowBtn, "Track row button must be injected into playlist row");

		// 4. Card button injected
		const cardBtn = cardActions.querySelector(".yyidl-sc-card-button");
		assert.ok(cardBtn, "Card button must be injected into stream card");

		// 5. Playable Tile button injected
		const tileBtn = playableTile.querySelector(".yyidl-sc-tile-button");
		assert.ok(tileBtn, "Tile button must be injected into playableTile");

		// Test cleanup
		adapter.cleanup();
		assert.equal(
			doc.querySelectorAll(".yyidl-owned").length,
			0,
			"All yyidl-owned elements must be removed on cleanup",
		);
	});

	test("SoundCloud Core Integration: offscreen script, icons loading, and download execution", async () => {
		const ctx = createTestContext();

		const container = {};
		ctx.appYaCore.icons.render(container, "loading");
		assert.match(container.innerHTML, /yyidl-download-spinner/);

		// 2. Verify media-offscreen.html includes soundcloud/media.js
		const offscreenHtml = require("../scripts/extension-pages").pages()["media-offscreen"].scripts;
		assert.ok(
			offscreenHtml.includes("js/sites/soundcloud/media.js"),
			"media-offscreen.html must include soundcloud/media.js",
		);

		// 3. Load content.js with mock document
		ctx.document = {
			documentElement: {},
			body: {},
			addEventListener() {},
			removeEventListener() {},
			querySelector: () => null,
			querySelectorAll: () => [],
		};
		vm.runInContext(
			fs.readFileSync(
				path.join(root, "js/sites/soundcloud/content.js"),
				"utf8",
			),
			ctx,
		);

		const adapter = ctx.appYaSites.soundcloud;
		assert.ok(adapter, "Adapter loaded");
		assert.equal(typeof adapter.updateButtons, "function");

		// 4. Test downloadTrack enqueues plan
		let enqueuedTask = null;
		adapter.session = {
			enqueuePlan: async (task) => {
				enqueuedTask = task;
				return { success: true, taskId: "test-task-123" };
			},
			getJob: () => null,
		};

		// Mock track and stream resolution
		ctx.appYaSoundcloudMain.resolveTrack = async () => ({
			id: 2189301319,
			title: "ISMASTYLE & Vsxv prince",
			user: { username: "vzvmvt" },
			duration: 102000,
			permalink_url: "https://soundcloud.com/azamat-sandibayev-azabig/33ismastyle-vsxv",
			media: {
				transcodings: [
					{
						url: "https://api-v2.soundcloud.com/media/test",
						format: { protocol: "progressive", mime_type: "audio/mpeg" },
					},
				],
			},
		});
		ctx.appYaSoundcloudMain.resolveMediaStream = async () => ({
			streamUrl: "https://cf-media.sndcdn.com/test-audio.mp3",
			container: "mp3",
			ext: "mp3",
			mime: "audio/mpeg",
		});

		const res = await adapter.downloadTrack(
			"https://soundcloud.com/azamat-sandibayev-azabig/33ismastyle-vsxv?in=user/sets/likes",
		);
		assert.ok(res.success);
		assert.ok(enqueuedTask);
		assert.equal(enqueuedTask.source, "soundcloud");
		assert.equal(enqueuedTask.url, "https://cf-media.sndcdn.com/test-audio.mp3");
		const resolveTrack = ctx.appYaSoundcloudMain.resolveTrack;
		ctx.appYaCore.showToast = () => {};
		ctx.appYaSoundcloudMain.resolveTrack = async () => { throw new Error("Temporary failure"); };
		await assert.rejects(adapter.downloadTrack("https://soundcloud.com/artist/retry"), /Temporary failure/);
		ctx.appYaSoundcloudMain.resolveTrack = resolveTrack;
		assert.equal((await adapter.downloadTrack("https://soundcloud.com/artist/retry")).success, true, "failed resolution must remain retryable");
		const failed = { source: "soundcloud", kind: "audio", entityId: "2189301319", itemId: "2189301319", taskId: "retry-a", state: "failed", phase: "failed" };
		adapter.rememberJob(failed);
		adapter.session = {
			getJob: () => ({ taskId: "other-track", state: "downloading" }),
			enqueuePlan: async () => { adapter.rememberJob({ ...failed, state: "queued", phase: "queued" }); return { success: true }; },
		};
		await adapter.downloadTrack("https://soundcloud.com/artist/retry");
		assert.equal(adapter.jobsByTrack.get("2189301319").state, "queued", "retrying a failed track must work while another track is active");
	});

	test("feed controls follow the real job across retries, tagging, handoff and a recycled card", async t => {
		const { JSDOM } = require("jsdom");
		const { setImmediate: flush } = require("node:timers/promises");
		const dom = new JSDOM('<div class="soundList__item"><a class="soundTitle__title" href="/artist/test"></a>' +
			'<div class="soundActions"></div></div>', { url: "https://soundcloud.com/you/likes" });
		t.after(() => dom.window.close());
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const { document, location } = dom.window;
		const ctx = createTestContext({ document, location, console: { ...console, error() {} } });
		ctx.appYaCore.showToast = () => {};
		vm.runInContext(fs.readFileSync(path.join(root, "js/sites/soundcloud/content.js"), "utf8"), ctx);
		const adapter = ctx.appYaSites.soundcloud;
		const main = ctx.appYaSoundcloudMain;
		let attempts = 0, queued = 0;
		main.getClientId = async () => "fixture";
		main.resolveTrack = async href => {
			if (++attempts === 1) throw Error("offline");
			return { id: 21, user: { username: "Studio" }, title: "Test", duration: 130000, permalink_url: href };
		};
		main.resolveMediaStream = async () => ({
			streamUrl: "https://cf-media.sndcdn.com/audio.mp3", container: "mp3", ext: "mp3", mime: "audio/mpeg",
		});
		const update = (state, phase = state, percent) => {
			adapter.rememberJob({ source: "soundcloud", taskId: "job-" + queued, itemId: "21", kind: "audio", state, phase, percent });
			adapter.updateButtons();
		};
		adapter.session = {
			getJob: () => null,
			enqueuePlan: async () => { queued++; update("queued"); return { success: true }; },
		};
		adapter.syncUi();
		adapter.syncUi();
		const buttons = document.querySelectorAll(".yyidl-sc-card-button");
		assert.equal(buttons.length, 1);
		const button = buttons[0];
		const check = (phase, busy) => {
			assert.equal(button.dataset.phase, phase);
			assert.equal(button.disabled, busy);
			assert.equal(button.getAttribute("aria-busy"), String(busy));
			assert.equal(button.title, button.getAttribute("aria-label"));
			assert.equal(button.querySelectorAll("svg").length, 1);
		};
		check("idle", false);
		button.click();
		check("resolving", true);
		button.click();
		await flush();
		check("failed", false);
		assert.equal(attempts, 1);
		button.click();
		await flush();
		check("queued", true);
		update("downloading", "downloading", 47);
		check("downloading", true);
		assert.equal(button.textContent, "47%");
		update("processing", "tagging");
		check("tagging", true);
		assert.match(button.title, /обложк/);
		update("saving", "handoff");
		check("handoff", true);
		t.mock.timers.tick(2500);
		check("handoff", true);
		update("completed");
		check("completed", false);
		button.click();
		await flush();
		assert.equal(queued, 2);
		check("queued", true);
		document.querySelector("a").href = "/artist/replacement";
		adapter.syncUi();
		check("idle", false);
		update("completed");
		assert.equal(button.title, "Скачать");
		adapter.cleanup();
		assert.ok(!button.isConnected);
	});

	test("playlist popup waits for the queue, reports partial acceptance and allows retry", async () => {
		const ctx = createTestContext({
			location: new URL("https://soundcloud.com/artist/sets/album"),
			document: { documentElement: {}, querySelector: () => null, querySelectorAll: () => [] },
		});
		const main = ctx.appYaSoundcloudMain;
		main.getClientId = async () => "fixture";
		main.resolvePlaylist = async () => ({
			id: 77, title: "Test", user: { username: "Artist" },
			artwork_url: "https://i1.sndcdn.com/artworks-large.jpg",
			tracks: [{ id: 1, title: "First" }, { id: 2, title: "Second" }, null],
		});
		const notices = [];
		ctx.appYaCore.showToast = (message) => notices.push(message);
		vm.runInContext(fs.readFileSync(path.join(root, "js/sites/soundcloud/content.js"), "utf8"), ctx);
		const ask = (kind) => new Promise((resolve) => {
			for (const listener of ctx.messageListeners)
				listener({ action: "appya.download-current-media", kind }, {}, resolve);
		});
		let reply;
		const sent = [];
		ctx.chrome.runtime.sendMessage = (message) => {
			sent.push(message);
			return new Promise((resolve) => { reply = resolve; });
		};
		let answered = false;
		const first = ask("collection").then((value) => { answered = true; return value; });
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(answered, false);
		assert.equal(sent[0].action, "appya.media.download-many");
		assert.equal(sent[0].data.plans[1].filename, "Artist - Test/02. Artist - Second.mp3");
		assert.equal(sent[0].data.plans[1].metadata.artist, "Artist");
		assert.equal(sent[0].data.plans[1].coverUrl, "https://i1.sndcdn.com/artworks-t500x500.jpg");
		reply({ success: false, accepted: 0, failed: 2, error: "Очередь занята" });
		assert.equal((await first).success, false);
		assert.equal(notices.at(-1), "Очередь занята");
		const retry = ask("collection");
		await new Promise((resolve) => setImmediate(resolve));
		reply({ success: true, batchId: "batch-2", accepted: 1, failed: 1 });
		await new Promise(setImmediate);
		assert.equal(sent[2].action, "appya.media.batch.get");
		reply({ success: true, batch: { batchId: "batch-2", pending: 1, accepted: 1, completed: 0, failed: 0, cancelled: 0 } });
		const result = await retry;
		assert.equal(result.accepted, 1);
		assert.equal(result.failed, 2);
		assert.equal(result.batchId, "batch-2");
		assert.equal(notices.at(-1), "Добавлено: 1, пропущено: 2");

		for (const listener of ctx.messageListeners) listener({ action: "appya.media-batch-update",
			batch: { batchId: "batch-2", pending: 0, completed: 1, failed: 0, cancelled: 0 } }, {}, () => {});
		assert.equal(notices.at(-1), "Скачано: 1, пропущено: 2");
		const cover = ask("thumbnail");
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(sent[3].action, "appya.media.download");
		assert.equal(sent[3].data.kind, "image");
		assert.equal(sent[3].data.url, "https://i1.sndcdn.com/artworks-t500x500.jpg");
		assert.equal(sent[3].data.filename, "Artist - Test - cover.jpg");
		reply({ success: true, taskId: "image-77" });
		assert.equal((await cover).taskId, "image-77");
		ctx.appYaSites.soundcloud.session.stopPolling();
	});

	test("SoundCloud: getPlayingTrackHref and buildTrackMediaEntity resolverData", () => {
		const ctx = createTestContext({
			document: {
				querySelector(sel) {
					if (sel.includes("playbackSoundBadge__titleLink")) {
						return {
							getAttribute: () =>
								"/azamat-sandibayev-azabig/33ismastyle-vsxv?in=you/library",
						};
					}
					return null;
				},
			},
		});

		// Run content script
		vm.runInContext(
			fs.readFileSync(
				path.join(root, "js/sites/soundcloud/content.js"),
				"utf8",
			),
			ctx,
		);
		const adapter = ctx.appYaSites.soundcloud;

		const href = adapter.getPlayingTrackHref();
		assert.equal(
			href,
			"https://soundcloud.com/azamat-sandibayev-azabig/33ismastyle-vsxv",
		);

		// Test buildTrackMediaEntity has resolverData
		const entity = ctx.appYaSoundcloudMain.buildTrackMediaEntity(
			{
				id: 2189301319,
				title: "ISMASTYLE & Vsxv prince",
				user: { username: "vzvmvt" },
			},
			null,
			{ pageUrl: href },
		);
		assert.ok(entity);
		assert.equal(entity.id, "2189301319");
		assert.ok(entity.items[0].resolverData);
		assert.equal(entity.items[0].resolverData.trackId, "2189301319");
		assert.equal(entity.items[0].resolverData.url, href);
	});

	test("SoundCloud player shows progress, waits for browser completion, and keeps state scoped to its track", () => {
		const { MockElement } = require("./fixtures/yandex-player.js");
		const button = new MockElement("button", { className: "yyidl-sc-player-button" });
		const ctx = createTestContext({ document: { createElement: (tag) => new MockElement(tag), querySelector: (sel) => sel === ".yyidl-sc-player-button" ? button : null, querySelectorAll: () => [] } });
		vm.runInContext(fs.readFileSync(path.join(root, "js/sites/soundcloud/content.js"), "utf8"), ctx);
		const adapter = ctx.appYaSites.soundcloud;
		let playing = "https://soundcloud.com/artist/track-a";
		adapter.getPlayingTrackHref = () => playing;
		adapter.trackIdsByUrl.set(playing, "10");
		const job = { source: "soundcloud", entityId: "10", itemId: "10", kind: "audio", taskId: "track-a-mp3", state: "downloading", phase: "downloading", percent: 47 };
		const emit = (patch) => ctx.messageListeners.forEach((listener) => listener({ action: "appya.media-job-update", job: { ...job, ...patch } }, {}, () => {}));
		emit({});
		assert.equal(button.dataset.appyaProgress, "47");
		assert.equal(button.dataset.appyaLabel, "47%");
		assert.equal(button.querySelector(".yyidl-sc-progress").textContent, "47%");
		assert.equal(button.disabled, true);
		emit({ state: "processing", phase: "processing", percent: null });
		assert.equal(button.dataset.appyaLabel, "MP3");
		emit({ state: "processing", phase: "processing", percent: 64 });
		assert.equal(button.dataset.appyaLabel, "64%");
		assert.match(button.title, /MP3.*64%/);
		emit({ state: "processing", phase: "tagging", percent: null });
		assert.equal(button.disabled, true);
		assert.match(button.innerHTML, /spinner/);
		emit({ state: "saving", phase: "handoff", percent: null });
		assert.match(button.innerHTML, /spinner/);
		emit({ state: "saving", phase: "saving", percent: 100 });
		assert.notEqual(button.dataset.state, "completed");
		emit({ state: "completed", phase: "completed", percent: 100 });
		assert.equal(button.dataset.state, "completed");
		assert.match(button.innerHTML, /icon-success/);
		assert.equal(button.disabled, false);
		adapter.updateButtons();
		assert.equal(button.dataset.state, "completed");
		emit({ state: "downloading", phase: "downloading", percent: 70 });
		assert.equal(button.dataset.state, "completed", "late progress cannot erase confirmed completion");
		playing = "https://soundcloud.com/artist/track-b";
		adapter.updateButtons();
		assert.equal(button.dataset.state, "idle");
		emit({});
		assert.equal(button.dataset.state, "idle", "another track's updates must not change this button");
		adapter.trackIdsByUrl.set(playing, "11");
		adapter.rememberJob({ ...job, entityId: "11", itemId: "11", taskId: "track-b-mp3", state: "interrupted", phase: "interrupted" });
		adapter.updateButtons();
		assert.match(button.innerHTML, /icon-error/);
		assert.equal(button.disabled, false);
	});

	test("SoundCloud HLS downloads four segments concurrently, preserves order, and reports segment progress", async () => {
		const ctx = createTestContext();
		let active = 0, peak = 0;
		const pending = [];
		const updates = [];
		const encoder = new TextEncoder();
		const urls = Array.from({ length: 8 }, (_, i) => `https://cf-media.sndcdn.com/part-${i}`);
		ctx.appYaCore.fetchBinaryWithProgress = async (url, options) => {
			if (url.endsWith("list")) {
				options.onProgress?.(1024, 1024, true, 1);
				return encoder.encode(`#EXTM3U\n${urls.join("\n")}\n#EXT-X-ENDLIST`).buffer;
			}
			active++;
			peak = Math.max(peak, active);
			await new Promise((resolve) => pending.push(resolve));
			active--;
			return encoder.encode(url.slice(-1)).buffer;
		};
		const result = ctx.appYaSoundcloudAudio.fetchDownloadBytes("https://cf-media.sndcdn.com/list", {
			onProgress: (loaded, total, complete, _attempt, transfer) => updates.push({ loaded, total, complete, percent: transfer?.percent }),
		});
		while (pending.length < 4) await new Promise((resolve) => setImmediate(resolve));
		assert.equal(active, 4);
		assert.equal(updates[0].total, 0, "manifest size must not masquerade as audio progress");
		pending.splice(0).reverse().forEach((release) => release());
		while (pending.length < 4) await new Promise((resolve) => setImmediate(resolve));
		pending.splice(0).reverse().forEach((release) => release());
		assert.equal(new TextDecoder().decode(await result), "01234567");
		assert.equal(peak, 4);
		assert.ok(updates.some((update) => update.percent > 0 && update.percent < 98));
		assert.equal(updates.at(-1).total, 8);
		assert.equal(updates.at(-1).complete, true);
	});

	test("HLS removes per-segment ID3 timestamps, retains AAC and counts retries only once", async () => {
		const { id3, id3v4, adts } = require("./fixtures/audio");
		const ctx = createTestContext();
		const total = id3.length + id3v4.length + 2 * adts.length;
		const list = "https://cf-media.sndcdn.com/list";
		ctx.appYaCore.fetchBinaryWithProgress = async (url, options) => {
			if (url === list) return new TextEncoder().encode("#EXTM3U\na\nb\n#EXT-X-ENDLIST").buffer;
			const chunk = Buffer.concat([url.endsWith("a") ? id3 : id3v4, adts]);
			options.onProgress(chunk.length - 1);
			options.onProgress(0);
			options.onProgress(chunk.length);
			return Uint8Array.from(chunk).buffer;
		};
		let final;
		const bytes = await ctx.appYaSoundcloudAudio.fetchDownloadBytes(list, {
			maxBytes: total, onProgress: (received, _total, complete) => { if (complete) final = received; },
		});
		assert.equal(final, total);
		assert.deepEqual(Buffer.from(bytes), Buffer.concat([adts, adts]));
		await assert.rejects(ctx.appYaSoundcloudAudio.fetchDownloadBytes(list, { maxBytes: total - 1 }),
			{ code: "PROCESSING_SIZE_LIMIT" });
	});

	test("SoundCloud cancellation aborts every in-flight HLS segment and stops scheduling", async () => {
		const ctx = createTestContext();
		const signal = new AbortController();
		const started = [];
		ctx.appYaCore.fetchBinaryWithProgress = async (url, options) => {
			if (url.endsWith("list")) return new TextEncoder().encode(`#EXTM3U\n${Array.from({ length: 8 }, (_, i) => `part-${i}`).join("\n")}\n#EXT-X-ENDLIST`).buffer;
			started.push(options.signal);
			await new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(Object.assign(new Error("Cancelled"), { name: "AbortError" })), { once: true }));
		};
		const download = ctx.appYaSoundcloudAudio.fetchDownloadBytes("https://cf-media.sndcdn.com/list", { signal: signal.signal });
		const rejected = assert.rejects(download, { name: "AbortError" });
		while (started.length < 4) await new Promise((resolve) => setImmediate(resolve));
		signal.abort();
		await rejected;
		assert.equal(started.length, 4);
		assert.ok(started.every((active) => active.aborted));
	});

	test("SoundCloud resolves AAC HLS as a queued MP3 output without creating a Blob in the worker", async () => {
		const ctx = createTestContext({ fetch: async () => ({ ok: true, json: async () => ({ url: "https://cf-media.sndcdn.com/list.m3u8" }) }) });
		const stream = await ctx.appYaSoundcloudMain.resolveMediaStream({ id: 10, media: { transcodings: [{ url: "https://api-v2.soundcloud.com/media/test", format: { protocol: "hls", mime_type: "audio/mp4" } }] } });
		assert.equal(stream.ext, "mp3");
		assert.equal(stream.mime, "audio/mpeg");
		assert.equal(stream.streamUrl, "https://cf-media.sndcdn.com/list.m3u8");
		assert.equal(stream.blob, undefined);
		const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
		const scripts = manifest.content_scripts.find((entry) => entry.js?.includes("js/sites/soundcloud/content.js")).js;
		assert.ok(scripts.includes("js/vendor/lamejs.1.2.7.js"));
		assert.ok(scripts.indexOf("js/sites/soundcloud/audio.js") > scripts.indexOf("js/sites/soundcloud/media.js"));
		const offscreen = require("../scripts/extension-pages").pages()["media-offscreen"].scripts;
		assert.ok(offscreen.includes("js/sites/soundcloud/audio.js"));
	});

	test("SoundCloud prefers HLS MP3 over AAC and preserves playlist queue identity and filename", async () => {
		const ctx = createTestContext();
		assert.equal(ctx.appYaSoundcloudMedia.rankTranscodings([
			{ format: { protocol: "hls", mime_type: "audio/mp4" } },
			{ format: { protocol: "hls", mime_type: "audio/mpeg" } },
		])[0].format.mime_type, "audio/mpeg");
		ctx.appYaSoundcloudMain.resolveTrack = async () => ({ id: 10, title: "Track", user: { username: "Uploader" }, publisher_metadata: { artist: "Artist" }, artwork_url: "https://i1.sndcdn.com/cover-large.jpg" });
		ctx.appYaSoundcloudMain.resolveMediaStream = async () => ({ streamUrl: "https://cf-media.sndcdn.com/list.m3u8", ext: "mp3", container: "mp3", mime: "audio/mpeg" });
		const request = { source: "soundcloud", entityId: "10", itemId: "10", kind: "audio", formatId: "mp3", pageUrl: "https://soundcloud.com/a/track", filename: "Album/01. Artist - Track.mp3", deferred: true, resolverData: { trackId: "10", albumTitle: "Album", trackNumber: 1, trackTotal: 2 } };
		const task = ctx.appYaCore.validateDownloadTask(await ctx.appYaCore.sources.get("soundcloud").resolveRequest(request));
		assert.ok(task);
		assert.equal(task.filename, request.filename);
		assert.equal(ctx.appYaCore.createMediaTaskId(task), ctx.appYaCore.createMediaTaskId(request));
		assert.equal(task.metadata.artist, "Artist");
		assert.equal(task.requireCover, true);
	});

	test("SoundCloud HLS resolves relative segments in order and rejects encryption and foreign hosts", async () => {
		const ctx = createTestContext();
		const requests = [];
		const encoder = new TextEncoder();
		let playlist = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:1,\npart.m4s\n#EXT-X-ENDLIST';
		ctx.appYaCore.fetchBinaryWithProgress = async (url) => {
			requests.push(url);
			return encoder.encode(url.endsWith("list") ? playlist : url.endsWith("init.mp4") ? "INIT" : "AUDIO").buffer;
		};
		const audio = await ctx.appYaSoundcloudAudio.fetchDownloadBytes("https://cf-media.sndcdn.com/dir/list");
		assert.equal(new TextDecoder().decode(audio), "INITAUDIO");
		assert.deepEqual(requests, ["https://cf-media.sndcdn.com/dir/list", "https://cf-media.sndcdn.com/dir/init.mp4", "https://cf-media.sndcdn.com/dir/part.m4s"]);
		playlist = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\npart.mp3\n#EXT-X-ENDLIST';
		await assert.rejects(ctx.appYaSoundcloudAudio.fetchDownloadBytes("https://cf-media.sndcdn.com/dir/list"), /SoundCloud/);
		playlist = '#EXTM3U\nhttps://evil.example/part.mp3\n#EXT-X-ENDLIST';
		await assert.rejects(ctx.appYaSoundcloudAudio.fetchDownloadBytes("https://cf-media.sndcdn.com/dir/list"), /SoundCloud/);
		playlist = '#EXTM3U\n#EXTINF:1,\npart.mp3';
		await assert.rejects(ctx.appYaSoundcloudAudio.fetchDownloadBytes("https://cf-media.sndcdn.com/dir/list"), /SoundCloud/);
		playlist = '#EXTM3U\n#EXTINF:1,\npart.mp3\n#EXT-X-ENDLIST';
		ctx.appYaCore.fetchBinaryWithProgress = async (url) => {
			if (!url.endsWith("list")) throw new Error("HTTP 403");
			return encoder.encode(playlist).buffer;
		};
		await assert.rejects(ctx.appYaSoundcloudAudio.fetchDownloadBytes("https://cf-media.sndcdn.com/dir/list"), /HTTP 403/);
	});

	test("SoundCloud runner converts decoded AAC to MP3 and embeds actual ID3 text and cover bytes", async () => {
		const cover = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
		const ctx = createTestContext({
			OfflineAudioContext: class {
				async decodeAudioData() { return { sampleRate: 44100, length: 4410, numberOfChannels: 2, getChannelData: () => Float32Array.from({ length: 4410 }, (_, i) => Math.sin(i / 20) * 0.2) }; }
			},
		});
		ctx.appYaCore.fetchBinaryWithProgress = async () => new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]).buffer;
		// Cover fetching uses the runner's normal fetch path.
		ctx.fetch = async () => new Response(cover);
		ctx.Response = Response;
		const progressMessages = [];
		ctx.chrome.runtime.sendMessage = async (message) => { if (message.action === "appya.media.progress") progressMessages.push(message.data); return { success: true }; };
		let saved;
		const task = { source: "soundcloud", entityId: "10", itemId: "10", kind: "audio", formatId: "mp3", url: "https://cf-media.sndcdn.com/stream", pageUrl: "https://soundcloud.com/a/track", filename: "Artist - Track.mp3", container: "mp3", mime: "audio/mpeg", coverUrl: "https://i1.sndcdn.com/cover.jpg", requireCover: true, metadata: { title: "Track", artist: "Artist", album: "Album", year: 2026, trackNumber: 2, trackTotal: 3 }, processors: [{ type: "audio-tag" }] };
		await ctx.appYaCore.executeTabDownload(task, { saveOutput: async (bytes, options) => { saved = { bytes: Buffer.from(bytes), options }; return { pending: true }; } });
		assert.equal(saved.options.filename, "Artist - Track.mp3");
		assert.equal(saved.bytes.subarray(0, 3).toString(), "ID3");
		for (const frame of ["TIT2", "TPE1", "TALB", "TYER", "TRCK", "APIC"]) assert.ok(saved.bytes.includes(Buffer.from(frame)), frame);
		assert.ok(saved.bytes.includes(Buffer.from(cover)));
		assert.ok(saved.bytes.includes(Buffer.from("Artist", "utf16le")));
		assert.ok(progressMessages.some((message) => message.phase === "processing" && message.percent === 0));
		assert.ok(progressMessages.some((message) => message.phase === "processing" && message.percent === 99));
		assert.ok(progressMessages.some((message) => message.phase === "tagging" && message.percent === null));
		assert.ok(progressMessages.every((message) => message.state !== "completed"));
		const tagSize = ((saved.bytes[6] & 127) << 21) | ((saved.bytes[7] & 127) << 14) | ((saved.bytes[8] & 127) << 7) | (saved.bytes[9] & 127);
		assert.equal(saved.bytes[10 + tagSize], 0xff, "real MPEG frame follows the ID3 tag");
		// An existing MP3 is passed through without lossy re-encoding.
		const mp3 = new Uint8Array(require("./fixtures/audio").mp3Frame);
		assert.equal(await ctx.appYaSoundcloudAudio.prepareAudioBytes(mp3.buffer), mp3.buffer);
		ctx.appYaCore.fetchBinaryWithProgress = async () => mp3.buffer;
		let savedIncomplete = false;
		await assert.rejects(ctx.appYaCore.executeTabDownload({ ...task, coverUrl: null }, {
			saveOutput: async () => { savedIncomplete = true; },
		}), { code: "COVER_UNAVAILABLE" });
		assert.equal(savedIncomplete, false, "missing cover must not silently save an untagged file");
		const controller = new AbortController();
		controller.abort();
		await assert.rejects(ctx.appYaSoundcloudAudio.prepareAudioBytes(mp3.buffer, { signal: controller.signal }), { name: "AbortError" });
		ctx.lamejs = null;
		await assert.rejects(ctx.appYaSoundcloudAudio.prepareAudioBytes(new ArrayBuffer(8)), /MP3/);
	});
});
