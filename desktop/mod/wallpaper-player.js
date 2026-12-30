"use strict";

(() => {
    const dom = typeof module !== "undefined" && module.exports
        ? require("../../js/sites/yandex/player-dom.js") : globalThis.appYaYandexDom;
    const timing = typeof module !== "undefined" && module.exports
        ? require("./lyrics-timing.js") : globalThis.appYaLyricTiming;
    const local = typeof module !== "undefined" && module.exports
        ? require("./lyrics-local.js") : globalThis.appYaLocalLyrics;
    const lyricText = typeof module !== "undefined" && module.exports
        ? require("./lyrics-text.js") : globalThis.appYaLyricText;
    const start = typeof module !== "undefined" && module.exports
        ? require("./lyrics-start.js") : globalThis.appYaLyricsStart;
    const queueOf = player => player.queueController?.state?.queueState || player.state?.queueState;

    // The progress and queue providers can be separate ancestors in the player.
    function modelFromNode(node, player) {
        function remember(value) {
            if (value?.state?.queueState) player.queueController = value;
            if (!value?.state?.playerState?.progress && (!value?.state?.queueState ||
                player.state?.playerState?.progress)) return;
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
            if (player.root && player.state?.playerState?.progress && queueOf(player)) break;
        }
        return player.root;
    }

    function findPlayerModel(doc, player = {}) {
        const bar = doc.querySelector(dom.playerSelector);
        const model = modelFromNode(bar, player);
        if (model && queueOf(player)) return model;
        for (const node of doc.querySelectorAll?.("body > div, main") || []) {
            const root = modelFromNode(node, player);
            if (root && queueOf(player)) return root;
        }
        return player.root || null;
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
        const length = order?.length ?? items.length;
        const entityAt = position => items[order ? order[position] : position]?.entity;
        // Removing a song can mark the entry hidden without changing queue.index
        // or even order. Count visible entries in playback order, just like PlayQueue.
        return (offset, withData = false) => {
            if (!offset) return withData ? entityAt(index)?.data : entityAt(index)?.data?.meta;
            const step = Math.sign(offset);
            let remaining = Math.abs(offset);
            for (let i = index + step; i >= 0 && i < length; i += step) {
                const entity = entityAt(i);
                const meta = entity?.data?.meta;
                if (!meta || entity.hidden || meta.isHiddenFromSonataQueue || meta.id == null ||
                    typeof meta.title !== "string" || !meta.title.trim()) continue;
                if (--remaining === 0) return withData ? entity.data : meta;
            }
        };
    }

    // A file object already associated with this item can be decoded by
    // the isolated preload. Never guess a detached element by duration alone.
    function localRecording(element, track, requireId = false) {
        const id = element?.trackId ?? element?.dataset?.trackId;
        if ((id != null || requireId) && String(id) !== track.id) return null;
        const src = element?.currentSrc;
        return !element?.mediaKeys && element?.readyState >= 1 &&
            Math.abs(element.duration - track.duration) <= 1.5 &&
            /^blob:(?:music-application:\/\/desktop|null)\/[\da-f-]{36}$/i.test(src) ? src : null;
    }

    function readQueue(queue, id, library, wave = false, previous, at = queueCursor(queue)) {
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
            if (!meta) continue;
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

    function getLyrics(root, requested, previous = null, refresh) {
        const meta = root?.sonataState?.entityMeta;
        if (!meta) return null;
        const load = action => {
            requested.inFlight = (requested.inFlight || 0) + 1;
            const done = () => {
                requested.inFlight--;
                refresh?.();
            };
            try { Promise.resolve(action()).then(done, done).catch(() => {}); }
            catch { queueMicrotask(done); }
        };
        const matches = model => model.currentTrackId != null && String(model.currentTrackId) === String(meta.id);
        const sync = root.fullscreenPlayer?.syncLyrics;
        if (sync && matches(sync) && sync.isResolved && sync.lines?.length) {
            const lines = lyricText.fromFirstPhrase(sync.lines.filter(line => Number.isFinite(line?.fromSec) && line.fromSec >= 0 &&
                typeof line.text === "string" && line.text.trim())
                .map(({ text, fromSec }) => ({ text, fromSec }))
                .sort((a, b) => a.fromSec - b.fromSec));
            if (lines.length) return { lines };
        }
        // A failed request clears currentTrackId. Retry once without polling the service.
        if (meta.isSyncLyricsAvailable && sync?.getData && !sync.isLoading &&
            (!matches(sync) || sync.isRejected) &&
            (!requested.sync || (requested.sync === 1 && Date.now() >= requested.retryAt))) {
            requested.sync = (requested.sync || 0) + 1;
            requested.retryAt = Date.now() + 5000;
            load(() => sync.getData(meta.id));
        }
        // Plain text is provisional. Keep it visible until timecodes arrive.
        if (previous) return previous;
        const plain = root.trackLyrics;
        if (!plain) return null;
        if (matches(plain) && plain.isResolved && typeof plain.lyrics === "string" && plain.lyrics.trim()) {
            return { text: plain.lyrics };
        }
        if (!meta.isLyricsAvailable) return null;
        // Do not issue two native requests for the same track. A sync
        // request left over from a different track need not delay plain text.
        const waitingForSync = meta.isSyncLyricsAvailable && sync?.isLoading;
        const retry = plain.isRejected && requested.plain === 1 && Date.now() >= requested.plainRetryAt;
        if (!requested.inFlight && !waitingForSync && !plain.isLoading && !plain.modal?.isOpened &&
            (!requested.plain || retry) && !matches(plain) && typeof plain.getLyrics === "function") {
            requested.plain = (requested.plain || 0) + 1;
            requested.plainRetryAt = Date.now() + 5000;
            load(() => plain.getLyrics(meta.id));
        }
        return null;
    }

    // Most tracks expose the existing WebAudio graph. A plain media element
    // can still supply an output-only stream. Share it with the spectrum so
    // enabling both features doesn't start two captures or attach any output.
    function createPlaybackSource() {
        let capture, retryAt = 0;
        function close() {
            if (!capture) return;
            for (const track of capture.stream.getTracks()) track.stop();
            capture.context?.close().catch(() => {});
            capture = null;
        }
        function resolve(audio, active) {
            const raw = active && audio?.__appYaSourceNode;
            const mixed = active && globalThis.appYaEqualizer?.getPlaybackOutput?.(audio);
            if (!active || raw || mixed || !audio?.captureStream || !globalThis.AudioContext || audio.readyState < 2) {
                close();
                return { vocal: raw || mixed, levels: mixed || raw };
            }
            if (capture?.audio !== audio || !capture.stream.active) {
                close();
                if (Date.now() < retryAt) return {};
                try {
                    const stream = audio.captureStream();
                    capture = { audio, stream };
                    if (!stream.getAudioTracks().length) {
                        close();
                        retryAt = Date.now() + 1000;
                        return {};
                    }
                    const context = capture.context = new AudioContext();
                    capture.node = context.createMediaStreamSource(stream);
                    if (context.state === "suspended") context.resume().catch(() => {});
                } catch {
                    close();
                    retryAt = Date.now() + 5000;
                    return {};
                }
            }
            return { vocal: capture.node, levels: capture.node };
        }
        return { resolve, close };
    }

    function createSpectrum(bridge) {
        let source, analyser, bins, edges, lastLevels, timer, id;
        function disconnect() {
            clearInterval(timer);
            timer = null;
            if (source && source.context.state !== "closed") {
                // The player can disconnect all outputs before switching sources.
                try { source.disconnect(analyser); } catch { }
            }
            source = analyser = bins = lastLevels = null;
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

        return (track, next) => {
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
        const playback = createPlaybackSource();
        const sample = timing.createSampler?.(bridge, () => { if (timer) update(); });
        const analyzeLocal = local?.createLocalAnalyzer(bridge, target => {
            if (target === current?.lookup?.draft || target === current?.plainTiming || target === current?.nativeTiming)
                queueMicrotask(() => { if (timer) update(); });
        });
        const drafts = new Map();
        const imports = new Map();
        const deepResults = new Map();
        let deepJob, deepMode = "manual";
        const metadataFor = ({ id, title, artist, duration }) => ({ id, title, artist, duration });
        function rememberDeep(key, value) {
            deepResults.delete(key);
            if (deepResults.size >= 12) deepResults.delete(deepResults.keys().next().value);
            deepResults.set(key, value);
        }
        function cancelDeep() {
            if (!deepJob) return;
            deepJob = null;
            bridge.cancelDeepLyrics?.()?.catch?.(() => {});
        }
        const upcoming = new Map();
        const audioPrefetch = new Map();
        let nextQueueCheck = 0, nextDiscovery = 0;
        let voice = false, accurate = false;
        const player = {};
        function prefetchAudio(metadata) {
            if (!voice || !bridge.prefetchLyricsAudio || !metadata?.id) return;
            const id = String(metadata.id);
            const now = Date.now();
            const last = audioPrefetch.get(id);
            if (last != null && now - last < 300000) return;
            audioPrefetch.set(id, now);
            if (audioPrefetch.size > 32) audioPrefetch.delete(audioPrefetch.keys().next().value);
            Promise.resolve(bridge.prefetchLyricsAudio({ id, title: metadata.title,
                artist: metadata.artist, duration: metadata.duration }))
                .then(ok => { if (ok === false) audioPrefetch.set(id, Date.now() - 270000); })
                .catch(() => { audioPrefetch.set(id, Date.now() - 270000); });
        }
        async function seekTrack(id, position, line) {
            const owner = current;
            const active = () => current === owner && owner?.id === id &&
                String(player.root?.sonataState?.entityMeta?.id) === id;
            if (!active() || !Number.isFinite(position)) return false;
            const duration = previous?.id === id && previous.duration;
            position = Math.max(0, Math.min(position, duration > 0 ? duration - .01 : Infinity));
            if (player.controller?.setProgress) {
                if (await player.controller.setProgress(position) === false) return false;
            } else {
                const element = player.state?.currentMediaPlayer?.value?.currentAudioElement?.value || audio;
                if (!element || !Number.isFinite(element.duration)) return false;
                element.currentTime = position;
            }
            if (!active()) return false;
            (current.plainTiming || current.lookup?.timing)?.preview(line);
            if (timer) update(true);
            return true;
        }
        bridge.onWallpaperSeek?.(({ id, index }) => {
            if (!timer || !demand.lyrics || current?.id !== id || !Number.isInteger(index)) return;
            const row = current.display?.lines?.[index];
            if (Number.isFinite(row?.fromSec)) seekTrack(id, row.fromSec + .01, index).catch(() => {});
        });
        const showLyrics = typeof bridge.lookupLyrics === "function"
            ? globalThis.appYaCreateLyricsPanel?.(doc, {
                fullscreen: () => player.root?.fullscreenPlayer,
                modelProgress: bridge.lyricsModelProgress,
                chooseAudio: bridge.chooseLyricsAudio && (async ({ id, duration }) => {
                    if (!voice || current?.id !== id) return "cancelled";
                    const result = await bridge.chooseLyricsAudio(id, duration);
                    if (!voice || current?.id !== id) return "cancelled";
                    if (result === "ready") audioReady(id);
                    return result;
                }),
                seek: seekTrack,
            }) : null;
        let external = false;
        let lastScreens = [];
        let reactive = true;
        bridge.onWallpaperSpectrum?.((active) => {
            reactive = active;
            if (!reactive) spectrum(null);
        });
        let demand = {};
        let resumeRequest = 0;
        let timer;
        let current;
        let audio;
        let prepareFirst = true;
        const gate = start?.createStartGate((owner, element) => current === owner &&
            String(player.root?.sonataState?.entityMeta?.id) === owner.id &&
            (player.state?.currentMediaPlayer?.value?.currentAudioElement?.value || audio) === element);
        let previous;
        let coverTimer, lastCover;
        let missingTrack;
        let progress;
        let unsubscribe;
        let watchedQueue;
        let removeQueueListeners = [];
        let queueUpdatePending = false;
        function followQueue(queue) {
            if (watchedQueue === queue) return;
            for (const remove of removeQueueListeners) remove();
            removeQueueListeners = [];
            watchedQueue = queue;
            if (!queue) return;
            const changed = () => {
                if (queueUpdatePending || watchedQueue !== queue) return;
                queueUpdatePending = true;
                // One edit can change the entity list, playback order and index together.
                queueMicrotask(() => {
                    queueUpdatePending = false;
                    if (timer && watchedQueue) update();
                });
            };
            for (const field of ["entityList", "order", "index", "shuffle", "prevIndex", "nextIndex"]) {
                const remove = queue[field]?.onChange?.(changed);
                if (typeof remove === "function") removeQueueListeners.push(remove);
            }
        }
        let watchedAudio, watchedPlayer, watchedElement;
        let removePlayerListener, removeElementListener;
        function followTransport(next) {
            // The player may swap detached audio elements before publishing
            // its first progress event for a new track.
            const changed = () => {
                if (timer && demand.auto) update();
            };
            if (watchedPlayer !== next) {
                removePlayerListener?.();
                watchedPlayer = next;
                removePlayerListener = next?.onChange?.(changed);
            }
            const field = next?.value?.currentAudioElement;
            if (watchedElement !== field) {
                removeElementListener?.();
                watchedElement = field;
                removeElementListener = field?.onChange?.(changed);
            }
            return field?.value;
        }
        const onSeek = () => update(true);
        // A minimized Chromium window may throttle intervals to one per second,
        // longer than the analyser buffer. Use the playing element's clock too.
        const onMediaTime = () => {
            if (doc.hidden && sample?.active()) update();
        };
        function followAudio(next) {
            if (next === watchedAudio) return;
            for (const event of ["seeking", "seeked"]) {
                watchedAudio?.removeEventListener?.(event, onSeek);
                next?.addEventListener?.(event, onSeek);
            }
            watchedAudio?.removeEventListener?.("timeupdate", onMediaTime);
            next?.addEventListener?.("timeupdate", onMediaTime);
            // Detached Sonata elements do not bubble events to the document.
            for (const event of ["play", "playing"]) {
                watchedAudio?.removeEventListener?.(event, onPlay);
                next?.addEventListener?.(event, onPlay);
            }
            watchedAudio = next;
        }
        function audioReady(id) {
            if (!voice) return;
            if (current?.id === id) current.localReady = true;
            for (const lookup of [current?.lookup, ...upcoming.values()]) {
                if (lookup?.track.id !== id || !activeLookup(lookup)) continue;
                if (lookup.noAudio) lookup.noAudio = lookup.attempted = false;
                if (lookup.draft) local.resetFile(lookup.draft);
                prepare(lookup);
            }
            if (current?.id === id && current.plainTiming) {
                local.resetFile(current.plainTiming);
                if (timer) update();
            }
            if (current?.id === id && current.lyrics?.lines) {
                if (current.nativeTiming) local.resetFile(current.nativeTiming);
                if (timer) update();
            }
        }
        const unsubscribeAudio = bridge.onLyricsAudioReady?.(audioReady);
        doc.defaultView?.addEventListener?.("pagehide", () => {
            gate?.release(false);
            external = voice = false;
            cancelDeep();
            deepResults.clear();
            current = null;
            upcoming.clear();
            drafts.clear();
            imports.clear();
            unsubscribeAudio?.();
            showLyrics?.(null, null);
            sample?.();
            spectrum(null);
            playback.close();
            followAudio(null);
            followTransport(null);
            followQueue(null);
            followProgress(null);
            clearInterval(timer);
            clearInterval(coverTimer);
            timer = coverTimer = null;
        });
        function followProgress(next) {
            if (next === progress) return;
            unsubscribe?.();
            progress = next;
            unsubscribe = next?.onChange?.(() => {
                if (!timer || !previous) return;
                const id = player.root?.sonataState?.entityMeta?.id;
                if (demand.auto && id != null && String(id) !== current?.id) return update();
                const position = next.value?.position;
                // Regular playback is interpolated in the view. Publish discontinuities
                // immediately instead of waiting for the next metadata poll.
                if (Number.isFinite(position) && position !== previous.position &&
                    (!previous.playing || position < previous.position || position - previous.position > 1)) update();
            });
        }
        const onPlay = event => {
            audio = event.target;
            // Starting a track must not wait for the 250 ms fallback clock,
            // which Chromium can throttle further in a minimized window.
            if (timer && demand.auto) update();
        };
        function versionOf(meta) {
            const label = typeof meta?.version === "string" ? meta.version : "";
            if (timing.needsConfirmation(label)) return { remix: true };
            return /\b(?:piano|acoustic)\b/i.test(label) ? { arrangement: true } : {};
        }
        const lyricsKey = ({ id, title, artist, duration }) => JSON.stringify([id, title, artist, Math.round(duration)]);
        function recordingKey(track, root) {
            // The queue reports milliseconds while the player may round to whole seconds.
            const duration = root?.sonataState?.entityMeta?.durationMs / 1000;
            return lyricsKey(Math.abs(duration - track.duration) <= 1.5 ? { ...track, duration } : track);
        }
        const queued = lookup => upcoming.get(lookup.key) === lookup;
        const activeLookup = lookup => external && (queued(lookup) || (lookup === current?.lookup && !current.lyrics));
        function createTiming(track, value, audit = false) {
            let storage;
            try { storage = doc.defaultView?.localStorage; } catch { }
            return timing.createTiming(track, value, storage, audit);
        }
        function draftFor(lookup, choice) {
            if (!choice && lookup.draft) return lookup.draft;
            const draft = (!choice && drafts.get(lookup.key)) || local.createTranscript(lookup.track, choice, lookup.profile);
            drafts.delete(lookup.key);
            drafts.set(lookup.key, draft);
            if (drafts.size > 8) drafts.delete(drafts.keys().next().value);
            lookup.draft = draft;
            return draft;
        }
        async function startDeep(lookup, background) {
            const { key, track, draft } = lookup;
            const { id, title, artist, duration } = track;
            lookup.attempted = true;
            const job = deepJob = { key, title, background, lookup, progress: { caption: "Открываю запись…" } };
            lookup.deepError = null;
            const first = (draft?.value || draft?.preview)?.lines?.[0]?.fromSec;
            const language = draft?.selection && draft.selection !== "auto" ? draft.selection :
                draft?.detected || track.vocalLanguage || undefined;
            if (timer) update();
            try {
                const value = await bridge.deepLyrics({ id, title, artist, duration, language, first, background,
                    blob: current?.lookup === lookup ? current.blob : lookup.blob },
                    status => { if (deepJob === job) job.progress = status; });
                if (deepJob !== job || !voice) return;
                if (value?.deferred) {
                    lookup.retryAt = Date.now() + 30000;
                    lookup.attempted = false;
                    return;
                }
                if (!value) {
                    lookup.noAudio = background;
                    return;
                }
                if (!value.lines?.length) {
                    lookup.deepError = value.error || "Не удалось разобрать вокал";
                    return;
                }
                // A slow CPU job may finish several songs later. Keep its
                // result only for this recording and never seek on arrival.
                if (!deepResults.get(key)?.edited) rememberDeep(key, value);
                if (value.unsaved) lookup.deepError = "Текст готов, но не сохранён";
            } catch {
                if (deepJob === job) lookup.deepError = "Не удалось обработать запись";
            } finally {
                if (deepJob === job) {
                    deepJob = null;
                    if (timer) update();
                }
            }
        }
        function considerDeep(lookup) {
            if (!voice || deepMode === "manual" || !lookup.deep || deepJob || !activeLookup(lookup) ||
                lookup.result || lookup.nativeOnly || !lookup.settled || lookup.instrumental || lookup.pending ||
                lookup.attempted || lookup.retryAt > Date.now() || lookup.track.duration > 600 ||
                !/^\d{1,20}$/.test(lookup.track.id) || deepResults.has(lookup.key)) return;
            const draft = lookup.draft;
            if (queued(lookup)) {
                if (deepMode !== "max" || !current?.track?.playing || current.lookup?.pending) return;
                const now = current.lookup;
                if (now && !now.attempted && !now.result && !now.instrumental && !deepResults.has(now.key) &&
                    now.track.duration <= 600 && !now.retryAt) return;
            } else if (!lookup.track.playing) return;
            // Allow the lightweight detector to confirm a language, without
            // blocking on a silent intro or a failed lightweight model.
            lookup.readySince ??= Date.now();
            if (draft?.detect && !draft.detected && !draft.scanned && !draft.unavailable &&
                Date.now() - lookup.readySince < 10000) return;
            if (draft?.value?.lines?.length >= 4 && draft.value.lines.at(-1).fromSec > lookup.track.duration * .75 &&
                deepMode !== "max") return;
            startDeep(lookup, true);
        }
        function prepare(lookup) {
            if (voice && !lookup.result && deepResults.has(lookup.key)) {
                draftFor(lookup);
                return;
            }
            if (lookup.readingLibrary) return;
            if (bridge.savedLyrics && !lookup.instrumental && (!lookup.result || lookup.timing)) prefetchAudio(lookup.track);
            if (voice && lookup.started && !lookup.result && !lookup.instrumental && !lookup.nativeOnly) draftFor(lookup);
            considerDeep(lookup);
            if (!voice || !bridge.recognizeLyrics || !lookup.started || lookup.instrumental) return;
            if (lookup.pending && (lookup.settled || /(?:\binstrumental\b|инструментал|минусовка)/i.test(lookup.track.title))) return;
            if (lookup.result && !lookup.timing) return;
            const target = draftFor(lookup);
            target.autoListen = true;
            target.referencePending = lookup.nativeOnly === true;
            target.accurate = accurate;
            // Files can wait for the catalog. A live stream must keep the
            // intro in the passive tap even if the lookup is slow.
            target.awaitingLyrics = accurate && lookup.pending;
            if (target.awaitingLyrics) return;
            if (!lookup.pending) target.align(lookup.timing);
            if ((queued(lookup) || lookup.timing?.checkCues) && !target.complete) target.scanToEnd = true;
            target.updateProfile(lookup.profile);
            if (!lookup.warmed && !target.scanned && !target.complete && !lookup.timing?.checkCues) {
                // A paused startup or a queue entry with no file needs no
                // decoder process. Real files still start immediately below.
                if (bridge.warmLyrics && lookup.track.playing) {
                    lookup.warmed = true;
                    bridge.warmLyrics(target.language)?.catch(() => {});
                } else if (!bridge.warmLyrics && queued(lookup) && lookup.timing) {
                    lookup.warmed = true;
                    bridge.recognizeLyrics(null, target.language).catch(() => {});
                }
            }
            analyzeLocal(lookup.track, target, owner => voice && activeLookup(lookup) && lookup.draft === owner,
                current?.lookup === lookup ? current.blob : lookup.blob);
        }
        function applyLookup(lookup, value) {
            const { track } = lookup;
            lookup.readingLibrary = lookup.pending = false;
            lookup.started = lookup.settled = true;
            lookup.instrumental = value?.instrumental === true;
            lookup.guard = lookup.preview = false;
            lookup.result = lookup.timing = lookup.correction = null;
            if (value?.lines?.length) {
                if (lookup.checkVersion && !value.imported && !value.estimated && voice && bridge.recognizeLyrics)
                    value = { ...value, estimated: true, untimed: true };
                lookup.result = value;
                lookup.guard = !value.imported && (lookup.checkVersion ||
                    Boolean(value.estimated && !value.exactCredits && voice && bridge.recognizeLyrics));
                const audit = voice && prepareFirst && bridge.analyzeLyricsAudio && !value.imported && !lookup.guard;
                if (value.estimated || lookup.guard || audit) lookup.timing = createTiming(track, value, !!audit);
                else lookup.correction = createTiming(track, value);
            }
            // An imported LRC is authoritative, including during a pending search.
            if (lookup.instrumental || (lookup.result && !lookup.timing)) {
                lookup.draft = null;
                drafts.delete(lookup.key);
            }
            prepare(lookup);
        }
        function searchLyrics(lookup, retry = false) {
            if (!activeLookup(lookup) || lookup.pending || lookup.result) return;
            const saved = imports.get(lookup.key);
            if (saved) return applyLookup(lookup, saved);
            const { title, artist, duration } = lookup.track;
            if (!retry && voice && !lookup.checkedLibrary && (bridge.savedLyrics || deepResults.has(lookup.key))) {
                const revision = ++lookup.revision;
                lookup.checkedLibrary = lookup.readingLibrary = lookup.pending = lookup.started = true;
                const finish = value => {
                    if (lookup.revision !== revision || !activeLookup(lookup)) return;
                    lookup.pending = lookup.readingLibrary = false;
                    if (value?.lines?.length && voice) {
                        rememberDeep(lookup.key, value);
                        lookup.settled = true;
                        prepare(lookup);
                    } else searchLyrics(lookup);
                    if (timer && current?.lookup === lookup) update();
                };
                if (deepResults.has(lookup.key)) return finish(deepResults.get(lookup.key));
                Promise.resolve(bridge.savedLyrics(metadataFor(lookup.track))).then(finish, () => finish(null));
                return;
            }
            const reject = lookup.rejected;
            const revision = ++lookup.revision;
            lookup.started = lookup.pending = true;
            const complete = value => {
                if (lookup.revision !== revision || !activeLookup(lookup)) return;
                applyLookup(lookup, reject && value?.reference === reject ? null : value);
                if (timer && current?.lookup === lookup) update();
            };
            if (!artist) return applyLookup(lookup, null);
            const active = demand.auto && current?.track;
            const playing = active && { title: active.title, artist: active.artist, duration: active.duration };
            bridge.lookupLyrics({ title, artist, duration, ...(lookup.track.arrangement && { arrangement: true }),
                ...(retry && { retry: true }), ...(reject && { reject }) }, playing)
                .then(complete, () => complete(null));
            if (queued(lookup)) prepare(lookup);
        }
        function rejectText(lookup) {
            if (!activeLookup(lookup) || !lookup.result || lookup.pending) return;
            if (lookup.result.imported) imports.delete(lookup.key);
            else lookup.rejected = lookup.result.reference;
            lookup.result = lookup.timing = lookup.correction = null;
            lookup.guard = lookup.preview = false;
            lookup.draft?.align(null);
            searchLyrics(lookup, true);
            prepare(lookup);
        }
        function makeLookup(track, key, meta) {
            const lookup = {
                track, key, revision: 0, checkVersion: track.remix || timing.needsConfirmation(track.title),
                profile: meta?.artists?.[0], auto: true, manual: false,
            };
            lookup.diagnostics = async () => {
                const entries = await bridge.lyricsDiagnostics?.({ ...metadataFor(lookup.track),
                    arrangement: !!lookup.track.arrangement }) || [];
                const saved = deepResults.get(key);
                const whisper = deepJob?.key === key ? deepJob.progress.caption : lookup.deepError ||
                    (saved?.edited ? "Сохранены правки" : saved ? "Анализ завершён" : lookup.noAudio ?
                        "Нет записи" : lookup.retryAt > Date.now() ? "Ожидаю свободных ресурсов" : "Не запускался");
                return [
                    { source: "Яндекс Музыка", status: lookup.track.hasLyrics ? "Текст не получен" : "Текст отсутствует" },
                    ...entries,
                    ...(bridge.savedLyrics ? [{ source: "Библиотека", status: !voice ? "Отключена" : saved && !saved.unsaved && !lookup.deepError ?
                        "Сохранено" : lookup.readingLibrary ? "Проверяю" : "Нет записи" },
                    { source: "Whisper", status: whisper }] : []),
                ];
            };
            lookup.run = () => {
                if (current?.lookup !== lookup) return;
                lookup.deepError = null;
                lookup.auto = false;
                lookup.manual = true;
                if (lookup.draft && !lookup.result && !lookup.draft.alignment && !lookup.draft.value &&
                    lookup.draft.scanned) local.resetFile(lookup.draft);
                searchLyrics(lookup, true);
                prepare(lookup);
                if (timer) update();
            };
            lookup.reject = () => {
                if (current?.lookup !== lookup) return;
                rejectText(lookup);
                if (timer) update();
            };
            lookup.showCandidate = () => {
                if (current?.lookup !== lookup || !lookup.result) return;
                lookup.preview = true;
                if (timer) update();
            };
            lookup.chooseLanguage = choice => {
                if (!voice || !lookup.draft || lookup !== current?.lookup || lookup.instrumental ||
                    lookup.draft.selection === choice || (choice !== "auto" && !local.supports(choice))) return;
                // Change the owner first. Late windows from the old model are
                // discarded even when the previous decoder has not returned yet.
                if (deepJob?.key === key) cancelDeep();
                deepResults.delete(key);
                lookup.attempted = false;
                lookup.readySince = Date.now();
                lookup.deepError = null;
                draftFor(lookup, choice);
                if (timer) update();
            };
            const ownsTrack = () => external && current?.lookup === lookup && !current.lyrics;
            if (bridge.deepLyrics) lookup.deep = () => {
                if (!ownsTrack() || !voice) return;
                if (deepJob?.key === key) {
                    cancelDeep();
                    if (timer) update();
                } else if (!deepJob && lookup.canDeep) return startDeep(lookup, false);
            };
            if (bridge.openLyricsSource) lookup.openSource = source => {
                if (ownsTrack()) return bridge.openLyricsSource({ title: track.title, artist: track.artist }, source);
            };
            async function importLyrics(text) {
                if (!ownsTrack()) return null;
                const { title, artist, duration } = lookup.track;
                const value = await bridge.importLyrics({ title, artist, duration }, text);
                if (!ownsTrack() || value == null) return null;
                if (!value.imported || !value.lines?.length) return false;
                lookup.revision++;
                imports.delete(key);
                if (imports.size >= 16) imports.delete(imports.keys().next().value);
                imports.set(key, value);
                applyLookup(lookup, value);
                if (timer) update();
                return true;
            }
            if (bridge.importLyrics) {
                lookup.importFile = () => importLyrics();
                lookup.importText = text => typeof text === "string" && importLyrics(text);
            }
            return lookup;
        }
        function getCursor() {
            // The root store may mount before the queue controller.
            if (!queueOf(player) && Date.now() >= nextQueueCheck) {
                nextQueueCheck = Date.now() + 2000;
                findPlayerModel(doc, player);
            }
            const queue = queueOf(player);
            if (timer) followQueue(queue);
            return queueCursor(queue);
        }
        function prefetch(track, at) {
            if (!external) return;
            if (!at || String(at(0)?.id) !== track.id) {
                // The queue index can advance just before the player publishes
                // the new track. Preserve its in-flight read during the handoff.
                const id = String(at?.(0)?.id);
                if (![...upcoming.values()].some(lookup => lookup.track.id === id)) upcoming.clear();
                return;
            }
            // Radio commits one recommendation. For a fixed queue use the
            // remaining seven slots in the eight-track transcript cache.
            const limit = demand.auto && !isWave(player.root?.sonataState, player.state) ? 7 : 1;
            const entries = new Map();
            for (let offset = 1; offset <= limit; offset++) {
                const data = at(offset, true);
                const next = data?.meta;
                if (!next) break;
                const title = next.title, duration = next.durationMs / 1000;
                const artist = next.artists?.map(item => item.name).join(", ") || "";
                const nativeOnly = !!(next.isLyricsAvailable || next.isSyncLyricsAvailable);
                if (!next.id || String(next.id) === track.id ||
                    (nativeOnly && !(demand.auto && bridge.analyzeLyricsAudio)) || (!demand.auto && !artist) ||
                    !title || !Number.isFinite(duration) || duration <= 0) continue;
                const metadata = { id: String(next.id), title, artist, duration, ...versionOf(next) };
                const element = data.audioElement?.value ?? data.audioElement;
                const blob = localRecording(element, metadata) || (offset === 1 ?
                    localRecording(player.state?.currentMediaPlayer?.value?.nextAudioElement?.value, metadata, true) : null);
                if (next.isSyncLyricsAvailable && !(prepareFirst && blob)) continue;
                if (!bridge.savedLyrics || nativeOnly) prefetchAudio(metadata);
                entries.set(lyricsKey(metadata), { metadata, next, nativeOnly, blob });
            }
            const first = entries.keys().next().value;
            for (const [key, lookup] of upcoming) {
                // A new immediate successor takes priority over any unfinished
                // background scan. Its previous owner will ignore late replies.
                if (entries.get(key)?.nativeOnly !== lookup.nativeOnly ||
                    (key !== first && !upcoming.has(first) && lookup.draft?.offline))
                    upcoming.delete(key);
            }
            // Always start the next song immediately. Farther entries advance
            // one at a time, after all closer scans have released the decoder.
            for (const [key, { metadata, next, nativeOnly, blob }] of entries) {
                let lookup = upcoming.get(key);
                if (!lookup) {
                    if (key !== first && Date.now() < nextDiscovery) return;
                    lookup = makeLookup(metadata, key, next);
                    lookup.nativeOnly = nativeOnly;
                    lookup.blob = blob;
                    upcoming.set(key, lookup);
                    nextDiscovery = Date.now() + 1000;
                    if (nativeOnly) {
                        // Do not change the player's active lyric model for
                        // a future track. Collect word times locally instead.
                        lookup.started = true;
                        prepare(lookup);
                    } else searchLyrics(lookup);
                    return;
                }
                const newRecording = blob && lookup.blob !== blob;
                lookup.blob = blob;
                if (key === first || newRecording) prepare(lookup);
                else if (deepMode === "max") considerDeep(lookup);
                if (lookup.pending || lookup.draft?.offline) return;
            }
        }

        function resolveLyrics(track, root) {
            if (!demand.lyrics && !demand.client && !demand.auto) return null;
            // Read the player's own text even while the client is minimized.
            // Native timecodes take priority over plain words or a fallback
            // already in flight. Refresh immediately when a loader settles.
            const sync = root?.fullscreenPlayer?.syncLyrics;
            const native = sync?.isResolved && String(sync.currentTrackId) === track.id && sync.lines;
            if (!current.lyrics?.lines || (native && (current.native !== native ||
                current.nativeFirst !== native[0]?.fromSec || current.nativeLength !== native.length))) {
                const owner = current;
                current.lyrics = getLyrics(root, current.requested, current.lyrics, () => {
                    if (timer && current === owner) update();
                });
                current.native = native;
                current.nativeFirst = native?.[0]?.fromSec;
                current.nativeLength = native?.length;
            }
            if (current.lyrics) current.lookup = null;
            if (voice && prepareFirst && current.lyrics?.lines && (current.blob || current.localReady) &&
                track.duration > 0 && !track.remix) {
                // Keep native words and cues. A local copy can audit a
                // consistent offset without contacting an external catalog.
                if (current.audited !== current.lyrics) {
                    current.audited = current.lyrics;
                    current.nativeTiming = createTiming(track, current.lyrics, true);
                    drafts.get(recordingKey(track, root))?.align(current.nativeTiming);
                }
                analyzeLocal(track, current.nativeTiming, owner => voice && prepareFirst &&
                    current?.nativeTiming === owner && current.audited === current.lyrics, current.blob);
                return current.nativeTiming.at(track.position);
            }
            if (current.lyrics?.text && ((external && demand.lyrics) || demand.auto || demand.client || demand.interactive ||
                lyricText.hasArmenian(current.lyrics.text)) && track.duration > 0) {
                if (!current.plain || current.plainDuration !== track.duration) {
                    const lines = lyricText.estimatedLines(current.lyrics.text, track.duration);
                    if (!lines.length) return current.lyrics;
                    current.plainTiming = null;
                    current.plainDuration = track.duration;
                    // Relative spacing is only a guide for alignment. A
                    // provisional first line at t=0 must not start playback.
                    current.plain = { lines, estimated: true, untimed: true, provider: "Яндекс Музыка" };
                }
                if (root?.sonataState?.entityMeta?.isSyncLyricsAvailable && sync?.isLoading) return current.plain;
                if (!current.plainTiming) {
                    current.plainTiming = createTiming(track, current.plain);
                    // A prepared transcript is timing evidence only. Display
                    // the player's wording unchanged, even if no word matched.
                    if (voice) drafts.get(recordingKey(track, root))?.align(current.plainTiming);
                }
                if (voice) analyzeLocal(track, current.plainTiming,
                    owner => voice && current?.plainTiming === owner && !!current.lyrics?.text, current.blob);
                return current.plainTiming.at(track.position);
            }
            if (current.lyrics || !external) return current.lyrics || null;
            if (!track.title || (!track.artist && !demand.auto) || !(track.duration > 0)) return null;
            const key = recordingKey(track, root);
            if (track.hasLyrics && !current.lookup?.started) {
                // An advertised lyric needs no second search button. Only
                // fall back on failure or if the native model never answers.
                const meta = root?.sonataState?.entityMeta;
                const plain = root?.trackLyrics;
                const waitingFor = model => !model?.isRejected &&
                    !(model?.isResolved && String(model.currentTrackId) === track.id);
                const waiting = (meta?.isSyncLyricsAvailable && waitingFor(sync)) ||
                    (meta?.isLyricsAvailable && waitingFor(plain));
                current.requested.deadline ??= Date.now() + 2500;
                if ((current.requested.inFlight || waiting) && Date.now() < current.requested.deadline) {
                    // A native availability flag is sometimes stale. Keep the
                    // first live samples through the native and external lookups.
                    if (voice && accurate && !upcoming.has(key)) {
                        if (current.lookup?.key !== key) current.lookup = makeLookup(track, key, root?.sonataState?.entityMeta);
                        const draft = draftFor(current.lookup);
                        draft.accurate = draft.autoListen = draft.awaitingLyrics = true;
                    }
                    return null;
                }
            }
            if (current.lookup?.key !== key) {
                if (upcoming.has(key) && !upcoming.get(key).nativeOnly) {
                    // Transfer the full job, including an in-flight ASR window and any marks.
                    current.lookup = upcoming.get(key);
                    upcoming.delete(key);
                } else current.lookup = makeLookup(track, key, root?.sonataState?.entityMeta);
            }
            const lookup = current.lookup;
            lookup.track = track;
            lookup.deepRunning = deepJob?.key === key;
            lookup.canDeep = voice && !!lookup.deep && (lookup.deepRunning || (!deepJob && !deepResults.get(key)?.edited && !lookup.result && !lookup.pending &&
                track.duration <= 600 && /^\d{1,20}$/.test(track.id)));
            lookup.deepStatus = deepJob ? (deepJob.key === key ? deepJob.progress :
                { caption: "Анализ в фоне", detail: deepJob.title }) :
                voice && !lookup.result && lookup.deepError ? { caption: lookup.deepError } : null;
            const known = current.info?.artist || root?.artist?.meta?.artist;
            if (track.artistId != null && String(known?.id) === String(track.artistId) && known.description)
                lookup.profile = known;
            if (!lookup.started) searchLyrics(lookup);
            prepare(lookup);
            // High-risk releases stay private until a real phrase or a saved
            // anchor agrees. Never substitute decoder guesses for the catalog.
            if (lookup.guard && lookup.timing?.mismatch && !lookup.preview && !lookup.autoSkipped) {
                lookup.autoSkipped = true;
                rejectText(lookup);
            }
            lookup.unverified = !!(lookup.guard && !lookup.timing?.verified && !lookup.preview);
            if (lookup.result && !lookup.unverified)
                return (lookup.timing || lookup.correction)?.at(track.position) || lookup.result;
            if (!voice || !lookup.settled || lookup.result || lookup.instrumental) return null;
            return deepResults.get(key) || lookup.draft?.value || lookup.draft?.preview || null;
        }
        function refreshLyrics() {
            if (current) current.refreshLyrics = true;
            update();
        }
        function update(seek = false) {
            try {
                const root = player.root || findPlayerModel(doc, player);
                followProgress(player.state?.playerState?.progress);
                const activeAudio = followTransport(player.state?.currentMediaPlayer);
                const element = activeAudio || (audio?.paused ? null : audio);
                followAudio(activeAudio || audio);
                const track = readTrack(root, media, element, player.state);
                if (!track) {
                    gate?.release(false);
                    sample?.();
                    spectrum(null);
                    playback.close();
                    if (!current) return;
                    // The player briefly clears its metadata on remount. Keep
                    // the screen, lookup and any pending reveal until we have
                    // a full snapshot again. Only stop a genuinely idle player.
                    if (!missingTrack) {
                        missingTrack = { since: Date.now() };
                        return;
                    }
                    if (demand.wallpaper && !missingTrack.notified) {
                        bridge.sendWallpaper(null);
                        missingTrack.notified = true;
                        previous = null;
                    }
                    if (Date.now() - missingTrack.since < 3000) return;
                    showLyrics?.(null, null);
                    current = previous = null;
                    upcoming.clear();
                    return;
                }
                missingTrack = null;
                // Sonata can publish the next song and its plain lyrics while
                // the outgoing element still reports the previous song's time.
                // Never feed that element to the new track's clock or decoder.
                const hasProgress = Number.isFinite(player.state?.playerState?.progress?.value?.position);
                const staleAudio = hasProgress && Number.isFinite(activeAudio?.currentTime) &&
                    Math.abs(activeAudio.currentTime - track.position) > Math.max(1, track.speed);
                const nativeClock = hasProgress && (staleAudio ||
                    (root?.sonataState?.entityMeta?.isSyncLyricsAvailable ||
                    String(root?.fullscreenPlayer?.syncLyrics?.currentTrackId) === track.id));
                if (staleAudio) track.speed = root?.sonataState?.speed || 1;
                if (!staleAudio && Number.isFinite(activeAudio?.currentTime) && (seek || activeAudio.readyState >= 1)) {
                    if (!nativeClock) track.position = activeAudio.currentTime;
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
                // Only use a matching, ready element. Keep its object URL out
                // of the wallpaper, external text queries and saved settings.
                current.blob = !staleAudio ? localRecording(activeAudio || audio, track, !activeAudio) : null;
                Object.assign(track, versionOf(root?.sonataState?.entityMeta));
                current.track = track;
                if (voice && !staleAudio && bridge.prefetchLyricsAudio && (!bridge.savedLyrics || track.hasLyrics))
                    prefetchAudio({ id: track.id, title: track.title, artist: track.artist, duration: track.duration });
                const nextLyrics = resolveLyrics(track, root);
                // Recognition and queue preparation keep running on pause. Hold
                // the visible snapshot (including its editor) until playback
                // resumes. An explicit import or correction is still immediate.
                if (track.playing || track.position > 0) current.played = true;
                const hold = !track.playing && current.raw?.lines?.length && !current.refreshLyrics &&
                    (current.played || !current.lyrics) &&
                    !current.waitingText && !nextLyrics?.imported && !nextLyrics?.edited &&
                    (current.raw.generated || nextLyrics?.generated || nextLyrics?.adjusted === "voice");
                current.refreshLyrics = false;
                const raw = hold ? current.raw : nextLyrics;
                if (current.raw !== raw) {
                    current.raw = raw;
                    current.display = lyricText.addReadings(raw);
                }
                const resolved = current.display;
                if (resolved?.generated && current.lookup && current.generatedTiming?.value !== raw) {
                    const { key } = current.lookup, metadata = metadataFor(track);
                    current.generatedTiming = timing.createGeneratedTiming(raw, track.duration, value => {
                        rememberDeep(key, value);
                        if (deepJob?.key === key) cancelDeep();
                        Promise.resolve(bridge.saveLyrics?.(metadata, value)).catch(() => false).then(saved => {
                            if (current?.lookup?.key !== key || deepResults.get(key) !== value) return;
                            current.lookup.deepError = saved ? null : "Правки не сохранены на диск";
                            if (timer) update();
                        });
                    }, bridge.exportLyrics && (value => bridge.exportLyrics(metadata, value)));
                }
                const alignment = hold ? current.displayTiming : !resolved?.lines ? null : resolved.generated ? current.generatedTiming : current.lyrics
                    ? (resolved.estimated ? current.plainTiming : voice && prepareFirst && current.audited === current.lyrics
                        ? current.nativeTiming : null) : current.lookup?.timing || current.lookup?.correction;
                current.displayTiming = alignment;
                const cached = voice && nextLyrics && nextLyrics === deepResults.get(current.lookup?.key);
                const target = current.lyrics ? (hold ? current.nativeTiming || current.plainTiming : alignment) :
                    cached ? null : current.lookup?.draft;
                const hasText = !!current.lyrics || !!current.lookup?.result || !!current.lookup?.draft?.value ||
                    !!current.lookup?.draft?.alignment;
                // A song without any text keeps playing normally until the user
                // asks to find lyrics. Timing for already found text can still
                // be prepared before the first line is heard.
                gate?.update(current, staleAudio ? null : activeAudio || audio, hasText ? target : null,
                    voice && prepareFirst, seek);
                if (current.waitingText || (hasText && target?.preparing)) {
                    track.position = 0;
                    track.playing = false;
                }
                const listening = voice && !staleAudio && local.needsLive(target, track.position);
                const source = playback.resolve(element, track.playing && (listening || (demand.wallpaper && reactive)));
                sample?.(track, element, listening ? target : null, track.speed, source.vocal);
                if (target) target.listening = sample?.active();
                if (alignment) alignment.listening = sample?.active();
                const at = demand.queue || external ? getCursor() : null;
                if (!demand.queue && !external) followQueue(null);
                prefetch(track, at);
                if (demand.client) {
                    const search = !track.hasLyrics || current.lookup?.started ? current.lookup : null;
                    showLyrics(track, resolved?.provider || resolved?.hasReadings ? resolved : null,
                        alignment, refreshLyrics, nativeClock ? null : activeAudio, search, resolved, voice ? target : null);
                }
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
                const waitingSince = demand.queue && wave && at && String(at(0)?.id) !== track.id
                    ? previous?.waitingSince ?? Date.now() : null;
                // Allow a short handoff when the queue lags behind the media
                // clock. An invalid cursor must not retain removed neighbors.
                const handoff = waitingSince != null && Date.now() - waitingSince >= 750 ? null : previous;
                const queue = demand.queue ? readQueue(queueOf(player), track.id, root?.library, wave, handoff, at) : undefined;
                const queueKey = queue && JSON.stringify(queue);
                const changed = !!resumeRequest || !previous || previous.id !== track.id ||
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
                previous = { ...track, lyrics, queueKey, wave, neighbors: queue, waitingSince };
                if (reactive) spectrum(track, source.levels);
            } catch (error) {
                sample?.();
                spectrum(null);
                playback.close();
                console.warn("[AppYa/wallpaper]", error.message);
                player.root = player.state = player.queueController = null;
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
                if (state?.entityMeta?.id) prefetch({ id: String(state.entityMeta.id) }, getCursor());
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
            // Minimizing is not a close gesture. Keep the dialog, its reading
            // preference and the fullscreen attachment through Win+D.
            if (!external) showLyrics?.(null, null);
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
            if (!active.length && !client && !auto) {
                sample?.();
                playback.close();
                if (timer) {
                    clearInterval(timer);
                    followProgress(null);
                    followQueue(null);
                    followAudio(null);
                    followTransport(null);
                    spectrum(null);
                    timer = previous = audio = null;
                    missingTrack = null;
                    for (const event of ["play", "playing"]) doc.removeEventListener(event, onPlay, true);
                }
                // Occlusion suspends work, but the current track, lyrics and artist
                // are still valid. Discard them only when wallpapers are disabled.
                resumeRequest = 0;
                if (!configured.length && !external) current = player.root = player.state = player.queueController = null;
                return;
            }
            const next = {
                client, external, auto, accurate, wallpaper: !!active.length,
                queue: active.some(s => s.view === "clock" && s.queue !== false),
                lyrics: active.some(s => s.view === "player" && s.lyrics !== false),
                interactive: !!bridge.onWallpaperSeek &&
                    active.some(s => s.view === "player" && s.lyrics !== false && s.interactiveLyrics !== false),
                artist: active.some(s => s.view === "player" || s.portrait !== false),
            };
            resumeRequest = Math.max(0, ...active.map(s => s.resumeRequest || 0));
            if (timer && !resumeRequest && Object.keys(next).every(key => next[key] === demand[key])) return;
            if (!!demand.auto !== next.auto) {
                current = null;
                upcoming.clear();
            }
            demand = next;
            previous = null;
            if (!timer) {
                for (const event of ["play", "playing"]) doc.addEventListener(event, onPlay, true);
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
            voice = external && !!local && settings.lyricsAnalysis !== false;
            deepMode = ["auto", "max"].includes(settings.lyricsDeepMode) ? settings.lyricsDeepMode : "manual";
            if (deepJob?.background && (deepMode === "manual" || (deepMode === "auto" && queued(deepJob.lookup)))) {
                deepJob.lookup.attempted = false;
                cancelDeep();
            }
            accurate = settings.lyricsMode === "accurate";
            prepareFirst = settings.lyricsBeforePlay !== false;
            if (!voice || !prepareFirst) gate?.release(true);
            if (!voice) {
                cancelDeep();
                deepResults.clear();
                sample?.();
                drafts.clear();
                for (const lookup of [current?.lookup, ...upcoming.values()]) {
                    if (!lookup) continue;
                    lookup.draft = null;
                }
                if (current) current.plainTiming = null;
            }
            if (!external) {
                imports.clear();
                upcoming.clear();
                if (current) current.lookup = null;
            }
            enabled = settings.wallpaper === true;
            if (!enabled) return applyScreens([]);
            const fallback = settings.wallpaperScreens?.length ? settings.wallpaperScreens : [{ view: "player" }, { view: "clock" }];
            if (!bridge.getWallpaperScreens) return applyScreens(fallback);
            if (!timer && voice && bridge.recognizeLyrics) applyScreens([]);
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
