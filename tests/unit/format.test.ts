import assert from "node:assert/strict";
import { test } from "node:test";
import { describeChange, describeDay, formatBytes } from "../../src/ui/format";

test("sizes read naturally across units", () => {
	assert.deepEqual([0, 999, 1000, 45_600, 999_600, 2_370_000, 3_000_000_000].map(formatBytes), [
		"0 B",
		"999 B",
		"1.0 KB",
		"46 KB",
		"1.0 MB",
		"2.4 MB",
		"3.0 GB",
	]);
});

test("changes are described in the direction they went", () => {
	assert.equal(describeChange(1000, 130), "87% smaller");
	assert.equal(describeChange(1000, 1200), "20% bigger");
	assert.equal(describeChange(1000, 998), "about the same size");
	assert.equal(describeChange(0, 10), "about the same size");
});

test("days count from midnight, not from 24 hours ago", () => {
	const now = new Date(2026, 0, 2, 0, 30).getTime();
	assert.match(describeDay(new Date(2026, 0, 2, 0, 10).getTime(), now), /^Today/);
	assert.match(describeDay(new Date(2026, 0, 1, 23, 50).getTime(), now), /^Yesterday/);
});
