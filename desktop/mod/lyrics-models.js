"use strict";

// Both the packer and the worker verify the same pinned runtime and model bytes.
const assets = {
    "tinyasr.wasm": [885977, "feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7"],
    "silero_vad.onnx.gz": [1936861, "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13"],
    "tinylid.bin.gz": [3877996, "40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876"],
    "en-ru-uk.tzf.gz": [33400935, "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53"],
    "ka-hy.tzf.gz": [36813389, "28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b"],
};

const models = {
    ru: "en-ru-uk.tzf.gz",
    uk: "en-ru-uk.tzf.gz",
    en: "en-ru-uk.tzf.gz",
    hy: "ka-hy.tzf.gz",
};

function validLanguage(language, detect) {
    return typeof language === "string" && (Object.hasOwn(models, language) || (language === "auto" && detect === true));
}

module.exports = { assets, models, validLanguage };
