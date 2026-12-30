// One set of document listeners per page, one control strip per live video.
(() => {
	const mounted = new Map();
	const documentListeners = [];
	let dragged, seeking;
	const playerSelector = '[aria-label="Video player"], [aria-label="Видеоплеер"]';
	const down = "pointerdown mousedown touchstart";
	const up = "pointerup mouseup touchend pointercancel touchcancel";
	const stop = event => event.stopPropagation();
	const clamp = (n, max) => Math.min(max, Math.max(0, Number(n) || 0));
	const fullscreen = () => document.fullscreenElement || document.webkitFullscreenElement;
	const sourceOf = video => video.currentSrc || video.src || video.getAttribute?.("src");
	function listen(list, node, events, handler, capture = false) {
		if (!node?.addEventListener) return;
		for (const type of events.split(" ")) {
			node.addEventListener(type, handler, capture);
			list.push(() => node.removeEventListener?.(type, handler, capture));
		}
	}
	function clear(list) {
		for (const remove of list.splice(0)) remove();
	}
	function bindDocument() {
		if (documentListeners.length) return;
		const on = (events, handler) => listen(documentListeners, document, events, handler, true);
		on(down, e => { dragged = e.target?.closest?.(".instagram-video-controls"); });
		on("dragstart", e => {
			if (!dragged?.closest?.("a[href]")?.contains(e.target)) return;
			e.preventDefault();
			stop(e);
		});
		const release = () => {
			const bar = dragged;
			dragged = null;
			if (bar && bar !== seeking) bar._released?.();
			seeking?._endScrub();
		};
		on(up, release);
		const hide = () => {
			for (const bar of mounted.values()) bar._hideControls();
		};
		on("mouseleave", e => {
			if (e.target === document.documentElement && !e.relatedTarget) hide();
		});
		listen(documentListeners, globalThis.window, "blur", () => { release(); hide(); });
		on("fullscreenchange webkitfullscreenchange", () => {
			for (const bar of mounted.values()) bar._updateUi();
		});
	}

	function formatVideoTime(seconds) {
		const t = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
		const hours = Math.floor(t / 3600), minutes = Math.floor(t / 60) % 60;
		const two = n => String(n).padStart(2, "0");
		return (hours ? hours + ":" + two(minutes) : minutes) + ":" + two(t % 60);
	}

	// Instagram may put the tap-to-pause overlay beside the video. Stop at
	// the first shared ancestor with other videos instead of crossing cards.
	function overlayFor(host, video) {
		let node = host;
		for (let depth = 0; node && node !== document.body && depth < 5; depth++, node = node.parentElement) {
			if (node.querySelectorAll?.("video")?.length > 1) break;
			const overlay = node.querySelector?.(playerSelector) || node.querySelector?.("[data-instancekey]");
			if (overlay && overlay !== video && overlay.tagName !== "VIDEO") return overlay;
			if (node.tagName === "ARTICLE") break;
		}
		return host;
	}

	// A post may have a volume slider inside the player AND a floating button
	// in a sibling layer. Never search an entire feed or cross into a carousel.
	function soundScope(host) {
		let root = host;
		for (let depth = 0; depth < 7 && root.tagName !== "ARTICLE"; depth++) {
			const parent = root.parentElement;
			if (!parent || parent === document.body || /^(MAIN|SECTION|HTML)$/.test(parent.tagName) ||
				parent.querySelectorAll?.("video")?.length !== 1) break;
			root = parent;
		}
		return root;
	}

	const hiddenClass = "instagram-native-sound-hidden";
	const volumeLabels = [
		/^(?:включить(?: или (?:выключить|отключить))?|выключить|отключить|переключить|вернуть|вкл\.?|выкл\.?) (?:звук|аудио)(?: (?:видео|ролика|в видео|в ролике))?$/iu,
		/^(?:(?:звук|аудио) (?:включен[оа]?|выключен[оа]?|отключен[оа]?)|без звука|(?:регулировать |настроить |изменить )?громкость)$/iu,
		/^(?:un)?mute(?:d| (?:audio|sound|video|reel|volume))?$/i,
		/^(?:(?:turn )?(?:audio|sound) (?:is )?(?:on|off|muted|unmuted)|(?:adjust |toggle )?volume|(?:tap|click) (?:for sound|to (?:un)?mute))$/i,
	];
	const isVolumeLabel = text => {
		if (!text) return false;
		const label = text.trim().replace(/\s+/g, " ").replace(/ё/gi, "е").replace(/\.$/, "");
		return volumeLabels.some(pattern => pattern.test(label));
	};
	function nativeVolume(root, targets) {
		const selector = '[aria-label], [title], svg title, [role="slider"], [data-testid*="mute" i]';
		for (const node of root.querySelectorAll?.(selector) || []) {
			if (node.closest?.(".instagram-ui")) continue;
			const title = node.tagName?.toLowerCase() === "title";
			const labels = [node.getAttribute?.("aria-label"), node.getAttribute?.("title"), title && node.textContent];
			if (!labels.some(isVolumeLabel) &&
				!/(?:^|[-_])(?:un)?mute(?:[-_]button)?$/i.test(node.getAttribute?.("data-testid") || "")) continue;
			const symbol = title ? node.closest?.("svg") : node;
			const slider = symbol?.closest?.('[role="slider"]');
			const button = symbol?.closest?.('button, [role="button"], [tabindex="0"]');
			let control = slider || button;
			// Some posts use a labelled wrapper without a button role.
			if (!control && (symbol?.tagName?.toLowerCase() === "svg" || symbol?.querySelector?.("svg"))) control = symbol;
			if (!control || control === root || !root.contains?.(control)) continue;
			// Do not hide an entire tap-to-pause overlay if it owns the icon.
			if (control.matches?.("a[href]") || control.querySelector?.('video, .instagram-video-controls, a[href], [role="slider"]') ||
				(!slider && control.querySelectorAll?.("svg")?.length > 1)) {
				if (symbol?.tagName?.toLowerCase() !== "svg") continue;
				control = symbol;
			}
			targets.add(control);
		}
	}

	function toggleFullscreen(video, bar) {
		if (fullscreen()) return (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
		// Call requestFullscreen synchronously while the click still has user activation.
		for (let node = video.parentElement; node && node !== document.body; node = node.parentElement) {
			const request = node.requestFullscreen || node.webkitRequestFullscreen;
			if (!request || !node.contains?.(bar)) continue;
			node.classList.add("instagram-fullscreen-host");
			bar._fullscreenHost = node;
			return request.call(node);
		}
		return (video.requestFullscreen || video.webkitRequestFullscreen || video.webkitEnterFullscreen)?.call(video);
	}

	const paths = {
		play: "M6 4v16l14-8z",
		pause: "M6 4h4v16H6zM14 4h4v16h-4z",
		mute: "M3 9v6h4l5 4V5L7 9H3zm13 1 4 4m0-4-4 4",
		sound: "M3 9v6h4l5 4V5L7 9H3zm12-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14",
		expand: "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",
		shrink: "M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5",
	};
	function icon(button, name, label) {
		if (button.dataset.icon === name) return;
		button.dataset.icon = name;
		button.title = label;
		button.setAttribute("aria-label", label);
		if (!button._iconPath) {
			const ns = "http://www.w3.org/2000/svg";
			const svg = document.createElementNS(ns, "svg");
			svg.setAttribute("class", "instagram-ctrl-icon");
			svg.setAttribute("viewBox", "0 0 24 24");
			svg.setAttribute("aria-hidden", "true");
			const filled = name === "play" || name === "pause";
			svg.setAttribute("fill", filled ? "currentColor" : "none");
			if (!filled) {
				svg.setAttribute("stroke", "currentColor");
				svg.setAttribute("stroke-width", "2");
				svg.setAttribute("stroke-linecap", "round");
				svg.setAttribute("stroke-linejoin", "round");
			}
			button._iconPath = svg.appendChild(document.createElementNS(ns, "path"));
			button.appendChild(svg);
		}
		button._iconPath.setAttribute("d", paths[name]);
	}

	function makeBar(video, host, overlay) {
		const events = [];
		const on = (node, names, handler, capture) => listen(events, node, names, handler, capture);
		const bar = document.createElement("div");
		bar.className = "instagram-ui instagram-video-controls";
		bar.setAttribute("role", "group");
		bar.setAttribute("aria-label", "Управление видео");
		bar._host = host;
		function add(tag, name, parent = bar) {
			const node = document.createElement(tag);
			node.className = "instagram-ctrl-" + name;
			if (tag === "button") {
				node.type = "button";
				node.classList.add("instagram-ctrl-btn");
			}
			parent.appendChild(node);
			return node;
		}
		function range(parent, name, max, step, label) {
			const input = add("input", name, parent);
			input.type = "range";
			input.min = input.value = "0";
			input.max = max;
			input.step = step;
			input.setAttribute("aria-label", label);
			return input;
		}
		const play = add("button", "play");
		const time = add("span", "time");
		const seek = range(add("div", "slider-wrap"), "slider", "100", "0.1", "Перемотка видео");
		const volumeGroup = add("div", "volume-wrap");
		const mute = add("button", "volume", volumeGroup);
		const volume = range(volumeGroup, "volume-slider", "1", "0.01", "Громкость");
		const expand = add("button", "fs");
		let timer, scrub, soundRoot, observer, lastSound, lastBuffered, lastTime, lastSeek;
		let hiddenNative = new Set();
		let inside = false, keyboard = false, generation = 0, audible = 1;
		const hide = bar._hideControls = () => {
			clearTimeout(timer);
			if (!scrub && !keyboard && dragged !== bar) bar.classList.add("instagram-controls-hidden");
		};
		const show = bar._showControls = () => {
			bar.classList.remove("instagram-controls-hidden");
			clearTimeout(timer);
			if (!scrub && !keyboard) timer = setTimeout(hide, 2000);
		};
		const enter = () => { inside = true; show(); };
		bar._released = () => inside ? show() : hide();
		const leave = event => {
			const next = event.relatedTarget || event.toElement;
			if (next && (host.contains?.(next) || overlay.contains?.(next))) return;
			inside = false;
			hide();
		};
		for (const node of new Set([host, overlay])) {
			on(node, "pointermove mousemove pointerenter mouseenter", enter);
			on(node, "pointerleave mouseleave", leave);
		}
		on(bar, "focusin", event => { keyboard = Boolean(event.target.matches?.(":focus-visible")); show(); });
		on(bar, "focusout", () => { keyboard = false; show(); });
		on(bar, "keydown keyup", event => {
			// Native range/button keys remain active without also advancing the feed.
			if (event.key === "Escape" || event.key === "Tab") return;
			stop(event);
			keyboard = true;
			show();
		});
		on(bar, "click", e => { if (bar.closest?.("a[href]")) e.preventDefault(); }, true);
		on(bar, down + " " + up + " click dblclick input change", stop);

		function soundUi() {
			const level = Number.isFinite(video.volume) ? clamp(video.volume, 1) : 1;
			const muted = video.muted || !level;
			if (level > 0) audible = level;
			const value = muted ? 0 : level;
			if (lastSound === value) return;
			lastSound = value;
			icon(mute, muted ? "mute" : "sound", muted ? "Включить звук" : "Выключить звук");
			mute.setAttribute("aria-pressed", String(muted));
			volume.value = String(value);
			const label = Math.round(value * 100) + "%";
			volume.style.setProperty?.("--volume-pct", label);
			volume.setAttribute("aria-valuetext", label);
		}
		function setVolume(value) {
			generation++;
			video.volume = value;
			video.muted = !value;
			soundUi();
			show();
		}
		on(mute, "click", () => setVolume(video.muted || video.volume === 0 ? audible : 0));
		on(volume, "input", () => setVolume(clamp(volume.value, 1)));
		on(video, "volumechange", () => { soundUi(); bar._syncNative(); });
		on(play, "click", () => {
			if (video.paused) video.play?.()?.catch?.(() => {});
			else video.pause?.();
			show();
		});
		on(expand, "click", () => {
			try { Promise.resolve(toggleFullscreen(video, bar)).catch(() => bar._updateUi()); }
			catch { bar._updateUi(); }
			show();
		});

		function progress(position, duration) {
			const label = formatVideoTime(position) + " / " + formatVideoTime(duration);
			if (lastTime !== label) {
				time.textContent = lastTime = label;
				seek.setAttribute("aria-valuetext", label);
			}
			const pct = duration ? clamp(position / duration * 100, 100) : 0;
			if (lastSeek !== pct) {
				lastSeek = pct;
				seek.style.setProperty?.("--seek-pct", pct + "%");
			}
		}
		function update() {
			const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
			const cur = clamp(video.currentTime, dur);
			if (scrub && scrub.src !== sourceOf(video)) cancelScrub();
			if (seek.disabled !== !dur) seek.disabled = !dur;
			if (dur && seek.max !== String(dur)) seek.max = String(dur);
			if (!scrub) {
				if (Number(seek.value) !== cur) seek.value = String(cur);
				progress(cur, dur);
			}
			const ranges = video.buffered;
			let end = 0;
			for (let i = 0; i < (ranges?.length || 0); i++) {
				if (ranges.start(i) <= cur && ranges.end(i) >= cur) end = ranges.end(i);
			}
			const buffered = dur ? clamp(end / dur * 100, 100) : 0;
			if (lastBuffered !== buffered) {
				lastBuffered = buffered;
				seek.style.setProperty?.("--buffered-pct", buffered + "%");
			}
			icon(play, video.paused ? "play" : "pause", video.paused ? "Воспроизвести" : "Пауза");
			const full = fullscreen();
			const expanded = full && (full === video || full.contains?.(bar));
			icon(expand, expanded ? "shrink" : "expand", expanded ? "Выйти из полноэкранного режима" : "Во весь экран");
			if (!expanded && bar._fullscreenHost) {
				bar._fullscreenHost.classList.remove("instagram-fullscreen-host");
				bar._fullscreenHost = null;
			}
			soundUi();
		}
		bar._updateUi = update;
		on(video, "timeupdate progress seeking seeked durationchange loadedmetadata", update);
		on(video, "play pause ended", e => {
			if (e.type === "play" && scrub && scrub.src === sourceOf(video)) video.pause?.();
			update();
			if (inside || scrub) show();
		});
		function cancelScrub() {
			generation++;
			scrub = null;
			if (seeking === bar) seeking = null;
		}
		on(video, "emptied", () => { cancelScrub(); update(); });
		on(seek, down, () => {
			if (scrub || seek.disabled) return;
			seeking?._endScrub();
			seeking = bar;
			scrub = { resume: !video.paused, src: sourceOf(video), volume: video.volume,
				muted: video.muted, generation: ++generation };
			if (scrub.resume) video.pause?.();
			enter();
		});
		function seekToInput() {
			if (seek.disabled || !Number.isFinite(video.duration) || (scrub && scrub.src !== sourceOf(video))) return;
			const val = clamp(seek.value, video.duration);
			progress(val, video.duration);
			if (video.currentTime !== val) {
				try { video.currentTime = val; } catch { update(); }
			}
		}
		on(seek, "input", () => { seekToInput(); show(); });
		bar._endScrub = () => {
			if (!scrub) return;
			const start = scrub;
			scrub = seeking = null;
			if (start.src !== sourceOf(video) || video.isConnected === false) return update();
			seekToInput();
			const restore = () => {
				if (generation !== start.generation || start.src !== sourceOf(video)) return;
				if (start.volume !== video.volume) video.volume = start.volume;
				if (start.muted !== video.muted) video.muted = start.muted;
				soundUi();
			};
			restore();
			if (start.resume) {
				try { Promise.resolve(video.play?.()).then(restore, restore); } catch { restore(); }
			}
			bar._released();
		};
		on(seek, up + " change", bar._endScrub);
		bar._syncNative = () => {
			if (mounted.get(video) !== bar) return;
			const root = soundScope(host);
			if (root !== soundRoot && typeof MutationObserver === "function") {
				observer?.disconnect();
				soundRoot = root;
				observer = new MutationObserver(records => {
					if (records.some(({ target, attributeName }) => !target.closest?.(".instagram-ui") &&
						(attributeName !== "class" || (hiddenNative.has(target) && !target.classList.contains(hiddenClass)))))
						bar._syncNative();
				});
				observer.observe(root, { childList: true, subtree: true, attributes: true,
					attributeFilter: ["aria-label", "title", "role", "class", "data-testid"] });
			}
			const next = new Set();
			if (root.querySelectorAll?.("video")?.length === 1) nativeVolume(root, next);
			else if (overlay !== host && !overlay.querySelector?.("video")) nativeVolume(overlay, next);
			for (const node of hiddenNative) if (!next.has(node)) node.classList.remove(hiddenClass);
			for (const node of next) if (!node.classList.contains(hiddenClass)) node.classList.add(hiddenClass);
			hiddenNative = next;
		};
		bar._cleanupActivity = () => {
			cancelScrub();
			clearTimeout(timer);
			clear(events);
			observer?.disconnect();
			for (const node of hiddenNative) node.classList.remove(hiddenClass);
			hiddenNative.clear();
			bar._fullscreenHost?.classList.remove("instagram-fullscreen-host");
			if (dragged === bar) dragged = null;
			mounted.delete(video);
			if (!mounted.size) clear(documentListeners);
			bar.remove();
		};
		mounted.set(video, bar);
		bindDocument();
		overlay.appendChild(bar);
		show();
		return bar;
	}

	globalThis.appYaInstagramControls = {
		formatVideoTime,
		mountVideoControls(video, host) {
			if (!video || !host || this.getPageRef()?.surface === "story") return;
			const overlay = overlayFor(host, video);
			let bar = mounted.get(video);
			if (bar && (bar.parentElement !== overlay || bar._host !== host)) {
				bar._cleanupActivity();
				bar = null;
			}
			if (!bar) {
				for (const other of mounted.values()) {
					if (other.parentElement === overlay) other._cleanupActivity();
				}
				bar = makeBar(video, host, overlay);
			}
			bar._syncNative();
			bar._updateUi();
		},
		clearVideoControls() {
			for (const bar of mounted.values()) bar._cleanupActivity();
		},
		syncVideoControls() {
			if (this.getPageRef()?.surface === "story") return this.clearVideoControls();
			const videos = new Set(document.querySelectorAll?.("video") || []);
			for (const [video, bar] of mounted) {
				if (!videos.has(video) || !bar.isConnected) bar._cleanupActivity();
			}
			for (const video of videos) {
				const rect = video.getBoundingClientRect?.();
				if (video.closest?.('[class*="story"], [class*="Story"]') ||
					(rect && (rect.width < 120 || rect.height < 120))) {
					mounted.get(video)?._cleanupActivity();
					continue;
				}
				const host = this.mediaHost(video, document.body) || video.parentElement;
				if (!host) continue;
				host.classList?.add("instagram-media-host");
				this.mountVideoControls(video, host);
			}
		},
	};
})();
