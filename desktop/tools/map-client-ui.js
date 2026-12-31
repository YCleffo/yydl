"use strict";

// Read-only UI inventory for tracking the client theme after an update.
// Only names are exported. No client code or images are written to disk.
const fs = require("node:fs");
const path = require("node:path");

function inspect(file) {
    const archive = fs.readFileSync(file);
    if (archive.readUInt32LE(0) !== 4) throw Error("Unsupported ASAR header");
    const start = 8 + archive.readUInt32LE(4);
    const tree = JSON.parse(archive.toString("utf8", 16, 16 + archive.readUInt32LE(12)));
    const read = entry => {
        const offset = start + Number(entry.offset);
        if (entry.unpacked || !Number.isSafeInteger(offset) || offset < start || offset + entry.size > archive.length)
            throw Error("Invalid or unpacked client asset");
        return archive.toString("utf8", offset, offset + entry.size);
    };
    const modules = new Map();
    const routes = [];
    let styles = 0;
    function walk(directory, prefix) {
        for (const [name, entry] of Object.entries(directory.files)) {
            const key = prefix + name;
            if (entry.files) walk(entry, key + "/");
            else if (/\/page-[\w-]+\.js$/.test(key))
                routes.push(prefix.replace(/^chunks\/app\//, "").replace(/\/$/, ""));
            else if (name.endsWith(".css") && !entry.unpacked) {
                styles++;
                const css = read(entry);
                for (const [, component, field] of css.matchAll(/\.([A-Z][A-Za-z0-9]*)_([a-zA-Z0-9_]+?)__[a-zA-Z0-9_-]{5}(?![\w-])/g)) {
                    if (!modules.has(component)) modules.set(component, new Set());
                    modules.get(component).add(field);
                }
            }
        }
    }
    walk(tree.files.app.files._next, "");
    const components = Object.fromEntries([...modules.keys()].sort().map(key => [key, [...modules.get(key)].sort()]));
    const version = JSON.parse(read(tree.files["package.json"])).version;
    return { version, styles, routes: routes.sort(), components };
}

function report({ version, styles, routes, components }) {
    const names = Object.keys(components);
    const pages = names.filter(name => name.endsWith("Page"));
    const list = entries => entries.map(name => "- `" + name + "`").join("\n");
    return [
        "# Карта интерфейса Яндекс Музыки " + version,
        "Модули маршрутов — " + routes.length + ". Файлы стилей — " + styles + ". Компоненты с CSS — " + names.length +
            ". Из них " + pages.length + " имеют суффикс `Page`.",
        "В карте перечислены имена из архива клиента. Наличие компонента в архиве не означает, что он включён в текущем профиле.",
        "## Где меняется оформление",
        "| Файл | Область |\n| --- | --- |\n" + [
            "| `desktop/mod/client-surfaces.css` | Страницы, карточки, фильтры, очередь, меню и диалоги |",
            "| `desktop/mod/desktop-theme.css` | Навигация, плашка станции, подсказки |",
            "| `desktop/mod/player-bar.css` | Плеер, громкость и время |",
            "| `desktop/mod/vibe-controls.css` | Управление «Моей волной» |",
            "| `ui/yandex/equalizer.css` | Настройки звука и качество |",
        ].join("\n"),
        "## Страницы", list(pages),
        "## Модули маршрутов", list(routes),
        "## Компоненты и части CSS", names.map(key => "- `" + key + "` — " + components[key].join(", ")).join("\n"),
    ].join("\n\n") + "\n";
}

if (require.main === module) {
    const file = process.argv[2] || path.join(process.env.LOCALAPPDATA, "Programs/YandexMusic/resources/app.asar");
    process.stdout.write(report(inspect(file)));
}
module.exports = { inspect, report };
