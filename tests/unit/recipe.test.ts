import assert from "node:assert/strict";
import { test } from "node:test";
import type { Recipe } from "../../src/contracts";
import { covers, DEFAULT_RECIPE, readRecipe, tidy } from "../../src/recipe";

const recipe = (change: Partial<Recipe> = {}): Recipe => ({ ...DEFAULT_RECIPE, ...change });

/** A recipe as version 0.1.0 stored it. */
const old = (change: Record<string, unknown>) => ({
	method: "smart",
	format: "webp",
	quality: 82,
	fidelity: "balanced",
	drawings: false,
	maxEdge: null,
	keepMetadata: false,
	matte: "#ffffff",
	minSavingPercent: 5,
	...change,
});

test("choices saved by 0.1.0 keep their meaning", () => {
	const cases: [Record<string, unknown>, Partial<Recipe>][] = [
		[
			{ method: "smart", fidelity: "smallest" },
			{ type: "smart", detail: "smallest" },
		],
		[
			{ method: "same-type", fidelity: "highest" },
			{ type: "keep", detail: "highest" },
		],
		[{ method: "lossless" }, { type: "smart", detail: "every-pixel" }],
		[
			{ method: "convert", format: "avif", quality: 60 },
			{ type: "avif", detail: "number", quality: 60 },
		],
		[
			{ method: "convert", format: "png", quality: 60 },
			{ type: "png", detail: "every-pixel", quality: 60 },
		],
	];
	for (const [before, after] of cases) assert.deepEqual(readRecipe(old(before)), recipe(after));
	assert.deepEqual(
		readRecipe(recipe({ type: "jpeg", detail: "smallest" })),
		recipe({ type: "jpeg", detail: "smallest" }),
	);
});

test("a file type never keeps a detail it cannot deliver", () => {
	assert.equal(tidy(recipe({ type: "jpeg", detail: "every-pixel" })).detail, "highest");
	assert.equal(tidy(recipe({ type: "avif", detail: "every-pixel" })).detail, "highest");
	assert.equal(tidy(recipe({ type: "png", detail: "number" })).detail, "every-pixel");
	assert.equal(tidy(recipe({ type: "smart", detail: "number" })).detail, "balanced");
	for (const type of ["smart", "keep", "webp", "png"] as const)
		assert.equal(tidy(recipe({ type, detail: "every-pixel" })).detail, "every-pixel");
	for (const type of ["webp", "avif", "jpeg"] as const)
		assert.equal(tidy(recipe({ type, detail: "number" })).detail, "number");
});

test("a picture is only made again when the new choices could gain something", () => {
	const cases: [Partial<Recipe>, Partial<Recipe>, boolean][] = [
		[{}, {}, true],
		[{ detail: "smallest" }, { detail: "balanced" }, true],
		[{ detail: "balanced" }, { detail: "smallest" }, false],
		[{ detail: "balanced" }, { detail: "every-pixel" }, true],
		[{ type: "smart" }, { type: "keep" }, true],
		[{ type: "smart" }, { type: "jpeg" }, false],
		[{ type: "webp", detail: "number", quality: 60 }, { type: "webp", detail: "number", quality: 80 }, true],
		[{ type: "webp", detail: "number", quality: 80 }, { type: "webp", detail: "number", quality: 60 }, false],
		[{ type: "webp", detail: "number", quality: 80 }, { type: "webp", detail: "smallest" }, false],
		[{}, { maxEdge: 800 }, false],
		[{ maxEdge: 800 }, {}, true],
		[{ keepMetadata: true }, {}, false],
	];
	for (const [previous, next, expected] of cases)
		assert.equal(covers(recipe(previous), recipe(next)), expected, JSON.stringify([previous, next]));
});
