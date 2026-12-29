const sample = {
    dir: "album/Горизонт",
    album: "Горизонт",
    artist: "Север, Линия",
    first_artist: "Север",
    year: "2026",
    genre: "Indie",
};

export const variables = [
    ["artist", "Артист", "Все исполнители через запятую"],
    ["first_artist", "Первый артист", "Первый исполнитель трека"],
    ["album", "Альбом", "Название релиза"],
    ["year", "Год", "Год выпуска"],
    ["genre", "Жанр", "Основной жанр релиза"],
    ["dir", "Подборка", "Папка текущей коллекции"],
].map(([key, label, title]) => ({ token: "%" + key + "%", label, title }));

export function toggleVariable(path, token) {
    const parts = path.split(/[/\\]+/).filter(Boolean);
    const matches = part => part.toLowerCase() === token;
    if (parts.some(matches)) {
        const rest = parts.filter(part => !matches(part));
        return rest.length ? rest.join("/") + "/" : "";
    }
    if (path.toLowerCase().includes(token)) return path;
    return [...parts, token].join("/") + "/";
}

export function pathError(path) {
    const name = path.trim();
    if (!name) return "Укажите папку внутри «Загрузок».";
    if (/^[/\\]|^[A-Za-z]:|(?:^|[/\\])\.{1,2}(?:$|[/\\])/.test(name))
        return "Нужен относительный путь внутри «Загрузок», например music/%artist%/.";
    const unknown = name.match(/%[a-z_]+%/ig)?.find(token => !variables.some(item => item.token === token.toLowerCase()));
    return unknown ? "Неизвестная переменная " + unknown : "";
}

export function example(settings) {
    const core = globalThis.appYaCore;
    const profile = globalThis.appYaYandexDownload.getQualityProfile(settings.audioQuality);
    const folder = core.buildMediaFolder(settings.downloadFolder.trim().replaceAll("\\", "/") || "music/", sample);
    const file = core.buildMediaPath({
        source: "yandex", title: "На рассвете", author: sample.artist, index: 0,
        kind: "audio", ext: profile.ext, numberingTracks: settings.numberingTracks,
    });
    return { folder, file, title: "На рассвете", artist: sample.artist, codec: profile.codec.toUpperCase() };
}
