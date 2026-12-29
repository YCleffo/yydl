export const pageKey = context => JSON.stringify([
    context?.source, context?.url || context?.entity?.pageUrl,
    context?.entity?.id || context?.videoId, context?.activeItemId,
]);

export function needsRefresh(config, context) {
    return config.contextRefresh === "live" ||
        config.contextRefresh === "resolving" &&
            (context?.resolver?.state === "resolving" || context?.thumbnailChecked === false);
}

export async function readContext(api, tabId, site, isCurrent) {
    const request = () => api.tabs.sendMessage(tabId, { action: "appya.get-page-context" });
    try {
        return await request();
    } catch (error) {
        if (site !== "youtube" || !/Receiving end does not exist|Could not establish connection/i.test(error?.message))
            throw error;
    }
    // A tab opened before an extension reload may have lost its content script.
    for (const entry of api.runtime.getManifest().content_scripts) {
        if (!entry.matches?.some(pattern => pattern.includes("youtube.com"))) continue;
        if (!isCurrent()) return null;
        const target = { tabId };
        await api.scripting.executeScript({ target, files: entry.js, world: entry.world || "ISOLATED" });
        if (isCurrent() && entry.css?.length) await api.scripting.insertCSS({ target, files: entry.css });
    }
    return isCurrent() ? request() : null;
}
