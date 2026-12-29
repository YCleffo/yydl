import { computed, onMounted, onUnmounted, ref, shallowRef } from "vue";
import { preferenceValue, videoPreferences } from "../components/choices.js";
import { pathError } from "./paths.js";

export const preferences = videoPreferences(globalThis.appYaSourceCatalog);
export const sizes = [200, 400, 600, 800, 1000];

function normalize(stored) {
    const settings = stored.app_setting || {};
    const cover = Number(settings.coverQuality);
    return {
        downloadFolder: typeof settings.downloadFolder === "string" && settings.downloadFolder || "music/",
        coverQuality: sizes.includes(cover) ? cover : 400,
        audioQuality: globalThis.appYaYandexDownload.audioQuality(settings.audioQuality),
        downloadCount: globalThis.appYaCore.readDownloadCount(settings),
        numberingTracks: settings.numberingTracks === true,
        aiSuspicion: settings.aiSuspicion === true,
        ...Object.fromEntries(preferences.map(config => [config.key, preferenceValue(config, stored[config.key])])),
    };
}

export function useOptions(storage) {
    const keys = ["app_setting", ...preferences.map(item => item.key)];
    const loading = ref(true);
    const saving = ref(false);
    const error = ref("");
    const saved = ref(false);
    const fields = ref(normalize({}));
    const original = shallowRef(null);
    const validation = computed(() => pathError(fields.value.downloadFolder));
    const dirty = computed(() => original.value && Object.keys(fields.value).some(key => fields.value[key] !== original.value[key]));

    function discard() {
        fields.value = { ...original.value };
        saved.value = false;
        error.value = "";
    }

    async function read() {
        loading.value = true;
        try {
            original.value = normalize(await storage.local.get(keys));
            discard();
        } catch {
            error.value = "Не удалось прочитать настройки расширения.";
        } finally {
            loading.value = false;
        }
    }

    async function save() {
        if (saving.value || !dirty.value || validation.value) return;
        error.value = "";
        saving.value = true;
        const submitted = { ...fields.value };
        submitted.downloadFolder = submitted.downloadFolder.trim().replaceAll("\\", "/");
        try {
            // Merge only edited fields. Keep unknown settings and changes from another page.
            const current = await storage.local.get(keys);
            const patch = {};
            for (const [key, value] of Object.entries(submitted)) {
                if (value === original.value[key]) continue;
                if (keys.includes(key)) patch[key] = value;
                else {
                    patch.app_setting ??= { ...current.app_setting, ...normalizeGeneral(current) };
                    patch.app_setting[key] = value;
                }
            }
            if (Object.keys(patch).length) await storage.local.set(patch);
            original.value = normalize({ ...current, ...patch });
            discard();
            saved.value = true;
        } catch {
            error.value = "Не удалось сохранить настройки. Повторите попытку.";
        } finally {
            saving.value = false;
        }
    }

    function onChange(changes, area) {
        if (area !== "local" || saving.value || !original.value) return;
        const changed = Object.keys(changes).filter(key => keys.includes(key));
        if (!changed.length) return;
        const next = normalize(Object.fromEntries(changed.map(key => [key, changes[key].newValue])));
        const previous = { ...original.value };
        for (const key of Object.keys(next)) {
            if (!changed.includes(keys.includes(key) ? key : "app_setting")) continue;
            if (fields.value[key] === previous[key]) fields.value[key] = next[key];
            previous[key] = next[key];
        }
        original.value = previous;
        saved.value = false;
    }

    function normalizeGeneral(current) {
        const values = normalize(current);
        for (const { key } of preferences) delete values[key];
        return values;
    }

    onMounted(() => {
        storage.onChanged?.addListener(onChange);
        read();
    });
    onUnmounted(() => storage.onChanged?.removeListener(onChange));
    return { loading, saving, saved, error, fields, original, validation, dirty, read, save, discard };
}
