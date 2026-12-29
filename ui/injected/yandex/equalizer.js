"use strict";

(() => {
	const engine = globalThis.appYaEqualizer;
	if (!engine || engine.syncUi) return;
	const modalSelector = '[class*="QualitySettingsModal_root__"], [role="dialog"][class*="QualitySettingsModal"], [class*="QualitySettingsModal_modalContent__"]';
	const parts = '[class*="QualitySettingsModal"], [class*="Equalizer_"], [class*="QualitySettings_equalizer"]';
	let attached, observer, scanTimer, closeDialog;

	function hideNativeElements(modalEl) {
		if (!modalEl) return;
		const hide = (el) => {
			el.classList.add("yandex-native-hidden");
			el.style?.setProperty?.("display", "none", "important");
			el.setAttribute("hidden", "");
			el.setAttribute("aria-hidden", "true");
		};
		modalEl
			.querySelectorAll(
				'.Equalizer_equalizer__M9Utp, [class*="Equalizer_equalizer__"], [class*="EqualizerPresets_"]',
			)
			.forEach(hide);
	}

	function findNativeEqualizerSwitch(modalEl) {
		if (!modalEl) return null;
		for (const h of modalEl.querySelectorAll(
			'[class*="Equalizer_header__"], [class*="Equalizer_title__"]',
		)) {
			const sw =
				h.querySelector('button[role="switch"]') ||
				h.parentElement?.querySelector('button[role="switch"]');
			if (sw) return sw;
		}
		for (const sw of modalEl.querySelectorAll(
			'button[role="switch"]',
		)) {
			let p = sw.parentElement;
			for (let i = 0; i < 4 && p && p !== modalEl; i++) {
				if (/эквалайзер/i.test(p.textContent || "")) return sw;
				p = p.parentElement;
			}
		}
		const eqContainer = modalEl.querySelector(
			'.Equalizer_equalizer__M9Utp, [class*="Equalizer_equalizer__"]',
		);
		if (eqContainer) {
			let prev = eqContainer.previousElementSibling;
			while (prev) {
				const sw =
					prev.querySelector('button[role="switch"]') ||
					(prev.matches?.('button[role="switch"]') ? prev : null);
				if (sw) return sw;
				prev = prev.previousElementSibling;
			}
		}
		return modalEl.querySelector('[class*="QualitySettings_equalizer"] button[role="switch"]') || null;
	}

	function detach() {
		if (!attached) return;
		const { stop, view, switchObserver } = attached;
		attached = null;
		switchObserver?.disconnect();
		stop();
		view.remove();
	}

	function replaceNativeModalEqualizer(modal) {
		const native = findNativeEqualizerSwitch(modal);
		const parent = modal?.querySelector('[class*="QualitySettings_equalizer__"]');
		const container = modal?.querySelector('[class*="Equalizer_equalizer__"], [class*="Equalizer_root__"]');
		if (!parent && !container) return;
		const header = modal.querySelector('[class*="Equalizer_header__"]') || native?.parentElement;
		if (attached && modal.contains(attached.wrapper) && attached.native === native && attached.header === header) {
			hideNativeElements(modal);
			return;
		}
		detach();
		const wrapper = document.createElement("div");
		wrapper.className = "yandex-native-eq-replacement";
		if (container?.parentNode) container.parentNode.insertBefore(wrapper, container);
		else parent.appendChild(wrapper);

		const checked = () => native?.getAttribute("aria-checked") === "true";
		function fromNative() {
			if (native && checked() !== engine.enabled) engine.setEnabled(checked());
		}
		fromNative();
		const view = loadAppYaUI().mountStudio(engine, wrapper, header);
		const switchObserver = native && typeof MutationObserver !== "undefined" ? new MutationObserver(fromNative) : null;
		switchObserver?.observe(native, { attributes: true, attributeFilter: ["aria-checked"] });
		let enabled;
		function sync() {
			if (enabled === engine.enabled) return;
			enabled = engine.enabled;
			wrapper.classList.toggle("yandex-eq-collapsed", !enabled);
			if (native && checked() !== enabled) native.click();
		}
		const stop = engine.subscribe(sync);
		attached = { wrapper, native, header, view, stop, switchObserver };
		sync();
		hideNativeElements(modal);
	}

	function scan() {
		clearTimeout(scanTimer);
		scanTimer = null;
		if (attached && !attached.wrapper.isConnected) detach();
		for (const modal of document.querySelectorAll(modalSelector)) replaceNativeModalEqualizer(modal);
	}

	function syncUi() {
		if (typeof document === "undefined" || !document.body || observer) return;
		scan();
		if (typeof MutationObserver === "undefined") return;
		observer = new MutationObserver(changes => {
			if (scanTimer) return;
			if ((attached && !attached.wrapper.isConnected) || changes.some(change =>
				Array.from(change.addedNodes).some(node => node.nodeType === 1 &&
					(node.matches?.(parts) || node.querySelector?.(parts))))) scanTimer = setTimeout(scan, 50);
		});
		observer.observe(document.body, { childList: true, subtree: true });
	}

	function toggleDesktopModal(trigger) {
		if (closeDialog) return closeDialog();
		closeDialog = loadAppYaUI().openEqualizer(engine, trigger, () => { closeDialog = null; });
	}

	Object.assign(engine, { syncUi, toggleDesktopModal });
	syncUi();
})();
