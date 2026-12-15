import { Names, namePattern } from "../../src/vault/names";
import assert from "node:assert/strict";
import { test } from "node:test";
import { carry, inverse, replaceIn } from "../../src/vault/changes";
import { links, retarget, written } from "../../src/vault/links";

test("link spans exclude prose, caption, size, title, angle brackets and subpath", () => {
	const text = `---
banner: "media/a b.png"
---
a b.png
[caption](<media/a b.png#part> "title")
![alt](../media/a%20b.png)
\x60\x60\x60
![[a b.png#part|caption|300]]
\x60\x60\x60
[id]: media/a%20b.png "caption"
<img src='media/a b.png'>
<a href="media/a b.png">
![x](foo(bar).png)
`;
	assert.deepEqual(
		links(text).map((x) => text.slice(x.from, x.to)),
		[
			"media/a b.png",
			"media/a b.png",
			"../media/a%20b.png",
			"a b.png",
			"media/a%20b.png",
			"media/a b.png",
			"media/a b.png",
			"foo(bar).png",
		],
	);
});
test("relative and encoded targets retain their style", () => {
	const [link] = links("![x](../media/a%20b.png)");
	assert.equal(retarget(link!, "notes/a.md", "media/new name.webp", true), "../media/new%20name.webp");
});

test("ordinary text above a thematic break does not turn a mention into a property", () => {
	assert.deepEqual(links("Intro\n---\nbanner: photo.png\n---\nphoto.png"), []);
});
test("canvas source ranges account for escaped text and Excalidraw file keys remain untouched", () => {
	const board = JSON.stringify({
		nodes: [{ type: "text", text: 'quote "x"\n![[cat.png|200]]' }, { file: "folder/cat.png" }],
	});
	assert.deepEqual(
		links(board, true).map((l) => board.slice(l.from, l.to)),
		["cat.png", "folder/cat.png"],
	);
	const drawing = "## Embedded Files\n1234: [[cat.png]]\n5678: https://example.org/a.png";
	assert.deepEqual(
		links(drawing).map((l) => l.raw),
		["cat.png", "https://example.org/a.png"],
	);
});
test("patterns sanitize, pad and resolve collisions without changing folders or extensions", () => {
	const date = new Date(2026, 0, 31, 14, 5, 9);
	const name = namePattern(
		"{note}/{name}-{folder}-{date}-{time}-{n}-{nn}-{nnn}-{width}x{height}",
		"Pictures/photo.jpg",
		"Chapter",
		2,
		date,
		{ width: 120, height: 80 },
	);
	assert.equal(name, "Pictures/Chapter-photo-Pictures-2026-01-31-14-05-09-2-02-002-120x80.jpg");
	const names = new Names(["Pictures/CAT.jpg"]);
	assert.equal(names.reserve("Pictures/cat.jpg"), "Pictures/cat 1.jpg");
	assert.equal(names.reserve("Pictures/cat.jpg"), "Pictures/cat 2.jpg");
});
test("table escapes are outside the link target", () => {
	const text = "| ![[a.png\\|200]] |";
	assert.deepEqual(
		links(text).map((l) => text.slice(l.from, l.to)),
		["a.png"],
	);
});

test("clickable images and nested captions each expose their own picture target", () => {
	const text = "[![caption](inside.png)](https://example.org) ![a [caption] here](nested.png)";
	assert.deepEqual(
		links(text).map((l) => l.raw),
		["inside.png", "nested.png"],
	);
});

test("single-quoted properties escape apostrophes in plain and wiki targets", () => {
	const text = "---\ncover: 'start.png'\nlink: '[[start.png|lake]]'\n---\n";
	assert.deepEqual(
		links(text).map((link) => retarget(link, "note.md", "Sam's lake.png", true)),
		["Sam''s lake.png", "Sam''s lake.png"],
	);
	assert.deepEqual(
		links(text.replaceAll("start.png", "Sam''s lake.png")).map((link) => link.target),
		["Sam's lake.png", "Sam's lake.png"],
	);
});

test("captions may hold brackets of any depth, and only pictures from the web count as web pictures", () => {
	const text = [
		"~~~ad-note",
		"![deep [inner [nested]] caption](lesson.png)",
		"~~~",
		"![a [b [c]]](https://example.org/one) [a [b]](https://example.org/two) \\](skip.png)",
	].join("\n");
	assert.deepEqual(
		links(text).map((l) => l.raw),
		["lesson.png", "https://example.org/one"],
	);
});

test("plain properties gain quotes only when the new name needs them", () => {
	const [link] = links("---\ncover: start.png\n---\n");
	const names = ["lake.png", "Sam's lake.png", "@home.png", "a: b.png", "x, y.png", "- dash.png"];
	assert.deepEqual(
		names.map((name) => written(link!, name)),
		["lake.png", "Sam's lake.png", '"@home.png"', '"a: b.png"', '"x, y.png"', '"- dash.png"'],
	);
	const [quoted] = links('---\ncover: "start.png"\n---\n');
	assert.equal(written(quoted!, "@home.png"), "@home.png");
});

test("planned link changes move along with typing elsewhere, and give up when it touches them", () => {
	const before = "a [[one.png]] b [[two.png]] c";
	const at = (name: string, text: string) => {
		const from = before.indexOf(name);
		return { from, to: from + name.length, text };
	};
	const edits = [at("one.png", "first.webp"), at("two.png", "2.webp")];
	const after = "a [[first.webp]] b [[2.webp]] c";
	const write = (current: string) => {
		const carried = carry(edits, before, current);
		return carried && replaceIn(current, carried);
	};
	assert.equal(write(before), after);
	assert.equal(write("xx" + before), "xx" + after);
	assert.equal(write(before + " more"), after + " more");
	assert.equal(write(before.replace(" b ", " bbb ")), after.replace(" b ", " bbb "));
	assert.equal(write(before.replace(" b ", "")), after.replace(" b ", ""));
	assert.equal(write(before.replace("one.png", "on.png")), null);
	const back = inverse({ path: "n.md", before, after, edits });
	assert.equal(replaceIn(after, back), before);
	assert.equal(replaceIn("xx" + after, carry(back, after, "xx" + after)!), "xx" + before);
});
