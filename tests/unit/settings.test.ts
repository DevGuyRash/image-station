import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_SETTINGS } from "../../src/settings";

test("defaults compress smartly and can be undone", () => {
	assert.equal(DEFAULT_SETTINGS.recipe.method, "smart");
	assert.deepEqual(DEFAULT_SETTINGS.originals, { keep: "days", days: 30 });
});
