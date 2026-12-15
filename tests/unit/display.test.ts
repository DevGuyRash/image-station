import { test } from "node:test";
import assert from "node:assert/strict";
import { parseParts, serialize, inFolder, ranked } from "../../src/display/size.ts";
import type { SizeRule } from "../../src/contracts.ts";

test("caption parts are whole, positive size tokens only", () => {
	const { size, kept } = parseParts(["small boat", "50% off", "0vh", "12.3", "1.5x2", "left", "50%x60vh", "night"]);
	assert.deepEqual(kept, ["small boat", "50% off", "0vh", "12.3", "1.5x2", "night"]);
	assert.deepEqual(size, { width: { value: 50, unit: "%" }, height: { value: 60, unit: "vh" }, align: "left" });
	assert.deepEqual(serialize(size), ["left", "50%x60vh"]);
	assert.deepEqual(serialize({ height: { value: 35, unit: "%" } }), ["h=35%"]);
	assert.deepEqual(serialize({ width: { value: 300, unit: "px" }, height: { value: 200, unit: "px" } }), ["300x200"]);
	assert.deepEqual(parseParts(["w=20vh", "h=3rem"]).size, {
		width: { value: 20, unit: "vh" },
		height: { value: 3, unit: "rem" },
	});
	assert.deepEqual(parseParts(["60px", "30vmax"]).size, { width: { value: 30, unit: "vmax" } });
});
test("folder boundaries and precedence", () => {
	assert.equal(inFolder("Media art/a.png", "Media", true), false);
	assert.equal(inFolder("Media/art/a.png", "Media", false), false);
	assert.equal(inFolder("Media/art/a.png", "Media", true), true);
	assert.equal(inFolder("a.md", "", false), true);
	const rule: SizeRule = {
		id: "a",
		folder: "Media",
		recursive: true,
		enabled: true,
		reach: "stored",
		fit: "limit",
		size: {},
	};
	assert.deepEqual(
		ranked([
			rule,
			{ ...rule, id: "b" },
			{ ...rule, id: "c", reach: "shown" },
			{ ...rule, id: "d", folder: "x/y", reach: "shown" },
			{ ...rule, id: "e", enabled: false },
		]).map((r) => r.id),
		["d", "b", "a", "c"],
	);
});
