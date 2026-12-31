(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	core.detectSiteFromUrl = function (value) {
		try {
			return core.sources?.match?.(new URL(value))?.id || null;
		} catch (_) {
			return null;
		}
	};

	core.startSiteRuntime = function ({
		adapter,
		root = document.documentElement,
	}) {
		if (!adapter || !root || typeof MutationObserver === "undefined")
			return null;
		let frame = 0;
		let previousHref = globalThis.location?.href || "";
		let stopped = false;
		// Only adapters that can handle a partial update retain mutation records.
		let pending = [];
		const sync = () => {
			frame = 0;
			if (stopped) return;
			const nextHref = globalThis.location?.href || "";
			const routeChanged = nextHref !== previousHref;
			previousHref = nextHref;
			const changes = pending;
			pending = [];
			if (!routeChanged && changes?.length && adapter.syncChanges) adapter.syncChanges(changes);
			else adapter.syncUi({ routeChanged });
		};
		const isInternalUiNode = (node) => {
			if (!node || node.nodeType !== 1) return false;
			if (
				node.dataset?.yyidlOwned === "true" ||
				node.dataset?.appyaOwned === "true" ||
				node.classList?.contains?.("yyidl-owned") ||
				node.classList?.contains?.("appya-owned")
			)
				return true;
			if (
				typeof node.className === "string" &&
				(node.className.includes("yyidl-") ||
					node.className.includes("appYa-") ||
					node.className.includes("appya-"))
			)
				return true;
			return Boolean(
				node.closest?.(
					'[data-yyidl-owned="true"], [data-appya-owned="true"], .yyidl-owned, .appya-owned, [class*="yyidl-"], [class*="appYa-"], [class*="appya-"]',
				),
			);
		};
		const schedule = (records) => {
			if (Array.isArray(records) && records.length > 0) {
				const isInternalMutation = (record) => {
					if (isInternalUiNode(record.target)) return true;
					const added = record.addedNodes
						? Array.from(record.addedNodes)
						: [];
					const removed = record.removedNodes
						? Array.from(record.removedNodes)
						: [];
					if (added.length === 0 && removed.length === 0)
						return false;
					return (
						added.every(isInternalUiNode) &&
						removed.every(isInternalUiNode)
					);
				};
				if (adapter.syncChanges && pending) {
					const before = pending.length;
					for (const record of records) {
						if (!isInternalMutation(record)) pending.push(record);
					}
					if (pending.length === before) return;
					if (pending.length > 256) pending = null;
				} else if (records.every(isInternalMutation)) return;
			} else pending = null;
			if (!frame && !stopped) frame = requestAnimationFrame(sync);
		};
		const observer = new MutationObserver(schedule);
		observer.observe(root, { childList: true, subtree: true });
		globalThis.addEventListener?.("popstate", schedule);
		schedule();
		return {
			adapter,
			schedule,
			cleanup() {
				stopped = true;
				pending = null;
				observer.disconnect();
				globalThis.removeEventListener?.("popstate", schedule);
				if (frame) cancelAnimationFrame(frame);
				adapter.cleanup?.();
			},
		};
	};
})();
