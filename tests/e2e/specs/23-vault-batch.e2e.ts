import { browser, expect } from "@wdio/globals";
import type ImageStation from "../../../src/main";
import type { App, MarkdownView } from "obsidian";
type Host = App & { plugins: { plugins: Record<"image-station", ImageStation> } };

it("treats a use known only to Obsidian as a reason to keep the file", async () => {
	const result = await browser.executeObsidian(async ({ app }) => {
		const { actions, library, settings } = (app as Host).plugins.plugins["image-station"];
		const v = app.vault;
		const canvas = new OffscreenCanvas(12, 10);
		canvas.getContext("2d")!.fillRect(0, 0, 12, 10);
		const bytes = await (await canvas.convertToBlob()).arrayBuffer();
		const file = await v.createBinary("indexed.png", bytes);
		const other = await v.createBinary("unrelated.png", bytes);
		const note = await v.create("index-only.md", "![deep [inner [nested]] caption](indexed.png)");
		for (let i = 0; i < 100 && !app.metadataCache.resolvedLinks[note.path]?.[file.path]; i++)
			await new Promise((r) => window.setTimeout(r, 20));
		const indexed = app.metadataCache.resolvedLinks[note.path]?.[file.path];
		const uses = (await library.scan()).pictures.find((p) => p.file === file)?.uses.length;
		const reason = await actions.rename([{ file, newPath: "unsafe.png" }]).then(
			() => "",
			(e: Error) => e.message,
		);
		const job = await actions.optimize([file, other], { ...settings.recipe, method: "convert", format: "webp" })
			.done;
		return {
			statuses: job.items.map((i) => i.status),
			indexed,
			uses,
			reason,
			exists: await v.adapter.exists("indexed.png"),
		};
	});
	expect(result.indexed).toBe(1);
	expect(result.uses).toBe(1);
	expect(result.reason).toContain("index-only.md");
	expect(result.exists).toBe(true);
	expect(result.statuses).toEqual(["failed", "done"]);
});

it("updates 2,000 links to 500 pictures while a linked note is being typed in", async () => {
	await browser.setTimeout({ script: 150000 });
	const r = await browser.executeObsidian(async ({ app }) => {
		const { actions, library, settings } = (app as Host).plugins.plugins["image-station"];
		const v = app.vault;
		const canvas = new OffscreenCanvas(32, 32);
		canvas.getContext("2d")!.fillRect(0, 0, 32, 32);
		const bytes = await (await canvas.convertToBlob()).arrayBuffer();
		const files = [];
		for (let n = 0; n < 500; n++) files.push(await v.createBinary("batch" + n + ".png", bytes));
		for (let i = 0; i < 2000; i += 20)
			await Promise.all(
				Array.from({ length: 20 }, (_, j) =>
					v.create("linked" + (i + j) + ".md", "~~~\n![[batch" + ((i + j) % 500) + ".png]]\n~~~\n"),
				),
			);
		const note = v.getFileByPath("linked7.md")!,
			leaf = app.workspace.getLeaf(true);
		await leaf.openFile(note, { state: { mode: "source" } });
		const view = leaf.view as MarkdownView;
		let count = 0;
		const type = () => {
			view.editor.replaceRange("x", { line: 3, ch: 0 });
			count++;
		};
		const create = v.createBinary;
		let typedAfterScan = false;
		v.createBinary = async function (path, data, options) {
			if (!typedAfterScan && path.endsWith(".webp")) {
				typedAfterScan = true;
				type();
			}
			return create.call(v, path, data, options);
		};
		const timer = window.setInterval(type, 250);
		try {
			const start = performance.now();
			const progress = await actions.optimize(files, { ...settings.recipe, method: "convert", format: "webp" })
				.done;
			window.clearInterval(timer);
			const elapsed = Math.round(performance.now() - start);
			await view.save();
			const report = await library.scan();
			return {
				elapsed,
				count,
				typedAfterScan,
				done: progress.items.filter((i) => i.status === "done").length,
				updated: progress.notesUpdated,
				links: report.pictures
					.filter((p) => p.file.extension === "webp" && p.file.name.startsWith("batch"))
					.reduce((n, p) => n + p.uses.length, 0),
				missing: report.missing.length,
				complete: (await v.read(note)) === "~~~\n![[batch7.webp]]\n~~~\n" + "x".repeat(count),
				failure: progress.items.find((i) => i.status === "failed")?.detail,
			};
		} finally {
			window.clearInterval(timer);
			v.createBinary = create;
			leaf.detach();
		}
	});
	console.log("Batch measurements", JSON.stringify(r));
	expect(r.typedAfterScan).toBe(true);
	expect(r.count).toBeGreaterThan(0);
	expect(r.done).toBe(500);
	expect(r.updated).toBe(2000);
	expect(r.links).toBe(2000);
	expect(r.missing).toBe(0);
	expect(r.complete).toBe(true);
});
