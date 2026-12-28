"use strict";

function formatTime(seconds) {
	const value = Math.floor(seconds);
	return Math.floor(value / 60) + ":" + String(value % 60).padStart(2, "0");
}

function createGpuWave(canvas) {
	const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false });
	if (!gl) return null;
	const program = gl.createProgram();
	function shader(type, source) {
		const shader = gl.createShader(type);
		gl.shaderSource(shader, source);
		gl.compileShader(shader);
		gl.attachShader(program, shader);
		gl.deleteShader(shader);
	}
	shader(gl.VERTEX_SHADER, `#version 300 es
		out vec2 point;
		void main() {
			point = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0;
			gl_Position = vec4(point, 0.0, 1.0);
		}`);
	shader(gl.FRAGMENT_SHADER, `#version 300 es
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
	gl.linkProgram(program);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
		console.warn("[AppYa/wallpaper]", gl.getProgramInfoLog(program));
		return null;
	}
	gl.useProgram(program);
	const motion = gl.getUniformLocation(program, "motion");
	const pulse = gl.getUniformLocation(program, "beat");
	return (phase, levels, beat) => {
		gl.uniform4f(motion, phase, ...levels);
		gl.uniform1f(pulse, beat);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
	};
}

function createWave(canvas) {
	const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
	const glow = canvas.ownerDocument.getElementById("halo");
	let draw = createGpuWave(canvas);
	let frame;
	let lastTime;
	let phase = 0;
	let levels = [0, 0, 0];
	let target = [0, 0, 0];
	let bassAverage = 0;
	let attack = 0;
	let beat = 0;
	let playing = false;

	// Keep the same motion on systems where Chromium cannot create a GPU context.
	if (!draw) {
		const ctx = canvas.getContext("2d");
		const center = canvas.width / 2;
		let lastDraw = -Infinity;
		draw = (phase, [bass, mids, highs], beat) => {
			if (!ctx || lastTime - lastDraw < 1000 / 30) return;
			lastDraw = lastTime;
			ctx.clearRect(0, 0, canvas.width, canvas.height);
			ctx.strokeStyle = "#fff";
			ctx.globalAlpha = 0.2 + 0.15 * highs;
			for (let layer = 0; layer < 3; layer++) {
				ctx.beginPath();
				for (let i = 0; i < 180; i++) {
					const angle = i * Math.PI / 90;
					const radius = center * (0.715 + 0.025 * layer + 0.025 * (bass + beat)
						+ (0.03 + 0.022 * mids) * Math.sin(3 * angle + phase + layer)
						+ (0.015 + 0.015 * highs) * Math.cos(5 * angle - phase * 1.4 + layer));
					ctx.lineTo(center + radius * Math.cos(angle), center + radius * Math.sin(angle));
				}
				ctx.closePath();
				ctx.stroke();
			}
		};
	}

	function animate(now) {
		const dt = Math.min(0.05, (now - (lastTime ?? now)) / 1000);
		lastTime = now;
		const blend = 1 - Math.exp(-dt * 16);
		for (let i = 0; i < 3; i++) levels[i] += (target[i] - levels[i]) * blend;
		attack *= Math.exp(-dt * 5);
		beat += (attack - beat) * (1 - Math.exp(-dt * 32));
		phase += dt * (0.55 + levels[1] * 0.5);
		draw(phase, levels, beat);
		const opacity = beat > 0.01 ? beat : 0;
		if (opacity || glow.style.opacity !== "0") glow.style.opacity = opacity;
		frame = requestAnimationFrame(animate);
	}

	function sync() {
		if (playing && !reducedMotion.matches) {
			if (!frame) frame = requestAnimationFrame(animate);
		} else {
			cancelAnimationFrame(frame);
			frame = lastTime = null;
			glow.style.opacity = 0;
		}
	}
	reducedMotion.addEventListener("change", sync);
	canvas.addEventListener("webglcontextrestored", () => { draw = createGpuWave(canvas) || draw; });
	return (active, bands) => {
		playing = active;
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

function createCover(doc, onClear) {
	const front = doc.getElementById("cover");
	const back = doc.getElementById("colors");
	const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
	let cover;
	return function setCover(url, direction = 1) {
		if (url === cover) return;
		cover = url;
		if (!url) {
			onClear?.();
			front.replaceChildren();
			back.replaceChildren();
			return;
		}
		const image = doc.createElement("img");
		image.alt = "";
		image.onerror = () => {
			if (cover === url) setCover("");
		};
		image.onload = () => {
			if (cover !== url) return;
			while (back.children.length > 1) back.firstElementChild.remove();
			const previous = back.firstElementChild;
			back.append(image);
			requestAnimationFrame(() => image.classList.add("visible"));
			if (previous) setTimeout(() => previous.remove(), 1250);
			if (onClear) {
				const next = image.cloneNode();
				const old = front.lastElementChild;
				front.replaceChildren(next);
				next.classList.add("visible");
				if (old && !motion.matches) {
					front.prepend(old);
					swipe(old, next, direction, "X", 100);
				}
			}
		};
		image.src = url;
	};
}

function createRollingText(element) {
	const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
	const digits = [];
	let previous;
	return (text) => {
		if (text === previous) return;
		previous = text;
		const parts = text.split(/(\d)/);
		const count = (parts.length - 1) / 2;
		if (digits.length > count) digits.splice(0, digits.length - count);
		while (digits.length < count) {
			const slot = element.ownerDocument.createElement("span");
			slot.className = "digit";
			digits.unshift(slot);
		}
		const nodes = parts.map((part, index) => {
			if (index % 2 === 0) return part;
			const slot = digits[(index - 1) / 2];
			const old = slot.firstElementChild;
			if (old?.textContent === part) return slot;
			const next = element.ownerDocument.createElement("span");
			next.textContent = part;
			slot.replaceChildren(next);
			if (old && !motion.matches) {
				old.className = "outgoing";
				slot.append(old);
				const options = { duration: 650, easing: "cubic-bezier(.3,.02,.2,1)" };
				old.animate([{ transform: "translateY(0)" }, { transform: "translateY(100%)" }], options)
					.onfinish = () => old.remove();
				next.animate([{ transform: "translateY(-100%)" }, { transform: "translateY(0)" }], options);
			}
			return slot;
		});
		element.replaceChildren(...nodes);
	};
}

function trackDirection(previous, next) {
	const offset = previous?.queue?.find((item) => item.id === next.id)?.offset ??
		-(next.queue?.find((item) => item.id === previous?.id)?.offset || 0);
	return offset < 0 ? -1 : 1;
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
		return { panel, art, title, artist };
	});
	if (offset === 0) {
		row.setAttribute("aria-current", "true");
		row.append(meter);
	}

	let active = 0;
	let previous;
	return (item, direction) => {
		if (previous?.id === item?.id && previous?.title === item?.title &&
			previous?.artist === item?.artist && previous?.cover === item?.cover) return;
		const old = panels[active].panel;
		active = 1 - active;
		const { panel, art, title, artist } = panels[active];
		for (const layer of [old, panel]) {
			for (const animation of layer.getAnimations()) animation.cancel();
		}
		old.setAttribute("aria-hidden", "true");
		panel.removeAttribute("aria-hidden");
		panel.hidden = !item;
		if (item) {
			title.textContent = item.title;
			artist.textContent = item.artist;
			if (item.cover) art.src = item.cover;
			else art.removeAttribute("src");
		}
		if (motion.matches) {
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

function createClock(doc) {
	doc.querySelector("main").hidden = true;
	doc.getElementById("clock").hidden = false;
	const showTime = createRollingText(doc.getElementById("clock-time"));
	const showDate = createRollingText(doc.getElementById("clock-date"));
	const queue = doc.getElementById("queue");
	const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
	const meter = doc.createElement("div");
	meter.id = "meter";
	meter.setAttribute("aria-hidden", "true");
	const bars = Array.from({ length: 3 }, () => meter.appendChild(doc.createElement("i")));
	const rows = [-1, 0, 1, 2].map((offset) => createQueueRow(queue, offset, meter, motion));
	const setCover = createCover(doc);
	const timeFormat = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
	const dateFormat = new Intl.DateTimeFormat("ru-RU", { weekday: "long", day: "numeric", month: "long" });
	let current;
	function tick() {
		const now = new Date();
		showTime(timeFormat.format(now));
		const day = dateFormat.format(now);
		showDate(day[0].toUpperCase() + day.slice(1));
		setTimeout(tick, 60000 - now.getTime() % 60000);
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
		const changed = data.title && current && data.id !== current.id;
		const direction = changed ? trackDirection(current, data) : 0;
		if (data.title) {
			if (data.id !== current?.id) setLevels();
			current = data;
			setCover(data.cover);
		}
		if (!current || data.id !== current.id) return;
		if (data.levels) {
			if (current.playing) setLevels(data.levels);
			return;
		}
		if (data.playing !== undefined) {
			current.playing = data.playing;
			if (!data.playing) setLevels();
		}
		if (!data.queue) return;
		current.queue = data.queue;
		for (const [index, show] of rows.entries()) {
			const offset = index - 1;
			show(offset === 0 ? current : data.queue.find((item) => item.offset === offset), direction);
		}
	};
}

function createView(doc) {
	const byId = (id) => doc.getElementById(id);
	const main = doc.querySelector("main");
	const lyrics = byId("lyrics");
	const photo = byId("photo");
	const elapsed = byId("elapsed");
	const wave = createWave(byId("wave"));
	const setCover = createCover(doc, () => {
		cover = "";
		wave(false);
	});
	const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
	const numberFormat = new Intl.NumberFormat("ru-RU");
	const plural = new Intl.PluralRules("ru-RU");
	const listeners = { one: "слушатель", few: "слушателя", many: "слушателей" };
	let track;
	let cover;
	let lines = [];
	let active = -2;
	let timer;
	let timeOrigin;

	function showLine(position) {
		if (!lines.length) return;
		const index = lines.findLastIndex((line) => line.fromSec <= position);
		if (index === active) return;
		const animate = active !== -2 && track.playing && !reducedMotion.matches;
		const direction = index > active ? 1 : -1;
		active = index;
		const start = Math.max(0, Math.min(index - 1, lines.length - 3));
		const previous = new Map(Array.from(lyrics.children, (row) => [Number(row.dataset.line), row]));
		const tops = new Map();
		if (animate) {
			for (const row of previous.values()) tops.set(row, row.getBoundingClientRect().top);
		}
		const rows = lines.slice(start, start + 3).map((line, offset) => {
			const number = start + offset;
			let row = previous.get(number);
			if (!row) {
				row = doc.createElement("p");
				row.dataset.line = number;
				row.textContent = line.text;
			}
			row.classList.toggle("active", number === index);
			return row;
		});
		for (const row of previous.values()) {
			if (!rows.includes(row)) row.remove();
		}
		for (const [i, row] of rows.entries()) {
			if (row !== lyrics.children[i]) lyrics.insertBefore(row, lyrics.children[i] || null);
		}
		lyrics.classList.remove("compact");
		if (lyrics.scrollHeight > lyrics.clientHeight + 1) lyrics.classList.add("compact");
		if (!animate) return;
		for (const row of rows) {
			const delta = tops.get(row) - row.getBoundingClientRect().top;
			if (delta === 0) continue;
			const from = tops.has(row) ? delta + "px" : direction * 0.65 + "em";
			const initial = { transform: "translateY(" + from + ")" };
			if (!tops.has(row)) initial.opacity = 0;
			row.animate([initial, { transform: "none" }], {
				duration: 360, easing: "cubic-bezier(.2,.75,.25,1)",
			});
		}
	}

	function tick() {
		const offset = track.playing ? (performance.now() - timeOrigin) * track.speed / 1000 : 0;
		const position = Math.min(track.position + offset, track.duration || Infinity);
		elapsed.style.transform = "scaleX(" + (track.duration ? position / track.duration : 0) + ")";
		byId("time").textContent = formatTime(position);
		showLine(position);
		if (track.duration && position >= track.duration) {
			clearInterval(timer);
			wave(false);
		}
	}

	photo.onerror = () => { photo.hidden = true; };
	return (data) => {
		if (data.levels) {
			if (track?.playing && cover && track.id === data.id) wave(true, data.levels);
			return;
		}
		if (data.queue && !data.title) {
			if (track?.id === data.id) track.queue = data.queue;
			return;
		}
		const changed = track?.id !== data.id;
		if (changed) {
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
			const title = doc.querySelector("h1");
			const artist = byId("artist");
			title.textContent = data.title;
			byId("artist").hidden = !data.artist;
			byId("name").textContent = data.artist;
			byId("listeners").textContent = data.listeners
				? numberFormat.format(data.listeners) + " " + listeners[plural.select(data.listeners)] + " за месяц" : "";
			photo.hidden = !data.photo;
			if (data.photo && photo.src !== data.photo) photo.src = data.photo;
			if (!data.photo) photo.removeAttribute("src");
			if (changed && track && !reducedMotion.matches) {
				for (const [element, delay] of [[title, 0], [artist, 65]]) {
					element.animate([
						{ transform: "translateX(" + direction * 4 + "%)", opacity: 0 },
						{ transform: "none", opacity: 1 },
					], { duration: 460, delay, fill: "backwards", easing: "ease-out" });
				}
			}
			if (changed || track.text !== data.text || JSON.stringify(track.lines) !== JSON.stringify(data.lines)) {
				lines = data.lines?.filter((line) => line.text.trim()) || [];
				active = -2;
				lyrics.textContent = lines.length ? "" : data.text?.trim() || "";
				lyrics.classList.toggle("plain", !lines.length);
				main.classList.toggle("simple", !lines.length && !lyrics.textContent);
			}
		}
		track = data.title ? data : { ...track, ...data };
		wave(track.playing && Boolean(cover));
		timeOrigin = performance.now();
		byId("progress").hidden = !track.duration;
		byId("duration").textContent = formatTime(track.duration);
		clearInterval(timer);
		if (track.playing) timer = setInterval(tick, 100);
		tick();
	};
}

if (typeof document !== "undefined") {
	const { ipcRenderer } = require("electron");
	window.addEventListener("DOMContentLoaded", () => {
		const clock = new URLSearchParams(location.search).get("view") === "clock";
		const draw = clock ? createClock(document) : createView(document);
		ipcRenderer.on("appya:wallpaper:draw", (_event, data) => {
			if (data.playing !== undefined) document.body.classList.toggle("playing", data.playing);
			draw(data);
		});
	}, { once: true });
}
