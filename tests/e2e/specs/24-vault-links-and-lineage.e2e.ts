import { browser, expect } from "@wdio/globals";
import type ImageStation from "../../../src/main";
import type { App } from "obsidian";
type Host = App & {
	plugins: {
		plugins: Record<"image-station", ImageStation>;
		disablePlugin(id: string): Promise<void>;
		enablePlugin(id: string): Promise<void>;
	};
};

describe("links that could mean another picture", () => {
	it("respells part of a path that a new name would take over", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			for (const folder of ["main", "main/course", "sub", "sub/course"]) await v.createFolder(folder);
			const first = await v.createBinary("main/course/diagram.png", new Uint8Array([1]).buffer);
			const file = await v.createBinary("sub/course/other.png", new Uint8Array([2]).buffer);
			const note = await v.create("sub/topic.md", "![[course/diagram.png]] ![[main/course/diagram.png]]");
			await actions.rename([{ file, newPath: "sub/course/diagram.png" }]);
			const text = await v.read(note);
			const targets = [...text.matchAll(/\[\[(.*?)\]\]/g)].map((m) => m[1]!);
			return {
				text,
				same: targets.map((t) => app.metadataCache.getFirstLinkpathDest(t, note.path) === first),
			};
		});
		expect(result).toEqual({
			text: "![[main/course/diagram.png]] ![[main/course/diagram.png]]",
			same: [true, true],
		});
	});

	it("points undone links at the right picture when the old name now means another", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			for (const folder of ["media", "second"]) await v.createFolder(folder);
			const same = new Uint8Array([5, 5]).buffer;
			const egret = await v.createBinary("media/egret.png", same);
			const bird = await v.createBinary("media/bird.png", same);
			const note = await v.create("second/birdnote.md", "![[egret.png]]");
			const run = await actions.mergeDuplicates(bird, [egret]);
			await v.createBinary("second/egret.png", new Uint8Array([9]).buffer);
			const undo = await history.restore(run.id);
			const text = await v.read(note);
			const target = /\[\[(.*?)\]\]/.exec(text)![1]!;
			return { undo, path: app.metadataCache.getFirstLinkpathDest(target, note.path)?.path };
		});
		expect(result).toEqual({ undo: { restored: 1, skipped: [] }, path: "media/egret.png" });
	});

	it("puts merged duplicates back one at a time", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			const same = new Uint8Array([3, 1, 3]).buffer;
			const [one, two, three] = await Promise.all(
				["one.png", "two.png", "three.png"].map((name) => v.createBinary(name, same)),
			);
			const note = await v.create("merge.md", "![[one.png]] ![[three.png]] ![[two.png]] ![[three.png]]");
			const run = await actions.mergeDuplicates(one!, [two!, three!]);
			const texts = [await v.read(note)];
			for (const name of ["two.png", "three.png"]) {
				const item = run.items.find((i) => i.originalPath === name)!;
				const { skipped } = await history.restore(run.id, [item.id]);
				texts.push(skipped[0]?.reason ?? (await v.read(note)));
			}
			return texts;
		});
		expect(result).toEqual([
			"![[one.png]] ![[one.png]] ![[one.png]] ![[one.png]]",
			"![[one.png]] ![[one.png]] ![[two.png]] ![[one.png]]",
			"![[one.png]] ![[three.png]] ![[two.png]] ![[three.png]]",
		]);
	});

	it("keeps a note's properties readable whatever the picture is called", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			const file = await v.createBinary("cover.png", new Uint8Array([4]).buffer);
			const note = await v.create("props.md", "---\ncover: cover.png\ncourse: biology\n---\nHi\n");
			// Obsidian reads a note's properties again a moment after it changes.
			const read = async (expected: string) => {
				for (let n = 0; n < 100; n++) {
					const { cover, course } = app.metadataCache.getFileCache(note)?.frontmatter ?? {};
					if (cover === expected) return [cover, course];
					await new Promise((r) => window.setTimeout(r, 30));
				}
				return v.read(note);
			};
			const run = await actions.rename([{ file, newPath: "@home.png" }]);
			const after = await read("@home.png");
			await history.restore(run.id);
			return [after, await read("cover.png")];
		});
		expect(result).toEqual([
			["@home.png", "biology"],
			["cover.png", "biology"],
		]);
	});
});

describe("what was stored, and for whom", () => {
	it("forgets every version of a covered picture and nothing of another with the same name", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			const bytes = (...values: number[]) => new Uint8Array(values).buffer;
			const edit = async (path: string, from: ArrayBuffer, to: ArrayBuffer) =>
				actions.saveEdit(v.getFileByPath(path)!, to, "png", false, from);
			const kept = async () => {
				const found = [];
				for (const run of await history.runs())
					for (const item of run.items) {
						const data = item.hasOriginal ? await history.readOriginal(run.id, item.id) : null;
						if (data) found.push([...new Uint8Array(data)].join());
					}
				return found;
			};
			await history.clearOriginals();
			// An older picture of the same name, changed and then deleted.
			await v.createBinary("same.png", bytes(1, 1));
			await edit("same.png", bytes(1, 1), bytes(1, 2));
			await actions.remove([v.getFileByPath("same.png")!]);
			await v.createBinary("same.png", bytes(2, 1));
			await edit("same.png", bytes(2, 1), bytes(2, 2));
			await history.forget("same.png");
			const first = await kept();
			await history.clearOriginals();
			// The same private picture, once under another name and once as a duplicate.
			const personal = await v.createBinary("personal.png", bytes(7, 7));
			await actions.rename([{ file: personal, newPath: "photo.png" }]);
			const copy = await v.createBinary("copy.png", bytes(7, 7));
			await actions.mergeDuplicates(copy, [v.getFileByPath("photo.png")!]);
			await edit("copy.png", bytes(7, 7), bytes(7, 8));
			await history.forget("copy.png");
			return { first: first.sort(), second: await kept() };
		});
		expect(result).toEqual({ first: ["1,1", "1,2"], second: [] });
	});

	it("brings back a paste that was cut short before it reached the vault", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const manager = (app as Host).plugins,
				{ actions } = manager.plugins["image-station"],
				v = app.vault;
			const create = v.createBinary;
			// Obsidian closes just before the picture is written, and whoever pasted it is gone.
			v.createBinary = () => new Promise(() => {});
			const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>';
			void actions.add([{ name: "only copy.svg", bytes: new Blob([svg]) }], null, { folder: "", sourcePath: "" });
			for (let n = 0; n < 100 && !(await v.adapter.exists(".image-station/pending.json")); n++)
				await new Promise((r) => window.setTimeout(r, 20));
			const journal = await v.adapter.read(".image-station/pending.json");
			const { run } = JSON.parse(journal) as { run: { id: string } };
			v.createBinary = create;
			return { journal, stored: await v.adapter.exists(".image-station/" + run.id + "-0.bin") };
		});
		expect(result.stored).toBe(true);
		await browser.reloadObsidian();
		const found = await browser.executeObsidian(async ({ app }) => {
			await (app as Host).plugins.plugins["image-station"].history.runs();
			const file = app.vault.getFiles().find((f) => f.extension === "svg");
			return file ? [file.name.startsWith("Recovered"), await app.vault.read(file)] : null;
		});
		expect(found).toEqual([true, '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>']);
	});

	it("does not fill the trash with copies it can make again", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history, settings } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault as typeof app.vault & { setConfig(key: string, value: string): void };
			v.setConfig("trashOption", "local");
			const canvas = new OffscreenCanvas(90, 60);
			canvas.getContext("2d")!.fillRect(9, 9, 40, 30);
			const file = await v.createBinary("again.png", await (await canvas.convertToBlob()).arrayBuffer());
			const recipe = { ...settings.recipe, type: "webp", detail: "number" } as const;
			const { runId } = await actions.optimize([file], recipe).done;
			const converted = !!v.getFileByPath("again.webp");
			await history.restore(runId!);
			return [converted, !!v.getFileByPath("again.png"), await v.adapter.exists(".trash/again.webp")];
		});
		expect(result).toEqual([true, true, false]);
	});

	it("goes on from the settings and history of version 0.1.0", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const manager = (app as Host).plugins,
				v = app.vault,
				old = { ...manager.plugins["image-station"] }.settings;
			const canvas = new OffscreenCanvas(400, 300),
				context = canvas.getContext("2d")!;
			for (let i = 0; i < 200; i++) {
				context.fillStyle = `hsl(${i * 37} 60% 50%)`;
				context.fillRect((i * 53) % 400, (i * 91) % 300, 60, 40);
			}
			const original = await (await canvas.convertToBlob()).arrayBuffer();
			const file = await v.createBinary("upgrade.png", original.slice(0));
			const { runId } = await manager.plugins["image-station"].actions.optimize([file], {
				...old.recipe,
				type: "webp",
				detail: "number",
			}).done;
			const recipe = {
				method: "convert",
				format: "webp",
				quality: 82,
				fidelity: "balanced",
				drawings: false,
				maxEdge: null,
				keepMetadata: false,
				matte: "#ffffff",
				minSavingPercent: 5,
			};
			const rewrite = async (path: string, change: (data: Record<string, unknown>) => void) => {
				const data = JSON.parse(await v.adapter.read(path)) as Record<string, unknown>;
				change(data);
				await v.adapter.write(path, JSON.stringify(data));
			};
			await manager.plugins["image-station"].saveSettings();
			await manager.disablePlugin("image-station");
			await rewrite(`.image-station/${runId}.json`, (run) => {
				for (const item of run.items as { recipe?: unknown }[]) item.recipe = recipe;
			});
			const settings = `${v.configDir}/plugins/image-station/data.json`;
			await rewrite(settings, (data) => (data.recipe = { ...recipe, method: "same-type", fidelity: "highest" }));
			await manager.enablePlugin("image-station");
			const plugin = manager.plugins["image-station"];
			const loaded = { ...plugin.settings.recipe };
			const webp = v.getFileByPath("upgrade.webp")!;
			const again = await plugin.actions.tryOut(webp, { ...loaded, type: "webp", detail: "number", quality: 90 });
			await plugin.history.restore(runId!);
			const back = new Uint8Array(await v.readBinary(v.getFileByPath("upgrade.png")!));
			plugin.settings.recipe = old.recipe;
			await plugin.saveSettings();
			return {
				loaded: [loaded.type, loaded.detail],
				again: again.status === "unchanged" && again.detail,
				same: back.every((value, index) => value === new Uint8Array(original)[index]),
			};
		});
		expect(result).toEqual({
			loaded: ["keep", "highest"],
			again: "Already optimized. These settings would not compress it further.",
			same: true,
		});
	});
});
