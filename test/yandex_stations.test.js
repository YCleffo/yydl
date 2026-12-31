const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { stationCatalog, stationItem, stationReset } = require("../js/sites/yandex/player-dom.js");

function page(wheel, wheelResource) {
	const root = {
		isRootModel: true, wheel, sonataState: { contextType: "vibe" },
		vibe: { meta: { seeds: ["artist:42"] } },
		$treenode: { root: { environment: { wheelResource } } },
	};
	const main = { __reactFiber$test: { dependencies: { firstContext: { memoizedValue: root } } } };
	return { querySelector: selector => selector === "main" ? main : null };
}

const artist = {
	id: "artist:77", type: "WAVE", description: "В стиле артиста",
	data: { title: "Тест", seeds: ["artist:77"], agent: { cover: { uri: "//avatars.mds.yandex.net/art/%%" } } },
};

test("stationCatalog prefers native items and skips disabled cards and duplicates", t => {
	const wheelNew = t.mock.fn();
	const other = ["SETTING", "BACK_TO_MY_WAVE", "ALBUM", "NON_MUSIC", "PROMO_LINK"]
		.map(type => ({ id: type, type, data: { title: type } }));
	const wheel = { items: [{ ...artist, isDisabled: true, id: "hidden" }, ...other, artist, artist] };
	const { items } = stationCatalog(page(wheel, { wheelNew }));
	assert.equal(items.length, 1);
	assert.equal(items[0].id, artist.id);
	assert.equal(items[0].key, "в стиле артиста тест");
	assert.equal(items[0].artist, true);
	assert.equal(items[0].image, "https://avatars.mds.yandex.net/art/100x100");
	assert.equal(wheelNew.mock.callCount(), 0);
});

test("stationCatalog loads once without flushing feedback or moving the native wheel", async t => {
	const wheelNew = t.mock.fn(async () => ({ items: [{
		id: "mood:up", type: "WAVE", data: {
			wave: { name: "Бодрое", description: "Настроение", seeds: ["mood:up"] },
			agent: { cover: { uri: "https://avatars.mds.yandex.net/mood/%%" } },
		},
	}] }));
	const wheel = { isLoading: true, activeIndex: 7, items: [], getData: t.mock.fn() };
	const doc = page(wheel, { wheelNew });
	assert.equal(stationCatalog(doc).loading, true);
	assert.equal(wheelNew.mock.callCount(), 0);
	wheel.isLoading = false;
	assert.equal(stationCatalog(doc).loading, true);
	assert.equal(stationCatalog(doc).loading, true);
	await nextTurn();
	const { items, loading } = stationCatalog(doc);
	assert.equal(loading, false);
	assert.equal(items[0].title, "Бодрое");
	assert.equal(items[0].image, "https://avatars.mds.yandex.net/mood/100x100");
	assert.equal(wheelNew.mock.callCount(), 1);
	assert.deepEqual(wheelNew.mock.calls[0].arguments[0], {
		context: { type: "WAVE", data: { seeds: ["artist:42"] } }, feedbacks: [],
	});
	assert.equal(wheel.getData.mock.callCount(), 0);
	assert.equal(wheel.activeIndex, 7);
	assert.deepEqual(wheel.items, []);
	wheel.items = [artist];
	assert.equal(stationCatalog(doc).items[0].id, artist.id);
});

test("stationCatalog does not retry a failed request on every read", async t => {
	const wheelNew = t.mock.fn(async () => { throw new Error("offline"); });
	const wheel = { items: [], getData: t.mock.fn() };
	assert.equal(stationCatalog(page(wheel)), null);
	const doc = page(wheel, { wheelNew });
	stationCatalog(doc);
	await nextTurn();
	assert.deepEqual(stationCatalog(doc), { items: [], loading: false });
	assert.equal(wheelNew.mock.callCount(), 1);
	stationCatalog(doc, true);
	stationCatalog(doc, true);
	await nextTurn();
	assert.equal(wheelNew.mock.callCount(), 2, "explicit retry starts just one new request");
	assert.equal(wheel.getData.mock.callCount(), 0);
});

test("stationItem reads the slide's own React item and ignores adjacent slides", () => {
	const card = { memoizedProps: { item: artist } };
	assert.equal(stationItem({ __reactFiber$test: { child: card } }), artist);
	assert.equal(stationItem({ __reactFiber$test: { memoizedProps: { children: { props: card.memoizedProps } } } }), artist);
	assert.equal(stationItem({ __reactFiber$test: { sibling: card } }), null);
});

test("station reset follows the current native badge and ignores unrelated or default contexts", t => {
	const onReset = t.mock.fn(), onClick = t.mock.fn();
	const props = { context: "Моя волна", isResetAvailable: false, onClick };
	const model = { isRootModel: true, sonataState: { isVibeContext: true }, vibe: { meta: { seeds: ["user:onyourwave"] } } };
	const owner = { memoizedProps: props, dependencies: { firstContext: { memoizedValue: model } } };
	const badge = { __reactFiber$test: { return: owner } };
	assert.equal(stationReset(badge), null);
	model.vibe.meta.seeds = ["artist:42"];
	assert.equal(stationReset(badge), onClick);
	model.sonataState.isVibeContext = false;
	assert.equal(stationReset(badge), null);
	owner.memoizedProps = { context: "Любимое", isResetAvailable: true, onReset };
	assert.equal(stationReset(badge), onReset);
	owner.memoizedProps.isHidden = true;
	assert.equal(stationReset(badge), null);
	owner.memoizedProps = { onClick };
	assert.equal(stationReset(badge), null);
	assert.equal(onReset.mock.callCount() + onClick.mock.callCount(), 0);
});
