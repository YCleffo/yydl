import fs from "node:fs";
import path from "node:path";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";

const root = path.resolve(import.meta.dirname, "..");
const entry = name => path.join(root, "ui", name, "main.js");
const target = ["chrome110", "firefox115"];

// Only local, precompiled templates. No module loader, dev server or compiler in the client.
async function compile(input, output) {
    const result = await build({
        root,
        mode: "production",
        configFile: false,
        envFile: false,
        publicDir: false,
        logLevel: "warn",
        plugins: [vue({ template: { compilerOptions: { hoistStatic: false } } })],
        define: {
            __VUE_OPTIONS_API__: false,
            __VUE_PROD_DEVTOOLS__: false,
            __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
        },
        esbuild: { legalComments: "none", charset: "utf8" },
        build: {
            write: false,
            target,
            minify: "esbuild",
            cssCodeSplit: output.format !== "iife",
            modulePreload: false,
            rollupOptions: {
                input,
                preserveEntrySignatures: "strict",
                output: {
                    entryFileNames: "ui-[name].js",
                    chunkFileNames: "ui-shared-[hash].js",
                    assetFileNames: "ui-[name][extname]",
                    ...output,
                },
            },
        },
    });
    const files = new Map();
    const sources = new Set();
    for (const file of result.output) {
        if (file.type === "chunk") {
            if (file.dynamicImports.length) throw Error("Unexpected dynamic UI dependency");
            for (const name of Object.keys(file.modules)) {
                if (!path.isAbsolute(name)) continue;
                const src = path.relative(root, name.split("?")[0]).replaceAll("\\", "/");
                if (src.startsWith("ui/")) sources.add(src);
            }
        }
        if (!/^ui-[\w-]+\.(?:css|js)$/.test(file.fileName)) throw Error("Unexpected UI asset " + file.fileName);
        files.set(file.fileName, file.type === "chunk" ? file.code : file.source);
    }
    for (const name of Object.keys(input)) {
        for (const ext of ["js", "css"]) {
            if (!files.has("ui-" + name + "." + ext)) throw Error("Missing UI entry " + name + "." + ext);
        }
    }
    return { files, sources };
}

export function buildExtensionUI() {
    return compile({ popup: entry("popup"), options: entry("options") }, { format: "es" });
}

async function buildEmbeddedUI(name) {
    const { files, sources } = await compile({ [name]: entry(name) }, {
        format: "iife", name: "AppYaUI", inlineDynamicImports: true, assetFileNames: "ui-" + name + "[extname]",
    });
    const license = fs.readFileSync(path.join(root, "node_modules/vue/LICENSE"), "utf8");
    // The factory stays local to this renderer. Native buttons and audio don't initialize Vue.
    return {
        sources,
        css: files.get("ui-" + name + ".css"),
        factory: [
            "/* Vue 3\n" + license + "*/",
            "let embeddedUI;",
            "function loadAppYaUI() {",
            "    if (!embeddedUI) {",
            files.get("ui-" + name + ".js"),
            "        embeddedUI = AppYaUI;",
            "    }",
            "    return embeddedUI;",
            "}",
        ].join("\n"),
    };
}

export const buildDesktopUI = () => buildEmbeddedUI("desktop");
export const buildYandexUI = () => buildEmbeddedUI("yandex");
