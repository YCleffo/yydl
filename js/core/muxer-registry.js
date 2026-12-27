(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const backends = [];
	const registry = (core.muxerRegistry = core.muxerRegistry || {
		register(backend) {
			if (
				!backend?.id ||
				typeof backend.supports !== "function" ||
				typeof backend.mux !== "function"
			)
				return false;
			const i = backends.findIndex((x) => x.id === backend.id);
			if (i >= 0) backends.splice(i, 1);
			backends.push(backend);
			return true;
		},
		resolve(video, audio) {
			return (
				backends.find((backend) => {
					try {
						return backend.supports(video, audio);
					} catch (_) {
						return false;
					}
				}) || null
			);
		},
		list() {
			return backends.slice();
		},
	});

	if (globalThis.appYaMp4?.muxMp4) {
		registry.register({
			id: "mp4-fragmented",
			supports(video, audio) {
				const v = String(
					video?.container || video?.mime || "",
				).toLowerCase();
				const a = String(
					audio?.container || audio?.mime || "",
				).toLowerCase();
				return (
					(v.includes("mp4") || v === "") &&
					(a.includes("mp4") || a.includes("m4a") || a === "")
				);
			},
			mux(input, metadata) {
				return globalThis.appYaMp4.muxMp4(
					input.videoBytes,
					input.audioBytes,
					metadata,
				);
			},
		});
	}
})();
