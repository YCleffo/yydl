"use strict";

function formatTime(seconds) {
    const value = Math.floor(seconds);
    return Math.floor(value / 60) + ":" + String(value % 60).padStart(2, "0");
}

function createProgram(canvas, fragment) {
    const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false });
    if (!gl) return null;
    const program = gl.createProgram();
    function attachShader(type, source) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
    }
    attachShader(gl.VERTEX_SHADER, `#version 300 es
		out vec2 point;
		void main() {
			point = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0;
			gl_Position = vec4(point, 0.0, 1.0);
		}`);
    attachShader(gl.FRAGMENT_SHADER, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        console.warn("[AppYa/wallpaper]", gl.getProgramInfoLog(program));
        return null;
    }
    gl.useProgram(program);
    return { gl, program };
}

function createGpuWave(canvas) {
    const gpu = createProgram(canvas, `#version 300 es
		precision highp float;
		in vec2 point;
		uniform vec4 motion;
		uniform float beat;
		out vec4 color;
		void main() {
			float r = length(point);
			float a = atan(point.y, point.x);
			float phase = motion.x;
			float light = 0.0;
			for (int i = 0; i < 3; i++) {
				float layer = float(i);
				float radius = 0.715 + 0.025 * layer + 0.025 * motion.y + 0.025 * beat
					+ (0.03 + 0.022 * motion.z) * sin(3.0 * a + phase + layer)
					+ (0.015 + 0.015 * motion.w) * cos(5.0 * a - 1.4 * phase + layer);
				float distance = abs(r - radius);
				light += (0.19 + 0.16 * motion.w) * exp(-distance * 280.0)
					+ (0.06 + 0.09 * beat) * exp(-distance * 34.0);
			}
			color = vec4(vec3(light), light);
		}`);
    if (!gpu) return null;
    const { gl, program } = gpu;
    const motion = gl.getUniformLocation(program, "motion");
    const pulse = gl.getUniformLocation(program, "beat");
    return (phase, levels, beat) => {
        gl.uniform4f(motion, phase, ...levels);
        gl.uniform1f(pulse, beat);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
}

// Render a low resolution colour field independently of the portrait, wave and cover.
function createLiquid(canvas, motion) {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const source = `#version 300 es
        precision highp float;
        in vec2 point;
        uniform vec4 flow;
        uniform vec3 bands;
        out vec4 color;
        vec3 pigment(float h) {
            vec3 c = .5 + .5 * cos(h + vec3(0., 4.18879, 2.0944));
            return .012 + .988 * c * c * c;
        }
        void main() {
            float t = flow.x;
            vec2 p = point * vec2(flow.y, 1.);
            p *= 1.0 - .055 * bands.x;
            vec2 q = p;
            for (int i = 0; i < 4; ++i) {
                float f = float(i) + 1.;
                q += .38 / f * sin(q.yx * (1.1 + f) + vec2(t, -t) / f + 1.7 * f);
                q = mat2(.86, .51, -.51, .86) * q;
            }
            float a = q.y + .28 * sin(q.x * 2. - t * .6);
            float b = q.x - .38 * cos(q.y * 1.9 + t * .5);
            float hue = flow.z + 2.65 + .42 * t + 1.05 * a - .95 * b;
            float width = .041 + flow.w * .12;
            float ridge = abs(a + .28 + .16 * sin(t));
            float glow = exp(-ridge * (3.4 - bands.x)) + .43 * exp(-ridge / width);
            float thread = .5 + .5 * sin(38. * a + 3. * b - 2. * t);
            vec3 light = pigment(hue) * (.11 + glow * (1.1 + .38 * bands.x));
            light += pigment(hue + 1.65) * (.06 + 1.06 * exp(-abs(b - .46) * 3.6));
            light += pigment(hue - 1.1) * .88 * exp(-abs(a - .82) * 4.);
            light += (.09 + .14 * bands.z) * thread * glow * (1. - flow.w);
            light += vec3(.32, .35, .4) * exp(-ridge / (width * .3));
            color = vec4(1. - exp(-light * 1.3), 1.);
        }`;
    let gpu, frame, last, next = 0, time = 0, playing = false, id, hue, desiredHue = 0;
    const bands = [0, 0, 0];
    let target = [0, 0, 0];
    function paint(now) {
        const dt = last == null || motion.matches ? 0 : Math.min(.1, (now - last) / 1000);
        last = now;
        for (let i = 0; i < 3; i++) {
            bands[i] += (target[i] - bands[i]) * (1 - Math.exp(-dt * 9));
            target[i] *= Math.exp(-dt * 2);
        }
        time += dt * (.42 + .46 * bands[0] + .24 * bands[1]);
        hue += (desiredHue - hue) * (1 - Math.exp(-dt * .85));
        const { gl, flow, levels } = gpu;
        gl.uniform4f(flow, time, innerWidth / innerHeight, hue, (motion.blur ?? 7) / 15);
        gl.uniform3fv(levels, bands);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    function animate(now) {
        frame = requestAnimationFrame(animate);
        if (now + .1 < next) return;
        next = (next && now - next < 1000 / motion.fps ? next : now) + 1000 / motion.fps;
        paint(now);
    }
    function sync() {
        const visible = motion.background === "liquid";
        if (visible && gpu === undefined) {
            gpu = createProgram(canvas, source);
            if (gpu) {
                gpu.flow = gpu.gl.getUniformLocation(gpu.program, "flow");
                gpu.levels = gpu.gl.getUniformLocation(gpu.program, "bands");
            }
        }
        canvas.hidden = !visible || !gpu;
        if (!canvas.hidden && playing && !motion.matches) {
            if (!frame) frame = requestAnimationFrame(animate);
            return;
        }
        cancelAnimationFrame(frame);
        frame = last = null;
        next = 0;
        if (!canvas.hidden && !motion.paused) paint(performance.now());
    }
    reduced.addEventListener("change", sync);
    canvas.addEventListener("webglcontextlost", event => {
        event.preventDefault();
        gpu = null;
        sync();
    });
    canvas.addEventListener("webglcontextrestored", () => { gpu = undefined; sync(); });
    return data => {
        if (data.levels) {
            if (playing && data.id === id) target = data.levels.slice();
            return;
        }
        if (data.title && id !== data.id) {
            id = data.id;
            let seed = 0;
            for (const char of id) seed = (seed * 31 + char.charCodeAt(0)) % 360;
            desiredHue = seed * Math.PI / 180;
            if (hue == null || motion.matches) hue = desiredHue;
        }
        if (data.playing !== undefined) playing = data.playing;
        if (id && (data.title || data.playing !== undefined || !data.id)) sync();
    };
}

function createMotion(doc) {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const frozen = new Set();
    return {
        animation: "wave", background: "liquid", fps: 60, paused: false, portrait: true, source: true, queue: true, shade: 69,
        get matches() { return reduced.matches || this.paused || this.animation === "static"; },
        get skipTransition() { return this.matches || this.restoring; },
        get reactive() { return this.animation === "wave" || this.animation === "pulse"; },
        set(options) {
            Object.assign(this, options);
            doc.body.dataset.background = this.background || "liquid";
            doc.body.dataset.animation = this.animation;
            doc.body.classList.toggle("show-seconds", this.seconds === true);
            doc.body.style.setProperty("--clock-weight", this.clockWeight || 400);
            const edge = Math.max(6, (this.bottomInset || 0) * 100 + .6);
            doc.body.style.setProperty("--clock-edge", edge + "vh");
            doc.body.style.setProperty("--compact-scale", Math.max(.25, Math.min(1, (20.4 - edge) / 14.4)));
            doc.body.style.setProperty("--background-blur", (this.blur ?? 7) + "vmin");
            doc.body.classList.toggle("paused", this.paused);
            doc.body.style.setProperty("--fps", this.fps);
            doc.body.style.setProperty("--portrait-opacity", (100 - this.shade) / 100);
            if (this.paused) {
                // CSS loops pause via .paused. Hold transitions and Web Animations
                // at their actual frame instead of skipping to the final layout.
                for (const animation of doc.getAnimations()) {
                    if (animation.playState !== "running" ||
                        !Number.isFinite(animation.effect?.getComputedTiming().endTime)) continue;
                    const time = animation.currentTime;
                    animation.pause();
                    if (time != null) animation.currentTime = time;
                    frozen.add(animation);
                }
                return;
            }
            for (const animation of frozen) {
                if (animation.playState === "paused") animation.play();
            }
            frozen.clear();
            if (this.matches) {
                for (const animation of doc.getAnimations()) {
                    if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
                }
            }
        },
    };
}

function createWave(canvas, motion = createMotion(canvas.ownerDocument)) {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const glow = canvas.ownerDocument.getElementById("halo");
    let draw;
    let frame;
    let lastTime;
    let nextFrame = 0;
    let phase = 0;
    let levels = [0, 0, 0];
    let target = [0, 0, 0];
    let bassAverage = 0;
    let attack = 0;
    let beat = 0;
    let playing = false;

    function createDraw() {
        const gpu = createGpuWave(canvas);
        if (gpu) return gpu;
        // Keep the same motion on systems where Chromium cannot create a GPU context.
        const ctx = canvas.getContext("2d");
        const center = canvas.width / 2;
        let lastDraw = -Infinity;
        return (angleOffset, [bass, mids, highs], pulse) => {
            if (!ctx || lastTime - lastDraw < 1000 / 30) return;
            lastDraw = lastTime;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.strokeStyle = "#fff";
            ctx.globalAlpha = 0.2 + 0.15 * highs;
            for (let layer = 0; layer < 3; layer++) {
                ctx.beginPath();
                for (let i = 0; i < 180; i++) {
                    const angle = i * Math.PI / 90;
                    const radius = center * (0.715 + 0.025 * layer + 0.025 * (bass + pulse)
                        + (0.03 + 0.022 * mids) * Math.sin(3 * angle + angleOffset + layer)
                        + (0.015 + 0.015 * highs) * Math.cos(5 * angle - angleOffset * 1.4 + layer));
                    ctx.lineTo(center + radius * Math.cos(angle), center + radius * Math.sin(angle));
                }
                ctx.closePath();
                ctx.stroke();
            }
        };
    }

    function animate(now) {
        frame = requestAnimationFrame(animate);
        // Follow the display clock without drawing at 120/144/240 Hz.
        const interval = 1000 / motion.fps;
        if (now + 0.1 < nextFrame) return;
        if (now - nextFrame >= interval) nextFrame = now;
        nextFrame += interval;
        const dt = Math.min(0.1, (now - (lastTime ?? now)) / 1000);
        lastTime = now;
        const blend = 1 - Math.exp(-dt * 16);
        for (let i = 0; i < 3; i++) levels[i] += (target[i] - levels[i]) * blend;
        attack *= Math.exp(-dt * 5);
        beat += (attack - beat) * (1 - Math.exp(-dt * 32));
        phase += dt * (0.55 + levels[1] * 0.5);
        if (motion.animation === "wave") {
            draw ||= createDraw();
            draw(phase, levels, beat);
        }
        const opacity = beat > 0.01 ? beat : 0;
        if (opacity || glow.style.opacity !== "0") glow.style.opacity = opacity;
    }

    function sync() {
        if (playing && motion.reactive && !motion.matches) {
            if (!frame) frame = requestAnimationFrame(animate);
        } else {
            cancelAnimationFrame(frame);
            frame = lastTime = null;
            nextFrame = 0;
            if (!motion.paused) glow.style.opacity = 0;
        }
    }
    reducedMotion.addEventListener("change", sync);
    canvas.addEventListener("webglcontextrestored", () => { draw = null; });
    return (active, bands) => {
        if (motion.paused) return sync();
        playing = active && motion.reactive;
        if (bands) {
            target = bands;
            // Respond to bass attacks above the recent average, not sustained loudness.
            attack = Math.max(attack, Math.min(1, (bands[0] - bassAverage) * 3));
            bassAverage += (bands[0] - bassAverage) * 0.12;
        }
        if (!playing) {
            target = levels = [0, 0, 0];
            bassAverage = attack = beat = 0;
        }
        sync();
    };
}

function swipe(old, next, direction, axis, distance) {
    const options = { duration: 520, easing: "cubic-bezier(.22,.72,.24,1)" };
    const move = (sign) => "translate" + axis + "(" + (sign * direction * distance) + "%)";
    old.animate([{ transform: "none", opacity: 1 }, { transform: move(-1), opacity: 0 }], options)
        .onfinish = () => old.remove();
    next.animate([{ transform: move(1), opacity: 0 }, { transform: "none", opacity: 1 }], options);
}

// Downsample once per cover. Drawing into a canvas without reading pixels works
// with cross-origin artwork, using the same decoded image as the main player.
function tintLights(doc, image, instant) {
    const lights = doc.getElementById("lights");
    const cells = lights.children;
    for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        if (!image) {
            cell.replaceChildren();
            continue;
        }
        const patch = doc.createElement("canvas");
        patch.width = patch.height = 24;
        const ctx = patch.getContext("2d");
        if (!ctx) continue;
        ctx.imageSmoothingQuality = "high";
        // Blur the tiny patch once instead of filtering six full-size layers per frame.
        ctx.filter = "blur(3px) brightness(1.55)";
        const w = image.naturalWidth / 3, h = image.naturalHeight / 2;
        ctx.drawImage(image, (i % 3) * w, Math.floor(i / 3) * h, w, h, 0, 0, patch.width, patch.height);
        const old = cell.lastElementChild;
        cell.replaceChildren(patch);
        if (!instant) {
            const timing = { duration: 1200, easing: "ease-in-out" };
            if (old) {
                cell.prepend(old);
                old.animate([{ opacity: 1 }, { opacity: 0 }], timing).onfinish = () => old.remove();
            }
            patch.animate([{ opacity: 0 }, { opacity: 1 }], timing);
        }
    }
}

function createCover(doc, motion, onClear, onLayout) {
    const front = doc.getElementById("cover");
    const back = doc.getElementById("colors");
    let cover, deferred;
    return function setCover(url, direction = 1, backdropOnly = false) {
        if (url === cover) {
            if (deferred && !motion.paused) {
                const commit = deferred;
                deferred = null;
                commit();
            }
            return;
        }
        deferred = null;
        cover = url;
        const skipTransition = motion.skipTransition;
        if (!backdropOnly) front.classList.toggle("loading", Boolean(url));
        if (!url) {
            onClear?.();
            front.replaceChildren();
            back.replaceChildren();
            tintLights(doc, null, true);
            onLayout?.();
            return;
        }
        const image = doc.createElement("img");
        image.alt = "";
        image.onerror = () => {
            if (cover === url && motion.paused) {
                deferred = image.onerror;
                return;
            }
            if (cover === url) setCover("");
        };
        image.onload = () => {
            if (cover !== url) return;
            if (motion.paused) {
                if (backdropOnly) {
                    image.classList.add("visible");
                    back.replaceChildren(image);
                    tintLights(doc, image, true);
                }
                // Foreground artwork is committed only with the fresh playback snapshot.
                deferred = image.onload;
                return;
            }
            front.classList.remove("loading");
            if (image.parentElement !== back) {
                while (back.children.length > 1) back.firstElementChild.remove();
                const previous = back.firstElementChild;
                back.append(image);
                tintLights(doc, image, skipTransition || motion.skipTransition);
                if (skipTransition || motion.skipTransition) {
                    image.classList.add("visible");
                    previous?.remove();
                } else {
                    requestAnimationFrame(() => image.classList.add("visible"));
                    if (previous) image.addEventListener("transitionend", () => previous.remove(), { once: true });
                }
            }
            if (onClear) {
                const next = image.cloneNode();
                const old = front.lastElementChild;
                front.replaceChildren(next);
                if (!old) onLayout?.();
                next.classList.add("visible");
                if (old && !skipTransition && !motion.skipTransition) {
                    front.prepend(old);
                    swipe(old, next, direction, "X", 100);
                }
            }
        };
        image.src = url;
    };
}

// Carry from seconds to minutes to hours. Even 23:59:59 rolls over in 850 ms.
function digitRollTiming(rank, count) {
    const duration = count === 1 ? 460 : 350;
    const step = count > 1 ? Math.min(145, 500 / (count - 1)) : 0;
    return { duration, delay: rank * step, easing: "cubic-bezier(.32,.02,.18,1)", fill: "backwards" };
}

function createRollingText(element, motion) {
    const countdown = element.className === "countdown";
    const clock = element.id === "clock-time" || countdown;
    let digits = [];
    let previous, pattern;
    return (text, instant = false) => {
        if (instant && countdown) {
            for (const old of element.querySelectorAll(".outgoing")) {
                for (const effect of old.parentElement.getAnimations({ subtree: true })) effect.cancel();
                old.remove();
            }
        }
        if (text === previous) return;
        previous = text;
        const parts = text.split(/(\d)/);
        const layout = text.replace(/\d/g, "#");
        if (pattern !== layout) {
            // First paint or switching HH:MM ↔ HH:MM:SS. Do not animate
            // unrelated places, and leave the separators in place on ticks.
            pattern = layout;
            digits = [];
            element.replaceChildren(...parts.map((part, i) => {
                if (i % 2 === 0) return part;
                const slot = element.ownerDocument.createElement("span");
                slot.className = "digit";
                digits.push(slot);
                return slot;
            }));
        }
        const changed = digits.map((slot, i) => ({
            slot, old: slot.firstElementChild, part: parts[i * 2 + 1],
        })).filter(({ old, part }) => old?.textContent !== part).reverse();
        for (const [rank, { slot, old, part }] of changed.entries()) {
            for (const animation of slot.getAnimations({ subtree: true })) animation.cancel();
            const next = element.ownerDocument.createElement("span");
            next.textContent = part;
            slot.replaceChildren(next);
            if (old && !instant && !motion.skipTransition) {
                old.className = "outgoing";
                old.setAttribute("aria-hidden", "true");
                slot.append(old);
                const options = clock ? digitRollTiming(rank, changed.length) : digitRollTiming(0, 1);
                // Roll the numerals around a horizontal drum. Short travel and
                // a soft edge keep the tops and bottoms from being cut off.
                const center = { transform: "translateY(0) rotateX(0deg)", opacity: 1 };
                const edge = sign => ({
                    transform: clock ? `translateY(${sign * 52}%) rotateX(${-sign * 86}deg)` : `translateY(${sign * 100}%)`,
                    opacity: 0,
                });
                old.animate([center, edge(1)], { ...options, fill: "both" })
                    .onfinish = () => old.remove();
                next.animate([edge(-1), center], options);
            }
        }
    };
}

function trackDirection(previous, next) {
    const offset = previous?.queue?.find((item) => item.id === next.id)?.offset ??
        -(next.queue?.find((item) => item.id === previous?.id)?.offset || 0);
    return offset < 0 ? -1 : 1;
}

function createArtistPhoto(image, motion) {
    let currentCutout;
    let fallback;
    let reveal;
    image.onload = () => {
        reveal?.cancel();
        if (!image.hidden && !motion.skipTransition) {
            reveal = image.animate([{ opacity: 0 }, {}], { duration: 480, easing: "ease-out" });
        }
    };
    function display(url, cutout) {
        image.classList.toggle("cutout", cutout);
        image.hidden = !url;
        if (url) image.src = url;
        else image.removeAttribute("src");
    }
    image.onerror = () => {
        if (image.classList.contains("cutout")) display(fallback, false);
        else image.hidden = true;
    };
    return (photo, cutout) => {
        if (cutout === currentCutout && photo === fallback) return;
        currentCutout = cutout;
        fallback = photo;
        display(cutout || photo, Boolean(cutout));
    };
}

function setQueueHeart(heart, liked, motion) {
    const show = Boolean(liked && motion.likes !== false);
    if (heart.hidden === !show) return;
    heart.hidden = !show;
    for (const effect of heart.getAnimations()) effect.cancel();
    if (motion.skipTransition) return;
    // Keep the grid cell reserved, even during the exit animation.
    const small = { opacity: 0, transform: "scale(.52)", visibility: "visible" };
    const full = { opacity: 1, transform: "scale(1)", visibility: "visible" };
    heart.animate(show
        ? [small, { ...full, transform: "scale(1.09)", offset: .62 }, full]
        : [full, small], { duration: show ? 360 : 220, easing: "ease-out" });
}

function createQueueRow(queue, offset, meter, motion) {
    const doc = queue.ownerDocument;
    const row = queue.appendChild(doc.createElement("li"));
    const panels = Array.from({ length: 2 }, () => {
        const panel = row.appendChild(doc.createElement("div"));
        panel.className = "track";
        panel.hidden = true;
        const art = panel.appendChild(doc.createElement("img"));
        art.className = "artwork";
        art.alt = "";
        art.onerror = () => art.removeAttribute("src");
        const info = panel.appendChild(doc.createElement("div"));
        const title = info.appendChild(doc.createElement("strong"));
        const artist = info.appendChild(doc.createElement("span"));
        const heart = panel.appendChild(doc.createElement("span"));
        heart.className = "like";
        heart.hidden = true;
        heart.setAttribute("role", "img");
        heart.setAttribute("aria-label", "В любимых");
        return { panel, art, title, artist, heart };
    });
    if (offset === 0) {
        row.setAttribute("aria-current", "true");
        row.append(meter);
    }

    let active = 0;
    let previous;
    return (item, direction) => {
        if (previous?.id === item?.id && previous?.title === item?.title &&
            previous?.artist === item?.artist && previous?.cover === item?.cover) {
            setQueueHeart(panels[active].heart, item?.liked, motion);
            previous = item;
            return;
        }
        const old = panels[active].panel;
        active = 1 - active;
        const { panel, art, title, artist, heart } = panels[active];
        for (const layer of [old, panel]) {
            for (const animation of layer.getAnimations()) animation.cancel();
        }
        old.setAttribute("aria-hidden", "true");
        panel.removeAttribute("aria-hidden");
        panel.hidden = !item;
        if (item) {
            setQueueHeart(heart, item.liked, motion);
            title.textContent = item.title;
            artist.textContent = item.artist;
            if (item.cover) art.src = item.cover;
            else art.removeAttribute("src");
        }
        if (motion.skipTransition) {
            old.hidden = true;
        } else {
            const options = { duration: 520, easing: "cubic-bezier(.3,.02,.2,1)" };
            const shift = (sign) => "translateY(" + sign * direction * 100 + "%)";
            if (previous) {
                old.animate([{ opacity: 1 }, { transform: shift(-1), opacity: 0 }], options)
                    .onfinish = () => { old.hidden = true; };
            }
            if (item) panel.animate([{ transform: shift(1), opacity: 0 }, { opacity: 1 }], options);
        }
        previous = item;
    };
}

function createClock(doc, motion = createMotion(doc)) {
    doc.querySelector("main").hidden = true;
    doc.getElementById("clock").hidden = false;
    const source = doc.getElementById("clock-source");
    const time = doc.getElementById("clock-time");
    const date = doc.getElementById("clock-date");
    const showPhoto = createArtistPhoto(doc.getElementById("clock-artist"), motion);
    const showTime = createRollingText(time, motion);
    const showDate = createRollingText(date, motion);
    const queue = doc.getElementById("queue");
    const art = doc.getElementById("art");
    doc.getElementById("clock-heading").prepend(art);
    const wave = createWave(doc.getElementById("wave"), motion);
    const meter = doc.createElement("div");
    meter.id = "meter";
    meter.setAttribute("aria-hidden", "true");
    const bars = Array.from({ length: 3 }, () => meter.appendChild(doc.createElement("i")));
    const rows = [-1, 0, 1, 2].map((offset) => createQueueRow(queue, offset, meter, motion));
    const setCover = createCover(doc, motion);
    const timeFormat = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
    const secondsFormat = new Intl.DateTimeFormat("ru-RU", {
        hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    const dateFormat = new Intl.DateTimeFormat("ru-RU", { weekday: "long", day: "numeric", month: "long" });
    let current;
    let clockTimer;
    function tick() {
        const now = new Date();
        if (motion.time !== false) showTime((motion.seconds ? secondsFormat : timeFormat).format(now));
        if (motion.date !== false) {
            const day = dateFormat.format(now);
            showDate(day[0].toUpperCase() + day.slice(1));
        }
        const interval = motion.time !== false && motion.seconds ? 1000 : 60000;
        clockTimer = setTimeout(tick, interval - now.getTime() % interval);
    }
    tick();

    function setLevels(levels) {
        for (const [i, bar] of bars.entries()) {
            const level = levels?.[i] || 0;
            const height = 0.18 + 0.82 * level ** 1.8;
            bar.style.transform = "scaleY(" + height.toFixed(3) + ")";
        }
    }

    return (data) => {
        if (motion.paused) {
            if (data.backdropOnly) setCover(data.cover, 1, true);
            clearTimeout(clockTimer);
            clockTimer = null;
            wave(false);
            return;
        }
        if (data.title || (!clockTimer && (motion.time !== false || motion.date !== false))) {
            clearTimeout(clockTimer);
            doc.getElementById("clock").dataset.position = motion.clockPosition || "center";
            for (const [element, visible] of [[time, motion.time], [date, motion.date], [source, motion.source]]) {
                element.style.visibility = visible === false ? "hidden" : "";
            }
            if (motion.time !== false || motion.date !== false) tick();
        }
        const changed = data.title && current && data.id !== current.id;
        const direction = changed ? trackDirection(current, data) : 0;
        if (data.title) {
            if (data.id !== current?.id) {
                setLevels();
                wave(false);
            }
            current = data;
            const label = data.source || "";
            if (source.textContent !== label) {
                source.textContent = label;
                for (const effect of source.getAnimations()) effect.cancel();
                if (label && !motion.skipTransition) source.animate([
                    { opacity: 0, transform: "translateY(.25em)" },
                    { opacity: 1, transform: "none" },
                ], { duration: 320, easing: "ease-out" });
            }
            if (motion.portrait) showPhoto(data.photo, data.cutout);
            else showPhoto("");
            queue.style.visibility = motion.queue ? "" : "hidden";
            setCover(data.cover);
        }
        if (!current || data.id !== current.id) return;
        if (data.levels) {
            if (current.playing && !motion.matches) {
                if (motion.queue) setLevels(data.levels);
                wave(true, data.levels);
            }
            return;
        }
        if (data.playing !== undefined) {
            current.playing = data.playing;
            if (!data.playing) setLevels();
        }
        wave(current.playing);
        if (motion.matches) setLevels();
        if (!data.queue || !motion.queue) return;
        current.queue = data.queue;
        for (const [index, show] of rows.entries()) {
            const offset = index - 1;
            show(offset === 0 ? current : data.queue.find((item) => item.offset === offset), direction);
        }
    };
}

function lyricRows(data) {
    const timed = data.lines?.filter(line => Number.isFinite(line.fromSec) && line.text.trim());
    if (timed?.length) return timed;
    return (data.text || "").split(/\r\n?|\n/).map(text => text.trim()).filter(Boolean)
        .slice(0, 1000).map(text => ({ text }));
}

function lyricIndex(lines, position, duration) {
    if (!lines.length) return -1;
    if (lines[0].fromSec != null) {
        // Timecodes arrive sorted. Equal timestamps select the last line of the group.
        let lo = 0, hi = lines.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (lines[mid].fromSec <= position) lo = mid + 1;
            else hi = mid;
        }
        return lo - 1;
    }
    if (!(duration > 0)) return 0;
    return Math.min(lines.length - 1, Math.floor(Math.max(0, position) / duration * lines.length));
}

function nextLyricTime(lines, index, duration) {
    if (index + 1 >= lines.length) return Infinity;
    return lines[index + 1].fromSec ?? (duration > 0 ? (index + 1) * duration / lines.length : Infinity);
}

function introTime(lines, position) {
    const left = Math.ceil(lines[0]?.fromSec - position);
    return left > 0 ? formatTime(left) : "";
}

function lyricWindow(lines, index, countdown = "") {
    return Array.from({ length: 5 }, (_, slot) => {
        const number = index + slot - 1;
        const text = lines[number]?.text ?? (slot === 0 ? "..." : slot === 1 ? countdown : "");
        return { number, text, active: slot === 1 && (index >= 0 || Boolean(countdown)) };
    });
}

// One fixed viewport, one transform per step. Only the text inside a slot can shrink.
function createLyricStrip(viewport, motion) {
    const doc = viewport.ownerDocument;
    const strip = doc.createElement("div");
    strip.id = "lyric-strip";
    viewport.appendChild(strip);
    const measure = doc.createElement("canvas").getContext("2d");
    const prepared = new Map();
    const lookahead = 10;
    let lines = [], active, width, movement, outgoing, intro;
    let fade;

    function finishStep() {
        movement?.cancel();
        outgoing?.remove();
        movement = outgoing = null;
    }

    function makeRow(number, text) {
        const row = doc.createElement("p");
        row.dataset.line = number;
        const label = doc.createElement("span");
        label.textContent = text;
        row.appendChild(label);
        if (number >= 0 && text && measure) {
            const size = measure.measureText(text).width;
            if (size > width) label.style.fontSize = Math.max(.7, width / size) + "em";
        }
        return row;
    }

    function prepare(index) {
        const start = index - 1;
        const end = index + 3 + lookahead;
        for (const number of prepared.keys()) {
            if (number < start || number > end) prepared.delete(number);
        }
        for (let n = Math.max(0, start); n <= end && n < lines.length; n++) {
            if (!prepared.has(n)) prepared.set(n, makeRow(n, lines[n].text));
        }
    }

    function resize() {
        if (viewport.hidden || !lines.length) return;
        const style = getComputedStyle(viewport);
        width = Math.max(1, viewport.clientWidth - 2);
        if (measure) {
            measure.font = style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
            measure.letterSpacing = style.letterSpacing;
        }
        prepared.clear();
        // On resize refit the existing nodes, keeping a running translation intact.
        if (active == null) return;
        prepare(active);
        for (const row of strip.children) {
            const number = Number(row.dataset.line);
            const next = prepared.get(number);
            if (!next) continue;
            row.firstChild.style.fontSize = next.firstChild.style.fontSize;
            prepared.set(number, row);
        }
    }

    function reset(rows, pending, retime = false) {
        // A new voice anchor changes timestamps while keeping the five text
        // nodes, countdown and measured lookahead intact.
        if (retime && rows.length && rows.length === lines.length &&
            rows.every((row, i) => row.text === lines[i].text)) {
            lines = rows;
            return;
        }
        finishStep();
        fade?.cancel();
        active = intro = undefined;
        lines = rows;
        prepared.clear();
        strip.replaceChildren();
        viewport.hidden = motion.lyrics === false || (!pending && !lines.length);
        if (viewport.hidden) return;
        if (!lines.length) {
            strip.appendChild(makeRow(-1, "..."));
            return;
        }
        resize();
    }

    function show(position, track, jump) {
        if (!lines.length) return Infinity;
        const index = lyricIndex(lines, position, track.duration);
        const next = nextLyricTime(lines, index, track.duration);
        if (jump || motion.skipTransition) finishStep();
        if (index === active) {
            if (intro) intro(introTime(lines, position), jump);
            return next;
        }
        const first = active == null;
        const scroll = !jump && !motion.skipTransition && !first && index === active + 1;
        finishStep();
        active = index;
        prepare(index);
        const countdown = index < 0 && motion.countdown !== false ? introTime(lines, position) : "";
        const rows = lyricWindow(lines, index, countdown).map(({ number, text, active: isActive }) => {
            const row = prepared.get(number) || makeRow(number, text);
            row.classList.toggle("active", isActive);
            return row;
        });
        intro = null;
        if (countdown) {
            const label = rows[1].firstChild;
            label.className = "countdown";
            intro = createRollingText(label, motion);
            intro(countdown);
        }
        if (!scroll) {
            strip.replaceChildren(...rows);
            if (first && !motion.skipTransition) {
                fade = strip.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, easing: "ease-out" });
            }
            return next;
        }
        // Keep the outgoing row visible above the grid until it clears the viewport.
        outgoing = strip.firstChild;
        outgoing.classList.add("leaving");
        if (index === 0) {
            strip.children[1].replaceWith(rows[0]);
            rows[0].firstChild.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 350 });
        }
        strip.appendChild(rows[4]);
        const duration = Math.min(380, (next - position) / track.speed * 800);
        movement = strip.animate([
            { transform: "translate3d(0, var(--line-step), 0)" },
            { transform: "translate3d(0, 0, 0)" },
        ], { duration, easing: "cubic-bezier(.25,.65,.3,1)" });
        movement.onfinish = event => {
            if (event.target === movement) finishStep();
        };
        return next;
    }

    return { reset, show, resize };
}

function animateTrackHeading(title, artist, direction, motion) {
    // The same DOM nodes survive track changes, even when the previous slide
    // was frozen mid-frame. A fresh snapshot must never inherit that slide.
    for (const [element, delay] of [[title, 0], [artist, 65]]) {
        for (const effect of element.getAnimations()) effect.cancel();
        if (motion.skipTransition) continue;
        element.animate([
            { transform: "translateX(" + direction * 4 + "%)", opacity: 0 },
            { transform: "none", opacity: 1 },
        ], { duration: 460, delay, fill: "backwards", easing: "ease-out" });
    }
}

function createView(doc, motion = createMotion(doc)) {
    const byId = (id) => doc.getElementById(id);
    const lyrics = byId("lyrics");
    const showPhoto = createArtistPhoto(byId("photo"), motion);
    const title = doc.querySelector("h1");
    const heading = byId("heading");
    // Reserve roughly three full-size lines, letting long names wrap at a smaller size.
    function fitTitle() {
        const height = parseFloat(getComputedStyle(heading).lineHeight) * 3 + 1;
        title.style.fontSize = "";
        if (heading.offsetHeight <= height) return;
        let low = .24, high = 1;
        for (let i = 0; i < 6; i++) {
            const size = (low + high) / 2;
            title.style.fontSize = size + "em";
            if (heading.offsetHeight > height) high = size;
            else low = size;
        }
        title.style.fontSize = low + "em";
    }
    const strip = createLyricStrip(lyrics, motion);
    function fitContent() {
        fitTitle();
        strip.resize();
    }
    window.addEventListener("resize", fitContent);
    doc.fonts?.addEventListener("loadingdone", fitContent);
    const elapsed = byId("elapsed");
    const wave = createWave(byId("wave"), motion);
    const setCover = createCover(doc, motion, () => {
        cover = "";
        wave(false);
    }, fitContent);
    const numberFormat = new Intl.NumberFormat("ru-RU");
    const plural = new Intl.PluralRules("ru-RU");
    const listeners = { one: "слушатель", few: "слушателя", many: "слушателей" };
    let track;
    let cover;
    let lines = [];
    let showLyrics, showCountdown;
    let timer, timeOrigin, base, lastPosition;

    function positionAt(now) {
        const offset = track.playing ? (now - timeOrigin) * track.speed / 1000 : 0;
        return Math.min(base + offset, track.duration || Infinity);
    }

    function tick(jump = false) {
        clearTimeout(timer);
        const position = lastPosition = positionAt(performance.now());
        elapsed.style.transform = "scaleX(" + (track.duration ? position / track.duration : 0) + ")";
        const time = byId("time");
        const value = formatTime(position);
        if (time.textContent !== value) time.textContent = value;
        const next = strip.show(position, track, jump);
        if (track.duration && position >= track.duration) {
            wave(false);
        } else if (track.playing && (lines.length || !byId("progress").hidden)) {
            // Keep the progress bar cheap, but wake exactly at the next lyric boundary.
            const until = (next - position) / track.speed * 1000;
            timer = setTimeout(tick, Math.min(100, Math.max(1, Math.ceil(until))));
        }
    }

    return (data) => {
        if (motion.paused) {
            if (data.backdropOnly) setCover(data.cover, 1, true);
            clearTimeout(timer);
            wave(false);
            return;
        }
        if (data.levels) {
            if (track?.playing && cover && track.id === data.id) wave(true, data.levels);
            return;
        }
        if (data.queue && !data.title) {
            if (track?.id === data.id) track.queue = data.queue;
            return;
        }
        const changed = track?.id !== data.id;
        if (changed && !motion.restoring) {
            wave(false);
            elapsed.style.transition = "none";
            elapsed.style.transform = "scaleX(0)";
            elapsed.getBoundingClientRect();
            elapsed.style.transition = "";
        }
        if (data.title) {
            const direction = trackDirection(track, data);
            cover = data.cover;
            setCover(data.cover, direction);
            const artist = byId("artist");
            title.textContent = data.title;
            byId("artist").hidden = !data.artist;
            byId("name").textContent = data.artist;
            byId("listeners").hidden = motion.listeners === false;
            byId("listeners").textContent = data.listeners
                ? numberFormat.format(data.listeners) + " " + listeners[plural.select(data.listeners)] + " за месяц" : "";
            showPhoto(data.photo);
            if (changed && track) animateTrackHeading(title, artist, direction, motion);
            const credit = byId("lyrics-credit");
            credit.hidden = !data.lyricsProvider || motion.lyrics === false;
            credit.textContent = credit.hidden ? "" : data.lyricsProvider;
            if (changed || showLyrics !== motion.lyrics || showCountdown !== motion.countdown ||
                track.hasLyrics !== data.hasLyrics || track.text !== data.text ||
                JSON.stringify(track.lines) !== JSON.stringify(data.lines)) {
                const retime = !changed && showLyrics === motion.lyrics && showCountdown === motion.countdown;
                showLyrics = motion.lyrics;
                showCountdown = motion.countdown;
                lines = showLyrics === false ? [] : lyricRows(data);
                strip.reset(lines, data.hasLyrics, retime);
            }
            fitTitle();
        }
        const now = performance.now();
        const jump = changed || data.seek || !data.playing || !track.playing || motion.restoring || data.speed !== track.speed ||
            data.position < track.position || Math.abs(data.position - positionAt(now)) > .45;
        // A slightly delayed progress sample must not rewind the line we just drew.
        base = jump ? data.position : Math.max(lastPosition, data.position);
        timeOrigin = now;
        track = data.title ? data : { ...track, ...data };
        wave(track.playing && Boolean(cover));
        byId("progress").hidden = motion.progress === false || !track.duration;
        byId("duration").textContent = formatTime(track.duration);
        if (motion.restoring || data.seek) elapsed.style.transition = "none";
        tick(jump);
        if (motion.restoring || data.seek) {
            elapsed.getBoundingClientRect();
            elapsed.style.transition = "";
        }
    };
}

// A capture overlay can hide Chromium independently of the Windows coverage
// watcher. Keep one current snapshot and resume only when both report visible.
function bindWallpaper(doc, ipc, motion, light, draw) {
    let options = {};
    let hidden = false;
    let awaitingSnapshot = false;
    let latest;
    function freeze() {
        if (motion.paused) return;
        motion.set({ ...options, paused: true });
        light({});
        draw({});
    }
    function render(data) {
        if (hidden || options.paused || awaitingSnapshot) return;
        if (motion.paused) {
            if (!latest) return;
            data = latest;
            motion.set({ ...options, paused: false });
            motion.restoring = true;
        }
        try {
            if (data.playing !== undefined) doc.body.classList.toggle("playing", data.playing);
            light(data);
            draw(data);
        } finally {
            motion.restoring = false;
        }
    }
    ipc.on("appya:wallpaper:options", (_event, value) => {
        options = value;
        if (options.paused) awaitingSnapshot = true;
        if (hidden || options.paused) return freeze();
        // After a native pause the next draw contains the fresh player snapshot.
        if (!motion.paused) {
            motion.set(options);
            light({});
        }
    });
    ipc.on("appya:wallpaper:backdrop", (_event, cover) => {
        if (options.paused && motion.paused && cover) draw({ backdropOnly: true, cover });
    });
    ipc.on("appya:wallpaper:draw", (_event, data) => {
        if (data.title && !options.paused) awaitingSnapshot = false;
        if (!data.levels) latest = data.title ? data : { ...latest, ...data };
        render(data);
    });
    doc.addEventListener("visibilitychange", () => {
        if (hidden === doc.hidden) return;
        hidden = doc.hidden;
        if (hidden) freeze();
        else if (latest) render(latest);
    });
}

if (typeof document === "undefined" && typeof module !== "undefined") {
    module.exports = { lyricRows, lyricIndex, lyricWindow, nextLyricTime, introTime, createLyricStrip,
        createMotion, bindWallpaper, createRollingText, setQueueHeart, animateTrackHeading };
} else if (typeof document !== "undefined") {
    const { ipcRenderer } = require("electron");
    window.addEventListener("DOMContentLoaded", () => {
        const query = new URLSearchParams(location.search);
        const number = query.get("number");
        if (/^\d+$/.test(number)) {
            document.body.className = "identify";
            document.body.textContent = number;
            return;
        }
        const motion = createMotion(document);
        const light = createLiquid(document.getElementById("liquid"), motion);
        const draw = query.get("view") === "clock" ? createClock(document, motion) : createView(document, motion);
        let presented = false;
        bindWallpaper(document, ipcRenderer, motion, light, data => {
            draw(data);
            if (presented || motion.paused || !data.title) return;
            presented = true;
            // Allow Chromium to composite a populated frame before exposing the window.
            requestAnimationFrame(() => requestAnimationFrame(() => ipcRenderer.send("appya:wallpaper:ready")));
        });
    }, { once: true });
}
