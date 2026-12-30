"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createModelCache } = require("../mod/lyrics-cache");
const { createInstalledRecognizer } = require("../mod/lyrics-recognizer");
const { models, modelBase, languageDetector } = require("../mod/lyrics-models");

const vad = "silero_vad.onnx.gz";
const names = [vad, models.ru, models.pt, models.hy, models.sq, languageDetector];
const data = Object.fromEntries(names.map(name => [name, Buffer.from("sample-" + name)]));
const manifest = Object.fromEntries(names.map(name =>
    [name, [data[name].length, createHash("sha256").update(data[name]).digest("hex")]]));
const frame = (language, partner) => ({ language, partner, pcm: new ArrayBuffer(64000) });

function setup(t, reply = name => new Response(data[name]), identifier) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "appya_models_"));
    const requests = [], stats = [], jobs = [];
    const folder = path.join(dir, "models");
    const cache = createModelCache(dir, {
        manifest, onProgress: (name, percent) => stats.push([name, percent]),
        async fetchFile(url, options) {
            assert.equal(options.credentials, "omit");
            const name = url.slice(modelBase.length);
            assert.ok(names.includes(name));
            assert.equal(url, modelBase + name);
            requests.push(name);
            return reply(name, options.signal);
        },
    });
    const decoder = {
        run(source, input, warm) {
            jobs.push([source, input?.language, warm]);
            return input ? [] : true;
        },
        close() {},
    };
    const service = createInstalledRecognizer({ cache, decoder, identifier });
    t.after(() => {
        service.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return { dir, folder, service, cache, requests, stats, jobs };
}

test("automatic language uses voiced samples, rejects weak guesses and respects an explicit choice", async t => {
    const sample = frame("ru");
    let calls = 0;
    let guess = { language: "sq", seconds: 3, score: .84, margin: .7 };
    const { service, requests, jobs } = setup(t, undefined, {
        run(_source, input) {
            assert.notEqual(input.pcm, sample.pcm);
            calls++;
            return guess;
        },
        close() {},
    });
    const run = () => service.run({ ...sample, detect: true });
    assert.deepEqual(await run(), { words: [], detected: "sq" });
    assert.equal(jobs[0][1], "sq");
    assert.ok(requests.includes(languageDetector) && !requests.includes(models.ru));
    for (const patch of [{ seconds: .2 }, { margin: .1 }, { score: .3 }, { language: "other" }]) {
        const original = guess;
        guess = { ...original, ...patch };
        assert.deepEqual(await run(), { words: [], check: [], detected: null });
        guess = original;
    }
    guess = null;
    assert.equal(await run(), null);
    assert.equal(jobs.length, 1);
    assert.deepEqual(await service.run(sample), []);
    assert.equal(calls, 6);
    assert.equal(jobs[1][1], "ru");
});

test("startup and speculative queue warmup do not create files, start the engine or use the network", async t => {
    const { service, cache, dir, requests, jobs } = setup(t);
    assert.equal(await service.run(null, "ru"), null);
    assert.equal(await service.run({ ...frame("en"), pcm: new ArrayBuffer(16) }), null);
    assert.equal(await service.run(frame("../foo")), null);
    assert.equal(await cache.prepare("../ru.tzf.gz", true), null);
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.deepEqual(requests, []);
    assert.deepEqual(jobs, []);
});

test("simultaneous real frames share each download and reuse both multilingual packs after a restart", async t => {
    const { service, requests, folder, stats } = setup(t);
    const results = await Promise.all([service.run(frame("en")), service.run(frame("ru")),
        service.run(frame("en", "pt")), service.run(frame("pt"))]);
    assert.deepEqual(results, [[], [], [], []]);
    assert.deepEqual(requests.toSorted(), [vad, models.ru, models.pt].sort());
    assert.deepEqual(fs.readdirSync(folder).sort(), requests.toSorted());
    for (const name of requests) {
        const updates = stats.filter(item => item[0] === name).map(item => item[1]);
        assert.equal(updates[0], 0);
        assert.equal(updates.at(-1), null);
        assert.equal(updates.at(-2), 99);
        assert.deepEqual(fs.readFileSync(path.join(folder, name)), data[name]);
    }
    service.close();
    assert.equal(await service.run(null, "uk"), true);
    assert.deepEqual(await service.run(frame("it")), []);
    assert.equal(requests.length, 3);
});

test("an existing ASAR takes precedence and needs neither network nor a second copy", async t => {
    const { service, requests, dir, jobs, folder } = setup(t);
    const archive = path.join(dir, "tinyasr.asar");
    fs.mkdirSync(archive);
    for (const name of names) fs.writeFileSync(path.join(archive, name), data[name]);
    assert.equal(await service.run(null, "hy"), true);
    assert.deepEqual(await service.run(frame("en", "pt")), []);
    assert.ok(jobs.every(job => job[0] === archive));
    assert.deepEqual(requests, []);
    assert.equal(fs.existsSync(folder), false);
});

test("incomplete, oversized and wrong-hash downloads cannot start recognition or poison the cache", async t => {
    for (const bad of [Buffer.alloc(1), Buffer.alloc(100), Buffer.alloc(data[models.ru].length), null]) {
        const { service, requests, stats, jobs, folder } = setup(t, name =>
            name === vad ? new Response(data[vad]) : bad ? new Response(bad) : new Response(null, { status: 503 }));
        assert.equal(await service.run(frame("ru")), null);
        assert.equal(await service.run(frame("ru")), null);
        assert.equal(requests.length, 2, "no retry storm after a failure");
        assert.deepEqual(jobs, []);
        assert.deepEqual(fs.readdirSync(folder), [vad]);
        assert.ok(stats.some(([name, value]) => name === models.ru && value === -1));
    }
});

test("a damaged cached pack is repaired in isolation, without affecting an unrelated file", async t => {
    const { service, requests, folder } = setup(t);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "unrelated"), "keep");
    fs.writeFileSync(path.join(folder, vad), data[vad]);
    fs.writeFileSync(path.join(folder, models.ru), Buffer.alloc(data[models.ru].length));
    assert.deepEqual(await service.run(frame("ru")), []);
    assert.deepEqual(requests, [models.ru]);
    assert.deepEqual(fs.readFileSync(path.join(folder, models.ru)), data[models.ru]);
    assert.equal(fs.readFileSync(path.join(folder, "unrelated"), "utf8"), "keep");
});

test("a multi-part download is committed in order and a cancellation after the first write leaves no partial file", async t => {
    const wrote = Promise.withResolvers();
    const { service, folder, stats } = setup(t, (name, signal) => ({
        ok: true,
        body: (async function* () {
            yield data[name].subarray(0, 4);
            if (name === models.pt) {
                wrote.resolve();
                await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
            }
            yield data[name].subarray(4);
        })(),
    }));
    assert.deepEqual(await service.run(frame("en")), []);
    assert.deepEqual(fs.readFileSync(path.join(folder, models.ru)), data[models.ru]);
    const result = service.run(frame("pt"));
    await wrote.promise;
    assert.ok(stats.some(([name, value]) => name === models.pt && value > 0 && value < 99));
    service.close();
    assert.equal(await result, null);
    assert.deepEqual(fs.readdirSync(folder).sort(), [vad, models.ru].sort());
});

test("disabling analysis cancels downloads and a slow language cannot block a ready one", async t => {
    const started = Promise.withResolvers();
    const { service, jobs, folder } = setup(t, (name, signal) => {
        if (name !== models.pt) return new Response(data[name]);
        return new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            started.resolve();
        });
    });
    assert.deepEqual(await service.run(frame("ru")), []);
    const downloading = service.run(frame("pt"));
    await started.promise;
    assert.deepEqual(await service.run(frame("uk")), []);
    service.close();
    assert.equal(await downloading, null);
    assert.deepEqual(jobs.map(job => job[1]), ["ru", "uk"]);
    assert.deepEqual(fs.readdirSync(folder).sort(), [vad, models.ru].sort());
});
