export const optionsOf = pairs => pairs.map(([value, label]) => ({ value, label }));

export const qualityOptions = ["lossless", "nq", "lq"].map(value => ({
    value, label: globalThis.appYaYandexDownload.getQualityProfile(value).description.replace("kbps", "кбит/с"),
}));

export function coverOptions(sizes) {
    return sizes.map(value => ({ value, label: value + " × " + value }));
}

export function videoPreferences(sources) {
    return sources.filter(site => site.popup?.preference).map(({ name, popup }) => ({
        ...popup.preference, name, options: optionsOf(popup.preference.options),
    }));
}

export function preferenceValue(config, stored) {
    return config.options.some(option => option.value === stored) ? stored : "best";
}
