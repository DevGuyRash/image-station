import type { TFile } from "obsidian";
import { reachOf } from "../../src/display/reach.ts";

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

test("shown reach counts a shared picture once and stored reach uses its own folder", async () => {
	const file = (path: string) => ({ path }) as TFile;
	const shared = file("Elsewhere/cover.png"),
		local = file("Art/a.svg"),
		other = file("Elsewhere/b.svg");
	const rule: SizeRule = {
		id: "a",
		folder: "Art",
		recursive: true,
		enabled: true,
		reach: "shown",
		fit: "limit",
		size: {},
	};
	const vault = { getMarkdownFiles: () => [file("Art/a.md"), file("Art/B/b.md"), file("Archive/c.md")] };
	const library = {
		picturesUnder: (folder: string, recursive: boolean) => (folder === "Art" && recursive ? [local] : []),
		picturesIn: async (note: TFile) =>
			note.path === "Art/a.md" ? [shared] : note.path === "Art/B/b.md" ? [shared, other] : [local],
	};
	assert.deepEqual(await reachOf(rule, library, vault), [shared, other]);
	assert.deepEqual(await reachOf({ ...rule, recursive: false }, library, vault), [shared]);
	assert.deepEqual(await reachOf({ ...rule, reach: "stored" }, library, vault), [local]);
});
