// Shared by the isolated content script and the page-world React adapter.
(() => {
	function visibleVideo(root, { dialog = false } = {}) {
		const height = globalThis.innerHeight || globalThis.document?.documentElement?.clientHeight || 10000;
		const width = globalThis.innerWidth || globalThis.document?.documentElement?.clientWidth || 10000;
		let best = null;
		let unmeasured = null;
		for (const video of root?.querySelectorAll?.("video") || []) {
			let rect;
			try { rect = video.getBoundingClientRect?.(); } catch { continue; }
			if (!rect && dialog) unmeasured ||= video;
			if (!rect || rect.width * rect.height < (dialog ? 50000 : 100000) ||
				(!dialog && (rect.width < 220 || rect.height < 300))) continue;
			const top = rect.top ?? 0;
			const bottom = rect.bottom ?? top + rect.height;
			const left = rect.left ?? 0;
			const right = rect.right ?? left + rect.width;
			const visibleWidth = Math.min(right, width) - Math.max(left, 0);
			const visibleHeight = Math.min(bottom, height) - Math.max(top, 0);
			if (visibleWidth <= 0 || visibleHeight <= 0) continue;
			const center = top <= height / 2 && bottom >= height / 2;
			const distance = Math.abs((top + bottom - height) / 2);
			const area = visibleWidth * visibleHeight;
			if (!best || (center !== best.center ? center : Math.abs(distance - best.distance) > 1
				? distance < best.distance : area > best.area))
				best = { video, center, distance, area };
		}
		return best?.video || unmeasured;
	}
	globalThis.appYaInstagramVideo = visibleVideo;
})();
