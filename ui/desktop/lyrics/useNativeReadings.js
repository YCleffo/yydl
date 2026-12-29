import { onBeforeUnmount } from "vue";

// The client's own scroller owns its elements, timecodes and click targets.
// Add a CSS second line only for a matching original, including reused nodes.
export function useNativeReadings() {
    const selector = 'span[class*="SyncLyricsLine_root__"]';
    let root, source, readings, observer;
    const tagged = new Set();

    function refresh() {
        for (const node of tagged) {
            if (root.contains(node)) continue;
            node.removeAttribute("data-appya-reading");
            tagged.delete(node);
        }
        for (const node of root.querySelectorAll(selector)) {
            const reading = readings.get(node.textContent.trim());
            if (reading) {
                if (node.dataset.appyaReading !== reading) node.dataset.appyaReading = reading;
                tagged.add(node);
            } else if (tagged.delete(node)) node.removeAttribute("data-appya-reading");
        }
    }

    function clear() {
        observer?.disconnect();
        for (const node of tagged) node.removeAttribute("data-appya-reading");
        tagged.clear();
        root = source = readings = observer = null;
    }
    onBeforeUnmount(clear);

    return function sync(container, lyrics) {
        if (root === container && source === lyrics) return;
        if (root) clear();
        if (!container || !lyrics) return;
        root = container;
        source = lyrics;
        readings = new Map(lyrics.lines.filter(line => line.reading).map(line => [line.text.trim(), line.reading]));
        observer = new MutationObserver(refresh);
        observer.observe(root, { subtree: true, childList: true, characterData: true });
        refresh();
    };
}
