(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	core.withResponseTimeout = async (operation, ms) => {
		let timer;
		try {
			const deadline = new Promise((_, reject) => {
				timer = setTimeout(() => reject(Object.assign(
					new Error("Media processing stopped responding"), { code: "SITE_DOWNLOAD_TIMEOUT" },
				)), ms);
			});
			return await Promise.race([Promise.resolve().then(operation), deadline]);
		} finally {
			clearTimeout(timer);
		}
	};
})();
