import assert from "node:assert/strict";
import { test } from "node:test";
import { sameRecipe } from "../../src/recipe";
import { DEFAULT_SETTINGS, readSettings } from "../../src/settings";

test("a first start compresses smartly and can be undone", () => {
	const settings = readSettings(null);
	assert.deepEqual(settings, DEFAULT_SETTINGS);
	assert.equal(settings.recipe.type, "smart");
	assert.equal(settings.recipe.detail, "balanced");
	assert.deepEqual(settings.originals, { keep: "days", days: 30 });
});

test("what was saved comes back unchanged", () => {
	const saved = {
		...DEFAULT_SETTINGS,
		recipe: { ...DEFAULT_SETTINGS.recipe, type: "avif" as const, detail: "number" as const, maxEdge: 1920 },
		originals: { keep: "never" as const },
		ignoredFolders: ["Private"],
		sizeRules: [
			{
				id: "a",
				enabled: false,
				folder: "Media",
				recursive: false,
				reach: "shown" as const,
				size: { width: undefined, height: { value: 72, unit: "vh" as const }, align: "center" as const },
				fit: "exact" as const,
			},
		],
	};
	assert.deepEqual(readSettings(JSON.parse(JSON.stringify(saved))), saved);
});

test("damaged values fall back one by one instead of breaking the rest", () => {
	const settings = readSettings({
		recipe: { type: "explode", quality: 900, maxEdge: -4, matte: "red", detail: "highest" },
		originals: { keep: "days", days: "soon" },
		ignoredFolders: "Media",
		sizeRules: [
			{ folder: 7, size: { height: { value: -3, unit: "vh" }, width: { value: 50, unit: "cubits" } } },
			null,
		],
	});
	assert.ok(sameRecipe(settings.recipe, { ...DEFAULT_SETTINGS.recipe, detail: "highest" }));
	assert.deepEqual(settings.originals, { keep: "days", days: 30 });
	assert.deepEqual(settings.ignoredFolders, []);
	assert.equal(settings.sizeRules.length, 2);
	assert.deepEqual(settings.sizeRules[0]?.size, { width: undefined, height: undefined });
});
