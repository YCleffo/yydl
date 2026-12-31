import { compileQuery, score, makeRecord } from "./query.mjs";
import { learnLyrics, remembered, titleLanguage, trackLanguages } from "./language.mjs";

// Work with the playlist page, never the playback queue, likes or the editable track array.
export function findPlaylist(input) {
    const key = Object.keys(input).find(k => k.startsWith("__reactFiber$"));
    for (let fiber = input[key]; fiber; fiber = fiber.return) {
        const props = fiber.memoizedProps;
        const model = props?.value?.playlist || props?.playlist;
        if (model?.search?.$treenode && model.items) return model;
        for (let dep = fiber.dependencies?.firstContext; dep; dep = dep.next) {
            const page = dep.memoizedValue?.playlist;
            if (page?.search?.$treenode && page.items) return page;
        }
    }
}

export function nativeCatalog(page) {
    const node = page?.search?.$treenode;
    const resource = node?.root?.environment?.tracksResource;
    if (!node?.type?.create || !node.applySnapshot || !resource?.getTracksMeta ||
        !page.search.getTracksMeta || !page.meta || page.search.hasText || !page.$treenode?.snapshot?.items?.length) return null;

    const initial = node.snapshot;
    const meta = page.meta;
    let own = null;
    return {
        alive: () => node.isAlive !== false && page.$treenode.isAlive !== false &&
            page.meta === meta && page.search?.$treenode === node,
        // A genre change swaps the page's items but not the underlying playlist.
        rows: () => page.$treenode.snapshot.items,
        watch(listener, refresh) {
            // The native mood carousel can switch filters without adding any DOM nodes.
            let items = this.rows();
            return page.$treenode.onSnapshot?.(state => {
                // A delayed response from the original search can finish after
                // returning to AppYa. Repaint only while we own this surface.
                if (own && state.search && state.search !== own) refresh();
                if (items === state.items) return;
                items = state.items;
                listener();
            });
        },
        async fetch(ids) {
            // Let the native search model convert catalog metadata into playable cards.
            // A separate instance keeps in-flight results out of the visible search.
            const languages = new Map();
            const batch = node.type.create({ text: "", playlistTrackIds: ids, loadingState: page.loadingState }, {
                tracksResource: {
                    async getTracksMeta(params) {
                        const tracks = await resource.getTracksMeta(params);
                        // An unavailable item or a null optional version must not
                        // stop the native mapper from returning the rest of the batch.
                        return tracks.filter(t => t?.id && t.title).map(track => {
                            languages.set(String(track.id), trackLanguages(track));
                            return track.version === null ? { ...track, version: undefined } : track;
                        });
                    },
                },
                modelActionsLogger: { error() {} },
            });
            await batch.getTracksMeta();
            const tracks = batch.$treenode.snapshot.tracks;
            if (!tracks) throw new Error("Playlist metadata unavailable");
            return tracks.map(track => ({ track, languages: languages.get(String(track.id)) }));
        },
        current: () => own && node.snapshot === own,
        show(tracks, text) {
            if (!this.alive()) return;
            // Only update the search surface. Native play, like, menu and download
            // buttons remain bound to the precise result IDs, not virtual row positions.
            const marker = text || "Язык песни";
            own = null;
            node.applySnapshot({ ...initial, text: marker, loadingState: page.loadingState, tracks,
                playlistTrackIds: tracks.map(t => String(t.id)), suggestedTrackIds: [], isFocused: false });
            own = node.snapshot;
        },
        clear() {
            const previous = own;
            own = null;
            if (previous && this.alive() && page.search.text === previous.text) node.applySnapshot(initial);
        },
    };
}

export const pageSize = 60;
export function createIndex(catalog, notify) {
    const records = new Map();
    let ids = [], missing = [], busy = false, running = false, timer;
    let failed = false, disposed = false, lastRows, stopWatching;
    const bridge = globalThis.appYaDesktop;
    const checked = new Set(), saved = new Set();
    let reading = false, filterLanguages = false;

    async function library() {
        if (!filterLanguages || !bridge?.savedLyricsIds || !bridge.savedLyrics || reading || !running || disposed) return;
        reading = true;
        try {
            // Check IDs in bulk, then read only existing entries, sequentially,
            // through the same validated library path as the lyrics viewer.
            const unchecked = ids.filter(id => !checked.has(id) && !remembered(id));
            for (let i = 0; i < unchecked.length; i += 10000) {
                if (!running || disposed) break;
                const batch = unchecked.slice(i, i + 10000);
                batch.forEach(id => checked.add(id));
                for (const id of await bridge.savedLyricsIds(batch)) saved.add(id);
            }
            for (const id of saved) {
                if (!running || disposed) break;
                const record = records.get(id);
                if (!record) continue;
                saved.delete(id);
                if (record.languages.length || remembered(id)) continue;
                const { title, artists, durationMs } = record.track;
                const value = await bridge.savedLyrics({ id, title,
                    artist: artists?.map(a => a.name).join(", ") || "", duration: durationMs / 1000 });
                if (!disposed && !remembered(id)) learnLyrics(id, value);
                await new Promise(resolve => setTimeout(resolve, 20));
            }
        } catch { /* Optional library unavailable. Keep the catalog usable. */ }
        finally { reading = false; }
    }
    const add = (track, langs, fromCatalog = false) => {
        if (!track?.id || !track.title) return;
        const id = String(track.id);
        const record = makeRecord(track);
        const languages = langs?.length ? langs : trackLanguages(track);
        records.set(id, { ...record, languages, fromCatalog, guess: languages.length ? null : titleLanguage(track) });
    };

    function needsMetadata(id) {
        const record = records.get(id);
        // The native virtual list strips language fields. Reuse it for instant
        // results, then check the original tags once if filtering by language.
        return !record || (filterLanguages && !record.fromCatalog && !record.languages.length && !remembered(id));
    }

    function sync() {
        if (disposed || !catalog.alive()) return;
        const rows = catalog.rows();
        if (lastRows === rows) return;
        lastRows = rows;
        const next = new Map();
        for (const row of rows) {
            if (row?.id == null) continue;
            const id = String(row.id);
            if (!id || next.has(id)) continue;
            next.set(id, row.albumId ? id + ":" + row.albumId : id);
            if (row.data && !records.has(id)) add(row.data);
        }
        ids = [...next.keys()];
        missing = [...next].filter(([id]) => needsMetadata(id));
        failed = false;
        notify();
        library();
        schedule();
    }
    function schedule() {
        clearTimeout(timer);
        if (running && !busy && !failed && missing.length) timer = setTimeout(load, 60);
    }
    async function load() {
        if (disposed || !running || !catalog.alive()) return;
        busy = true;
        const requested = lastRows;
        const batch = missing.splice(0, 150);
        try {
            const tracks = await catalog.fetch(batch.map(([, key]) => key));
            if (disposed || !catalog.alive()) return;
            for (const { track, languages } of tracks) add(track, languages, true);
            if (saved.size) library();
            // A native filter may have changed during the request.
            missing = missing.filter(([id]) => needsMetadata(id));
        } catch {
            if (!disposed && lastRows === requested) failed = true;
        } finally {
            busy = false;
            if (!disposed && catalog.alive()) { notify(); schedule(); }
        }
    }
    function search(text = "", selected = [], guesses = true, offset = 0) {
        const query = compileQuery(text), counts = new Map(), matches = [];
        let loaded = 0, inferred = 0;
        for (const id of ids) {
            const record = records.get(id);
            if (!record) continue;
            loaded++;
            const weight = score(record, query);
            if (weight < 0) continue;
            const languages = record.languages.length ? record.languages : remembered(id);
            const codes = languages || [guesses ? record.guess : "und"];
            for (const code of codes) counts.set(code, (counts.get(code) || 0) + 1);
            if (selected.length && !codes.some(code => selected.includes(code))) continue;
            if (!languages && codes[0] !== "und") inferred++;
            matches.push({ weight, track: record.track });
        }
        if (query) matches.sort((a, b) => b.weight - a.weight);
        const count = matches.length;
        const start = Math.min(offset, Math.max(0, Math.floor((count - 1) / pageSize) * pageSize));
        return { counts, loaded, total: ids.length, inferred, count, start,
            tracks: matches.slice(start, start + pageSize).map(item => item.track),
            incomplete: failed || (!busy && !missing.length && loaded < ids.length), busy: busy || !!missing.length && !failed };
    }
    return {
        sync, search,
        setActive(active, languages = false) {
            if (disposed) return;
            if (languages && !filterLanguages) {
                filterLanguages = true;
                lastRows = null;
            }
            if (active === running) {
                if (running) sync();
                return;
            }
            running = active;
            if (running) {
                if (lastRows === catalog.rows()) library();
                else sync();
                stopWatching = catalog.watch?.(sync, notify);
            } else {
                stopWatching?.();
                stopWatching = null;
            }
            schedule();
        },
        retry() { lastRows = null; sync(); },
        dispose() {
            disposed = true;
            stopWatching?.();
            clearTimeout(timer);
            catalog.clear();
            records.clear();
        },
    };
}
