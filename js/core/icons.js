(() => {
	const appYa = (globalThis.appYa = globalThis.appYa || {});
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});

	const spinner = '<svg class="yyidl-download-icon yyidl-download-spinner" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-opacity="0.25" /><path d="M8 2a6 6 0 0 1 6 6" stroke="currentColor" /></svg>';
	const SVG_DEFS = {
		download:
			'<svg class="yyidl-download-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v7.5M4.75 7.25L8 10.5l3.25-3.25" /><path d="M3 13.5h10" /></svg>',
		spinner,
		loading: spinner,
		success:
			'<svg class="yyidl-download-icon yyidl-icon-success" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3.75 8.5l3 3 5.5-6.5" /></svg>',
		error: '<svg class="yyidl-download-icon yyidl-icon-error" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6" /><path d="M8 5v3.5M8 11.25v.25" /></svg>',
		close: '<svg class="yyidl-vibe-grid-close-icon" viewBox="0 0 16 16" aria-hidden="true"><use href="/icons/sprite.svg#close_xs"></use></svg>',
	};

	const icons = {
		get(name) {
			return SVG_DEFS[name] || "";
		},
	};

	appYa.icons = icons;
	core.icons = icons;
})();
