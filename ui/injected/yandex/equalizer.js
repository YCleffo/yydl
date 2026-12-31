"use strict";

(() => {
	const engine = globalThis.appYaEqualizer;
	if (!engine || engine.syncUi) return;
	const roots = '[class*="QualitySettingsModal_root__"], [class*="QualitySettings_menuContent__"], [class*="Equalizer_modal__"]';
	const contents = '[class*="QualitySettingsModal_modalContent__"], [class*="QualitySettings_root__"], [class*="Equalizer_modalContent__"]';
	const quality = 'button[class*="QualitySettings_item__"]';
	const nativeSwitch = ':is([class*="QualitySettings_equalizer__"], [class*="Equalizer_header__"], [class*="Equalizer_root__"]) button[role="switch"]';
	const parts = [roots, contents, quality, nativeSwitch, '[class*="Equalizer_equalizer__"]'].join(", ");
	let attached, observer, closeDialog, pending;
	const enabledSwitches = new WeakSet();

	function enableProcessing() {
		// Migrate an off switch saved by older versions once.
		if (engine.enabled === false) engine.setEnabled(true);
	}
	function detach() {
		if (!attached) return;
		const { root, host, view, outside } = attached;
		root.removeEventListener("click", outside);
		attached = null;
		root.removeAttribute("data-appya-sound-overlay");
		host.removeAttribute("data-appya-sound-panel");
		view.remove();
	}

	function attach(root) {
		const host = root.querySelector(contents) || root;
		const native = host.querySelector(nativeSwitch);
		const hasQuality = !!host.querySelector(quality);
		if (!native && !hasQuality && !host.querySelector('[class*="Equalizer_equalizer__"]')) return;
		enableProcessing();
		if (native?.getAttribute("aria-checked") === "false" && !native.disabled && !enabledSwitches.has(native)) {
			enabledSwitches.add(native);
			native.click();
		}
		if (attached?.host === host && attached.wrapper.isConnected && attached.hasQuality === hasQuality) return;
		detach();
		closeDialog?.();
		const wrapper = document.createElement("div");
		wrapper.className = "yandex-native-eq-replacement";
		wrapper.dataset.appyaOwned = "true";
		host.appendChild(wrapper);

		// Keep native quality actions and their subscription popovers in
		// React's own tree. Only their visibility changes with the active tab.
		const onPage = page => host.setAttribute("data-appya-sound-panel", page);
		const onClose = () => {
			const close = root.querySelector('[class*="QualitySettings_headerWithCloseButton__"] button, [class*="Modal_closeButton__"]');
			if (close) close.click();
			else {
				const modal = globalThis.appYaYandexDom?.qualityModal?.(document);
				if (modal?.isOpened) modal.close();
				else { detach(); root.hidden = true; }
			}
		};
		const outside = event => {
			if (event.target === root && host !== root) onClose();
		};
		const view = loadAppYaUI().mountStudio(engine, wrapper, { hasQuality, onPage, onClose });
		root.addEventListener("click", outside);
		root.setAttribute("data-appya-sound-overlay", "");
		onPage("eq");
		attached = { root, host, wrapper, view, onClose, hasQuality, outside };
	}

	function scan() {
		const root = document.querySelector(roots) || document.querySelector(contents);
		if (root && !root.hidden) attach(root);
	}

	function syncUi() {
		if (typeof document === "undefined" || !document.body || observer) return;
		enableProcessing();
		scan();
		if (typeof MutationObserver === "undefined") return;
		observer = new MutationObserver(changes => {
			if (attached && !attached.wrapper.isConnected) detach();
			for (const { target, addedNodes } of changes) {
				if (attached?.wrapper.contains(target) ||
					target.closest?.('[data-appya-owned="true"], [class*="CommonTrack_root__"], [class*="WheelDesktop_wrapper__"], [class*="ContextMenuPlaylistsList_"]')) continue;
				for (const node of addedNodes) {
					if (node.nodeType === 1 && (node.matches(parts) || node.querySelector(parts))) {
						scan();
						return;
					}
				}
			}
		});
		observer.observe(document.body, { childList: true, subtree: true });
	}

	function toggleDesktopModal(trigger) {
		if (attached?.wrapper.isConnected) return attached.onClose();
		if (closeDialog) return closeDialog();
		if (pending) return;
		enableProcessing();
		const open = () => {
			pending = null;
			if (!attached) closeDialog = loadAppYaUI().openEqualizer(engine, trigger, () => { closeDialog = null; });
		};
		// On the Wave page there may be no visible quality button.
		const modal = globalThis.appYaYandexDom?.qualityModal?.(document);
		if (modal) {
			try {
				modal.open();
				pending = setTimeout(open, 450);
				return;
			} catch { /* no native quality selector on this client */ }
		}
		open();
	}

	Object.assign(engine, { syncUi, toggleDesktopModal });
	syncUi();
})();
