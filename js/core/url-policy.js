(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const hostMatches = (host, domain) => {
		if (!host || !domain) return false;
		return host === domain || host.endsWith(`.${domain}`);
	};

	const httpsUrl = (value) => {
		try {
			const url = new URL(value);
			return url.protocol === "https:" ? url : null;
		} catch (_) {
			return null;
		}
	};

	core.urlPolicy = {
		hostMatches,
		httpsUrl,
	};
})();
