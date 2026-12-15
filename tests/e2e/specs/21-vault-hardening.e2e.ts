import { browser, expect } from "@wdio/globals";
import type ImageStation from "../../../src/main";
import type { App, MarkdownView } from "obsidian";
import { createServer } from "node:http";
import { once } from "node:events";
type Host = App & {
	plugins: {
		plugins: Record<"image-station", ImageStation>;
		disablePlugin(id: string): Promise<void>;
		enablePlugin(id: string): Promise<void>;
	};
};

describe("picture safeguards", () => {
	it("counts, protects and rewrites captions, clickable images, escapes, line breaks and literal percent names", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { library, actions } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			const names = ["sky.png", "nested.png", "escape.png", "line.png", "my%20pic.png"];
			const files = await Promise.all(names.map((n) => v.createBinary(n, new ArrayBuffer(3))));
			const note = await v.create(
				"captions.md",
				"![[sky.png|A [rainy] day]]\n[![alt](nested.png)](https://example.org)\n![a \\] b](escape.png)\n![a\nb](line.png)\n![[my%20pic.png]]",
			);
			for (let i = 0; i < 100 && Object.keys(app.metadataCache.resolvedLinks[note.path] ?? {}).length < 5; i++)
				await new Promise((r) => window.setTimeout(r, 20));
			const report = await library.scan();
			const uses = files.map((f) => report.pictures.find((p) => p.file === f)?.uses.length);
			const removed = [];
			for (const f of files)
				if (
					await actions.remove([f]).then(
						() => true,
						() => false,
					)
				)
					removed.push(f.name);
			if (!removed.length) await actions.rename(files.map((file, i) => ({ file, newPath: "rain" + i + ".png" })));
			return { uses, removed, text: await v.read(note) };
		});
		expect(result).toEqual({
			uses: [1, 1, 1, 1, 1],
			removed: [],
			text: "![[rain0.png|A [rainy] day]]\n[![alt](rain1.png)](https://example.org)\n![a \\] b](rain2.png)\n![a\nb](rain3.png)\n![[rain4.png]]",
		});
	});
	it("preserves each spelling on undo and escapes single quotes in properties", async () => {
		const r = await browser.executeObsidian(async ({ app }) => {
			const { actions, history } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			const file = await v.createBinary("A B.png", new ArrayBuffer(2));
			const note = await v.create("spell.md", "---\ncover: 'A B.png'\n---\n![[A B.png]]\n![blue](A%20B.png)");
			const run = await actions.rename([{ file, newPath: "plain.png" }]);
			await history.restore(run.id);
			const mixed = await v.read(note);
			const again = await actions.rename([{ file: v.getFileByPath("A B.png")!, newPath: "Sam's lake.png" }]);
			const quoted = await v.read(note);
			await history.restore(again.id);
			return { mixed, quoted, final: await v.read(note) };
		});
		const original = "---\ncover: 'A B.png'\n---\n![[A B.png]]\n![blue](A%20B.png)";
		expect(r.mixed).toBe(original);
		expect(r.quoted).toContain("cover: 'Sam''s lake.png'");
		expect(r.final).toBe(original);
	});
	it("keeps old promises, uses local trash for new changes and rejects stale edits", async () => {
		const r = await browser.executeObsidian(async ({ app }) => {
			const { actions, history, settings } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			(v as typeof v & { setConfig(k: string, s: string): void }).setConfig("trashOption", "local");
			const policy = settings.originals;
			try {
				settings.originals = { keep: "days", days: 30 };
				const run = await actions.remove([await v.createBinary("promised.png", new ArrayBuffer(12))]);
				settings.originals = { keep: "never" };
				const file = await v.createBinary("fresh.png", new ArrayBuffer(9));
				const refused = await actions.saveEdit(file, new ArrayBuffer(3), "png", false, new ArrayBuffer(7)).then(
					() => false,
					() => true,
				);
				const size = (await v.readBinary(file)).byteLength;
				await actions.saveEdit(file, new ArrayBuffer(3), "png", false, new ArrayBuffer(9));
				return {
					refused,
					size,
					days: run.keptUntil === run.startedAt + 30 * 86400000,
					trash: await v.adapter.exists(".trash/fresh.png"),
					restored: (await history.restore(run.id)).restored,
				};
			} finally {
				settings.originals = policy;
			}
		});
		expect(r).toEqual({ refused: true, size: 9, days: true, trash: true, restored: 1 });
	});
	it("follows a moved edit across reload and restores the original date", async () => {
		const r = await browser.executeObsidian(async ({ app }) => {
			const manager = (app as Host).plugins,
				{ actions, history } = manager.plugins["image-station"],
				v = app.vault;
			const bytes = new ArrayBuffer(7);
			const file = await v.createBinary("dated.png", bytes, { mtime: 1e12, ctime: 1e12 });
			const rename = await actions.rename([{ file, newPath: "dated2.png" }]);
			const renamed = v.getFileByPath("dated2.png")!.stat.mtime;
			await history.restore(rename.id);
			const edited = await actions.saveEdit(
				v.getFileByPath("dated.png")!,
				new ArrayBuffer(4),
				"png",
				false,
				bytes,
			);
			const run = (await history.runs())[0]!;
			await v.createFolder("moved");
			await app.fileManager.renameFile(edited, "moved/dated.png");
			const path = (await history.runs())[0]!.items[0]!.currentPath;
			await manager.disablePlugin("image-station");
			await manager.enablePlugin("image-station");
			const undo = await manager.plugins["image-station"].history.restore(run.id);
			return { renamed, path, restored: undo.restored, date: v.getFileByPath("moved/dated.png")?.stat.mtime };
		});
		expect(r).toEqual({ renamed: 1e12, path: "moved/dated.png", restored: 1, date: 1e12 });
	});
	it("reserves an import restore name and handles missing dimensions independently", async () => {
		const r = await browser.executeObsidian(async ({ app }) => {
			const { actions, history, settings } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			const file = await v.createBinary("busy.png", new ArrayBuffer(4));
			const canvas = new OffscreenCanvas(8, 9);
			canvas.getContext("2d")!.fillRect(0, 0, 8, 9);
			const bytes = await (await canvas.convertToBlob()).arrayBuffer();
			const job = await actions.add(
				[{ name: "busy.png", bytes: new Blob([bytes]) }],
				{ ...settings.recipe, method: "convert", format: "webp" },
				{ folder: "", sourcePath: "" },
			).done;
			const other = await v.createBinary("known.png", bytes);
			const plan = await actions.planRename([other, file], "{name}-{width}").catch(() => []);
			const undo = await history.restore(job.runId!);
			return {
				paths: plan.map((p) => p.newPath),
				original: file.stat.size,
				restored: undo.restored,
				identical:
					(await v.adapter.exists("busy 1.png")) &&
					(await v.adapter.readBinary("busy 1.png")).byteLength === bytes.byteLength,
			};
		});
		expect(r).toEqual({ paths: ["known-8.png", "busy-0.png"], original: 4, restored: 1, identical: true });
	});
	it("leaves ordinary web properties and videos out of the picture list", async () => {
		expect(
			await browser.executeObsidian(async ({ app }) => {
				const { library } = (app as Host).plugins.plugins["image-station"];
				const file = await app.vault.create(
					"web-list.md",
					"---\nsource: https://example.org/post\nauthor: https://example.org/me\ncover: https://example.org/image.png\n---\n![](https://www.youtube.com/watch?v=abc)",
				);
				return (await library.scan()).web.filter((w) => w.file === file).map((w) => w.url);
			}),
		).toEqual(["https://example.org/image.png"]);
	});
	it("keeps a link live through normal editor undo", async () => {
		const r = await browser.executeObsidian(async ({ app }) => {
			const { actions } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			const file = await v.createBinary("ctrl.png", new ArrayBuffer(1)),
				note = await v.create("control.md", "![[ctrl.png]]");
			const leaf = app.workspace.getLeaf(true);
			try {
				await leaf.openFile(note, { state: { mode: "source" } });
				const view = leaf.view as MarkdownView;
				await actions.rename([{ file, newPath: "active.png" }]);
				view.editor.undo();
				await view.save();
				return await v.read(note);
			} finally {
				leaf.detach();
			}
		});
		expect(r).toBe("![[active.png]]");
	});
	it("finishes a paste and times out a silent download", async () => {
		const server = createServer((_req, res) => {
			res.setTimeout(22000, () => res.destroy());
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		try {
			const address = server.address();
			if (!address || typeof address === "string") throw new Error("No port");
			const r = await browser.executeObsidian(
				async ({ app }, url) => {
					const { actions } = (app as Host).plugins.plugins["image-station"];
					const file = await app.vault.create("waiting.md", "![](" + url + ")");
					const job = actions.saveWebPictures([{ file, url }], null);
					const paste = await actions.add(
						[{ name: "while.png", bytes: new Blob([new ArrayBuffer(4)]) }],
						null,
						{
							folder: "",
							sourcePath: "",
						},
					).done;
					const early = !job.progress.finished;
					const timer = window.setTimeout(() => job.cancel(), 20000);
					try {
						return { early, paste: paste.items[0]?.status, web: (await job.done).items[0]?.status };
					} finally {
						window.clearTimeout(timer);
					}
				},
				"http://127.0.0.1:" + address.port + "/hang.png",
			);
			expect(r).toEqual({ early: true, paste: "done", web: "failed" });
		} finally {
			server.closeAllConnections();
			server.close();
		}
	});
});
