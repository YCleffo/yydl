"use strict";

(() => {
    const local = typeof module !== "undefined" && module.exports
        ? require("./lyrics-local.js") : globalThis.appYaLocalLyrics;
    const storageKey = "appya.lyricTimes.v1";
    const tokens = text => text.toLowerCase().replace(/ё/g, "е").match(/[\p{L}\d]+/gu) || [];

    // Keep only time anchors. A different edition or a change to the lyrics must
    // not inherit the previous timings. No words or audio in persistent storage.
    function fingerprint(track, lyrics) {
        const input = JSON.stringify([track.id, track.artist, track.title, Math.round(track.duration),
            lyrics.provider, lyrics.lines.map(line => line.text)]);
        let hash = 2166136261;
        for (let i = 0; i < input.length; i++) hash = Math.imul(hash ^ input.charCodeAt(i), 16777619);
        return (hash >>> 0).toString(36);
    }

    function interpolate(lines, duration, i, [a, t, , until], [b, u]) {
        const base = lines[a].fromSec;
        const span = (lines[b]?.fromSec ?? duration) - base;
        const fraction = span > 0 ? (lines[i].fromSec - base) / span : (i - a) / (b - a);
        const fromSec = t + fraction * (u - t);
        // An estimated line cannot start while the previous phrase is still being sung.
        return i > a && until > t && until < u
            ? Math.max(fromSec, until + (u - until) * (i - a - 1) / (b - a - 1)) : fromSec;
    }

    function beforeFirst(lines, [first, start]) {
        return [0, Math.max(0, start - lines[first].fromSec)];
    }

    function retime(lines, marks, duration) {
        if (!marks.length) return lines;
        // Translate before the first anchor, stretch only if this would go negative.
        const points = marks[0][0] ? [beforeFirst(lines, marks[0]), ...marks] : [...marks];
        points.push([lines.length, duration]);
        let segment = 0;
        return lines.map((row, i) => {
            if (i === points[segment + 1][0]) segment++;
            const fromSec = interpolate(lines, duration, i, points[segment], points[segment + 1]);
            return { text: row.text, fromSec };
        });
    }

    // Anchor the onset to a real word. In a longer phrase tolerate one
    // extra, missed or misheard word, but require three independent matches.
    function matchStart(line, heard, j) {
        if (line.length < 2 || line[0] !== heard[j].text) return;
        let i = 0, k = j, hits = 0, letters = 0, skipped = false;
        let end;
        while (i < line.length && k < heard.length) {
            if (line[i] === heard[k].text) {
                hits++;
                letters += line[i++].length;
                end = heard[k++].end;
            } else if (skipped || line.length < 4) break;
            else {
                skipped = true;
                if (line[i] === heard[k + 1]?.text) k++;
                else if (line[i + 1] === heard[k].text) i++;
                else { i++; k++; }
            }
        }
        if (hits < Math.min(3, line.length) || letters < 8) return;
        return { score: hits * 2 - Number(skipped), end };
    }

    function createTiming(track, lyrics, storage) {
        const { duration } = track;
        const id = fingerprint(track, lyrics);
        const phrases = lyrics.lines.map(row => tokens(row.text));
        const byStart = new Map();
        phrases.forEach((line, i) => {
            if (line.length < 2) return;
            if (!byStart.has(line[0])) byStart.set(line[0], []);
            byStart.get(line[0]).push(i);
        });
        function read() {
            try {
                const data = JSON.parse(storage?.getItem(storageKey) || "[]");
                return Array.isArray(data) ? data.filter(Array.isArray).slice(-100) : [];
            } catch { return []; }
        }
        let marks = [], value = lyrics;
        function insertionPoint(i) {
            let lo = 0, hi = marks.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (marks[mid][0] < i) lo = mid + 1;
                else hi = mid;
            }
            return lo;
        }
        const timing = {
            lineCount: phrases.length,
            get value() {
                if (!value) {
                    const adjusted = marks.some(m => m[2] === "manual") ? "manual" : "voice";
                    value = { ...lyrics, adjusted, lines: retime(lyrics.lines, marks, duration) };
                }
                return value;
            },
            language: local.languageOf(lyrics.lines.map(row => row.text).join(" ")),
            get marks() { return marks; },
            fork() { return createTiming(track, lyrics); },
            accept(pass, partial = false) {
                const previous = marks;
                if (!partial) marks = marks.filter(m => m[2] === "manual");
                for (const [i, t, , end] of pass.marks) insert(i, t, "voice", true, end);
                // A second pass may miss a phrase detected earlier. Keep older
                // anchors only if they still fit between the new confirmations.
                if (!partial) for (const [i, t, source, end] of previous) {
                    if (source === "voice") insert(i, t, source, true, end);
                }
                apply();
            },
            reset() { timing.offline = null; timing.scanned = false; marks = []; apply(); },
            mark(index, time) { return insert(index, time, "manual"); },
            match(words, origin, length) {
                if (!Array.isArray(words)) return;
                const heard = words.flatMap(word => typeof word?.text === "string"
                    ? tokens(word.text).map(text => ({ text, start: word.start, end: word.end })) : []);
                let changed = false;
                for (let j = 0; j < heard.length - 1; j++) {
                    const { start } = heard[j];
                    if (!Number.isFinite(start) || start < 0 || start >= length) continue;
                    const time = origin + start;
                    const indices = byStart.get(heard[j].text);
                    if (!indices) continue;
                    const candidates = [];
                    for (const i of indices) {
                        const match = matchStart(phrases[i], heard, j);
                        if (!match) continue;
                        // Overlapping windows often contain the very same chorus.
                        const pos = insertionPoint(i), left = marks[pos - 1], right = marks[pos];
                        if (right?.[0] === i || left?.[1] >= time - .45 || right?.[1] <= time + .45) continue;
                        const expected = marks.length ? interpolate(lyrics.lines, duration, i,
                            left || beforeFirst(lyrics.lines, right), right || [phrases.length, duration])
                            : lyrics.lines[i].fromSec;
                        const distance = Math.abs(expected - time);
                        if (distance >= Math.min(35, duration / 3)) continue;
                        candidates.push({ i, distance, ...match });
                    }
                    candidates.sort((a, b) => b.score - a.score || a.distance - b.distance);
                    const [best, second] = candidates;
                    if (!best || (second?.score === best.score && second.distance - best.distance < 4)) continue;
                    if (insert(best.i, time, "voice", true, origin + Math.min(length, best.end))) changed = true;
                }
                if (changed) apply();
            },
        };

        function insert(index, time, source, restoring = false, end) {
            if (!Number.isInteger(index) || index < 0 || index >= phrases.length ||
                !Number.isFinite(time) || time < 0 || (index && !time) || time >= duration ||
                !["manual", "voice"].includes(source)) return false;
            if (source === "manual") {
                const conflicts = ([i, t]) => i === index || (i < index ? t >= time : t <= time);
                if (marks.some(m => conflicts(m) && m[2] === "manual" && m[0] !== index)) return false;
                marks = marks.filter(m => !conflicts(m));
            }
            const pos = insertionPoint(index);
            if (marks[pos]?.[0] === index || marks[pos - 1]?.[1] >= time || marks[pos]?.[1] <= time) return false;
            const entry = [index, time, source];
            if (Number.isFinite(end) && end > time && end <= duration) entry.push(end);
            marks.splice(pos, 0, entry);
            if (!restoring) apply();
            return true;
        }

        function apply(save = true) {
            value = marks.length ? null : lyrics;
            if (!save || !storage) return;
            try {
                const data = read().filter(item => item[0] !== id);
                if (marks.length) data.push([id, marks]);
                storage?.setItem(storageKey, JSON.stringify(data.slice(-100)));
            } catch { /* The active track still works when storage is disabled. */ }
        }
        const stored = read().find(entry => entry[0] === id)?.[1];
        if (Array.isArray(stored)) {
            for (const m of stored.slice(0, phrases.length)) if (Array.isArray(m)) insert(m[0], m[1], m[2], true, m[3]);
            apply(false);
        }
        return timing;
    }

    // Poll a passive tap on the existing output. No extra player, network request
    // or microphone. Discard partial windows on a seek, pause or source change.
    function createSampler(bridge) {
        let source, tap, buffer, samples, timing, lastClock, lastPosition, factor, sampleRate;
        let size = 0, pending = false, generation = 0, retryAt = 0, firstWindow;
        function stop() {
            if (!tap) return;
            try { source.disconnect(tap); } catch { }
            source = tap = timing = buffer = samples = null;
            size = 0;
            generation++;
        }
        function sample(track, audio, target, speed = 1) {
            if (!target || !track?.playing || track.speed !== speed || !bridge.recognizeLyrics) return stop();
            const next = audio?.__appYaSourceNode || globalThis.appYaEqualizer?.getPlaybackOutput?.(audio);
            const ctx = next?.context;
            if (!ctx || ctx.state !== "running" || Date.now() < retryAt) return stop();
            const rate = ctx.sampleRate, clock = ctx.currentTime;
            if (next !== source || timing !== target || speed !== factor) {
                stop();
                timing = target;
                source = next;
                tap = ctx.createAnalyser();
                tap.fftSize = 32768;
                buffer = new Float32Array(tap.fftSize);
                // With pitch correction off, a second of samples contains "speed"
                // seconds of the original recording. Restore its time base before ASR.
                factor = speed;
                sampleRate = rate / speed;
                samples = new Float32Array(Math.round(sampleRate * (speed === 1 ? 5 : 8)));
                firstWindow = true;
                source.connect(tap);
                lastClock = clock;
                lastPosition = track.position;
                return;
            }
            const elapsed = clock - lastClock;
            const jump = track.seek || audio?.seeking || Math.abs(track.position - lastPosition - elapsed * factor) > .6 ||
                track.position < lastPosition;
            const count = Math.round(elapsed * rate);
            lastClock = clock;
            lastPosition = track.position;
            if (jump || count > buffer.length || count < 0) {
                size = 0;
                firstWindow = true;
                generation++;
                return;
            }
            if (!count) return;
            tap.getFloatTimeDomainData(buffer);
            if (size + count > samples.length) {
                samples.copyWithin(0, size + count - samples.length, size);
                size = samples.length - count;
            }
            samples.set(buffer.subarray(buffer.length - count), size);
            size += count;
            // A passive pass cannot pause the player to drain the last window.
            // Submit its tail while this track is still the active source.
            const tail = speed === 1 && track.duration - track.position <= .65;
            const first = speed === 1 && !(track.duration - track.position < 1) ? 2.25 : 5;
            const needed = tail ? sampleRate : firstWindow ? first * sampleRate : samples.length;
            if (pending || size < needed) return;
            // Give the first words a head start, then retain context across cuts.
            submit(firstWindow ? (speed === 1 ? 0 : 3) : (speed === 1 ? 3 : 6));
            firstWindow = false;
            if (tail) size = 0;
        }

        function submit(step = 3) {
            const target = timing, rate = sampleRate;
            const length = size / rate;
            const pcm = new Float32Array(Math.floor(length * 16000));
            let peak = 0;
            for (let i = 0, cursor = 0; i < pcm.length; i++) {
                const end = Math.floor((i + 1) * rate / 16000);
                let sum = 0;
                const start = cursor;
                while (cursor < end) sum += samples[cursor++];
                pcm[i] = sum / Math.max(1, end - start);
                peak = Math.max(peak, Math.abs(pcm[i]));
            }
            const retain = Math.max(0, Math.round(size - rate * step));
            samples.copyWithin(0, size - retain, size);
            size = retain;
            if (peak < .003) return;
            const stamp = generation, origin = Math.max(0, lastPosition - length);
            pending = bridge.recognizeLyrics({ language: target.language, pcm: pcm.buffer }).then(words => {
                if (stamp === generation && target === timing) {
                    if (Array.isArray(words)) target.match(words, origin, length);
                    else retryAt = Date.now() + 15000;
                }
            }).catch(() => {
                if (stamp === generation && target === timing) retryAt = Date.now() + 15000;
            }).finally(() => { pending = false; });
        }
        function capture(...args) {
            try { sample(...args); }
            catch { stop(); retryAt = Date.now() + 15000; }
        }
        capture.active = () => Boolean(tap);
        capture.finish = async () => {
            const stamp = generation;
            await pending;
            if (stamp !== generation || !tap || size < sampleRate) return;
            submit();
            await pending;
        };
        return capture;
    }


    // Only an explicit analysis pass may change the live element. Keep at least
    // 16 kHz of source audio. The sampler reads upstream of AppYa's output gain.
    function accelerate(audio) {
        const input = audio?.__appYaSourceNode;
        const rate = Math.min(3, Math.floor(input?.context?.sampleRate / 8000) / 2);
        if (!(rate > 1) || !Number.isFinite(audio.playbackRate) || typeof audio.preservesPitch !== "boolean") return;
        const original = audio.playbackRate, pitch = audio.preservesPitch;
        const output = globalThis.appYaEqualizer?.getPlaybackOutput?.(audio);
        const gain = output && output !== input && output.context === input.context ? output.gain : null;
        const level = gain?.value;
        function restore() {
            try { if (audio.playbackRate === rate) audio.playbackRate = original; } catch { }
            try { if (!audio.preservesPitch) audio.preservesPitch = pitch; } catch { }
            if (gain && gain.value === 0) gain.value = level;
        }
        try {
            if (gain) gain.value = 0;
            audio.preservesPitch = false;
            audio.playbackRate = rate;
            if (audio.playbackRate === rate && !audio.preservesPitch) return { audio, rate, restore };
        } catch { /* Older players can still be sampled at normal speed. */ }
        restore();
    }

    // Drain the final window and restore the original player before replay.
    function createAnalysis(bridge, sample, controls) {
        let run;
        function valid(job) {
            return run === job && controls.current(job.track.id, job.target);
        }
        function restore(job) {
            job.fast?.restore();
            job.fast = null;
        }
        function end(job, message) {
            if (job !== run) return;
            restore(job);
            sample();
            job.target.status = message;
            job.target.running = false;
            run = null;
        }
        async function start(track, target, enabled) {
            if (run) {
                end(run, "Анализ отменён");
                return;
            }
            if (!enabled) {
                target.status = "Включите TinyASR в настройках AppYa";
                return;
            }
            const job = run = { track, target, stage: "loading", seen: 0 };
            target.running = true;
            target.status = "Загрузка TinyASR…";
            sample();
            try {
                const ready = await bridge.recognizeLyrics(null);
                if (!valid(job)) return end(job, "");
                if (!ready) return end(job, "Не удалось открыть встроенную модель. Восстановите AppYa");
                job.stage = "rewinding";
                await controls.seekStart();
                if (!valid(job)) return end(job, "");
                if (!controls.playing()) await controls.toggle();
                if (!valid(job)) return end(job, "");
                job.stage = "starting";
                job.deadline = Date.now() + 8000;
                job.alignment = target.fork();
                target.status = "Подготовка…";
            } catch {
                end(job, "Ошибка запуска анализа");
            }
        }
        async function finish(job) {
            job.stage = "finishing";
            job.target.status = "Завершение…";
            try {
                if (controls.playing()) await controls.toggle();
                if (!valid(job)) return end(job, "");
                restore(job);
                await sample.finish();
                if (!valid(job)) return end(job, "");
                const count = job.alignment.marks.length;
                if (count) job.target.accept(job.alignment);
                job.stage = "rewinding";
                await controls.seekStart();
                if (!valid(job)) return end(job, "");
                if (!controls.playing()) await controls.toggle();
                end(job, count ? "Готово" : "Нет совпадений");
            } catch {
                end(job, "Не удалось перезапустить трек");
            }
        }
        function poll(track, audio, target, enabled) {
            const job = run;
            if (job && (target !== job.target || !valid(job))) end(job, "");
            if (!run) {
                // Background alignment never calls playback controls or replaces existing anchors.
                const missing = target && !target.offline?.started && (target.draft
                    ? !target.scanned : target.marks.length < target.lineCount);
                return sample(track, audio, enabled && missing ? target : null);
            }
            if (job.stage === "rewinding") return;
            if (job.stage === "loading" || job.stage === "finishing") {
                if (track.seek) end(job, "Перемотка · анализ остановлен");
                return;
            }
            if (!enabled) return end(job, "Анализ отменён");
            const starting = job.stage === "starting";
            if (starting) {
                if (!track.playing || track.position > 2 || audio?.seeking) {
                    if (Date.now() > job.deadline) end(job, "Не удалось начать воспроизведение");
                    return;
                }
                job.stage = "listening";
            }
            if ((!starting && track.seek) || track.position < job.seen - .7 || track.position > job.seen + 2.5) {
                if (job.alignment.marks.length) job.target.accept(job.alignment, true);
                return end(job, "Анализ остановлен");
            }
            job.seen = track.position;
            if (!track.playing) {
                restore(job);
                job.target.status = "Пауза";
                sample();
                return;
            }
            if (job.fast && (job.fast.audio !== audio || audio.playbackRate !== job.fast.rate || audio.preservesPitch))
                return end(job, "Анализ остановлен");
            job.fast ||= accelerate(audio);
            const rate = job.fast?.rate || 1;
            if (!job.fast && track.speed !== 1) return end(job, "Выберите скорость 1×");
            track.speed = rate;
            sample(track, audio, job.alignment, rate);
            if (!sample.active() && track.position > 3) return end(job, "Нет доступа к звуку плеера или модели");
            const progress = Math.min(100, Math.floor(track.position / track.duration * 100));
            job.target.status = progress + "%";
            if (track.position >= track.duration - 1.2) finish(job);
        }
        return {
            start, poll,
            get running() { return Boolean(run); },
            cancel() { if (run) end(run, "Анализ отменён"); else sample(); },
        };
    }

    const api = { createTiming, retime, createSampler, createAnalysis };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaLyricTiming = api;
})();
