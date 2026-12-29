import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

export const tabs = [
    { name: "general", id: "appya-wallpaper-back", label: "Общие", icon: "sliders" },
    { name: "downloads", id: "appya-downloads-tab", label: "Загрузки", icon: "download" },
    { name: "screens", id: "appya-wallpaper-options", label: "Живые обои", icon: "screen" },
];

export function useNavigation(bridge, screens, card, content, close) {
    const pages = ref([{ tab: "general", scroll: 0 }]);
    const cursor = ref(0);
    const current = computed(() => pages.value[cursor.value]);
    const selected = ref();
    const screen = computed(() => screens.value.find(item => item.id === selected.value) || screens.value[0]);
    const canBack = computed(() => cursor.value > 0);
    const canForward = computed(() => cursor.value < pages.value.length - 1);

    watch(screen, item => {
        selected.value = item?.id;
        if (current.value.tab === "screens") current.value.id = item?.id;
    }, { immediate: true });

    function open(index) {
        cursor.value = index;
        const page = current.value;
        if (page.tab === "screens") {
            selected.value = page.id;
            page.id = screen.value?.id;
        }
        nextTick(() => { if (content.value && current.value === page) content.value.scrollTop = page.scroll; });
    }

    function visit(tab, id = tab === "screens" ? screen.value?.id : undefined) {
        if (tab === current.value.tab && current.value.id === id) return;
        current.value.scroll = content.value?.scrollTop || 0;
        pages.value.splice(cursor.value + 1, pages.value.length, { tab, id, scroll: 0 });
        if (pages.value.length > 64) pages.value.shift();
        open(pages.value.length - 1);
    }

    function step(direction) {
        if (!pages.value[cursor.value + direction]) return;
        current.value.scroll = content.value?.scrollTop || 0;
        open(cursor.value + direction);
    }

    // On Windows a single press can reach Chromium as mouseup, auxclick and app-command.
    let last;
    function navigate(direction, via) {
        if (direction !== -1 && direction !== 1) return;
        const at = performance.now();
        if (last?.direction === direction && last.via !== via && at - last.at < 220) return;
        last = { direction, via, at };
        step(direction);
    }

    function trapFocus(event) {
        const items = [...card.value.querySelectorAll("button:enabled,input:enabled,select:enabled,a[href]")]
            .filter(el => el.getClientRects().length);
        const first = items[0], end = items.at(-1);
        if (!first) return;
        const focused = document.activeElement;
        if (!card.value.contains(focused) || focused === (event.shiftKey ? first : end)) {
            event.preventDefault();
            (event.shiftKey ? end : first).focus();
        }
    }

    function intercept(event) {
        let direction;
        if (event.type === "keydown") {
            if (event.key === "Tab") return trapFocus(event);
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopImmediatePropagation();
                close();
                return;
            }
            if (event.key === "BrowserBack" || (event.altKey && event.key === "ArrowLeft")) direction = -1;
            if (event.key === "BrowserForward" || (event.altKey && event.key === "ArrowRight")) direction = 1;
        } else if (event.button === 3 || event.button === 4) {
            direction = event.button === 3 ? -1 : 1;
        }
        if (!direction) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.type !== "mousedown" && !event.repeat) navigate(direction, event.type);
    }

    const events = ["keydown", "mousedown", "mouseup", "auxclick"];
    const unsubscribe = bridge.onSettingsNavigation?.(direction => navigate(direction, "native"));
    onMounted(() => {
        for (const type of events) window.addEventListener(type, intercept, true);
        card.value.focus({ preventScroll: true });
    });
    onBeforeUnmount(() => {
        for (const type of events) window.removeEventListener(type, intercept, true);
        unsubscribe?.();
    });
    return { current, screen, visit, step, canBack, canForward };
}
