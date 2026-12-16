import assert from "node:assert/strict";
import { test } from "node:test";
import {
	apply,
	boundsOf,
	clampBox,
	cornersOf,
	inverse,
	largestBox,
	pivot,
	reach,
	type Box,
	type Point,
	type Size,
} from "../../src/ui/editor/geometry";
import { boundsOfMark, touches, type Mark } from "../../src/ui/editor/marks";
import {
	initialState,
	mirrored,
	nextStep,
	outputSize,
	settled,
	shapedCrop,
	tilted,
	turned,
	viewTurn,
	withMark,
} from "../../src/ui/editor/state";

const CORNER: Point = { x: 3, y: 1 };
const near = (actual: Point, expected: Point) => {
	assert.ok(
		Math.abs(actual.x - expected.x) < 1e-9 && Math.abs(actual.y - expected.y) < 1e-9,
		`${JSON.stringify(actual)} is not ${JSON.stringify(expected)}`,
	);
};

test("turning right moves the right-hand side to the bottom", () => {
	near(apply(viewTurn(turned(initialState({ width: 8, height: 4 }))), { x: 1, y: 0 }), { x: 0, y: 1 });
});

test("mirroring acts on what is on screen, whatever way the picture is turned", () => {
	for (const flipped of [false, true]) {
		let state = { ...initialState({ width: 8, height: 4 }), flipped };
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
	let state = initialState({ width: 8, height: 4 });
	for (let turn = 0; turn < 4; turn++) state = turned(state);
	state = mirrored(mirrored(state, "vertical"), "vertical");
	assert.deepEqual(state, initialState({ width: 8, height: 4 }));
});

test("a 16:9 crop looks 16:9 on a picture lying on its side", () => {
	const state = turned(initialState({ width: 900, height: 1600 }));
	const crop = shapedCrop(state, 16 / 9, { width: 900, height: 1600 });
	assert.deepEqual(crop, { x: 0, y: 0, width: 900, height: 1600 });
	assert.deepEqual(outputSize({ ...state, crop }), { width: 1600, height: 900 });
});

test("crops stay whole, inside the picture and never empty", () => {
	assert.deepEqual(clampBox({ x: -5, y: 3.4, width: 50, height: 0.2 }, { width: 20, height: 10 }), {
		x: 0,
		y: 3,
		width: 20,
		height: 1,
	});
	assert.deepEqual(clampBox({ x: 99, y: 99, width: 5, height: 5 }, { width: 20, height: 10 }), {
		x: 19,
		y: 9,
		width: 1,
		height: 1,
	});
});

test("choosing a width keeps the shape of the crop", () => {
	const state = {
		...initialState({ width: 1000, height: 800 }),
		crop: { x: 0, y: 0, width: 600, height: 300 },
		outputWidth: 200,
	};
	assert.deepEqual(outputSize(state), { width: 200, height: 100 });
});

/** The furthest any corner of a box sticks out of the picture it was cut from. */
const outside = (box: Box, tilt: number, { width, height }: Size) =>
	Math.max(
		...cornersOf(box).flatMap((corner) => {
			const { x, y } = pivot(corner, -tilt, { width, height });
			return [-x, -y, x - width, y - height];
		}),
	);

test("straightening never shows an empty corner, and an untouched crop stays as large as it can be", () => {
	const size = { width: 1200, height: 700 };
	for (const tilt of [-45, -7.5, 0.5, 12, 30, 45]) {
		const { crop } = tilted(initialState(size), tilt, size);
		assert.ok(outside(crop, tilt, size) < 0.1, `${tilt} sticks out`);
		const larger = { x: crop.x - 2, y: crop.y - 2, width: crop.width + 4, height: crop.height + 4 };
		assert.ok(outside(larger, tilt, size) > 0.1, `${tilt} could be larger`);
		assert.ok(Math.abs(crop.width / crop.height - 1200 / 700) < 0.01);
	}
});

test("straightening back gives the whole picture back, in whole pixels", () => {
	const size = { width: 1203, height: 701 };
	let state = initialState(size);
	for (const tilt of [3, 17, -20, 0]) state = settled(tilted(state, tilt, size), size);
	assert.deepEqual(state, initialState(size));
});

test("a crop keeps its subject while the picture is straightened", () => {
	const size = { width: 1000, height: 1000 };
	const state = { ...initialState(size), crop: { x: 600, y: 450, width: 100, height: 100 } };
	const { crop } = tilted(state, 30, size);
	const subject = pivot({ x: 650, y: 500 }, 30, size);
	near({ x: crop.x + crop.width / 2, y: crop.y + crop.height / 2 }, subject);
	assert.deepEqual([crop.width, crop.height], [100, 100]);
});

test("dragging a crop past the edge of a tilted picture stops at the edge", () => {
	const size = { width: 800, height: 600 };
	const start = largestBox(size, 20, 4 / 3);
	const box = reach(start, boundsOf(size, 20), size, 20);
	assert.ok(outside(box, 20, size) < 0.1);
	assert.ok(box.width >= start.width - 0.1);
});

const common = { id: "a", color: "#e5484d", size: 4 };

test("marks follow what they point at when the picture is straightened", () => {
	const size = { width: 400, height: 400 };
	const arrow: Mark = { ...common, tool: "arrow", ends: "one", from: { x: 200, y: 200 }, to: { x: 300, y: 200 } };
	const state = tilted(withMark(initialState(size), arrow), 45, size);
	const mark = state.marks[0];
	assert.ok(mark?.tool === "arrow");
	near(mark.from, { x: 200, y: 200 });
	near(mark.to, { x: 200 + Math.SQRT1_2 * 100, y: 200 + Math.SQRT1_2 * 100 });
});

test("a click inside an empty frame reaches what is behind it, and a filled one can be picked up anywhere", () => {
	const frame: Mark = {
		...common,
		tool: "shape",
		shape: "box",
		fill: "outline",
		lean: 0,
		from: { x: 100, y: 100 },
		to: { x: 0, y: 0 },
	};
	assert.equal(touches(frame, { x: 50, y: 50 }, 3), false);
	assert.equal(touches(frame, { x: 1, y: 50 }, 3), true);
	assert.equal(touches({ ...frame, fill: "solid" }, { x: 50, y: 50 }, 3), true);
	assert.deepEqual(boundsOfMark(frame), { x: -2, y: -2, width: 104, height: 104 });
});

test("steps count on from the highest number, also after one was removed", () => {
	const step = (number: number): Mark => ({
		...common,
		id: String(number),
		tool: "step",
		at: CORNER,
		number,
		upright: [1, 0, 0, 1],
	});
	const state = initialState({ width: 10, height: 10 });
	assert.equal(nextStep(state), 1);
	assert.equal(nextStep({ ...state, marks: [step(1), step(4)] }), 5);
});

test("a border counts toward the saved size", () => {
	const state = { ...initialState({ width: 1000, height: 500 }), border: 0.1 };
	assert.deepEqual(outputSize(state), { width: 1200, height: 700 });
	assert.deepEqual(outputSize({ ...state, outputWidth: 600 }), { width: 600, height: 350 });
});
