const { test } = require("node:test");
const assert = require("node:assert/strict");
const { replacePopupScripts } = require("../scripts/generate-loaders.js");

test("popup loader generation accepts tabs and spaces and is repeatable", () => {
	const sources = [{ popupScripts: ["js/sites/youtube/media.js"] }];
	for (const indent of ["\t", "    "]) {
		const original = `<main></main>\n${indent}<!-- BEGIN GENERATED SITE SCRIPTS -->\n` +
			`${indent}<script src="../old.js"></script>\n` +
			`${indent}<!-- END GENERATED SITE SCRIPTS -->\n<footer></footer>\n`;
		const generated = replacePopupScripts(original, sources);
		assert.match(generated, /\.\.\/js\/generated\/source-catalog\.js/);
		assert.match(generated, /\.\.\/js\/sites\/youtube\/media\.js/);
		assert.doesNotMatch(generated, /old\.js/);
		assert.equal(replacePopupScripts(generated, sources), generated);
	}
	assert.throws(() => replacePopupScripts("<main></main>", sources),
		/Popup script block not found/);
});
