"use strict";

function formatTime(seconds) {
	const value = Math.floor(seconds);
	return Math.floor(value / 60) + ":" + String(value % 60).padStart(2, "0");
}

function createView(doc) {
	const byId = (id) => doc.getElementById(id);
	const main = doc.querySelector("main");
	const lyrics = byId("lyrics");
	const photo = byId("photo");
	const numberFormat = new Intl.NumberFormat("ru-RU");
	const plural = new Intl.PluralRules("ru-RU");
	const listeners = { one: "слушатель", few: "слушателя", many: "слушателей" };
	let track;
	let cover;
	let lines = [];
	let active = -2;
	let timer;
	let timeOrigin;

	function setCover(url) {
		if (url === cover) return;
		cover = url;
		const front = byId("cover");
		const back = byId("backdrop");
		if (!url) {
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
			for (const [layer, item] of [[front, image], [back, image.cloneNode()]]) {
				while (layer.children.length > 1) layer.firstElementChild.remove();
				const old = layer.firstElementChild;
				layer.append(item);
				requestAnimationFrame(() => item.classList.add("visible"));
				if (old) setTimeout(() => old.remove(), 1250);
			}
		};
		image.src = url;
	}

	function showLine(position) {
		if (!lines.length) return;
		const index = lines.findLastIndex((line) => line.fromSec <= position);
		if (index === active) return;
		active = index;
		const start = Math.max(0, Math.min(index - 1, lines.length - 3));
		lyrics.replaceChildren();
		for (const line of lines.slice(start, start + 3)) {
			const row = doc.createElement("p");
			row.textContent = line.text;
			if (line === lines[active]) row.className = "active";
			lyrics.append(row);
		}
	}

	function tick() {
		const offset = track.playing ? (performance.now() - timeOrigin) * track.speed / 1000 : 0;
		const position = Math.min(track.position + offset, track.duration || Infinity);
		byId("elapsed").style.transform = "scaleX(" + (track.duration ? position / track.duration : 0) + ")";
		byId("time").textContent = formatTime(position);
		showLine(position);
		if (track.duration && position >= track.duration) clearInterval(timer);
	}

	photo.onerror = () => { photo.hidden = true; };
	return (data) => {
		if (data.title) {
			setCover(data.cover);
			doc.querySelector("h1").textContent = data.title;
			byId("artist").hidden = !data.artist;
			byId("name").textContent = data.artist;
			byId("listeners").textContent = data.listeners
				? numberFormat.format(data.listeners) + " " + listeners[plural.select(data.listeners)] + " за месяц" : "";
			photo.hidden = !data.photo;
			if (data.photo && photo.src !== data.photo) photo.src = data.photo;
			if (!data.photo) photo.removeAttribute("src");
			lines = data.lines?.filter((line) => line.text.trim()) || [];
			active = -2;
			lyrics.textContent = lines.length ? "" : data.text?.trim() || "";
			lyrics.classList.toggle("plain", !lines.length);
			main.classList.toggle("simple", !lines.length && !lyrics.textContent);
		}
		track = data;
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
		const draw = createView(document);
		ipcRenderer.on("appya:wallpaper:draw", (_event, data) => draw(data));
	}, { once: true });
}
