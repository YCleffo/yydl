"use strict";

(() => {
    // The fallback belongs to AppYa. Leave the native lyrics dialog and store untouched.
    function createLyricsPanel(doc) {
        let panel, caption, toggle, rows, details, timer, start, base, last;
        let current, active, trackId, button, timeout, clock, mode = "hidden";
        let leaving, search, restoreFull, genius, retry, retryLookup;
        function stopSlide() {
            leaving?.remove();
            leaving = null;
            for (const row of rows) for (const effect of row.getAnimations()) effect.cancel();
            for (const effect of details.getAnimations()) effect.cancel();
        }
        let timing, refresh, edit, editor, list, hint, reset, analyze, status, analysisBar;
        // Only the compact music bar owns this control. The Wave and fullscreen
        // players also use aria-label="Плеер" and have their own download buttons.
        const miniControls = [
            '[class*="PlayerBarDesktopWithBackgroundProgressBar_meta__"]',
            '[class^="PlayerBarDesktop_meta__"]',
            '[class*=" PlayerBarDesktop_meta__"]',
        ].join(", ");
        function attachButton() {
            const parent = button.parentElement;
            const controls = button.isConnected && parent?.matches(miniControls)
                ? parent : doc.querySelector(miniControls);
            if (!controls || controls.closest('[class*="VibePlayerBar_root__"], [class*="FullscreenPlayer"]')) {
                if (parent) button.remove();
                return;
            }
            const download = controls.querySelector(':scope > [data-appya-download="player"]');
            if (download) {
                if (download.nextElementSibling !== button) download.after(button);
            } else if (parent !== controls) controls.prepend(button);
        }
        function select(next) {
            clearTimeout(timeout);
            timeout = null;
            clearTimeout(timer);
            mode = next;
            panel.dataset.mode = mode;
            panel.hidden = mode === "hidden";
            const expanded = mode === "full" || mode === "edit" || mode === "search";
            button.setAttribute("aria-expanded", String(expanded));
            toggle.textContent = expanded ? "Свернуть" : "Текст";
            edit.textContent = mode === "edit" ? "Готово" : "Уточнить";
            if (mode === "compact" || (mode === "search" && !search.pending))
                timeout = setTimeout(() => select("hidden"), 3000);
            if (mode !== "hidden" && last) tick();
        }
        function editTimes() {
            if (mode === "edit") return select("full");
            hint.textContent = "";
            list.replaceChildren();
            current.lines.forEach(({ text }, index) => {
                const entry = list.appendChild(doc.createElement("button"));
                entry.type = "button";
                entry.textContent = text;
                entry.onclick = () => {
                    if (!timing) return;
                    const ok = timing.mark(index, positionNow());
                    hint.textContent = ok ? "" : "Нарушен порядок строк";
                    if (ok) refresh();
                };
            });
            select("edit");
            markRows();
            list.children[Math.max(0, active)]?.scrollIntoView({ block: "center" });
        }
        function markRows() {
            if (mode !== "edit") return;
            const marks = new Map(timing.marks);
            reset.disabled = !marks.size;
            for (const [index, node] of Array.from(list.children).entries()) {
                const time = marks.get(index);
                node.dataset.time = time == null ? "" : Math.floor(time / 60) + ":" +
                    (time % 60).toFixed(1).padStart(4, "0");
                node.classList.toggle("is-current", index === active);
            }
        }
        function setAction(find) {
            button.title = find ? "Поиск текста" : "Текст песни";
            button.setAttribute("aria-label", button.title);
            button.dataset.action = find ? "search" : "lyrics";
            button.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                (find ? '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6M7 8.5h6M7 11.5h4"/>' :
                    '<path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-6l-5 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/><path d="M7 9h10M7 13h6"/>') + '</svg>';
            toggle.hidden = details.hidden = find;
            genius.hidden = !find || !search?.openGenius;
        }
        function searchStatus() {
            if (search.instrumental) return "Инструментальная композиция";
            if (search.draft?.offline?.started) return "Локальный анализ · " + search.draft.progress + "%";
            if (search.pending) return "Ищу текст…";
            return search.draft?.listening ? "Распознаю слова…" : "Текст не найден";
        }
        function showSearch() {
            caption.textContent = searchStatus();
            select("search");
        }
        function mount() {
            button = doc.createElement("button");
            button.type = "button";
            button.className = "appYa-lyrics-trigger";
            button.setAttribute("aria-controls", "appYa-lyrics-panel");
            button.onclick = event => {
                event.preventDefault();
                event.stopPropagation();
                if (search) {
                    if (mode === "search" && search.pending) return select("hidden");
                    if (!search.instrumental && !search.draft?.offline) search.run();
                    showSearch();
                    return;
                }
                select(mode === "full" || mode === "edit" ? "hidden" : "full");
            };
            panel = doc.createElement("section");
            panel.id = "appYa-lyrics-panel";
            panel.className = "appYa-lyrics";
            panel.setAttribute("aria-label", "Текст песни AppYa");
            const append = (tag, parent = panel) => parent.appendChild(doc.createElement(tag));
            const header = append("div");
            toggle = append("button", header);
            toggle.type = "button";
            toggle.onclick = () => select(mode === "compact" ? "full" : "hidden");
            caption = append("span", header);
            caption.setAttribute("role", "status");
            genius = append("button", header);
            genius.type = "button";
            genius.textContent = "Genius ↗";
            genius.title = "Открыть поиск Genius в браузере";
            genius.onclick = async () => {
                const lookup = search;
                let opened = false;
                try { opened = await lookup.openGenius(); } catch {}
                if (search !== lookup || mode !== "search") return;
                if (opened) select("hidden");
                else caption.textContent = "Не удалось открыть Genius";
            };
            retry = append("button", header);
            retry.type = "button";
            retry.className = "appYa-lyrics-retry";
            retry.onclick = () => retryLookup?.run();
            retry.hidden = true;
            retry.textContent = "Искать текст";
            edit = append("button", header);
            edit.type = "button";
            edit.className = "appYa-lyrics-edit";
            edit.onclick = editTimes;
            const hide = append("button", header);
            hide.type = "button";
            hide.title = "Скрыть текст";
            hide.setAttribute("aria-label", hide.title);
            hide.textContent = "×";
            hide.onclick = () => select("hidden");
            details = append("div");
            details.className = "appYa-lyrics-lines";
            rows = Array.from({ length: 5 }, (_, i) => {
                const node = append("p", details);
                if (i === 1) node.setAttribute("aria-current", "true");
                return node;
            });
            analysisBar = append("div");
            analysisBar.className = "appYa-analysis";
            analyze = append("button", analysisBar);
            analyze.type = "button";
            analyze.onclick = () => timing?.analyze();
            status = append("span", analysisBar);
            status.setAttribute("role", "status");
            editor = append("div");
            editor.className = "appYa-lyrics-editor";
            hint = append("span", editor);
            list = append("div", editor);
            reset = append("button", editor);
            reset.type = "button";
            reset.textContent = "Сбросить метки";
            reset.onclick = () => {
                timing.reset();
                hint.textContent = "";
                refresh();
            };
            panel.onkeydown = event => {
                if (event.key === "Escape") select("hidden");
            };
            doc.body.appendChild(panel);
        }
        function positionNow() {
            if (clock && clock.readyState >= 1 && Number.isFinite(clock.currentTime)) return clock.currentTime;
            return base + (last.playing ? (performance.now() - start) / 1000 * last.speed : 0);
        }
        function tick(jump = false) {
            clearTimeout(timer);
            const { lines } = current;
            const position = positionNow();
            let lo = 0, hi = lines.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (lines[mid].fromSec <= position) lo = mid + 1;
                else hi = mid;
            }
            const index = lo - 1;
            if (jump || index !== active) stopSlide();
            if (index !== active) {
                const scroll = !jump && mode === "full" && active != null && index === active + 1 &&
                    !doc.defaultView.matchMedia("(prefers-reduced-motion: reduce)").matches;
                const offsets = scroll && rows.map(row => row.offsetTop);
                const height = scroll && details.offsetHeight;
                const outgoing = scroll && rows[0].cloneNode(true);
                for (const [slot, row] of rows.entries()) {
                    row.textContent = lines[index + slot - 1]?.text || (slot === 0 ? "…" : "");
                }
                if (scroll) {
                    const options = { duration: 330, easing: "cubic-bezier(.22,.7,.25,1)" };
                    const nextHeight = details.offsetHeight;
                    const incoming = rows.map((row, slot) => (offsets[slot + 1] ?? height) - row.offsetTop);
                    leaving = outgoing;
                    outgoing.setAttribute("aria-hidden", "true");
                    outgoing.className = "appYa-lyrics-leaving";
                    details.appendChild(outgoing);
                    outgoing.animate([{}, { transform: "translateY(-100%)", opacity: 0 }], options)
                        .onfinish = () => outgoing.remove();
                    rows.forEach((row, slot) => row.animate([{
                        transform: "translateY(" + incoming[slot] + "px)",
                        opacity: slot === 4 ? 0 : 1,
                        color: slot === 0 ? "#fff" : "#ffffff8c",
                    }, { transform: "none" }], options));
                    if (height !== nextHeight) details.animate([{ height: height + "px" }, { height: nextHeight + "px" }], options);
                }
                active = index;
                markRows();
            }
            if (index < 0) {
                const left = Math.ceil(lines[0].fromSec - position);
                rows[1].textContent = Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0");
            }
            if (last.playing && lo < lines.length) {
                const until = (lines[lo].fromSec - position) / last.speed;
                timer = setTimeout(tick, Math.max(10, Math.min(index < 0 ? 250 : 60000, Math.ceil(until * 1000))));
            }
        }
        return (track, lyrics, alignment, update, activeAudio, lookup) => {
            clock = activeAudio;
            if (!lyrics?.lines?.length && !lookup) {
                if (panel) {
                    clearTimeout(timeout);
                    clearTimeout(timer);
                    panel.remove();
                    button.remove();
                    panel = button = current = active = last = timing = search = retryLookup = null;
                    restoreFull = false;
                    if (mode !== "full") mode = "hidden";
                }
                return;
            }
            if (!panel) mount();
            attachButton();
            retryLookup = lyrics?.draft ? lookup : null;
            if (retry.hidden !== !retryLookup) retry.hidden = !retryLookup;
            if (retryLookup && retry.disabled !== Boolean(retryLookup.pending)) {
                retry.disabled = Boolean(retryLookup.pending);
                retry.textContent = retry.disabled ? "Ищу…" : "Искать текст";
            }
            if (lookup && !lyrics?.draft) {
                if (search !== lookup) {
                    restoreFull = mode === "full" || restoreFull;
                    search = lookup;
                    stopSlide();
                    current = active = last = timing = null;
                    edit.hidden = analysisBar.hidden = true;
                    setAction(true);
                    select("hidden");
                } else if (mode === "search" && !lookup.pending && !timeout) showSearch();
                else if (mode === "search" && lookup.draft?.offline?.started) {
                    const message = searchStatus();
                    if (caption.textContent !== message) caption.textContent = message;
                }
                return;
            }
            if (current !== lyrics || track.id !== trackId) {
                const changed = track.id !== trackId;
                const requested = mode === "search" || restoreFull;
                const found = !!search;
                search = null;
                restoreFull = false;
                if (found || !button.dataset.action) setAction(false);
                trackId = track.id;
                timing = alignment;
                refresh = update;
                current = lyrics;
                active = last = null;
                edit.hidden = !timing;
                caption.textContent = lyrics.provider;
                if (requested) select("full");
                else if (found || changed || !panel.dataset.mode) select(changed && mode !== "full" ? "compact" : mode);
            }
            if (analysisBar.hidden !== !timing) analysisBar.hidden = !timing;
            if (timing) {
                const busy = Boolean(timing.running || timing.offline);
                if (edit.disabled !== busy) edit.disabled = busy;
                if (analyze.disabled !== Boolean(timing.offline)) analyze.disabled = Boolean(timing.offline);
                const title = timing.running ? "Отменить" : "Анализировать";
                if (analyze.textContent !== title) analyze.textContent = title;
                const line = timing.offline ? "Локальный анализ · " + (timing.progress || 0) + "%" :
                    timing.status || (timing.listening ? timing.marks.length + " / " + current.lines.length : "");
                if (status.textContent !== line) status.textContent = line;
            }
            if (!track.seek && last?.position === track.position && last.playing === track.playing && last.speed === track.speed) return;
            const now = performance.now();
            const predicted = last?.playing ? base + (now - start) * last.speed / 1000 : 0;
            const jump = track.seek || !last || !track.playing || !last.playing || last.speed !== track.speed ||
                track.position < last.position || Math.abs(predicted - track.position) > .45;
            base = track.position;
            start = now;
            last = { position: track.position, playing: track.playing, speed: track.speed || 1 };
            if (mode !== "hidden") tick(jump);
        };
    }

    if (typeof module !== "undefined" && module.exports) module.exports = { createLyricsPanel };
    else globalThis.appYaCreateLyricsPanel = createLyricsPanel;
})();
