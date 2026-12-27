const { test, describe } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const {
	DesktopOAuthFlow,
	parseOAuthHash,
	OAUTH_CLIENT_ID,
	OAUTH_REDIRECT_URI,
	OAUTH_URL,
} = require("../mod/oauth.js");
const { StorageManager } = require("../mod/storage.js");
const { assertTrustedSender } = require("../mod/main.js");
const { isTrustedOrigin } = require("../mod/preload.js");

describe("Desktop OAuth Flow and Token Handling", () => {
	test("Scenario A: parseOAuthHash extracts access_token and metadata", () => {
		const hash =
			"#access_token=TEST_DESKTOP_TOKEN_123&token_type=bearer&expires_in=31536000";
		const parsed = parseOAuthHash(hash);

		assert.ok(parsed, "Parsed object must not be null");
		assert.strictEqual(parsed.access_token, "TEST_DESKTOP_TOKEN_123");
		assert.strictEqual(parsed.token_type, "bearer");
		assert.strictEqual(parsed.expires_in, 31536000);
		assert.ok(typeof parsed.obtained_at === "number");
	});

	test("Scenario B: parseOAuthHash handles error responses", () => {
		const hash =
			"#error=access_denied&error_description=Denied%20by%20user";
		const parsed = parseOAuthHash(hash);

		assert.ok(parsed, "Parsed object must not be null");
		assert.strictEqual(parsed.error, "access_denied");
		assert.strictEqual(parsed.errorDescription, "Denied by user");
		assert.strictEqual(parsed.access_token, undefined);
	});

	test("Scenario C: parseOAuthHash returns null for empty or non-OAuth hash", () => {
		assert.strictEqual(parseOAuthHash(""), null);
		assert.strictEqual(parseOAuthHash("#"), null);
		assert.strictEqual(parseOAuthHash("#some_other_hash=123"), null);
		assert.strictEqual(parseOAuthHash(null), null);
	});

	test("Scenario D: parseOAuthHash handles missing or invalid expires_in with default", () => {
		const parsed = parseOAuthHash("#access_token=NO_EXPIRES_TOKEN");
		assert.ok(parsed);
		assert.strictEqual(parsed.access_token, "NO_EXPIRES_TOKEN");
		assert.strictEqual(parsed.expires_in, 31536000);

		const parsedNan = parseOAuthHash(
			"#access_token=TOKEN&expires_in=invalid",
		);
		assert.strictEqual(parsedNan.expires_in, 31536000);
	});

	test("Scenario E: DesktopOAuthFlow configuration validation", () => {
		assert.strictEqual(OAUTH_CLIENT_ID, "97fe03033fa34407ac9bcf91d5afed5b");
		assert.strictEqual(OAUTH_REDIRECT_URI, "https://music.yandex.ru/oauth");
		assert.ok(
			OAUTH_URL.includes("client_id=97fe03033fa34407ac9bcf91d5afed5b"),
		);
		assert.ok(OAUTH_URL.includes("response_type=token"));
	});

	test("Scenario F: DesktopOAuthFlow integrates with StorageManager", async () => {
		let savedToken = null;
		const mockStorage = {
			saveToken: (t) => {
				savedToken = t;
			},
		};

		const flow = new DesktopOAuthFlow(mockStorage);
		assert.strictEqual(flow.activeAuthWin, null);

		// Emulate successful callback hash resolution
		const tokenHash =
			"#access_token=SECURE_IPC_TOKEN&token_type=bearer&expires_in=86400";
		const parsed = parseOAuthHash(tokenHash);
		flow.storage.saveToken(parsed);

		assert.ok(savedToken);
		assert.strictEqual(savedToken.access_token, "SECURE_IPC_TOKEN");
		assert.strictEqual(savedToken.expires_in, 86400);
	});
});

describe("Desktop IPC Sender Validation & Preload Isolation (Req 10, 11, 40, 52)", () => {
	test("assertTrustedSender rejects untrusted and external origins (Req 11 & 52)", () => {
		// Missing event
		assert.throws(() => assertTrustedSender(null), /ACCESS_DENIED/);

		// OAuth origin
		const oauthEvent = {
			senderFrame: {
				url: "https://oauth.yandex.ru/authorize?client_id=123",
			},
		};
		assert.throws(() => assertTrustedSender(oauthEvent), /ACCESS_DENIED/);

		// External web origin
		const webEvent = {
			senderFrame: { url: "https://example.com/malicious" },
		};
		assert.throws(() => assertTrustedSender(webEvent), /ACCESS_DENIED/);

		// Blank or file origin
		const blankEvent = {
			senderFrame: { url: "about:blank" },
		};
		assert.throws(() => assertTrustedSender(blankEvent), /ACCESS_DENIED/);

		// Sender webContents with untrusted URL
		const senderWebEvent = {
			sender: { getURL: () => "https://music.yandex.ru/oauth" },
		};
		assert.throws(
			() => assertTrustedSender(senderWebEvent),
			/ACCESS_DENIED/,
		);
	});

	test("assertTrustedSender accepts trusted music-application://desktop (Req 11 & 52)", () => {
		const trustedFrameEvent = {
			senderFrame: { url: "music-application://desktop/index.html" },
		};
		assert.doesNotThrow(() => assertTrustedSender(trustedFrameEvent));

		const trustedSenderEvent = {
			sender: { getURL: () => "music-application://desktop/" },
		};
		assert.doesNotThrow(() => assertTrustedSender(trustedSenderEvent));
	});

	test("Preload isTrustedOrigin only matches music-application://desktop (Req 10 & 40)", () => {
		const origWindow = global.window;
		try {
			global.window = { location: { href: "https://oauth.yandex.ru" } };
			assert.equal(isTrustedOrigin(), false);

			global.window = { location: { href: "https://music.yandex.ru" } };
			assert.equal(isTrustedOrigin(), false);

			global.window = { location: { href: "about:blank" } };
			assert.equal(isTrustedOrigin(), false);

			global.window = {
				location: { href: "music-application://desktop/main.html" },
			};
			assert.equal(isTrustedOrigin(), true);
		} finally {
			global.window = origWindow;
		}
	});

	test("Security Audit: Desktop mod contains 0 occurrences of eval, new Function, and localStorage.clear (Req 70)", () => {
		const desktopDir = path.resolve(__dirname, "..", "mod");
		const files = fs
			.readdirSync(desktopDir)
			.filter((f) => f.endsWith(".js"));

		for (const file of files) {
			const content = fs.readFileSync(
				path.join(desktopDir, file),
				"utf8",
			);
			assert.ok(
				!content.includes("eval("),
				`${file} must not contain eval(`,
			);
			assert.ok(
				!content.includes("new Function("),
				`${file} must not contain new Function(`,
			);
			assert.ok(
				!content.includes("localStorage.clear()"),
				`${file} must not contain localStorage.clear()`,
			);
		}
	});
});
