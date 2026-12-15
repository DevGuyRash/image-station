import { createServer } from "node:http";
import { once } from "node:events";
import { browser, expect } from "@wdio/globals";
import type ImageStation from "../../../src/main";
import type { App } from "obsidian";
type Host = App & { plugins: { plugins: Record<"image-station", ImageStation> } };

describe("vault", () => {
	it("updates only targets, including ignored notes, canvas and fenced blocks, and restores after typing", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history, library, settings } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault;
			await v.createFolder("pics");
			await v.createFolder("ignored");
			const file = await v.createBinary("pics/a b.png", new Uint8Array([1, 2, 3]).buffer);
			await v.createBinary("ignored/other.png", new Uint8Array([2]).buffer);
			settings.ignoredFolders = ["ignored"];
			const text =
				'---\nbanner: pics/a b.png\n---\nplain a b.png\n![[a b.png#x|cap|40]]\n![alt](../pics/a%20b.png "title")\n~~~\n<img src="pics/a b.png">\n~~~\n[id]: <pics/a b.png>\n![[gone.jpg]]';
			const note = await v.create("ignored/Example.md", text);
			const board = await v.create("Map.canvas", '{"nodes":[{"type":"file","file":"pics/a b.png"}],"edges":[]}');
			const report = await library.scan();
			const names = report.pictures.map((p) => p.file.name);
			const opened = new Uint8Array([1, 2, 3]).buffer;
			const saved = await actions.saveEdit(file, new Uint8Array([8, 9]).buffer, "webp", false, opened);
			const run = (await history.runs())[0]!;
			const after = await v.read(note),
				canvas = await v.read(board);
			await v.modify(note, after + "\nlater");
			const restore = await history.restore(run.id);
			return {
				names,
				uses: report.pictures[0]?.uses.map((u) => u.count).sort(),
				missing: report.missing.map((m) => m.target),
				path: saved.path,
				after,
				canvas,
				count: run.notesUpdated,
				restore,
				restored: (await v.read(note)) === text + "\nlater",
				bytes: [...new Uint8Array(await v.readBinary(v.getFileByPath("pics/a b.png")!))],
				gone: !v.getFileByPath("pics/a b.webp"),
				ignore: await v.adapter.read(".image-station/.gitignore"),
			};
		});
		expect(result).toEqual({
			names: ["a b.png"],
			uses: [1, 5],
			missing: ["gone.jpg"],
			path: "pics/a b.webp",
			after: '---\nbanner: pics/a b.webp\n---\nplain a b.png\n![[a b.webp#x|cap|40]]\n![alt](../pics/a%20b.webp "title")\n~~~\n<img src="pics/a b.webp">\n~~~\n[id]: <pics/a b.webp>\n![[gone.jpg]]',
			canvas: '{"nodes":[{"type":"file","file":"pics/a b.webp"}],"edges":[]}',
			count: 2,
			restore: { restored: 1, skipped: [] },
			restored: true,
			bytes: [1, 2, 3],
			gone: true,
			ignore: "*\n",
		});
	});
	it("uses the engine, skips a repeat, isolates corrupt input and protects newer bytes", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history, settings } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault;
			const canvas = new OffscreenCanvas(240, 180),
				ctx = canvas.getContext("2d")!;
			for (let i = 0; i < 240; i++) {
				ctx.fillStyle = "rgb(" + i + ",40,130)";
				ctx.fillRect(i, 0, 1, 180);
			}
			const bytes = await (await canvas.convertToBlob()).arrayBuffer();
			const file = await v.createBinary("gradient.png", bytes);
			const bad = await v.createBinary("bad.png", new ArrayBuffer(5));
			const note = await v.create("gradient.md", "![[gradient.png]]");
			const recipe = { ...settings.recipe, method: "convert" as const, format: "webp" as const };
			const job = actions.optimize([file, bad], recipe);
			const events: string[] = [];
			job.onChange((p) => events.push(p.items[0]!.status));
			const progress = await job.done;
			const out = v.getFileByPath(progress.items[0]!.newPath!)!;
			const repeat = await actions.optimize([out], recipe).done;
			await v.modifyBinary(out, new Uint8Array([42]).buffer);
			const undo = await history.restore(progress.runId!);
			return {
				statuses: progress.items.map((i) => i.status),
				working: events.includes("working"),
				link: await v.read(note),
				repeat: repeat.items[0]?.detail,
				skips: undo.skipped.length,
				latest: new Uint8Array(await v.readBinary(out))[0],
			};
		});
		expect(result.statuses).toEqual(["done", "failed"]);
		expect(result.working).toBe(true);
		expect(result.link).toBe("![[gradient.webp]]");
		expect(result.repeat).toContain("Already optimized");
		expect(result.skips).toBe(1);
		expect(result.latest).toBe(42);
	});
	it("swaps, merges only identical bytes, and restores just the redirected links", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history, library } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault;
			const a = await v.createBinary("one.png", new Uint8Array([11]).buffer),
				b = await v.createBinary("two.png", new Uint8Array([22]).buffer);
			const note = await v.create("swap.md", "![[one.png]] [[two.png|cap]]");
			const run = await actions.rename([
				{ file: a, newPath: b.path },
				{ file: b, newPath: a.path },
			]);
			const swap = [
				await v.read(note),
				new Uint8Array(await v.readBinary(v.getFileByPath("one.png")!))[0],
				new Uint8Array(await v.readBinary(v.getFileByPath("two.png")!))[0],
			];
			await history.restore(run.id);
			const copy = await v.createBinary("copy.png", new Uint8Array([11]).buffer);
			await v.modify(note, "[[copy.png]] [[one.png]]");
			const keep = v.getFileByPath("one.png")!;
			const groups = (await library.duplicates([keep, v.getFileByPath("two.png")!, copy])).map((g) =>
				g.map((f) => f.name),
			);
			const merged = await actions.mergeDuplicates(keep, [copy]);
			const during = await v.read(note);
			const undo = await history.restore(merged.id);
			return { swap, groups, during, undo, after: await v.read(note) };
		});
		expect(result).toEqual({
			swap: ["![[two.png]] [[one.png|cap]]", 22, 11],
			groups: [["one.png", "copy.png"]],
			during: "[[one.png]] [[one.png]]",
			undo: { restored: 1, skipped: [] },
			after: "[[copy.png]] [[one.png]]",
		});
	});
});
describe("vault safeguards", () => {
	it("preserves an unsaved editor and its cursor, and resolves same-named files from the source", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, library } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault;
			await v.createFolder("near");
			await v.createFolder("far");
			const near = await v.createBinary("near/icon.png", new Uint8Array([1]).buffer);
			await v.createBinary("far/icon.png", new Uint8Array([2]).buffer);
			const note = await v.create("near/Here.md", "![[icon.png]]\n");
			const other = await v.create("far/There.md", "![[icon.png]]");
			const leaf = app.workspace.getLeaf(true);
			await leaf.openFile(note, { state: { mode: "source" } });
			const editor = (leaf.view as import("obsidian").MarkdownView).editor;
			editor.setValue("![[icon.png]]\nunsaved typing");
			editor.setCursor({ line: 1, ch: 4 });
			const mtime = other.stat.mtime;
			const resolved = (await library.picturesIn(note)).map((f) => f.path);
			await actions.rename([{ file: near, newPath: "near/Icon.png" }]);
			const info = {
				resolved,
				text: editor.getValue(),
				disk: await v.read(note),
				cursor: editor.getCursor().ch,
				other: await v.read(other),
				untouched: other.stat.mtime === mtime,
			};
			leaf.detach();
			return info;
		});
		expect(result).toEqual({
			resolved: ["near/icon.png"],
			text: "![[near/Icon.png]]\nunsaved typing",
			disk: "![[near/Icon.png]]\nunsaved typing",
			cursor: 4,
			other: "![[icon.png]]",
			untouched: true,
		});
	});
	it("protects used files, handles additions with failed optimization, restores deletion, and clears bytes", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history, settings } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault;
			settings.addNamePattern = "{note}-{nn}";
			const { items } = await actions.add(
				[{ name: "data.png", bytes: new Blob([new Uint8Array([1, 9])]) }],
				settings.recipe,
				{ folder: null, sourcePath: "Start.md" },
			).done;
			settings.addNamePattern = "";
			const file = v.getFileByPath(items[0]!.newPath!)!;
			const note = await v.create("guard.md", "~~~\n![[Start-01.png]]\n~~~");
			const blocked = await actions.remove([file]).then(
				() => false,
				() => true,
			);
			await v.modify(note, "removed");
			const path = file.path;
			const run = await actions.remove([file]);
			const data = await history.readOriginal(run.id, run.items[0]!.id);
			const undo = await history.restore(run.id);
			await history.clearOriginals();
			return {
				path,
				status: items[0]!.status,
				blocked,
				data: [...new Uint8Array(data!)],
				undo,
				bytes: await history.storedBytes(),
				cleared: await history.readOriginal(run.id, run.items[0]!.id),
				kept: (await history.runs()).some((r) => r.id === run.id),
			};
		});
		expect(result).toEqual({
			path: "Start-01.png",
			status: "done",
			blocked: true,
			data: [1, 9],
			undo: { restored: 1, skipped: [] },
			bytes: 0,
			cleared: null,
			kept: true,
		});
	});
	it("rolls back a failed note write and never prunes an in-flight backup", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history, settings } = (app as Host).plugins.plugins["image-station"];
			settings.originals = { keep: "never" };
			const v = app.vault,
				file = await v.createBinary("safe.png", new Uint8Array([5]).buffer);
			const note = await v.create("safe.md", "![[safe.png]]");
			const process = v.process;
			let observed = false;
			v.process = async function (f, fn, opts) {
				if (f === note) {
					observed = (await v.adapter.list(".image-station")).files.some((p) => p.endsWith(".bin"));
					throw new Error("Disk full");
				}
				return process.call(v, f, fn, opts);
			};
			let failed = false;
			try {
				await actions.rename([{ file, newPath: "next.png" }]);
			} catch {
				failed = true;
			} finally {
				v.process = process;
			}
			const intact =
				!!v.getFileByPath("safe.png") &&
				!v.getFileByPath("next.png") &&
				(await v.read(note)) === "![[safe.png]]";
			const run = await actions.rename([{ file, newPath: "next.png" }]);
			settings.originals = { keep: "forever" };
			return {
				observed,
				failed,
				intact,
				link: await v.read(note),
				cleared: await history.readOriginal(run.id, "0"),
			};
		});
		expect(result).toEqual({ observed: true, failed: true, intact: true, link: "![[next.png]]", cleared: null });
	});
});

describe("vault integration", () => {
	it("downloads only requested real pictures, then restores the URL", async () => {
		const server = createServer((req, res) => {
			res.setHeader("Content-Type", "image/png");
			res.end(
				req.url === "/local.png"
					? Buffer.from(
							"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
							"base64",
						)
					: "<html>no</html>",
			);
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		try {
			const address = server.address();
			if (!address || typeof address === "string") throw new Error("Missing loopback port");
			const result = await browser.executeObsidian(async ({ app }, base) => {
				const { library, actions, history } = (app as Host).plugins.plugins["image-station"];
				const text = "![cap](" + base + "/local.png) ![alt](" + base + "/bad.jpg)";
				const note = await app.vault.create("web.md", text);
				const requests = (await library.scan()).web.filter((p) => p.file === note);
				const { items, runId } = await actions.saveWebPictures(requests, null).done;
				const after = await app.vault.read(note);
				const undo = await history.restore(runId!);
				return {
					requests: requests.length,
					statuses: items.map(({ status }) => status),
					local: after === "![cap](local.png) ![alt](" + base + "/bad.jpg)",
					undo,
					restored: (await app.vault.read(note)) === text,
				};
			}, "http://127.0.0.1:" + address.port);
			expect(result).toEqual({
				requests: 2,
				statuses: ["done", "failed"],
				local: true,
				undo: { restored: 1, skipped: [] },
				restored: true,
			});
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
	it("rejects stale work, bounds active encodes and cancels a queued job", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, engine, settings } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault,
				files: import("obsidian").TFile[] = [];
			for (let i = 0; i < 4; i++)
				files.push(await v.createBinary("queued" + i + ".png", new Uint8Array([3]).buffer));
			const original = engine.optimize;
			let active = 0,
				peak = 0;
			engine.optimize = async (_data, name) => {
				peak = Math.max(peak, ++active);
				await new Promise((resolve) => window.setTimeout(resolve, 10));
				if (name === "queued0.png") await v.modifyBinary(files[0]!, new Uint8Array([77]).buffer);
				active--;
				const info = {
					kind: "png" as const,
					width: 1,
					height: 1,
					animated: false,
					transparent: false,
					hasMetadata: false,
				};
				return {
					status: "optimized",
					before: info,
					after: info,
					kind: "webp",
					extension: "webp",
					technique: "Test",
					bytes: new Uint8Array([4]),
					similarity: null,
				};
			};
			try {
				const job = actions.optimize(files, settings.recipe);
				const second = actions.optimize(files, settings.recipe);
				second.cancel();
				const progress = await job.done;
				const more: import("obsidian").TFile[] = [];
				for (let i = 0; i < 12; i++)
					more.push(await v.createBinary("stopped" + i + ".png", new Uint8Array([5]).buffer));
				const stopped = actions.optimize(more, settings.recipe);
				stopped.onChange(({ items }) => {
					if (items.some((item) => item.status === "ready")) stopped.cancel();
				});
				const { items, runId } = await stopped.done;
				const finished = items.filter((item) => item.status === "done");
				return {
					bounded: peak === Math.min(4, engine.concurrency),
					statuses: progress.items.map((i) => i.status),
					newer: new Uint8Array(await v.readBinary(files[0]!))[0],
					cancelled: (await second.done).items.every((i) => i.status === "cancelled"),
					keptWhatWasDone:
						finished.length > 0 &&
						runId !== null &&
						finished.every((i) => v.getFileByPath(i.newPath!) && !v.getFileByPath(i.path)),
					leftTheRest: items
						.filter((i) => i.status !== "done")
						.map((i) => i.status === "cancelled" && !!v.getFileByPath(i.path)),
				};
			} finally {
				engine.optimize = original;
			}
		});
		expect(result).toEqual({
			bounded: true,
			statuses: ["failed", "done", "done", "done"],
			newer: 77,
			cancelled: true,
			keptWhatWasDone: true,
			leftTheRest: expect.arrayContaining([true]),
		});
		expect(result.leftTheRest).not.toContain(false);
	});
	it("finishes while someone types elsewhere, and stops when they link to a leaving picture", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault;
			const run = async (name: string, write: (note: import("obsidian").TFile) => Promise<void>) => {
				const note = await v.create(name + ".md", "");
				const files: import("obsidian").TFile[] = [];
				for (let i = 0; i < 6; i++)
					files.push(await v.createBinary(name + i + ".png", new Uint8Array([i, name.length]).buffer));
				const remove = v.delete.bind(v);
				let first = true;
				v.delete = async (file, force) => {
					if (first) await write(note);
					first = false;
					await remove(file, force);
				};
				const paths = files.map((f) => f.path);
				const outcome = await actions.remove(files).then(
					() => "removed",
					(e: Error) => e.message,
				);
				v.delete = remove;
				return { outcome, left: paths.filter((path) => v.getFileByPath(path)).length };
			};
			return {
				elsewhere: await run("typing", (note) => v.modify(note, "Just words.")),
				linked: await run("linking", (note) => v.modify(note, "![[linking5.png]]")),
			};
		});
		expect(result.elsewhere).toEqual({ outcome: "removed", left: 0 });
		expect(result.linked.left).toBe(6);
		expect(result.linked.outcome).toBe("linking.md still has a link to this picture.");
	});
	it("recovers after interruption between source removal and publishing history", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const manager = (app as Host).plugins as Host["plugins"] & {
				disablePlugin(id: string): Promise<void>;
				enablePlugin(id: string): Promise<void>;
			};
			const { actions } = manager.plugins["image-station"];
			const v = app.vault,
				file = await v.createBinary("restart.png", new Uint8Array([7]).buffer);
			const note = await v.create("restart.md", "![[restart.png]]");
			const earlier = (await manager.plugins["image-station"].history.runs()).map((r) => r.id);
			const rename = v.adapter.rename,
				create = v.createBinary;
			v.adapter.rename = async function (from, to) {
				if (to.startsWith(".image-station/") && to.endsWith(".json") && !to.endsWith("pending.json"))
					throw new Error("Interrupted");
				return rename.call(v.adapter, from, to);
			};
			v.createBinary = async function (path, data, opts) {
				if (path === "restart.png") throw new Error("Unavailable until restart");
				return create.call(v, path, data, opts);
			};
			try {
				await actions.rename([{ file, newPath: "restart2.png" }]);
			} catch {
				/* interrupted */
			} finally {
				v.adapter.rename = rename;
				v.createBinary = create;
			}
			const interrupted =
				(await v.adapter.exists(".image-station/pending.json")) &&
				!v.getFileByPath("restart.png") &&
				(await v.read(note)) === "![[restart2.png]]";
			await manager.disablePlugin("image-station");
			await manager.enablePlugin("image-station");
			const runs = await manager.plugins["image-station"].history.runs();
			return {
				interrupted,
				history: runs.length === earlier.length && runs.every((r) => earlier.includes(r.id)),
				link: await v.read(note),
				bytes: [...new Uint8Array(await v.readBinary(v.getFileByPath("restart.png")!))],
				gone: !v.getFileByPath("restart2.png"),
				clean: !(await v.adapter.exists(".image-station/pending.json")),
			};
		});
		expect(result).toEqual({
			interrupted: true,
			history: true,
			link: "![[restart.png]]",
			bytes: [7],
			gone: true,
			clean: true,
		});
	});
});
describe("vault imports and indexing", () => {
	it("restores the bytes of an optimized paste, caches notes and expands a rename plan", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, settings, history, library } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault;
			const canvas = new OffscreenCanvas(300, 200),
				ctx = canvas.getContext("2d")!;
			for (let x = 0; x < 250; x++) {
				ctx.fillStyle = "rgb(" + x + ",50,140)";
				ctx.fillRect(x, 0, 1, 200);
			}
			const bytes = await (await canvas.convertToBlob()).arrayBuffer();
			const { items } = await actions.add(
				[{ name: "paste.png", bytes: new Blob([bytes]) }],
				{ ...settings.recipe, method: "convert", format: "webp" },
				{ folder: "/", sourcePath: "Start.md" },
			).done;
			const item = v.getFileByPath(items[0]!.newPath!)!;
			const run = (await history.runs())[0]!;
			const note = await v.create("PasteTest.md", "![[paste.webp]]");
			const plan = await actions.planRename([item], "{note}-{width}x{height}-{nn}");
			const read = v.read;
			let reads = 0;
			v.read = async (f) => {
				if (f === note) reads++;
				return read.call(v, f);
			};
			let count = 0;
			try {
				await library.scan();
				await library.scan();
				await v.modify(note, "![[paste.webp]] [[paste.webp]]");
				const report = await library.scan();
				count = report.pictures.find((p) => p.file === item)?.uses[0]?.count ?? 0;
			} finally {
				v.read = read;
			}
			const name = item.name;
			const undo = await history.restore(run.id);
			const restored = await v.readBinary(v.getFileByPath("paste.png")!);
			const data = new Uint8Array(restored);
			return {
				name,
				plan: plan[0]?.newPath,
				reads,
				count,
				undo,
				link: await v.read(note),
				same: bytes.byteLength === data.length && new Uint8Array(bytes).every((n, i) => n === data[i]),
			};
		});
		expect(result).toEqual({
			name: "paste.webp",
			plan: "PasteTest-300x200-01.webp",
			reads: 1,
			count: 2,
			undo: { restored: 1, skipped: [] },
			link: "![[paste.png]] [[paste.png]]",
			same: true,
		});
	});
	it("follows links in a canvas written by another program, whatever it escaped", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history, library } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault;
			const file = await v.createBinary("café.png", new Uint8Array([1, 2]).buffer);
			const nodes = [
				{ type: "file", file: "café.png" },
				{ type: "text", text: '✓ "look"\n![[café.png|30]] end' },
			];
			const escaped = JSON.stringify({ nodes })
				.replace(/[\u0080-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
				.replace("end", "\\/ end");
			const board = await v.create("Escaped.canvas", escaped);
			const uses = (await library.scan()).pictures.find((p) => p.file === file)?.uses[0]?.count;
			const run = await actions.rename([{ file, newPath: "bar é.png" }]);
			const read = async () =>
				(JSON.parse(await v.read(board)) as { nodes: { file?: string; text?: string }[] }).nodes.map(
					(node) => node.file ?? node.text,
				);
			const after = await read();
			const undo = await history.restore(run.id);
			return { uses, after, undo, restored: await read() };
		});
		expect(result).toEqual({
			uses: 2,
			after: ["bar é.png", '✓ "look"\n![[bar é.png|30]] / end'],
			undo: { restored: 1, skipped: [] },
			restored: ["café.png", '✓ "look"\n![[café.png|30]] / end'],
		});
	});
	it("saves a pasted picture and shows history while a long run is still going", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, engine, history, settings } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault;
			const slow = await v.createBinary("slow.png", new Uint8Array([4]).buffer);
			const original = engine.optimize;
			let release = () => {};
			const gate = new Promise<void>((resolve) => (release = resolve));
			engine.optimize = async (data, name, recipe, options) => {
				if (name === "slow.png") await gate;
				return original(data, name, recipe, options);
			};
			try {
				const long = actions.optimize([slow], settings.recipe);
				const same = [1, 2].map((n) => ({ name: "pasted.png", bytes: new Blob([new Uint8Array([n])]) }));
				const { items } = await actions.add(same, settings.recipe, { folder: "", sourcePath: "" }).done;
				const run = (await history.runs())[0];
				const early = !long.progress.finished;
				release();
				await long.done;
				return { early, action: run?.action, size: run?.items.length, saved: items.map((i) => i.newPath) };
			} finally {
				release();
				engine.optimize = original;
			}
		});
		expect(result).toEqual({ early: true, action: "add", size: 2, saved: ["pasted.png", "pasted 1.png"] });
	});
	it("leaves nothing in the trash after a rename, and puts a replaced picture there, when originals are not kept", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history, settings } = (app as Host).plugins.plugins["image-station"];
			const vault = app.vault as typeof app.vault & { setConfig(key: string, value: string): void };
			const { originals } = settings;
			vault.setConfig("trashOption", "local");
			settings.originals = { keep: "never" };
			try {
				const before = await history.storedBytes();
				const opened = new Uint8Array([7, 7, 7]).buffer;
				const file = await vault.createBinary("first name.png", opened);
				await actions.rename([{ file, newPath: "second name.png" }]);
				const renamed = vault.getFileByPath("second name.png")!;
				const { adapter } = vault;
				const afterRename = await adapter.exists(".trash/first name.png");
				await actions.saveEdit(renamed, new Uint8Array([8]).buffer, "png", false, opened);
				const trashed = await adapter.readBinary(".trash/second name.png");
				return {
					afterRename,
					trashed: [...new Uint8Array(trashed)],
					stored: (await history.storedBytes()) - before,
				};
			} finally {
				settings.originals = originals;
			}
		});
		expect(result).toEqual({ afterRename: false, trashed: [7, 7, 7], stored: 0 });
	});
	it("puts a picture in the trash when its adding is undone, since there may be no other copy", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history } = (app as Host).plugins.plugins["image-station"];
			const vault = app.vault as typeof app.vault & { setConfig(key: string, value: string): void };
			vault.setConfig("trashOption", "local");
			const pasted = [{ name: "only copy.png", bytes: new Blob([new Uint8Array([6, 6])]) }];
			const { runId } = await actions.add(pasted, null, { folder: "", sourcePath: "" }).done;
			const undo = await history.restore(runId!);
			const bytes = await vault.adapter.readBinary(".trash/only copy.png");
			return { undo, left: !vault.getFileByPath("only copy.png"), bytes: [...new Uint8Array(bytes)] };
		});
		expect(result).toEqual({ undo: { restored: 1, skipped: [] }, left: true, bytes: [6, 6] });
	});
	it("keeps working when one history record is damaged", async () => {
		const id = await browser.executeObsidian(async ({ app }) => {
			const { actions } = (app as Host).plugins.plugins["image-station"];
			const file = await app.vault.createBinary("first.png", new Uint8Array([1]).buffer);
			const run = await actions.rename([{ file, newPath: "second.png" }]);
			await app.vault.adapter.write(".image-station/00000000-0000-0000-0000-000000000000.json", '{"id":');
			return run.id;
		});
		await browser.executeObsidian(async ({ app }) => {
			const { plugins } = app as Host & {
				plugins: { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> };
			};
			await plugins.disablePlugin("image-station");
			await plugins.enablePlugin("image-station");
		});
		const result = await browser.executeObsidian(async ({ app }, run) => {
			const { history } = (app as Host).plugins.plugins["image-station"];
			const undo = await history.restore(run);
			await app.vault.adapter.remove(".image-station/00000000-0000-0000-0000-000000000000.json");
			return { undo, back: !!app.vault.getFileByPath("first.png") };
		}, id);
		expect(result).toEqual({ undo: { restored: 1, skipped: [] }, back: true });
	});
});
describe("vault batch safety", () => {
	it("applies a chain in one note write, restores it, and honours the original deadline after settings change", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history, settings } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault;
			const first = await v.createBinary("chain-a.png", new Uint8Array([10]).buffer);
			const second = await v.createBinary("chain-b.png", new Uint8Array([20]).buffer);
			const note = await v.create(
				"Drawing.excalidraw.md",
				"## Embedded Files\nkey1: [[chain-a.png]]\nkey2: [[chain-b.png]]",
			);
			let writes = 0;
			const event = v.on("modify", (f) => {
				if (f === note) writes++;
			});
			const run = await actions.rename([
				{ file: first, newPath: "chain-b.png" },
				{ file: second, newPath: "chain-c.png" },
			]);
			v.offref(event);
			const text = await v.read(note);
			const undo = await history.restore(run.id);
			const restored = await v.read(note);
			const policy = settings.originals;
			settings.originals = { keep: "days", days: 0 };
			try {
				await history.prune();
			} finally {
				settings.originals = policy;
			}
			return {
				writes,
				text,
				undo,
				restored,
				cleared: (await history.runs()).find((r) => r.id === run.id)?.items.every((i) => !i.hasOriginal),
			};
		});
		expect(result).toEqual({
			writes: 1,
			text: "## Embedded Files\nkey1: [[chain-b.png]]\nkey2: [[chain-c.png]]",
			undo: { restored: 2, skipped: [] },
			restored: "## Embedded Files\nkey1: [[chain-a.png]]\nkey2: [[chain-b.png]]",
			cleared: false,
		});
	});
	it("keeps a note changed just before the update and does not break a later run", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault;
			const file = await v.createBinary("race.png", new Uint8Array([13]).buffer);
			const note = await v.create("Race.md", "![[race.png]]");
			const process = v.process;
			v.process = async function (f, fn, opts) {
				if (f === note) await v.modify(note, "new work ![[race.png]]");
				return process.call(v, f, fn, opts);
			};
			let stopped = false;
			try {
				await actions.rename([{ file, newPath: "won.png" }]);
			} catch {
				stopped = true;
			} finally {
				v.process = process;
			}
			const text = await v.read(note),
				original = !!v.getFileByPath("race.png"),
				removed = !v.getFileByPath("won.png");
			await actions.rename([{ file: v.getFileByPath("won.png") ?? file, newPath: "retry.png" }]);
			return { stopped, text, original, removed, retry: await v.read(note) };
		});
		expect(result).toEqual({
			stopped: false,
			text: "new work ![[won.png]]",
			original: false,
			removed: false,
			retry: "new work ![[retry.png]]",
		});
	});
});
