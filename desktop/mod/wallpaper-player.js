"use strict";

(() => {
    const dom = typeof module !== "undefined" && module.exports
        ? require("../../js/sites/yandex/player-dom.js") : globalThis.appYaYandexDom;
    const timing = typeof module !== "undefined" && module.exports
        ? require("./lyrics-timing.js") : globalThis.appYaLyricTiming;
    const local = typeof module !== "undefined" && module.exports
        ? require("./lyrics-local.js") : globalThis.appYaLocalLyrics;
    // The player and the full-screen lyrics view share this MobX model.
    function modelFromNode(node, player) {
        function remember(value) {
            if (!value?.state?.queueState && !value?.state?.playerState?.progress) return;
            player.state = value.state;
            player.controller = value;
        }
        const key = Object.keys(node || {}).find((name) => name.startsWith("__reactFiber$"));
        for (let fiber = node?.[key]; fiber; fiber = fiber.return) {
            const props = fiber.memoizedProps;
            const entity = props?.entityMeta || props?.track;
            const root = entity?.$treenode?.root?.storedValue || props?.value;
            if (root?.isRootModel && root.sonataState) player.root = root;
            remember(props?.value);
            for (let context = fiber.dependencies?.firstContext; context; context = context.next) {
                const value = context.memoizedValue;
                if (value?.isRootModel && value.sonataState) player.root = value;
                remember(value);
            }
            if (player.root && player.state) break;
        }
        return player.root;
    }

    function findPlayerModel(doc, player = {}) {
        const bar = doc.querySelector(dom.playerSelector);
        const model = modelFromNode(bar, player);
        if (model) return model;
        for (const node of doc.querySelectorAll("body > div, main")) {
            const root = modelFromNode(node, player);
            if (root) return root;
        }
        return null;
    }

    function isWave(state, playerState) {
        return !!state?.isVibeContext || (state?.contextType || playerState?.currentContext?.value?.data?.type) === "vibe";
    }

    function playbackSource(state, playerState, vibe) {
        const context = playerState?.currentContext?.value?.data;
        const type = state?.contextType || context?.type;
        const meta = context?.type === type ? context?.meta : null;
        if (isWave(state, playerState)) {
            // The queue's "Моя волна по треку" chip reads the active station,
            // even when the underlying radio session still has the default seed.
            const station = vibe?.meta;
            if (station?.stationType && typeof station.title === "string" && station.title.trim())
                return station.title.trim();
            const wave = meta?.session?.wave;
            const seeds = wave?.seeds || meta?.seeds;
            if (seeds?.length === 1 && seeds[0] === "user:onyourwave") return "Моя волна";
            return wave?.title || meta?.title || "Моя волна";
        }
        if (type === "artist") return meta?.artist?.name || meta?.name || "";
        if (type === "generative") return meta?.title || "Генеративная музыка";
        if (type === "various") return state?.entityMeta?.mainAlbum?.title || meta?.title || "";
        return meta?.title || meta?.name || "";
    }

    function isLiked(meta, library) {
        if (meta?.id == null) return false;
        return (library?.isTrackLiked?.(String(meta?.id)) ?? meta?.isLiked) === true;
    }

    function queueCursor(queue) {
        const items = queue?.entityList?.value;
        const order = queue?.order?.value;
        const index = queue?.index?.value;
        if (!items || !Number.isInteger(index) || index < 0) return null;
        return offset => items[order?.length ? order[index + offset] : index + offset]?.entity?.data?.meta;
    }

    function readQueue(queue, id, library, wave = false, previous) {
        const at = queueCursor(queue);
        if (!at) return [];
        // During a track change the queue and the player can briefly disagree.
        if (String(at(0)?.id) !== id) {
            if (wave && previous?.wave) {
                if (previous.id === id) return previous.neighbors || [];
                if (previous.neighbors?.some(item => item.offset === 1 && item.id === id)) {
                    const { title, artist, cover, liked } = previous;
                    return [{ offset: -1, id: previous.id, title, artist, cover, liked }];
                }
            }
            return [];
        }
        const neighbors = [];
        // Radio only commits the very next recommendation. The second can change.
        for (const offset of wave ? [-1, 1] : [-1, 1, 2]) {
            const meta = at(offset);
            if (typeof meta?.title !== "string" || !meta.title) continue;
            neighbors.push({
                offset,
                id: String(meta.id),
                title: meta.title,
                liked: isLiked(meta, library),
                artist: Array.isArray(meta.artists) ? meta.artists.map((artist) => artist.name).join(", ") : "",
                cover: meta.coverUri || "",
            });
        }
        return neighbors;
    }

    function readTrack(root, media, audio, playerState) {
        const state = root?.sonataState;
        const meta = state?.entityMeta;
        const session = media?.metadata;
        if (state && !meta) return null;
        const title = meta?.title || session?.title;
        if (!title) return null;
        const artists = meta?.artists;
        const artist = artists?.[0];
        const cover = meta?.coverUri || session?.artwork?.at(-1)?.src || "";
        // Fullscreen lyrics follow the live player progress, including seeks while paused.
        const progress = playerState?.playerState?.progress?.value;
        const activeAudio = playerState?.currentMediaPlayer?.value?.currentAudioElement?.value;
        const livePosition = progress?.position;
        let position = state?.position ?? audio?.currentTime ?? 0;
        if (Number.isFinite(livePosition)) position = livePosition;
        else if (Number.isFinite(activeAudio?.currentTime)) position = activeAudio.currentTime;
        const duration = state?.duration || progress?.duration || meta?.durationMs / 1000 || audio?.duration || 0;
        const playing = state ? state.isPlaying : media?.playbackState === "playing";
        return {
            source: playbackSource(state, playerState, root?.vibe),
            hasLyrics: Boolean(meta?.isLyricsAvailable || meta?.isSyncLyricsAvailable),
            liked: isLiked(meta, root?.library),
            id: String(meta?.id || title),
            title,
            artist: artists?.map((item) => item.name).join(", ") || session?.artist || "",
            artistId: artist?.id,
            photo: artist?.coverUri || "",
            cutout: meta?.cutoutCover?.uri || artist?.cutoutCover?.uri || "",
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

    function getLyrics(root, requested, previous = null) {
        const meta = root?.sonataState?.entityMeta;
        if (!meta) return null;
        const matches = model => model.currentTrackId != null && String(model.currentTrackId) === String(meta.id);
        const sync = root.fullscreenPlayer?.syncLyrics;
        if (sync && matches(sync) && sync.isResolved && sync.lines?.length) {
            const lines = sync.lines.filter(line => Number.isFinite(line?.fromSec) && line.text?.trim())
                .map(({ text, fromSec }) => ({ text, fromSec }));
            if (lines.length) return { lines };
        }
        // A failed request clears currentTrackId. Retry once without polling the service.
        if (meta.isSyncLyricsAvailable && sync?.getData && !sync.isLoading &&
            (!matches(sync) || sync.isRejected) &&
            (!requested.sync || (requested.sync === 1 && Date.now() >= requested.retryAt))) {
            requested.sync = (requested.sync || 0) + 1;
            requested.retryAt = Date.now() + 5000;
            Promise.resolve(sync.getData(meta.id)).catch(() => { });
        }
        // Plain text is provisional. Keep it visible until timecodes arrive.
        if (previous) return previous;
        const plain = root.trackLyrics;
        if (!meta.isLyricsAvailable || !plain) return null;
        if (matches(plain) && plain.isResolved && typeof plain.lyrics === "string" && plain.lyrics.trim()) {
            return { text: plain.lyrics };
        }
        // Leave the client's text dialog alone when it displays a different song.
        if (!sync?.isLoading && !plain.isLoading && !plain.modal?.isOpened && !requested.plain && !matches(plain) && typeof plain.getLyrics === "function") {
            requested.plain = true;
            Promise.resolve(plain.getLyrics(meta.id)).catch(() => { });
        }
        return null;
    }

    // Read the existing WebAudio source on a separate branch with no output.
    function createSpectrum(bridge) {
        let source;
        let capture;
        let analyser;
        let bins;
        let edges;
        let lastLevels;
        let timer;
        let id;

        function disconnect() {
            clearInterval(timer);
            timer = null;
            if (source && source.context.state !== "closed") {
                // The player can disconnect all outputs before switching sources.
                try { source.disconnect(analyser); } catch { }
            }
            if (capture) {
                for (const track of capture.stream.getTracks()) track.stop();
                capture.node.context.close().catch(() => { });
                capture = null;
            }
            source = analyser = bins = lastLevels = null;
        }

        function streamSource(audio) {
            if (capture?.audio === audio && capture.stream.active) return capture.node;
            if (source) disconnect();
            if (!audio?.captureStream || !globalThis.AudioContext || audio.readyState < 2) return null;
            const stream = audio.captureStream();
            if (!stream.getAudioTracks().length) return null;
            const context = new AudioContext();
            const node = context.createMediaStreamSource(stream);
            capture = { audio, node, stream };
            if (context.state === "suspended") context.resume().catch(() => { });
            return node;
        }

        function sample() {
            analyser.getByteFrequencyData(bins);
            const levels = edges.slice(1).map((end, index) => {
                let peak = 0;
                for (let i = edges[index]; i < end; i++) {
                    peak = Math.max(peak, bins[i]);
                }
                return peak / 255;
            });
            if (lastLevels?.every((level, index) => level === levels[index])) return;
            lastLevels = levels;
            bridge.sendWallpaper({ id, levels });
        }

        return (track, audio) => {
            let next = track?.playing && (globalThis.appYaEqualizer?.getPlaybackOutput?.(audio) ||
                audio?.__appYaSourceNode);
            if (track?.playing && !next && audio) next = streamSource(audio);
            if (!next?.context?.createAnalyser || next.context.state === "closed") {
                disconnect();
                return;
            }
            if (id !== track.id) lastLevels = null;
            id = track.id;
            if (source !== next) {
                if (source) disconnect();
                analyser = next.context.createAnalyser();
                analyser.fftSize = 2048;
                analyser.smoothingTimeConstant = 0.28;
                analyser.minDecibels = -85;
                analyser.maxDecibels = -6;
                bins = new Uint8Array(analyser.frequencyBinCount);
                const hzPerBin = next.context.sampleRate / analyser.fftSize;
                edges = [60, 250, 2000, 8000].map((hz) => Math.min(bins.length, Math.ceil(hz / hzPerBin)));
                next.connect(analyser);
                source = next;
                timer = setInterval(sample, 40);
            }
        };
    }

    function observePlayer(bridge, doc, media) {
        const spectrum = createSpectrum(bridge);
        const sample = timing.createSampler(bridge);
        const analyzeLocal = local.createLocalAnalyzer(bridge);
        const drafts = new Map();
        let ahead, nextQueueCheck = 0;
        let voice = false;
        const showLyrics = typeof bridge.lookupLyrics === "function"
            ? globalThis.appYaCreateLyricsPanel?.(doc) : null;
        let external = false;
        let lastScreens = [];
        let reactive = true;
        bridge.onWallpaperSpectrum?.((active) => {
            reactive = active;
            if (!reactive) spectrum(null);
        });
        let demand = {};
        let resumeRequest = 0;
        const player = {};
        let timer;
        let current;
        let audio;
        let previous;
        let coverTimer, lastCover;
        let missingTrack = false;
        let progress;
        let unsubscribe;
        const analysis = timing.createAnalysis(bridge, sample, {
            current(id, target) {
                const stateId = player.root?.sonataState?.entityMeta?.id;
                return external && current?.id === id && current.lookup?.timing === target &&
                    (stateId == null || String(stateId) === id);
            },
            playing() { return player.root?.sonataState?.isPlaying ?? !audio?.paused; },
            async seekStart() {
                if (player.controller?.setProgress) return player.controller.setProgress(0);
                const element = player.state?.currentMediaPlayer?.value?.currentAudioElement?.value || audio;
                if (!element || !Number.isFinite(element.duration)) throw Error("No active player");
                element.currentTime = 0;
            },
            async toggle() {
                const controls = dom.findControls(doc);
                if (!controls?.toggle || !dom.enabled(controls.toggle)) throw Error("No playback toggle");
                const wasPlaying = this.playing();
                controls.toggle.click();
                for (let i = 0; i < 20 && wasPlaying === this.playing(); i++) {
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
                if (wasPlaying === this.playing()) throw Error("Playback did not change");
            },
        });

        let watchedAudio;
        const onSeek = () => update(true);
        // A minimized Chromium window may throttle intervals to one per second,
        // longer than the analyser buffer. Use the playing element's clock too.
        const onMediaTime = () => {
            if (doc.hidden && (analysis.running || sample.active())) update();
        };
        function followAudio(next) {
            if (next === watchedAudio) return;
            for (const event of ["seeking", "seeked"]) {
                watchedAudio?.removeEventListener?.(event, onSeek);
                next?.addEventListener?.(event, onSeek);
            }
            watchedAudio?.removeEventListener?.("timeupdate", onMediaTime);
            next?.addEventListener?.("timeupdate", onMediaTime);
            watchedAudio = next;
        }
        const unsubscribeAudio = bridge.onLyricsAudioReady?.(id => {
            if (!voice) return;
            for (const lookup of [current?.lookup, ahead]) {
                if (lookup?.track.id !== id || !activeLookup(lookup)) continue;
                lookup.prepared = false;
                prepare(lookup);
            }
            if (current?.id === id && current.plainTiming) current.plainTiming.analyzeLocal();
        });
        doc.defaultView?.addEventListener?.("pagehide", () => {
            external = voice = false;
            ahead = current = null;
            drafts.clear();
            unsubscribeAudio?.();
            analysis.cancel();
            followAudio(null);
        });
        function followProgress(next) {
            if (next === progress) return;
            unsubscribe?.();
            progress = next;
            unsubscribe = next?.onChange?.(() => {
                if (!timer || !previous) return;
                const position = next.value?.position;
                // Regular playback is interpolated in the view. Publish discontinuities
                // immediately instead of waiting for the next metadata poll.
                if (Number.isFinite(position) && position !== previous.position &&
                    (!previous.playing || position < previous.position || position - previous.position > 1)) update();
            });
        }
        const onPlay = (event) => { audio = event.target; };
        const lyricsKey = ({ id, title, artist, duration }) => JSON.stringify([id, title, artist, Math.round(duration)]);
        const activeLookup = lookup => external && (lookup === ahead || (lookup === current?.lookup && !current.lyrics));
        function createTiming(track, value) {
            let storage;
            try { storage = doc.defaultView?.localStorage; } catch { }
            return timing.createTiming(track, value, storage);
        }
        function draftFor(lookup) {
            if (lookup.draft) return lookup.draft;
            const draft = drafts.get(lookup.key) || local.createTranscript(lookup.track);
            drafts.delete(lookup.key);
            drafts.set(lookup.key, draft);
            if (drafts.size > 8) drafts.delete(drafts.keys().next().value);
            lookup.draft = draft;
            return draft;
        }
        function prepare(lookup) {
            if (!voice || !bridge.recognizeLyrics || !lookup.started || lookup.instrumental) return;
            if (!lookup.settled && (lookup.track.hasLyrics ||
                /(?:\binstrumental\b|инструментал|минусовка)/i.test(lookup.track.title))) return;
            if (lookup.result && !lookup.timing) return; // Real timecodes win.
            if (lookup === ahead && lookup.settled && !lookup.warmed) {
                lookup.warmed = true;
                bridge.recognizeLyrics(null).catch(() => {});
            }
            if (lookup.prepared) return;
            const target = lookup.timing || draftFor(lookup);
            if (target.scanned || (!target.draft && target.marks.length === target.lineCount)) return;
            lookup.prepared = true;
            analyzeLocal(lookup.track, target, owner => voice && activeLookup(lookup) &&
                !owner.running && (lookup.timing || lookup.draft) === owner);
        }
        function searchLyrics(lookup, retry = false) {
            if (!activeLookup(lookup) || lookup.pending || lookup.result) return;
            const { track } = lookup;
            const { title, artist, duration } = track;
            lookup.started = lookup.pending = true;
            const complete = value => {
                lookup.pending = false;
                if (!activeLookup(lookup)) return;
                lookup.settled = true;
                lookup.instrumental = value?.instrumental === true;
                if (lookup.instrumental) {
                    lookup.draft = null;
                    drafts.delete(lookup.key);
                }
                if (value?.lines?.length) {
                    lookup.result = value;
                    lookup.prepared = false;
                    if (value.estimated) {
                        const target = lookup.timing = createTiming(track, value);
                        lookup.draft?.align(target);
                        target.analyze = () => {
                            if (current?.lookup !== lookup || current.lyrics) return;
                            if (target.running) analysis.cancel();
                            else if (!target.offline) analysis.start(track, target, voice).then(() => { if (timer) update(); });
                            update();
                        };
                    }
                    lookup.draft = null;
                    drafts.delete(lookup.key);
                }
                prepare(lookup);
                if (timer && current?.lookup === lookup) update();
            };
            bridge.lookupLyrics({ title, artist, duration, ...(retry && { retry: true }) })
                .then(complete, () => complete(null));
        }
        function makeLookup(track, key) {
            const lookup = { track, key, since: Date.now() };
            lookup.run = () => searchLyrics(lookup, true);
            if (bridge.openGenius) lookup.openGenius = () => {
                if (external && current?.lookup === lookup && !current.lyrics)
                    return bridge.openGenius({ title: track.title, artist: track.artist });
            };
            return lookup;
        }
        function prefetch(track) {
            if (!external || !track.playing) return;
            // The root store may mount before the queue controller.
            if (!player.state?.queueState && Date.now() >= nextQueueCheck) {
                nextQueueCheck = Date.now() + 2000;
                findPlayerModel(doc, player);
            }
            const at = queueCursor(player.state?.queueState);
            if (!at || String(at(0)?.id) !== track.id) {
                ahead = null;
                return;
            }
            const next = at(1);
            const title = next?.title, duration = next?.durationMs / 1000;
            const artist = next?.artists?.map(item => item.name).join(", ");
            if (!next?.id || String(next.id) === track.id || next.isLyricsAvailable || next.isSyncLyricsAvailable ||
                !title || !artist || !Number.isFinite(duration) || duration <= 0) {
                ahead = null;
                return;
            }
            const metadata = { id: String(next.id), title, artist, duration };
            const key = lyricsKey(metadata);
            if (ahead?.key === key) return prepare(ahead);
            ahead = makeLookup(metadata, key);
            searchLyrics(ahead);
            // While external catalogs are responding, we can already decode a
            // previously saved copy of the exact next track.
            prepare(ahead);
        }
        function resolveLyrics(track, root) {
            if (!demand.lyrics && !demand.client && !demand.auto && !analysis.running) return null;
            // Native results can arrive after external search or local recognition.
            if (!current.lyrics?.lines) current.lyrics = getLyrics(root, current.requested, current.lyrics);
            if (current.lyrics) current.lookup = null;
            if (current.lyrics?.text && demand.auto && track.duration > 0) {
                if (!current.plainTiming) {
                    const lines = current.lyrics.text.slice(0, 32000).split(/\r\n?|\n/).map(s => s.trim())
                        .filter(Boolean).slice(0, 1000)
                        .map((text, i, rows) => ({ text, fromSec: track.duration * i / rows.length }));
                    if (lines.length) {
                        const target = current.plainTiming = createTiming(track, { lines, estimated: true });
                        target.analyzeLocal = () => {
                            if (target.marks.length < target.lineCount)
                                analyzeLocal(track, target, () => voice && current?.plainTiming === target && !!current.lyrics?.text);
                        };
                        target.analyzeLocal();
                    }
                }
                return current.plainTiming?.value || current.lyrics;
            }
            if (current.lyrics || !external) return current.lyrics || null;
            if (!track.title || !track.artist || !(track.duration > 0)) return null;
            const key = lyricsKey(track);
            if (current.lookup?.key !== key) {
                if (!track.hasLyrics && ahead?.key === key) {
                    // Transfer the full job, including an in-flight ASR window and any marks.
                    current.lookup = ahead;
                    ahead = null;
                } else current.lookup = makeLookup(track, key);
            }
            const lookup = current.lookup;
            if (!lookup.started && (!track.hasLyrics || Date.now() - lookup.since >= 5500)) searchLyrics(lookup);
            prepare(lookup);
            return lookup.timing?.value || lookup.result || (voice && lookup.draft?.value) || null;
        }
        function update(seek = false) {
            try {
                const root = player.root || findPlayerModel(doc, player);
                followProgress(player.state?.playerState?.progress);
                const activeAudio = player.state?.currentMediaPlayer?.value?.currentAudioElement?.value;
                const element = activeAudio || (audio?.paused ? null : audio);
                followAudio(activeAudio || audio);
                const track = readTrack(root, media, element, player.state);
                if (!track) {
                    analysis.cancel();
                    spectrum(null);
                    // The player can clear its metadata for one poll during a track change.
                    if (current && !missingTrack) {
                        missingTrack = true;
                        return;
                    }
                    if (current && demand.wallpaper) bridge.sendWallpaper(null);
                    showLyrics?.(null, null);
                    resumeRequest = 0;
                    current = previous = ahead = null;
                    return;
                }
                missingTrack = false;
                // Sonata's progress can trail the media element during and after a seek.
                // Keep detached, inactive crossfade elements out of the playback clock.
                if (activeAudio && Number.isFinite(activeAudio.currentTime) && (seek || activeAudio.readyState >= 1)) {
                    track.position = activeAudio.currentTime;
                    if (activeAudio.playbackRate > 0) track.speed = activeAudio.playbackRate;
                    if (track.playing && (activeAudio.seeking || activeAudio.readyState < 2)) track.playing = false;
                }
                if (seek) track.seek = true;
                if (demand.wallpaper) lastCover = track.cover;
                const state = dom.playback(doc).update(track.id, track.position, !track.playing);
                track.id = state.id || track.id;
                track.position = state.position;
                track.playing = !state.paused;
                if (current?.id !== track.id || (track.artistId != null && current.artistId !== track.artistId)) {
                    if (current && !player.state) findPlayerModel(doc, player);
                    current = { id: track.id, artistId: track.artistId, requested: {} };
                }
                if (demand.artist && track.artistId && root && !current.requested.artist) {
                    current.requested.artist = true;
                    const request = current;
                    getArtist(root, track.artistId).then((info) => {
                        if (request === current) current.info = info;
                    }).catch(() => { });
                }
                const resolved = resolveLyrics(track, root);
                const alignment = resolved?.estimated ? (current.lyrics ? current.plainTiming : current.lookup?.timing) : null;
                const wasRunning = analysis.running;
                const draft = voice && !current.lyrics && !current.lookup?.instrumental ? current.lookup?.draft : null;
                const target = alignment || draft;
                analysis.poll(track, element, target, voice);
                if (!wasRunning && !demand.client && !demand.wallpaper && !demand.auto) return applyScreens(lastScreens);
                if (target) target.listening = !analysis.running && sample.active();
                if (demand.client) {
                    const search = (!resolved || resolved.draft) && (!track.hasLyrics || current.lookup?.started) ? current.lookup : null;
                    showLyrics(track, resolved?.provider ? resolved : null, alignment, update, activeAudio, search);
                }
                prefetch(track);
                if (!demand.wallpaper) {
                    previous = track;
                    return;
                }
                const { artist, lastMonthListeners } = current.info || {};
                track.photo = artist?.cover?.uri || artist?.coverUri || track.photo;
                track.cutout ||= artist?.cutoutCover?.uri || "";
                track.listeners = lastMonthListeners;
                const lyrics = demand.lyrics ? resolved : null;
                const wave = isWave(root?.sonataState, player.state);
                const queue = demand.queue ? readQueue(player.state?.queueState, track.id, root?.library, wave, previous) : undefined;
                const queueKey = queue && JSON.stringify(queue);
                const changed = !previous || previous.id !== track.id ||
                    previous.title !== track.title || previous.artist !== track.artist ||
                    previous.source !== track.source || previous.liked !== track.liked ||
                    previous.photo !== track.photo || previous.cutout !== track.cutout || previous.cover !== track.cover ||
                    previous.listeners !== track.listeners || previous.hasLyrics !== track.hasLyrics || previous.lyrics !== lyrics;
                if (changed || seek || previous.playing !== track.playing || previous.position !== track.position ||
                    previous.duration !== track.duration || previous.speed !== track.speed) {
                    if (resumeRequest) track.resumeRequest = resumeRequest;
                    bridge.sendWallpaper(changed ? { ...track, lyrics, queue } : {
                        id: track.id, position: track.position, duration: track.duration,
                        playing: track.playing, speed: track.speed, ...(seek && { seek: true }),
                    });
                    resumeRequest = 0;
                }
                if (!changed && previous.queueKey !== queueKey) bridge.sendWallpaper({ id: track.id, queue });
                previous = { ...track, lyrics, queueKey, wave, neighbors: queue };
                if (reactive) spectrum(track, element);
            } catch (error) {
                analysis.cancel();
                console.warn("[AppYa/wallpaper]", error.message);
                player.root = player.state = null;
            }
        }

        let enabled = false;
        let version = 0;
        // The taskbar can still show the wallpaper through its transparent surface.
        // When local analysis is disabled the low-frequency check alone keeps
        // the next lookup warm without waking the wallpaper renderer.
        function checkBackground() {
            if (external && !timer) {
                const root = player.root || findPlayerModel(doc, player);
                const state = root?.sonataState;
                if (state?.entityMeta?.id) prefetch({ id: String(state.entityMeta.id), playing: state.isPlaying });
            }
            if (!enabled || !lastScreens.some(s => s.paused)) return;
            const meta = player.root?.sonataState?.entityMeta;
            const cover = meta?.coverUri || media?.metadata?.artwork?.at(-1)?.src;
            if (!cover || cover === lastCover) return;
            lastCover = cover;
            bridge.sendWallpaper({ backdropOnly: true, cover });
        }
        function applyScreens(screens) {
            lastScreens = screens;
            const client = Boolean(external && showLyrics && !doc.hidden);
            if (!client) showLyrics?.(null, null);
            const configured = enabled ? screens.filter(s => s.view === "player" || s.view === "clock") : [];
            const active = configured.filter(s => !s.paused);
            const covered = configured.length > 0 && !active.length;
            const auto = voice && typeof bridge.recognizeLyrics === "function";
            const background = covered || (external && !auto && !client && !active.length);
            if (background && !coverTimer) {
                doc.addEventListener("play", checkBackground, true);
                coverTimer = setInterval(checkBackground, 1000);
                checkBackground();
            } else if (!background && coverTimer) {
                doc.removeEventListener("play", checkBackground, true);
                clearInterval(coverTimer);
                coverTimer = null;
            }
            if (!active.length) spectrum(null);
            if (!active.length && !client && !auto && !analysis.running) {
                sample();
                if (timer) {
                    clearInterval(timer);
                    followProgress(null);
                    followAudio(null);
                    spectrum(null);
                    timer = previous = audio = null;
                    missingTrack = false;
                    doc.removeEventListener("play", onPlay, true);
                }
                // Occlusion suspends work, but the current track, lyrics and artist
                // are still valid. Discard them only when wallpapers are disabled.
                resumeRequest = 0;
                if (!configured.length && !external) current = player.root = player.state = null;
                return;
            }
            const next = {
                client, external, auto, wallpaper: !!active.length,
                queue: active.some(s => s.view === "clock" && s.queue !== false),
                lyrics: active.some(s => s.view === "player" && s.lyrics !== false),
                artist: active.some(s => s.view === "player" || s.portrait !== false),
            };
            resumeRequest = Math.max(0, ...active.map(s => s.resumeRequest || 0));
            if (timer && !resumeRequest && Object.keys(next).every(key => next[key] === demand[key])) return;
            demand = next;
            previous = null;
            if (!timer) {
                doc.addEventListener("play", onPlay, true);
                audio = doc.querySelector("audio") || doc.querySelector("video");
                timer = setInterval(update, 250);
            }
            update();
        }
        if (showLyrics) doc.addEventListener("visibilitychange", () => applyScreens(lastScreens));
        bridge.onWallpaperScreensChanged?.((screens) => {
            version++;
            applyScreens(screens);
        });
        function setEnabled(settings) {
            const request = ++version;
            external = typeof bridge.lookupLyrics === "function" && settings.externalLyrics !== false;
            voice = external && settings.lyricsAnalysis !== false;
            if (!voice) {
                analysis.cancel();
                drafts.clear();
                for (const lookup of [current?.lookup, ahead]) {
                    if (!lookup) continue;
                    lookup.prepared = false;
                    lookup.draft = null;
                    if (lookup.timing) lookup.timing.offline = null;
                }
                if (current) current.plainTiming = null;
            }
            if (!external) {
                ahead = null;
                if (current) current.lookup = null;
            }
            enabled = settings.wallpaper === true;
            if (!enabled) return applyScreens([]);
            const fallback = settings.wallpaperScreens?.length ? settings.wallpaperScreens : [{ view: "player" }, { view: "clock" }];
            if (!bridge.getWallpaperScreens) return applyScreens(fallback);
            bridge.getWallpaperScreens().catch(() => fallback).then((screens) => {
                if (version === request) applyScreens(screens);
            });
        }
        let receivedSettings = false;
        bridge.onSettingsChanged((settings) => {
            receivedSettings = true;
            setEnabled(settings);
        });
        bridge.getSettings().then((settings) => {
            if (!receivedSettings) setEnabled(settings);
        }).catch(() => { });
    }

    if (typeof module !== "undefined" && module.exports) {
        module.exports = { findPlayerModel, readTrack, readQueue, getLyrics, observePlayer };
    } else if (window.appYaDesktop?.sendWallpaper && !window.__appYaWallpaperInstalled) {
        window.__appYaWallpaperInstalled = true;
        observePlayer(window.appYaDesktop, document, navigator.mediaSession);
    }
})();
