"use strict";

const { afterEach } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
const esbuild = require("esbuild");
const { pages, documentFor } = require("../../scripts/extension-pages.js");

const root = path.resolve(__dirname, "../..");
const windows = new Set();

afterEach(() => {
    for (const window of windows) {
        window.dispatchEvent(new window.Event("pagehide"));
        window.close();
    }
    windows.clear();
});

// jsdom does not load ES modules. Link the same two production chunks for the VM, in memory.
async function compilePage(name) {
    const { buildExtensionUI } = await import("../../scripts/build-ui.mjs");
    const { files } = await buildExtensionUI();
    const result = await esbuild.build({
        bundle: true, write: false, format: "iife", globalName: "entry",
        entryPoints: ["ui-" + name + ".js"],
        plugins: [{
            name: "ui-chunks",
            setup(build) {
                build.onResolve({ filter: /.*/ }, args => ({ path: path.posix.basename(args.path), namespace: "ui" }));
                build.onLoad({ filter: /.*/, namespace: "ui" }, args => ({ contents: files.get(args.path) }));
            },
        }],
    });
    const module = new vm.Script(result.outputFiles[0].text, { filename: name + ".js" });
    const page = pages()[name];
    const html = documentFor(name, page, page.scripts);
    const scripts = page.scripts.map(file => new vm.Script(fs.readFileSync(path.join(root, file), "utf8"), { filename: file }));
    return globals => {
        const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://extension.invalid/html/" + name + ".html" });
        windows.add(dom.window);
        const context = dom.getInternalVMContext();
        Object.assign(context, globals);
        for (const script of scripts) script.runInContext(context);
        module.runInContext(context);
        return { context, document: dom.window.document, entry: context.entry };
    };
}

const flush = () => new Promise(resolve => setImmediate(resolve));
function change(control, value) {
    control.value = value;
    control.dispatchEvent(new control.ownerDocument.defaultView.Event("change", { bubbles: true }));
    return flush();
}
module.exports = { compilePage, change, flush };
