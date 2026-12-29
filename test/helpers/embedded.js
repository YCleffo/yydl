"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
const { afterEach } = require("node:test");
const windows = new Set();

afterEach(() => {
    for (const window of windows) window.close();
    windows.clear();
});

const read = file => fs.readFileSync(path.resolve(__dirname, "../..", file), "utf8");

async function compileEmbedded(target = "yandex") {
    const { buildYandexUI, buildDesktopUI } = await import("../../scripts/build-ui.mjs");
    const { factory } = await (target === "desktop" ? buildDesktopUI() : buildYandexUI());
    const code = new vm.Script("(() => {\n" + factory + "\nreturn loadAppYaUI;\n})()", { filename: target + "-ui.js" });
    const adapter = new vm.Script(read("ui/injected/yandex/equalizer.js"));
    return {
        load: () => code.runInThisContext(),
        mount(globals = {}, body = "") {
            const dom = new JSDOM("<!doctype html><body>" + body + "</body>", {
                runScripts: "outside-only", url: "https://music.yandex.ru/",
            });
            windows.add(dom.window);
            const context = dom.getInternalVMContext();
            Object.assign(context, globals);
            for (const source of ["js/core/job-state.js", "js/sites/yandex/download-common.js"])
                vm.runInContext(read(source), context);
            context.loadAppYaUI = code.runInContext(context);
            if (context.appYaEqualizer) adapter.runInContext(context);
            const document = dom.window.document;
            const one = selector => document.querySelector(selector);
            return { document, one, context, ui: context.loadAppYaUI() };
        },
    };
}

module.exports = { compileEmbedded };
