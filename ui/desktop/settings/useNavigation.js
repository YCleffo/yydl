import { usePageNavigation } from "../../yandex/usePageNavigation.js";
import { slidePanel } from "../../yandex/pages.js";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

export const tabs = [
    { name: "general", id: "appya-wallpaper-back", label: "Общие", icon: "sliders" },
    { name: "downloads", id: "appya-downloads-tab", label: "Загрузки", icon: "download" },
    { name: "screens", id: "appya-wallpaper-options", label: "Живые обои", icon: "screen" },
];

export function useNavigation(bridge, screens, card, content, close, initialPage) {
    const pages = ref([initialPage ?? { tab: "general", scroll: 0 }]);
    const cursor = ref(0);
    const current = computed(() => pages.value[cursor.value]);
    const selected = ref(initialPage?.id);
    const screen = computed(() => screens.value.find(item => item.id === selected.value) || screens.value[0]);

    watch(screen, item => {
        if (!item) return;
        selected.value = item.id;
        if (current.value.tab === "screens") current.value.id = item?.id;
    }, { immediate: true });

    let transition;
    function open(index) {
        const ordinal = entry => tabs.findIndex(tab => tab.name === entry.tab);
        const direction = Math.sign(ordinal(pages.value[index]) - ordinal(current.value)) || Math.sign(index - cursor.value);
        cursor.value = index;
        const page = current.value;
        if (page.tab === "screens") {
            selected.value = page.id;
            page.id = screen.value?.id;
        }
        nextTick(() => {
            const panel = content.value;
            if (!panel || current.value !== page) return;
            panel.scrollTop = page.scroll;
            transition?.cancel();
            transition = slidePanel(panel, direction);
        });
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

    usePageNavigation(card, bridge, close, direction => {
        if (pages.value[cursor.value + direction]) step(direction);
        else if (direction === -1) close();
        else window.history?.forward?.();
    });
    onMounted(() => {
        if (initialPage) content.value.scrollTop = initialPage.scroll;
    });
    onBeforeUnmount(() => transition?.cancel());
    const snapshot = () => ({ ...current.value, scroll: content.value.scrollTop });
    return { current, screen, visit, snapshot };
}
