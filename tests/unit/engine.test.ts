import { test } from "node:test";
import assert from "node:assert/strict";
import { header, resetOrientation } from "../../src/engine/container.ts";
test("orientation is reset on a copy in either byte order", () => {
	for (const [bytes, offset] of [
		[[77, 77, 0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, 8, 0, 0], 19],
		[[73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 8, 0, 0, 0], 18],
	] as const) {
		const b = new Uint8Array(bytes);
		assert.equal(resetOrientation(b)[offset], 1);
		assert.equal(b[offset], 8);
	}
});
test("a truncated WebP chunk cannot read past the end", () => {
	const truncated = new Uint8Array([82, 73, 70, 70, 12, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 32, 255, 255, 255, 255]);
	assert.throws(() => header(truncated), /damaged/);
});

test("TIFF camera details point to the relocated model and exclude image data", async () => {
	const { cameraDetails } = await import("../../src/engine/tiff.ts");
	// IFD starts at 12. Strip offset points at 8. Model string starts at byte 42.
	const source = new Uint8Array([
		73, 73, 42, 0, 12, 0, 0, 0, 222, 173, 190, 239, 2, 0, 16, 1, 2, 0, 6, 0, 0, 0, 42, 0, 0, 0, 17, 1, 4, 0, 1, 0,
		0, 0, 8, 0, 0, 0, 0, 0, 0, 0, 77, 111, 100, 101, 108, 0,
	]);
	const result = cameraDetails(source);
	assert.deepEqual(
		[...result],
		[73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 16, 1, 2, 0, 6, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 0, 77, 111, 100, 101, 108, 0],
	);
});
