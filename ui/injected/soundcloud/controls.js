"use strict";

globalThis.createSoundcloudControls = ({ core, main }) => {
	const titles = {
		queued: "Трек в очереди", resolving: "Получаем ссылку на трек…", downloading: "Скачивание трека",
		processing: "Преобразование в MP3", tagging: "Записываем теги и обложку…",
		handoff: "Передаём файл браузеру…", saving: "Сохраняем файл…", completed: "Трек скачан",
		failed: "Ошибка скачивания. Нажмите, чтобы повторить", interrupted: "Загрузка прервана. Нажмите, чтобы повторить",
		cancelled: "Загрузка отменена", waiting_network: "Ожидаем сеть…",
	};
	const controls = {
		player: { title: "Скачать текущий трек (AppYa)", classes: "sc-button-secondary sc-button-small sc-button-icon sc-button-responsive sc-mr-1x" },
		hero: { title: "Скачать трек", classes: "yyidl-sc-btn sc-button-medium", label: "Скачать" },
		collection: { title: "Скачать альбом/плейлист целиком", classes: "sc-button-medium", label: "Скачать все" },
		track: { title: "Скачать этот трек", classes: "sc-button-small" },
		tile: { title: "Скачать (AppYa)", classes: "sc-button-small sc-button-icon sc-button-secondary" },
		card: { title: "Скачать", classes: "yyidl-sc-btn sc-button-small sc-button-responsive", label: "Скачать" },
	};
	const watched = new Map();
	const clickTargets = new WeakMap();

	function linkFor(node, selector) {
		const link = node.querySelector(selector);
		return link?.getAttribute("href") || link?.href;
	}

	function target(adapter, read) {
		try {
			const href = read();
			if (!href) return null;
			const url = new URL(href, "https://soundcloud.com");
			return adapter.matchesLocation(url) ? url : null;
		} catch { return null; }
	}

	function render(button, kind, phase, title, progress, label) {
		const signature = JSON.stringify([phase, title, progress, label]);
		if (button.dataset.scStatus === signature) return;
		button.dataset.scStatus = signature;
		core.setDownloadButtonState(button, phase, {
			icons: core.icons, progress, label: label || controls[kind].label,
			labelClassName: kind === "player" ? "yyidl-sc-progress" : "yyidl-sc-label", title,
		});
		if (kind === "player") {
			if (label) button.classList.add("yyidl-sc-has-progress");
			else button.classList.remove("yyidl-sc-has-progress");
		}
		button.title = title;
		button.setAttribute("aria-label", title);
	}

	function paintTrack(adapter, button, kind, key) {
		const id = adapter.trackIdsByUrl.get(key) || main.trackCache?.get(key)?.id;
		const job = adapter.pendingTracks.get(key) || adapter.jobsByTrack.get(String(id));
		const { phase, percent, active } = core.jobState.presentation(job);
		const showPercent = ["downloading", "processing"].includes(phase) && percent !== null;
		const title = phase === "idle" ? controls[kind].title : titles[phase] || "Подготавливаем трек…";
		const suffix = showPercent ? ": " + percent + "%" : "";
		const label = showPercent && (kind === "player" || controls[kind].label) ? percent + "%"
			: phase === "processing" && kind === "player" ? "MP3" : undefined;
		render(button, kind, phase, title + suffix, showPercent ? percent : null, label);
		return active;
	}

	function mount(adapter, root, kind, read, before) {
		if (!root) return;
		const name = "yyidl-sc-" + kind + "-button";
		if (root.querySelector("." + name)) return;
		const { title, classes } = controls[kind];
		const button = core.createActionButton({
			className: name + " sc-button " + classes + " yyidl-owned",
			title, ariaLabel: title, dataset: { yyidlOwned: "true" },
			renderIcon: node => render(node, kind, "idle", title),
		});
		clickTargets.set(button, { kind, read });
		button.addEventListener("click", async event => {
			event.preventDefault();
			event.stopPropagation();
			if (button.disabled) return;
			const url = target(adapter, read);
			if (!url) return core.showToast(kind === "player" ? "Трек в плеере не обнаружен" : "Не удалось определить трек");
			const playlist = kind === "collection" || (kind !== "player" && url.pathname.includes("/sets/"));
			try {
				if (playlist) return await adapter.downloadPlaylist(url.href, button);
				if (kind !== "player") watched.set(button, adapter.trackKey(url.href));
				await adapter.downloadTrack(url.href, button);
			} catch {
				// The adapter already reports the concrete error to the user.
			} finally {
				adapter.updateButtons();
			}
		});
		if (before) root.insertBefore(button, before);
		else root.appendChild(button);
	}

	function mountCard(adapter, card) {
		const artwork = card.querySelector(".playableTile__artwork");
		if (artwork || card.classList.contains("playableTile") || card.classList.contains("audibleTile")) {
			let wrapper = card.querySelector(".playableTile__actionWrapper, .playableTile__actions");
			if (!wrapper && artwork) {
				const actions = artwork.appendChild(document.createElement("div"));
				actions.className = "playableTile__actions yyidl-owned";
				wrapper = actions.appendChild(document.createElement("div"));
				wrapper.className = "playableTile__actionWrapper";
			}
			mount(adapter, wrapper, "tile", () => linkFor(card,
				"a.playableTile__mainHeading, a.playableTile__heading, a.playableTile__image, a[href]"), wrapper?.firstChild);
			return;
		}
		const actions = card.querySelector(".soundActions, .sound__actions");
		if (!actions || actions.querySelector(".yyidl-sc-collection-button, .yyidl-sc-hero-button")) return;
		mount(adapter, actions, "card", () => linkFor(card, ".soundTitle__title, a.soundTitle__title, .sound__header a[href]"));
	}

	return {
		updateButtons() {
			if (typeof document === "undefined") return;
			this.rememberJob(this.currentJob);
			const player = document.querySelector(".yyidl-sc-player-button");
			if (player) {
				const href = this.getPlayingTrackHref();
				paintTrack(this, player, "player", href ? this.trackKey(href) : "");
			}
			// Only poll clicked controls, never every tile in a long feed. A
			// recycled card must not inherit the previous item's completion.
			for (const [button, key] of watched) {
				const { kind, read } = clickTargets.get(button);
				if (button.isConnected === false) watched.delete(button);
				else if (this.trackKey(target(this, read)?.href) !== key) {
					watched.delete(button);
					render(button, kind, "idle", controls[kind].title);
				} else if (!paintTrack(this, button, kind, key)) {
					watched.delete(button);
					const status = button.dataset.scStatus;
					setTimeout(() => {
						if (button.dataset.scStatus === status && !watched.has(button))
							render(button, kind, "idle", controls[kind].title);
					}, 2500);
				}
			}
		},

		paintBatch(button, phase, title, progress) {
			if (!button) return;
			const kind = clickTargets.get(button)?.kind || "collection";
			render(button, kind, phase, title || controls[kind].title, progress);
			if (phase === "loading" || phase === "idle") return;
			const status = button.dataset.scStatus;
			setTimeout(() => {
				if (button.dataset.scStatus === status) render(button, kind, "idle", controls[kind].title);
			}, 2500);
		},

		syncUi() {
			if (typeof document === "undefined") return;
			document.querySelectorAll(".playControls__elements > .yyidl-sc-player-button, .playControls > .yyidl-sc-player-button")
				.forEach(button => button.remove());
			const player = document.querySelector(".playbackSoundBadge__actions");
			mount(this, player, "player", () => this.getPlayingTrackHref(), player?.querySelector(".playbackSoundBadge__showQueue"));

			const kind = this.getPageKind();
			if (kind === "playlist" || kind === "track") {
				const hero = document.querySelector(kind === "playlist"
					? ".listenSection .soundActions, .fullListenHero .soundActions, .sound__actions .soundActions"
					: ".fullListenHero .soundActions, .listenSection .soundActions, .sound__actions .soundActions, .soundActions");
				hero?.querySelector(kind === "playlist" ? ".yyidl-sc-hero-button" : ".yyidl-sc-collection-button")?.remove();
				mount(this, hero, kind === "playlist" ? "collection" : "hero", () => globalThis.location.href);
			}
			for (const row of document.querySelectorAll(".trackItem, .trackList__item")) {
				mount(this, row.querySelector(".trackItem__actions, .trackItem__additionalActions"), "track",
					() => linkFor(row, ".trackItem__trackTitle, a[href]"));
			}
			for (const card of document.querySelectorAll(
				".playableTile, .audibleTile, .soundList__item, .searchList__item, .userStreamItem, .sound:not(.fullListenHero)",
			)) mountCard(this, card);
			this.updateButtons();
		},

		cleanup() {
			watched.clear();
			document.querySelectorAll(".yyidl-owned").forEach(node => node.remove());
		},
	};
};
