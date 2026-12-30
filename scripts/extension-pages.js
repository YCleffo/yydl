"use strict";

const { buildPlan } = require("./generate-loaders.js");
const { corePopup } = require("./module-lists.js");

// Both a release and an unpacked checkout use the same compiled pages.
function pages(plan = buildPlan(require("../config/sources.json"))) {
    return {
        popup: {
            title: "yydl",
            scripts: [...new Set([...corePopup, ...plan.sources.flatMap(source => source.popupScripts)])],
        },
        options: {
            title: "Настройки — yydl",
            scripts: [
                "js/generated/source-catalog.js", "js/core/download-queue.js", "js/core/media.js",
                "js/core/filename-builder.js", "js/sites/yandex/download-common.js",
            ],
        },
        "media-offscreen": {
            title: "Media download processing",
            scripts: plan.offscreen,
            background: true,
        },
    };
}

function documentFor(name, page, scripts) {
    const css = page.background ? "" : '<link rel="stylesheet" href="../assets/ui-' + name + '.css">';
    const mount = page.background ? "" : '<div id="app"></div>';
    const module = page.background ? "" : '<script type="module" src="../assets/ui-' + name + '.js"></script>';
    const loader = scripts.map(src => '<script src="../' + src + '"></script>').join("");
    return '<!doctype html><html lang="' + (page.background ? "en" : "ru") + '"><head><meta charset="UTF-8">' +
        '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + page.title + "</title>" + css +
        "</head><body>" + mount + loader + module + "</body></html>";
}

// Keep the old action URL working for Chrome profiles installed from the
// repository root. Relative script URLs must stay on the extension origin.
function unpackedPage(html) {
    return String(html).replaceAll('"../assets/', '"../dist/chrome/assets/');
}

module.exports = { pages, documentFor, unpackedPage };
