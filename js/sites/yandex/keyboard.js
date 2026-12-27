"use strict";

(() => {
	// Space hotkey playback toggle interception
	let swallowSpaceKeyUp = false;

	const isTextEditingTarget = (target) => {
		const el =
			target?.nodeType === 1 || target?.tagName
				? target
				: target?.parentElement;
		if (!el) return false;
		if (el.closest?.(".appYa-modal-overlay, .appya-vibe-settings-overlay, .yandex-radio-modal-overlay")) return true;
		const tag = String(el.tagName || "").toLowerCase();
		if (tag === "textarea") return true;
		const role = String(el.getAttribute?.("role") || "").toLowerCase();
		if (role === "textbox" || role === "combobox") return true;
		const editable = el.getAttribute?.("contenteditable");
		if (editable === "" || editable === "true") return true;

		if (typeof el.closest === "function") {
			if (
				el.closest(
					'textarea, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"]',
				)
			)
				return true;
		}

		const input =
			tag === "input"
				? el
				: typeof el.closest === "function"
					? el.closest("input")
					: null;
		if (!input) return false;
		const type = String(
			input.getAttribute?.("type") || "text",
		).toLowerCase();
		return !new Set([
			"button",
			"submit",
			"reset",
			"checkbox",
			"radio",
			"range",
			"color",
			"file",
		]).has(type);
	};

	const findPlaybackToggle = () => {
		if (typeof document === "undefined") return null;
		for (const prev of document.querySelectorAll(
			'button[aria-label="Предыдущая песня"]',
		)) {
			const toggle = prev.parentElement?.querySelector?.(
				'button[aria-label="Пауза"], button[aria-label="Воспроизведение"], button[data-test-id="PAUSE_BUTTON"], button[data-test-id="PLAY_BUTTON"]',
			);
			if (toggle && !toggle.disabled) return toggle;
		}
		for (const root of document.querySelectorAll(
			'section[aria-label="Плеер"], [class*="PlayerBar_root__"], [class*="VibePlayerBar_root__"], [class*="FullscreenPlayer"]',
		)) {
			const toggle = root.querySelector?.(
				'button[aria-label="Пауза"], button[aria-label="Воспроизведение"], button[data-test-id="PAUSE_BUTTON"], button[data-test-id="PLAY_BUTTON"]',
			);
			if (toggle && !toggle.disabled) return toggle;
		}
		const pause = document.querySelector(
			'button[aria-label="Пауза"], button[aria-label="Воспроизведение"], button[data-test-id="PAUSE_BUTTON"], button[data-test-id="PLAY_BUTTON"]',
		);
		return pause && !pause.disabled ? pause : null;
	};

	const isSpace = (e) => e.code === "Space" || e.key === " ";
	const isPlainSpace = (e) =>
		isSpace(e) && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
	const consume = (e) => {
		e.preventDefault?.();
		e.stopPropagation?.();
		e.stopImmediatePropagation?.();
	};

	const installSpacePlayPauseHotkey = () => {
		if (
			typeof window === "undefined" ||
			typeof window.addEventListener !== "function"
		)
			return;
		if (globalThis.__appYaSpacePlayPauseInstalled) return;
		globalThis.__appYaSpacePlayPauseInstalled = true;

		window.addEventListener(
			"keydown",
			(e) => {
				if (!isPlainSpace(e) || isTextEditingTarget(e.target)) return;
				const toggle = findPlaybackToggle();
				if (!toggle) return;
				consume(e);
				swallowSpaceKeyUp = true;
				if (e.repeat) return;
				toggle.click();
			},
			true,
		);

		window.addEventListener(
			"keyup",
			(e) => {
				if (!swallowSpaceKeyUp || !isSpace(e)) return;
				consume(e);
				swallowSpaceKeyUp = false;
			},
			true,
		);
	};

	if (typeof module !== "undefined" && module.exports) {
		module.exports = { isTextEditingTarget, findPlaybackToggle, installSpacePlayPauseHotkey };
	} else {
		installSpacePlayPauseHotkey();
	}
})();
