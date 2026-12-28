const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const esbuild = require("esbuild");
const { minify: minifyHtml } = require("html-minifier-terser");
const { zipSync } = require("fflate");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const unique = (items) => [...new Set(items)];
const sharedScripts = new Map([
    ["js/vendor/lamejs.1.2.7.js", "assets/mp3-encoder.js"],
    ["js/sites/youtube/progressive.js", "assets/mp4-tools.js"],
]);
const getAttribute = (tag, name) => tag.match(new RegExp(`\\b${name}=["']([^"']+)["']`, "i"))?.[1];

function validatePackage(files, manifest) {
    const requireFile = (file) => {
        if (!file || path.posix.isAbsolute(file) || file.split("/").includes("..") || !files.has(file))
            throw new Error(`Missing or invalid release asset: ${file}`);
    };
    for (const entry of manifest.content_scripts || [])
        for (const file of [...(entry.js || []), ...(entry.css || [])]) requireFile(file);
    for (const file of manifest.background?.scripts || []) requireFile(file);
    if (manifest.background?.service_worker) requireFile(manifest.background.service_worker);
    for (const action of [manifest.action, manifest.browser_action]) {
        if (action?.default_popup) requireFile(action.default_popup);
        if (typeof action?.default_icon === "string") requireFile(action.default_icon);
    }
    if (manifest.options_page) requireFile(manifest.options_page);
    for (const file of Object.values(manifest.icons || {})) requireFile(file);
    for (const [file, bytes] of files) {
        if (file.endsWith(".html")) {
            const html = bytes.toString();
            for (const tag of html.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
                const ref = getAttribute(tag[0], "src") || getAttribute(tag[0], "href");
                if (ref) requireFile(path.posix.normalize(path.posix.join(path.posix.dirname(file), ref)));
            }
            if (/<!--|<script\b(?![^>]*\bsrc=)/i.test(html)) throw new Error(`Inline script or comment in ${file}`);
        } else if (file.endsWith(".js")) {
            new vm.Script(bytes.toString(), { filename: file });
            if (/\bimportScripts\s*\(/.test(bytes.toString())) throw new Error(`Unbundled import in ${file}`);
        }
    }
}

async function createPackages() {
    const chrome = JSON.parse(read("manifest.json"));
    const firefox = JSON.parse(read("manifest_Firefox.json"));
    const catalogGlobal = {};
    vm.runInNewContext(read("js/generated/source-catalog.js"), { globalThis: catalogGlobal });
    const catalog = JSON.parse(JSON.stringify(catalogGlobal.appYaSourceCatalog));
    const files = new Map();
    const notices = new Set();
    const inputs = new Set();
    const put = (file, value) => files.set(file, Buffer.isBuffer(value) ? value : Buffer.from(value));
    const siteFor = (entry) => catalog.find((source) => source.matches.some((match) => entry.matches.includes(match)));
    const entryName = (source, page = false) => `assets/${page ? "page" : "content"}-${source.id}.js`;
    const scriptsFor = (output, scripts) => [
        ...unique(scripts.filter((script) => sharedScripts.has(script)).map((script) => sharedScripts.get(script))), output,
    ];
    const originalPages = new Map(catalog.map((source) => [source.id, [...source.pageScripts]]));
    for (const source of catalog) {
        const entry = chrome.content_scripts.find((candidate) => candidate.world !== "MAIN" && siteFor(candidate)?.id === source.id);
        source.contentScripts = scriptsFor(entryName(source), entry.js);
        source.pageScripts = source.pageScripts.length ? [entryName(source, true)] : [];
        source.styles = source.styles.length ? [`assets/content-${source.id}.css`] : [];
    }
    const sourceText = (file) => {
        inputs.add(file);
        if (file === "js/generated/source-catalog.js") return `globalThis.appYaSourceCatalog=${JSON.stringify(catalog)};`;
        return read(file).replaceAll('"js/sites/youtube/media.js"', '"assets/youtube-resolver.js"');
    };
    const compileJs = (output, scripts, standalone = false) => {
        const contents = scripts.filter((file) => standalone || !sharedScripts.has(file)).map(sourceText).join("\n;\n");
        const result = esbuild.transformSync(contents, {
            loader: "js", minify: true, legalComments: "external", charset: "utf8",
            target: ["chrome110", "firefox115"], sourcefile: output,
        });
        if (result.legalComments) notices.add(result.legalComments);
        put(output, result.code);
    };
    const compileCss = (output, styles) => {
        styles.forEach((file) => inputs.add(file));
        const result = esbuild.buildSync({
            stdin: { contents: unique(styles).map((file) => `@import ${JSON.stringify(`./${file}`)};`).join("\n"), resolveDir: root, loader: "css" },
            bundle: true, write: false, outfile: output, minify: true,
            legalComments: "external", charset: "utf8", target: ["chrome110", "firefox115"],
        });
        for (const resultFile of result.outputFiles) {
            if (resultFile.path.endsWith(".css")) put(output, Buffer.from(resultFile.contents));
            else if (resultFile.path.endsWith(".LEGAL.txt")) notices.add(resultFile.text);
            else throw new Error(`Unexpected CSS asset: ${resultFile.path}`);
        }
    };
    for (const [file, output] of sharedScripts) compileJs(output, [file], true);
    for (const source of catalog) {
        const pages = originalPages.get(source.id);
        if (pages.length) compileJs(entryName(source, true), pages);
    }
    const content = chrome.content_scripts.map((entry) => {
        const source = siteFor(entry);
        if (!source) throw new Error("Unregistered manifest content script");
        const page = entry.world === "MAIN";
        const output = entryName(source, page);
        if (!page) compileJs(output, entry.js);
        const next = { ...entry, js: scriptsFor(output, entry.js) };
        if (entry.css?.length) {
            const css = `assets/content-${source.id}.css`;
            compileCss(css, entry.css);
            next.css = [css];
        }
        return next;
    });
    // This file is also injected separately by the YouTube MAIN-world resolver.
    compileJs("assets/youtube-resolver.js", ["js/sites/youtube/media.js"]);
    const worker = sourceText("js/service_worker.js");
    const imports = /\/\/ BEGIN GENERATED BACKGROUND IMPORTS[\s\S]*?\/\/ END GENERATED BACKGROUND IMPORTS/;
    if (!imports.test(worker)) throw new Error("Generated worker import block not found");
    const importedScripts = firefox.background.scripts.filter((file) => file !== "js/service_worker.js");
    const expanded = worker.replace(imports, () => importedScripts.map(sourceText).join("\n;\n"));
    const workerResult = esbuild.transformSync(expanded, {
        minify: true, legalComments: "external", charset: "utf8", target: ["chrome110", "firefox115"],
    });
    if (workerResult.legalComments) notices.add(workerResult.legalComments);
    put("assets/background.js", workerResult.code);

    for (const name of ["popup", "options", "media-offscreen"]) {
        const file = `html/${name}.html`;
        inputs.add(file);
        let html = read(file);
        const scripts = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/gi)]
            .map((match) => path.posix.normalize(path.posix.join("html", match[1])));
        const styles = [...html.matchAll(/<link\b[^>]*>/gi)]
            .filter((match) => getAttribute(match[0], "rel") === "stylesheet")
            .map((match) => path.posix.normalize(path.posix.join("html", getAttribute(match[0], "href"))));
        const js = `assets/${name}.js`;
        compileJs(js, scripts);
        html = html.replace(/<script\b[^>]*>\s*<\/script>/gi, "");
        const tags = scriptsFor(js, scripts).map((script) => `<script src="../${script}"></script>`).join("");
        html = html.replace(/<\/body>/i, `${tags}</body>`);
        if (styles.length) {
            const css = `assets/${name}.css`;
            compileCss(css, styles);
            html = html.replace(/<link\b(?=[^>]*\brel=["']stylesheet["'])[^>]*>/gi, "");
            html = html.replace(/<\/head>/i, `<link rel="stylesheet" href="../${css}"></head>`);
        }
        put(file, await minifyHtml(html, { collapseWhitespace: true, removeComments: true, removeRedundantAttributes: true, useShortDoctype: true }));
    }
    put("icons/logo.png", fs.readFileSync(path.join(root, "icons/logo.png")));
    for (const [input, output] of [
        ["js/vendor/lamejs-LICENSE.txt", "licenses/lamejs.txt"],
        ["js/vendor/LGPL-3.0.txt", "licenses/LGPL-3.0.txt"],
        ["js/vendor/GPL-3.0.txt", "licenses/GPL-3.0.txt"],
        ["js/vendor/browser-id3-writer-LICENSE.txt", "licenses/browser-id3-writer.txt"],
        ["js/sites/youtube/mediabunny-LICENSE.txt", "licenses/mediabunny.txt"],
    ]) put(output, read(input));
    put("licenses/THIRD_PARTY.txt", [
        "lamejs 1.2.7 / LAME - LGPL-3.0. https://lame.sourceforge.net/",
        "Source: https://github.com/shijinyu/lamejs/tree/1fb0ef5fa177413107e2e107d054a9b994e3f79c and https://www.npmjs.com/package/@breezystack/lamejs/v/1.2.7",
        "The MP3 encoder remains separately replaceable at assets/mp3-encoder.js. Replacement must provide lamejs.Mp3Encoder.",
        "mediabunny 1.62.0 - MPL-2.0. Source: https://github.com/Vanilagy/mediabunny/tree/v1.62.0",
        "browser-id3-writer 6.0.0 - MIT. Source: https://github.com/egoroof/browser-id3-writer",
        ...notices,
    ].join("\n\n"));
    const packages = [];
    for (const [browser, manifest] of [["chrome", chrome], ["firefox", firefox]]) {
        const compiled = {
            ...manifest, content_scripts: content,
            background: browser === "chrome" ? { service_worker: "assets/background.js" } : { scripts: ["assets/background.js"], persistent: false }
        };
        const packaged = new Map(files);
        packaged.set("manifest.json", Buffer.from(JSON.stringify(compiled)));
        validatePackage(packaged, compiled);
        const entries = Object.fromEntries([...packaged].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([file, bytes]) =>
            [file, [bytes, { mtime: new Date(1980, 0, 1), level: 9 }]]));
        const archive = Buffer.from(zipSync(entries));
        packages.push({
            browser, version: manifest.version, files: packaged, archive,
            archiveName: `yydl-${manifest.version}-${browser}.zip`
        });
    }
    return { packages, inputBytes: [...inputs].reduce((sum, file) => sum + fs.statSync(path.join(root, file)).size, 0) };
}

async function buildRelease() {
    const result = await createPackages();
    const dist = path.join(root, "dist");
    const archives = path.join(dist, "archives");
    fs.mkdirSync(archives, { recursive: true });
    for (const file of fs.readdirSync(archives, { withFileTypes: true })) {
        if (file.isFile() && /^(?:yydl|YYIdl)-[\d.]+-(?:chrome|firefox)\.zip$/.test(file.name))
            fs.unlinkSync(path.join(archives, file.name));
    }
    const report = { version: result.packages[0].version, packages: [] };
    for (const pkg of result.packages) {
        const destination = path.resolve(dist, pkg.browser);
        // Only the two known generated subdirectories can be replaced.
        if (!["chrome", "firefox"].includes(pkg.browser) || path.dirname(destination) !== dist)
            throw new Error("Refusing to replace an unexpected release directory");
        fs.rmSync(destination, { recursive: true, force: true });
        for (const [file, bytes] of pkg.files) {
            const output = path.join(destination, file);
            fs.mkdirSync(path.dirname(output), { recursive: true });
            fs.writeFileSync(output, bytes);
        }
        fs.writeFileSync(path.join(archives, pkg.archiveName), pkg.archive);
        report.packages.push({
            browser: pkg.browser, archive: "archives/" + pkg.archiveName, files: pkg.files.size,
            unpackedBytes: [...pkg.files.values()].reduce((sum, bytes) => sum + bytes.length, 0), zipBytes: pkg.archive.length,
            sha256: crypto.createHash("sha256").update(pkg.archive).digest("hex")
        });
    }
    fs.writeFileSync(path.join(dist, "build-report.json"), `${JSON.stringify(report, null, 2)}\n`);
    return report;
}

if (require.main === module) buildRelease().then((report) => console.log(JSON.stringify(report, null, 2))).catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
module.exports = { createPackages, buildRelease, validatePackage };
