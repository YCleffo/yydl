"use strict";

const globals = require("globals");
const vue = require("eslint-plugin-vue");

module.exports = [
    ...vue.configs["flat/essential"],
    { ignores: ["build/**", "dist/**", ".cache/**", "js/vendor/**", "js/generated/**", "js/sites/youtube/progressive.js"] },
    {
        files: ["**/*.{js,mjs,vue}"],
        languageOptions: { sourceType: "commonjs", globals: globals.node },
        rules: {
            "no-undef": "error",
            "no-unmodified-loop-condition": "error",
            "no-unsafe-optional-chaining": "error",
            "no-unreachable-loop": "error",
            "no-case-declarations": "error",
            "no-sparse-arrays": "error",
            "no-loss-of-precision": "error",
            "no-prototype-builtins": "error",
            "no-async-promise-executor": "error",
            "no-constant-condition": ["error", { checkLoops: "allExceptWhileTrue" }],
            "valid-typeof": "error",
            "use-isnan": "error",
            "no-redeclare": "error",
            "no-shadow": "error",
            "no-shadow-restricted-names": "error",
            "no-use-before-define": ["error", { functions: false, variables: false }],
            "no-dupe-class-members": "error",
            "no-unsafe-negation": "error",
            "no-global-assign": "error",
            "no-inner-declarations": "error",
            "no-empty-pattern": "error",
            "no-constant-binary-expression": "error",
            "no-class-assign": "error",
            "no-import-assign": "error",
            "no-dupe-else-if": "error",
            "no-fallthrough": "error",
            "no-unsafe-finally": "error",
            "no-unreachable": "error",
            "no-self-compare": "error",
            "no-useless-assignment": "error",
            "no-unused-expressions": "error",
            "no-const-assign": "error",
            "no-dupe-keys": "error",
            "no-dupe-args": "error",
            "no-func-assign": "error",
            "no-self-assign": "error",
            "no-unused-vars": ["error", { args: "all", argsIgnorePattern: "^_", caughtErrors: "all", caughtErrorsIgnorePattern: "^_", ignoreRestSiblings: true }],
        },
    },
    {
        files: ["js/**/*.js", "ui/injected/**/*.js", "desktop/mod/{renderer,taskbar-player,wallpaper-player,wallpaper-view,lyrics-panel,lyrics-timing,lyrics-local,lyrics-repeats}.js"],
        languageOptions: {
            sourceType: "script",
            globals: {
                ...Object.fromEntries(Object.keys(globals.node).map(key => [key, "off"])),
                ...globals.browser, ...globals.webextensions,
                module: "readonly", require: "readonly", ID3Writer: "readonly",
            },
        },
    },
    {
        files: ["ui/**/*.{js,vue}"],
        ignores: ["ui/injected/**/*.js"],
        languageOptions: {
            sourceType: "module",
            globals: {
                ...Object.fromEntries(Object.keys(globals.node).map(key => [key, "off"])),
                ...globals.browser, ...globals.webextensions,
            },
        },
        rules: { "vue/no-v-html": "error", "vue/no-unused-refs": "error" },
    },
    { files: ["desktop/mod/{renderer,lyrics-panel}.js", "ui/injected/yandex/*.js"], languageOptions: { globals: { loadAppYaUI: "readonly" } } },
    { files: ["js/service_worker.js"], languageOptions: { globals: { importScripts: "readonly" } } },
    { files: ["js/sites/yandex/equalizer.js"], languageOptions: { globals: {
        AudioWorkletProcessor: "readonly", sampleRate: "readonly", registerProcessor: "readonly",
    } } },
    { files: ["desktop/mod/preload.js"], languageOptions: { globals: { window: "readonly" } } },
    {
        files: ["**/download_ui.test.js", "test/fixtures/**/*.js", "desktop/tools/verify_equalizer_audio.js"],
        languageOptions: { globals: { ...globals.browser, ...globals.webextensions, appYaEqualizer: "readonly" } },
    },
    { files: ["**/*.mjs", "js/sites/youtube/progressive-source.js"], languageOptions: { sourceType: "module" } },
];
