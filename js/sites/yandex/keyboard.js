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
		// The recommendations and settings pages take focus on mount.
		// Only an actual editing control should suppress the player shortcut.
		const tag = String(el.tagName || "").toLowerCase();
		if (tag === "textarea" || tag === "select" || el.isContentEditable) return true;
		const role = String(el.getAttribute?.("role") || "").toLowerCase();
		if (role === "textbox" || role === "searchbox") return true;
		const editable = el.getAttribute?.("contenteditable");
		if (editable === "" || editable === "true") return true;

		if (typeof el.closest === "function") {
			if (
				el.closest(
					'textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [role="searchbox"]',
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

	const dom = typeof module !== "undefined" && module.exports
		? require("./player-dom.js") : globalThis.appYaYandexDom;
	const findPlaybackToggle = () => {
		if (typeof document === "undefined") return null;
		const button = dom.findControls(document)?.toggle;
		return dom.enabled(button) ? button : null;
	};

	const isSpace = (e) => e.code === "Space" || e.key === " ";
	const isPlainSpace = (e) =>
		isSpace(e) && !e.isComposing && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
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

		const playerButtons = [
			dom.playerSelector, ".appYa-lyrics-dialog", ".appYa-lyrics", ".appYa-full-lyrics",
			".appYa-lyrics-trigger", ".appya-vibe-cover-lyrics", ".appYa-fullscreen-lyrics-button",
			".appya-vibe-settings-dialog", ".yandex-native-eq-replacement",
		].join(", ");
		// A mouse press must not arm the last clicked command for Space.
		// Keep normal Tab focus and Enter activation for keyboard navigation.
		window.addEventListener("mousedown", event => {
			if (event.button !== 0) return;
			const button = event.target?.closest?.("button");
			if (!button?.closest?.(playerButtons) || button.disabled) return;
			const prior = button.ownerDocument?.activeElement;
			if (prior?.matches?.("button, input, textarea, [contenteditable=true]")) prior.blur();
			event.preventDefault();
		}, true);
		window.addEventListener("blur", () => { swallowSpaceKeyUp = false; });

		window.addEventListener(
			"keydown",
			(e) => {
				if (!isPlainSpace(e) || isTextEditingTarget(e.composedPath?.()[0] || e.target)) return;
				const toggle = findPlaybackToggle();
				// During a player remount, don't let Space collapse the dialog
				// or seek to the last clicked row while the button is missing.
				if (!toggle && !e.target?.closest?.(".appya-page, .appYa-lyrics-dialog, .appYa-full-lyrics, .appYa-lyrics")) return;
				consume(e);
				swallowSpaceKeyUp = true;
				if (e.repeat || !toggle) return;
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
