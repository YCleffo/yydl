import { computed, onBeforeUnmount, ref, shallowRef } from "vue";

// Electron emits snapshots as well as returning them from IPC. A slow initial read
// must never replace a newer snapshot received while the dialog was opening.
function snapshots(read, listen, initial) {
    const data = shallowRef(initial);
    const failed = ref(false);
    let revision = 0;
    const accept = snapshot => {
        revision++;
        data.value = snapshot;
        failed.value = false;
    };
    const stop = listen?.(accept);
    onBeforeUnmount(() => stop?.());

    async function reload() {
        const at = ++revision;
        failed.value = false;
        try {
            const snapshot = await read();
            if (at === revision) accept(snapshot);
        } catch {
            if (at === revision) failed.value = true;
        }
    }

    reload();
    return { data, failed, reload, accept, revision: () => revision };
}

export function useSettings({ bridge, notify }) {
    const state = snapshots(bridge.getSettings, bridge.onSettingsChanged, null);
    const auth = snapshots(bridge.getAuthStatus, bridge.onAuthChanged, null);
    const monitors = snapshots(bridge.getWallpaperScreens, bridge.onWallpaperScreensChanged, []);
    const pending = shallowRef([]);
    const saving = computed(() => pending.value.length > 0);
    const settings = computed(() => pending.value.reduce(
        (base, patch) => ({ ...base, ...patch(base) }), state.data.value,
    ));

    // Serialize writes and rebase remaining screen edits if an earlier write
    // fails or a monitor is reconfigured. Only plain objects cross the bridge.
    async function flush() {
        while (pending.value.length) {
            const at = state.revision();
            const patch = pending.value[0](state.data.value);
            try {
                const saved = await bridge.updateSettings(patch);
                if (state.revision() === at) state.accept(saved);
            } catch {
                notify("Не удалось сохранить настройку", true);
            } finally {
                pending.value = pending.value.slice(1);
            }
        }
    }

    function save(change) {
        const patch = typeof change === "function" ? change : () => change;
        pending.value = [...pending.value, patch];
        if (pending.value.length === 1) flush();
    }

    function changeScreen(screen, name, value) {
        save(({ wallpaperScreens = [] }) => {
            const current = wallpaperScreens.find(item => item.id === screen.id) || screen;
            return {
                wallpaperScreens: [
                    ...wallpaperScreens.filter(item => item.id !== screen.id),
                    { ...current, [name]: value },
                ],
            };
        });
    }

    const busy = ref("");
    async function action(name) {
        if (busy.value) return;
        busy.value = name;
        try {
            if (name === "folder") {
                const result = await bridge.chooseDownloadFolder();
                if (result?.success && result.folder) state.accept({ ...state.data.value, downloadFolder: result.folder });
            } else if (name === "identify") {
                await bridge.identifyWallpaperScreens();
            } else {
                if (name === "login") {
                    const result = await bridge.startOAuth();
                    if (!result?.success) return notify(result?.error || "Вход отменён", true);
                } else await bridge.logout();
                await auth.reload();
                notify(name === "login" ? "Вход выполнен" : "Авторизация AppYa отключена");
            }
        } catch {
            const errors = {
                folder: "Не удалось выбрать папку", identify: "Не удалось показать номера экранов",
                login: "Не удалось войти в AppYa", logout: "Не удалось выйти из AppYa",
            };
            notify(errors[name], true);
        } finally {
            busy.value = "";
        }
    }

    return {
        settings, saving, save, changeScreen, busy, action,
        failed: state.failed, reload: state.reload,
        screens: monitors.data, screensFailed: monitors.failed, readScreens: monitors.reload,
        account: auth.data, authFailed: auth.failed, readAuth: auth.reload,
    };
}
