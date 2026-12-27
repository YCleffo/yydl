(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});

	core.createActionButton = function ({
		downloadType,
		className = "yyidl-download-button",
		ariaLabel,
		title,
		icons,
		html,
		onClick,
		dataset = {},
		type = "button",
	} = {}) {
		if (typeof document === "undefined") return null;
		const button = document.createElement("button");
		button.type = type;
		button.className = className;
		if (downloadType) button.dataset.appyaDownload = downloadType;
		button.setAttribute("aria-label", ariaLabel || "Скачать");
		button.setAttribute("title", title || ariaLabel || "Скачать");
		button.setAttribute("aria-busy", "false");
		button.innerHTML =
			html ||
			icons?.get("download") ||
			globalThis.appYa?.icons?.get("download") ||
			"";
		for (const [key, value] of Object.entries(dataset))
			if (value != null) button.dataset[key] = value;
		if (onClick)
			button.addEventListener("click", async (event) => {
				event.preventDefault();
				event.stopPropagation();
				if (button.disabled) return;
				button.disabled = true;
				button.dataset.state = "loading";
				try {
					await onClick(event, button);
				} finally {
					button.disabled = false;
					delete button.dataset.state;
				}
			});
		return button;
	};

	core.setDownloadButtonState = function (
		button,
		stateOrPhase,
		options = {},
	) {
		if (!button) return;
		if (typeof stateOrPhase === "object" && stateOrPhase !== null) {
			options = { ...stateOrPhase, ...options };
			stateOrPhase = options.phase || options.state || "idle";
		}
		const phase = options.phase || stateOrPhase;
		const label = options.label;
		const progress = options.progress;
		const labelClassName = options.labelClassName || "appya-button-label";
		const percent = Number.isFinite(progress)
			? Math.max(0, Math.min(100, Math.floor(progress)))
			: null;
		const iconName =
			phase === "completed" || phase === "success"
				? "success"
				: [
							"error",
							"unsupported",
							"failed",
							"cancelled",
							"interrupted",
					  ].includes(phase)
					? "error"
					: [
								"queued",
								"resolving",
								"downloading",
								"processing",
								"saving",
								"waiting_network",
								"muxing",
								"loading",
						  ].includes(phase)
						? "loading"
						: "download";

		button.dataset.phase = phase;
		button.dataset.state = phase;
		button.disabled = [
			"pending",
			"queued",
			"resolving",
			"downloading",
			"processing",
			"saving",
			"waiting_network",
			"muxing",
			"loading",
		].includes(phase);
		button.setAttribute(
			"aria-busy",
			[
				"pending",
				"resolving",
				"queued",
				"downloading",
				"processing",
				"saving",
				"waiting_network",
				"muxing",
				"loading",
			].includes(phase)
				? "true"
				: "false",
		);

		if (label) {
			let labelNode =
				button.querySelector?.(`.${labelClassName}`) || null;
			let iconNode =
				button.querySelector?.(".yyidl-download-icon") ||
				button.querySelector?.(".appYa-download-icon") ||
				button.querySelector?.(".appya-download-icon") ||
				null;
			const iconSupplier = options.icons || globalThis.appYa?.icons;
			if (!labelNode || !iconNode) {
				const icon = iconSupplier?.get?.(iconName) || "";
				button.innerHTML = `${icon}<span class="${labelClassName}"></span>`;
				labelNode = button.querySelector?.(`.${labelClassName}`);
				button.dataset.appyaIcon = iconName;
			} else if (button.dataset.appyaIcon !== iconName) {
				const nextIcon = iconSupplier?.create?.(iconName) || null;
				if (nextIcon && typeof iconNode.replaceWith === "function") {
					iconNode.replaceWith(nextIcon);
				} else {
					const icon = iconSupplier?.get?.(iconName) || "";
					button.innerHTML = `${icon}<span class="${labelClassName}"></span>`;
					labelNode = button.querySelector?.(`.${labelClassName}`);
				}
				button.dataset.appyaIcon = iconName;
			}
			if (
				button.dataset.appyaLabel !== String(label) ||
				labelNode?.textContent !== String(label)
			) {
				if (
					labelNode?.childNodes?.length === 1 &&
					labelNode.firstChild?.nodeType === 3
				) {
					labelNode.firstChild.nodeValue = String(label);
				} else if (labelNode) {
					labelNode.textContent = String(label);
				}
				button.dataset.appyaLabel = String(label);
			}
			button.setAttribute("aria-label", label);
		} else {
			const icon =
				(options.icons || globalThis.appYa?.icons)?.get?.(iconName) ||
				"";
			button.innerHTML = icon;
			if (phase === "error")
				button.setAttribute(
					"aria-label",
					options.errorLabel || "Ошибка скачивания",
				);
			else
				button.setAttribute(
					"aria-label",
					options.title || options.ariaLabel || "Скачать",
				);
		}
		if (percent === null) delete button.dataset.appyaProgress;
		else button.dataset.appyaProgress = String(percent);
	};

	core.copyNativeButtonClasses = function (
		button,
		referenceButton,
		options = {},
	) {
		if (!button?.classList || !referenceButton?.classList) return;
		const excluded = options.exclude || [];
		for (const name of referenceButton.classList) {
			if (
				name.startsWith("yyidl-") ||
				name.startsWith("appYa-") ||
				name.startsWith("appya-") ||
				name.includes("-download-button") ||
				excluded.some((part) => name.includes(part))
			)
				continue;
			button.classList.add(name);
		}
	};

	let activeToastTimer = null;
	core.showToast = function (
		message,
		{ className = "yyidl-toast", duration = 2600 } = {},
	) {
		if (!message || typeof document === "undefined" || !document.body)
			return null;
		let toast =
			document.querySelector?.(`.${className}`) ||
			document.querySelector?.(".yyidl-toast") ||
			document.querySelector?.(".appYa-toast");
		if (!toast) {
			toast = document.createElement("div");
			toast.className = `yyidl-ui ${className}`;
			document.body.appendChild(toast);
		}
		toast.textContent = message;
		if (activeToastTimer) clearTimeout(activeToastTimer);
		activeToastTimer = setTimeout(() => {
			try {
				toast.remove();
			} catch (_) {}
			activeToastTimer = null;
		}, duration);
		return toast;
	};

	core.fitMenuToViewport = function (menu, margin = 8) {
		if (!menu?.style) return;
		const win = typeof window !== "undefined" ? window : globalThis;
		const viewport = win.visualViewport;
		const width = Number(viewport?.width || win.innerWidth || document.documentElement?.clientWidth || 1024);
		const height = Number(viewport?.height || win.innerHeight || document.documentElement?.clientHeight || 768);
		const x = Number(viewport?.offsetLeft) || 0;
		const y = Number(viewport?.offsetTop) || 0;
		const maxWidth = Math.max(1, width - margin * 2);
		const maxHeight = Math.max(1, height - margin * 2);
		menu.style.boxSizing = "border-box";
		menu.style.minWidth = "0";
		menu.style.minHeight = "0";
		menu.style.maxWidth = `${maxWidth}px`;
		menu.style.maxHeight = `${Math.min(parseFloat(menu.style.maxHeight) || maxHeight, maxHeight)}px`;
		menu.style.overflowY = "auto";
		menu.style.overflowX = "hidden";
		const rect = menu.getBoundingClientRect?.();
		const w = Math.min(rect?.width || menu.offsetWidth || 160, maxWidth);
		const h = Math.min(rect?.height || menu.offsetHeight || 120, parseFloat(menu.style.maxHeight));
		menu.style.left = `${Math.max(x + margin, Math.min(parseFloat(menu.style.left) || x + margin, x + width - w - margin))}px`;
		menu.style.top = `${Math.max(y + margin, Math.min(parseFloat(menu.style.top) || y + margin, y + height - h - margin))}px`;
	};

	core.createQualityMenu = function ({
		anchor,
		options = [],
		onSelect,
		selectedId = null,
		menuClassName = "yyidl-quality-menu",
		optionClassName = "yyidl-quality-option",
	} = {}) {
		if (typeof document === "undefined" || !document.body || !anchor)
			return null;
		for (const stale of Array.from(
			document.querySelectorAll?.(`.${menuClassName}`) || [],
		)) {
			try {
				stale.remove();
			} catch (_) {}
		}
		const menu = document.createElement("div");
		menu.className = `yyidl-ui ${menuClassName}`;

		for (const opt of options) {
			const itemBtn = document.createElement("button");
			itemBtn.type = "button";
			itemBtn.className = optionClassName;
			itemBtn.textContent = opt.label || opt.text || "";
			if (opt.id != null) itemBtn.dataset.formatId = opt.id;
			if (
				opt.selected ||
				String(selectedId || "") === String(opt.id || "")
			) {
				itemBtn.classList.add("selected");
				itemBtn.dataset.selected = "true";
			}
			itemBtn.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				try {
					menu.remove();
				} catch (_) {}
				onSelect?.(opt);
			});
			menu.appendChild(itemBtn);
		}

		menu.style.position = "fixed";
		menu.style.zIndex = "2147483647";
		menu.style.visibility = "hidden";
		document.body.appendChild(menu);

		const anchorRect =
			typeof anchor.getBoundingClientRect === "function"
				? anchor.getBoundingClientRect()
				: { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
		const menuRect =
			typeof menu.getBoundingClientRect === "function"
				? menu.getBoundingClientRect()
				: {
						width: menu.offsetWidth || 0,
						height: menu.offsetHeight || 0,
					};

		const menuWidth = menuRect.width || menu.offsetWidth || 160;
		const menuHeight = menuRect.height || menu.offsetHeight || 120;

		const win = typeof window !== "undefined" ? window : globalThis;
		const docEl = document.documentElement;
		const vw = Number(win.innerWidth || docEl?.clientWidth || 1024);
		const vh = Number(win.innerHeight || docEl?.clientHeight || 768);
		const pad = 8;

		// Vertical positioning: default below anchor.
		// If opening downwards overflows the viewport, flip above anchor.
		let top = (anchorRect.bottom || 0) + 6;
		if (top + menuHeight > vh - pad) {
			const topAbove = (anchorRect.top || 0) - menuHeight - 6;
			if (topAbove >= pad || topAbove > vh - (top + menuHeight)) {
				top = topAbove;
			}
		}
		top = Math.max(
			pad,
			Math.min(top, Math.max(pad, vh - menuHeight - pad)),
		);

		// Horizontal positioning: default align with anchor's left.
		// If menu overflows the right edge of viewport, align with anchor's right or shift left.
		let left = anchorRect.left || 0;
		if (left + menuWidth > vw - pad) {
			const rightAligned = (anchorRect.right || 0) - menuWidth;
			if (rightAligned >= pad) {
				left = rightAligned;
			} else {
				left = vw - menuWidth - pad;
			}
		}
		left = Math.max(
			pad,
			Math.min(left, Math.max(pad, vw - menuWidth - pad)),
		);

		menu.style.top = `${Math.round(top)}px`;
		menu.style.left = `${Math.round(left)}px`;
		core.fitMenuToViewport(menu);
		menu.style.visibility = "visible";

		const onDismiss = (e) => {
			if (
				!menu.contains(e.target) &&
				e.target !== anchor &&
				!anchor.contains?.(e.target)
			) {
				try {
					menu.remove();
				} catch (_) {}
				document.removeEventListener("pointerdown", onDismiss, true);
			}
		};
		document.addEventListener("pointerdown", onDismiss, true);
		return menu;
	};

	core.mountActionButton = function ({
		container,
		selector,
		downloadType,
		className = "yyidl-download-button",
		ariaLabel,
		title,
		icons,
		refBtn,
		insert,
		onClick,
		customClassApplier,
	} = {}) {
		if (!container) return null;
		let btn = selector ? container.querySelector(selector) : null;
		if (!btn) {
			btn = core.createActionButton({
				downloadType,
				className,
				ariaLabel,
				title,
				icons,
			});
			if (typeof insert === "function") {
				insert(btn);
			} else if (refBtn?.parentNode) {
				refBtn.parentNode.insertBefore(btn, refBtn.nextSibling);
			} else {
				container.appendChild(btn);
			}
			if (typeof onClick === "function") {
				btn.addEventListener("click", onClick);
			}
		}
		if (refBtn) {
			if (typeof customClassApplier === "function") {
				customClassApplier(btn, refBtn);
			} else {
				core.copyNativeButtonClasses(btn, refBtn);
			}
		}
		return btn;
	};

	core.createMenuItem = function ({
		label = "",
		icon = "",
		role = "menuitem",
		className = "",
		tabIndex = "-1",
	} = {}) {
		if (typeof document === "undefined") return null;
		const item = document.createElement("button");
		item.type = "button";
		if (role) item.setAttribute("role", role);
		if (tabIndex != null) item.setAttribute("tabindex", String(tabIndex));
		if (className) item.className = className;
		if (icon || label) {
			item.innerHTML = `${icon || ""}${label || ""}`;
		}
		return item;
	};
})();
