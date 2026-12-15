import assert from "node:assert/strict";
import { test } from "node:test";
import {
	apply,
	clampBox,
	initialState,
	inverse,
	mirrored,
	outputSize,
	shapedCrop,
	turned,
	viewTurn,
	type Point,
} from "../../src/ui/edit-state";

const CORNER: Point = { x: 3, y: 1 };
const near = (actual: Point, expected: Point) => {
	assert.ok(
		Math.abs(actual.x - expected.x) < 1e-9 && Math.abs(actual.y - expected.y) < 1e-9,
		`${JSON.stringify(actual)} is not ${JSON.stringify(expected)}`,
	);
};

test("turning right moves the right-hand side to the bottom", () => {
	near(apply(viewTurn(turned(initialState(8, 4))), { x: 1, y: 0 }), { x: 0, y: 1 });
});

test("mirroring acts on what is on screen, whatever way the picture is turned", () => {
	for (const flipped of [false, true]) {
		let state = { ...initialState(8, 4), flipped };
		for (let turn = 0; turn < 4; turn++) {
			const seen = apply(viewTurn(state), CORNER);
			near(apply(viewTurn(mirrored(state, "horizontal")), CORNER), { x: -seen.x, y: seen.y });
			near(apply(viewTurn(mirrored(state, "vertical")), CORNER), { x: seen.x, y: -seen.y });
			near(apply(inverse(viewTurn(state)), seen), CORNER);
			state = { ...turned(state), flipped };
		}
	}
});

test("four turns and two mirrors come back to the start", () => {
	let state = initialState(8, 4);
	for (let turn = 0; turn < 4; turn++) state = turned(state);
	state = mirrored(mirrored(state, "vertical"), "vertical");
	assert.deepEqual(state, initialState(8, 4));
});

test("a 16:9 crop looks 16:9 on a picture lying on its side", () => {
	const state = turned(initialState(900, 1600));
	const crop = shapedCrop(state, 16 / 9, 900, 1600);
	assert.deepEqual(crop, { x: 0, y: 0, width: 900, height: 1600 });
	assert.deepEqual(outputSize({ ...state, crop }), { width: 1600, height: 900 });
});

test("crops stay whole, inside the picture and never empty", () => {
	assert.deepEqual(clampBox({ x: -5, y: 3.4, width: 50, height: 0.2 }, 20, 10), { x: 0, y: 3, width: 20, height: 1 });
	assert.deepEqual(clampBox({ x: 99, y: 99, width: 5, height: 5 }, 20, 10), { x: 19, y: 9, width: 1, height: 1 });
});

test("choosing a width keeps the shape of the crop", () => {
	const state = { ...initialState(1000, 800), crop: { x: 0, y: 0, width: 600, height: 300 }, outputWidth: 200 };
	assert.deepEqual(outputSize(state), { width: 200, height: 100 });
});
