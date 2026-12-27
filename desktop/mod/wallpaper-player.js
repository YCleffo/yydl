"use strict";

(() => {
	// The player and the full-screen lyrics view share this MobX model.
	function modelFromNode(node) {
		const key = Object.keys(node || {}).find((name) => name.startsWith("__reactFiber$"));
		for (let fiber = node?.[key]; fiber; fiber = fiber.return) {
			const props = fiber.memoizedProps;
			const entity = props?.entityMeta || props?.track;
			const root = entity?.$treenode?.root?.storedValue || props?.value;
			if (root?.isRootModel && root.sonataState) return root;
			for (let context = fiber.dependencies?.firstContext; context; context = context.next) {
				const value = context.memoizedValue;
				if (value?.isRootModel && value.sonataState) return value;
			}
		}
		return null;
	}

	function findPlayerModel(doc) {
		const bar = doc.querySelector(
			'[class*="PlayerBarDesktop"], [class*="VibePlayerBar"], [class*="FullscreenPlayer"], section[aria-label="Плеер"]',
		);
		const model = modelFromNode(bar);
		if (model) return model;
		for (const node of doc.querySelectorAll("body > div, main")) {
			const root = modelFromNode(node);
			if (root) return root;
		}
		return null;
	}

	function readTrack(root, media, audio) {
		const state = root?.sonataState;
		const meta = state?.entityMeta;
		const session = media?.metadata;
		if (state && !meta) return null;
		const title = meta?.title || session?.title;
		if (!title) return null;
		const artists = meta?.artists;
		const artist = artists?.[0];
		const cover = meta?.coverUri || session?.artwork?.at(-1)?.src || "";
		const position = state?.position ?? audio?.currentTime ?? 0;
		const duration = state?.duration ?? (meta?.durationMs / 1000 || audio?.duration || 0);
		const playing = state ? state.isPlaying : media?.playbackState === "playing";
		return {
			id: String(meta?.id || title),
			title,
			artist: artists?.map((item) => item.name).join(", ") || session?.artist || "",
			artistId: artist?.id,
			photo: artist?.coverUri || "",
			cover,
			playing,
			position,
			duration,
			speed: state?.speed || audio?.playbackRate || 1,
		};
	}

	async function getArtist(root, id) {
		const cached = root?.artist?.meta;
		if (String(cached?.artist?.id) === String(id)) return cached;
		const resource = root?.$treenode?.root?.environment?.artistsResource;
		if (!resource?.getInfo) return null;
		const result = await resource.getInfo({ artistId: id });
		return {
			artist: result.artist,
			lastMonthListeners: result.stats?.lastMonthListeners,
		};
	}

	function getLyrics(root, requested) {
		const meta = root?.sonataState?.entityMeta;
		if (!meta) return null;
		const sync = root.fullscreenPlayer?.syncLyrics;
		if (meta.isSyncLyricsAvailable && sync) {
			if (sync.currentTrackId === meta.id && sync.isResolved && sync.lines?.length) {
				return { lines: sync.lines.map(({ text, fromSec }) => ({ text, fromSec })) };
			}
			if (sync.isLoading) return null;
			if (!requested.sync && sync.currentTrackId !== meta.id) {
				requested.sync = true;
				Promise.resolve(sync.getData(meta.id)).catch(() => {});
				return null;
			}
		}
		const plain = root.trackLyrics;
		if (!meta.isLyricsAvailable || !plain) return null;
		if (plain.currentTrackId === meta.id && plain.isResolved && plain.lyrics) {
			return { text: plain.lyrics };
		}
		// Leave the client's text dialog alone when it displays a different song.
		if (!plain.isLoading && !plain.modal?.isOpened && !requested.plain && plain.currentTrackId !== meta.id) {
			requested.plain = true;
			Promise.resolve(plain.getLyrics(meta.id)).catch(() => {});
		}
		return null;
	}

	function observePlayer(bridge, doc, media) {
		let timer;
		let root;
		let current;
		let audio;
		let previous;
		const onPlay = (event) => { audio = event.target; };
		function update() {
			try {
				root ||= findPlayerModel(doc);
				const track = readTrack(root, media, audio);
				if (!track) {
					if (current) bridge.sendWallpaper(null);
					current = previous = null;
					return;
				}
				if (current?.id !== track.id || current?.artistId !== track.artistId) {
					current = { id: track.id, artistId: track.artistId, requested: {} };
					const request = current;
					if (track.artistId && root) {
						getArtist(root, track.artistId).then((info) => {
							if (request === current) current.info = info;
						}).catch(() => {});
					}
				}
				if (!current.lyrics) current.lyrics = getLyrics(root, current.requested);
				const { artist, lastMonthListeners } = current.info || {};
				track.photo = artist?.cover?.uri || artist?.coverUri || track.photo;
				track.listeners = lastMonthListeners;
				const changed = !previous || previous.id !== track.id ||
					previous.title !== track.title || previous.artist !== track.artist ||
					previous.photo !== track.photo || previous.cover !== track.cover ||
					previous.listeners !== track.listeners || previous.lyrics !== current.lyrics;
				if (changed || previous.playing !== track.playing || previous.position !== track.position ||
					previous.duration !== track.duration || previous.speed !== track.speed) {
					bridge.sendWallpaper(changed ? { ...track, lyrics: current.lyrics } : {
						id: track.id, position: track.position, duration: track.duration,
						playing: track.playing, speed: track.speed,
					});
					previous = { ...track, lyrics: current.lyrics };
				}
			} catch (error) {
				console.warn("[AppYa/wallpaper]", error.message);
				root = null;
			}
		}

		function setEnabled(settings) {
			if (settings.wallpaper === true && !timer) {
				doc.addEventListener("play", onPlay, true);
				audio = doc.querySelector("audio");
				update();
				timer = setInterval(update, 250);
			} else if (settings.wallpaper !== true && timer) {
				clearInterval(timer);
				timer = root = previous = current = audio = null;
				doc.removeEventListener("play", onPlay, true);
			}
		}
		let receivedSettings = false;
		bridge.onSettingsChanged((settings) => {
			receivedSettings = true;
			setEnabled(settings);
		});
		bridge.getSettings().then((settings) => {
			if (!receivedSettings) setEnabled(settings);
		}).catch(() => {});
	}

	if (typeof module !== "undefined" && module.exports) {
		module.exports = { findPlayerModel, readTrack, getLyrics, observePlayer };
	} else if (window.appYaDesktop?.sendWallpaper && !window.__appYaWallpaperInstalled) {
		window.__appYaWallpaperInstalled = true;
		observePlayer(window.appYaDesktop, document, navigator.mediaSession);
	}
})();
