(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});

	const CAPABILITY_MAP = {
		"download.execute": () => typeof core.executeTabDownload === "function",
		"download.fetchBinary": () =>
			typeof core.fetchBinaryWithProgress === "function",
		"download.saveBlob": () => typeof core.saveBlob === "function",
		"filename.build": () => typeof core.buildMediaFilename === "function",
		"format.select": () => typeof core.formatPlanner?.select === "function",
		"format.planner": () => Boolean(core.formatPlanner),
		"ui.toast": () => typeof core.showToast === "function",
		"ui.qualityMenu": () => typeof core.createQualityMenu === "function",
		"bridge.create": () => typeof core.createPageBridge === "function",
		"media.normalize": () =>
			typeof core.normalizeMediaEntity === "function",
		"media.session": () => typeof core.MediaSession === "function",
		"runtime.start": () => typeof core.startSiteRuntime === "function",
	};

	function assertCapabilities(requiredList = [], callerName = "SiteAdapter") {
		if (!Array.isArray(requiredList)) return true;
		const missing = [];
		for (const cap of requiredList) {
			const check = CAPABILITY_MAP[cap];
			if (typeof check === "function") {
				if (!check()) missing.push(cap);
			} else {
				// Direct property lookup on core
				const parts = cap.split(".");
				let curr = core;
				for (const p of parts) {
					curr = curr?.[p];
					if (curr === undefined) break;
				}
				if (curr === undefined) missing.push(cap);
			}
		}
		if (missing.length > 0) {
			throw new Error(
				`[AppYa Core] Missing required capability: ${missing.join(", ")} (required by ${callerName})`,
			);
		}
		return true;
	}

	const registeredSources = new Map();
	const optionalMethods = [
		"detectMedia",
		"resolveMedia",
		"getFormats",
		"getMetadata",
		"getCurrentMedia",
		"getUiTargets",
		"onMount",
		"onRouteChange",
		"onUnmount",
	];
	function matchPattern(pattern, locationLike) {
		try {
			const url = new URL(locationLike?.href || String(locationLike));
			const [, scheme, host, pathname] =
				String(pattern).match(/^(https?):\/\/([^/]+)(\/.*)$/) || [];
			if (!scheme || url.protocol !== `${scheme}:`) return false;
			const hostPattern = host
				.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
				.replace(/\*/g, ".*");
			const pathPattern = pathname
				.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
				.replace(/\*/g, ".*");
			return (
				new RegExp(`^${hostPattern}$`, "i").test(url.hostname) &&
				new RegExp(`^${pathPattern}$`).test(url.pathname)
			);
		} catch (_) {
			return false;
		}
	}

	const sources = {
		register(definition) {
			if (!definition || !definition.id) {
				throw new Error(
					"[AppYa Sources] Source definition must have a unique 'id'",
				);
			}
			const id = String(definition.id).toLowerCase();
			if (!/^[a-z][a-z0-9_-]*$/.test(id))
				throw new Error(`[AppYa Sources] Invalid source id '${id}'`);
			if (registeredSources.has(id)) {
				throw new Error(
					`[AppYa Sources] Source '${id}' is already registered`,
				);
			}
			const declared = globalThis.appYaSourceCatalog?.find(
				(source) => source.id === id,
			);
			if (declared) {
				const staticFields = [
					"name",
					"label",
					"matches",
					"matchesLocation",
					"capabilities",
					"permissions",
					"contentScripts",
					"pageScripts",
					"styles",
					"popup",
				];
				const duplicate = staticFields.find((key) =>
					Object.prototype.hasOwnProperty.call(definition, key),
				);
				if (duplicate)
					throw new Error(
						`[AppYa Sources] ${id}.${duplicate} belongs in source config`,
					);
			}
			const matches = declared?.matches || definition.matches || [];
			if (
				!Array.isArray(matches) ||
				(!matches.length &&
					typeof definition.matchesLocation !== "function")
			)
				throw new Error(
					`[AppYa Sources] Source '${id}' needs match patterns`,
				);
			const capabilities =
				declared?.capabilities || definition.capabilities;
			if (
				!capabilities ||
				typeof capabilities !== "object" ||
				Array.isArray(capabilities)
			)
				throw new Error(
					`[AppYa Sources] Source '${id}' needs capabilities`,
				);
			for (const method of optionalMethods)
				if (
					definition[method] != null &&
					typeof definition[method] !== "function"
				)
					throw new Error(
						`[AppYa Sources] ${id}.${method} must be a function`,
					);
			registeredSources.set(id, {
				...definition,
				id,
				name:
					declared?.name || definition.name || definition.label || id,
				label:
					declared?.name || definition.label || definition.name || id,
				matches,
				permissions:
					declared?.permissions || definition.permissions || [],
				contentScripts:
					declared?.contentScripts || definition.contentScripts || [],
				pageScripts:
					declared?.pageScripts || definition.pageScripts || [],
				styles: declared?.styles || definition.styles || [],
				matchesLocation:
					typeof definition.matchesLocation === "function"
						? definition.matchesLocation
						: (locationLike) =>
								matches.some((pattern) =>
									matchPattern(pattern, locationLike),
								),
				capabilities,
				popup: declared?.popup || definition.popup || {},
				urlPolicy: definition.urlPolicy || null,
				filenameStrategy:
					typeof definition.filenameStrategy === "function"
						? definition.filenameStrategy
						: null,
				validateTaskSender:
					typeof definition.validateTaskSender === "function"
						? definition.validateTaskSender
						: null,
			});
			return registeredSources.get(id);
		},

		get(id) {
			if (!id) return null;
			return registeredSources.get(String(id).toLowerCase()) || null;
		},

		has(id) {
			if (!id) return false;
			return registeredSources.has(String(id).toLowerCase());
		},

		list() {
			return Array.from(registeredSources.values());
		},

		requireCapability(id, capability) {
			const source = this.get(id);
			if (!source)
				throw new Error(`[AppYa Sources] Unknown source '${id}'`);
			if (source.capabilities?.[capability] !== true)
				throw new Error(
					`[AppYa Sources] ${id} does not support ${capability}`,
				);
			return source;
		},

		match(locationLike = globalThis.location) {
			for (const source of registeredSources.values()) {
				try {
					if (source.matchesLocation(locationLike)) return source;
				} catch (_) {}
			}
			return null;
		},
	};

	core.assertCapabilities = assertCapabilities;
	core.sources = sources;
})();
