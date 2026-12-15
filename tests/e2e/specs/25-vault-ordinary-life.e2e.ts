import { browser, expect } from "@wdio/globals";
import { createNote, createPicture, digest, openNote, paths, readNote, withPlugin } from "../ui-helpers";
import type ImageStation from "../../../src/main";
import type { App, View } from "obsidian";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

type Host = App & { plugins: { plugins: Record<"image-station", ImageStation> } };

const rename = (from: string, to: string) =>
	browser.executeObsidian(
		async ({ app }, from, to) => {
			await app.vault.rename(app.vault.getAbstractFileByPath(from)!, to);
		},
		from,
		to,
	);
const undo = (nth = 0) => withPlugin(async ({ history }, nth) => history.restore((await history.runs())[nth]!.id), nth);
const edit = (path: string, value: number) =>
	browser.executeObsidian(
		async ({ app }, path, value) => {
			const { actions } = (app as Host).plugins.plugins["image-station"];
			const file = app.vault.getFileByPath(path)!;
			const now = await app.vault.readBinary(file);
			await actions.saveEdit(file, new Uint8Array([value, value]).buffer, "png", false, now);
		},
		path,
		value,
	);

describe("undo after folders moved on", () => {
	it("puts a picture back where its folder is now", async () => {
		await createPicture("course/week/a.png");
		const before = await digest("course/week/a.png");
		await createNote("Week.md", "![[a.png]]");
		await browser.executeObsidian(async ({ app }) => {
			const { actions, settings } = (app as Host).plugins.plugins["image-station"];
			const file = app.vault.getFileByPath("course/week/a.png")!;
			await actions.optimize([file], { ...settings.recipe, method: "convert", format: "webp" }).done;
		});
		await rename("course", "lesson");
		expect(await undo()).toEqual({ restored: 1, skipped: [] });
		expect(await digest("lesson/week/a.png")).toBe(before);
		expect((await paths()).filter((path) => /week/.test(path))).toEqual(["lesson/week/a.png"]);
		expect(await readNote("Week.md")).toContain("a.png");
	});

	it("brings a deleted folder back, and lets one blocked picture stop no other", async () => {
		await createPicture("old/b.png");
		await createPicture("top.png");
		await browser.executeObsidian(async ({ app }) => {
			const { actions } = (app as Host).plugins.plugins["image-station"];
			await actions.remove(["old/b.png", "top.png"].map((path) => app.vault.getFileByPath(path)!));
			await app.vault.delete(app.vault.getFolderByPath("old")!, true);
		});
		expect(await undo()).toEqual({ restored: 2, skipped: [] });
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history } = (app as Host).plugins.plugins["image-station"];
			const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><desc>';
			const incoming = [1, 2, 3].map((n) => ({
				name: "added" + n + ".svg",
				bytes: new Blob([svg + n + "</desc></svg>"]),
			}));
			await actions.add(incoming, null, { folder: "", sourcePath: "" }).done;
			await app.vault.create("Keeps one.md", "![[added2.svg]]");
			const [run] = await history.runs();
			const { restored, skipped } = await history.restore(run!.id);
			return { restored, skipped: skipped.map(({ path }) => path) };
		});
		expect(result).toEqual({ restored: 2, skipped: ["added2.svg"] });
	});

	it("follows a picture that was changed twice and then moved", async () => {
		await browser.executeObsidian(async ({ app }) => {
			await app.vault.createFolder("later");
			await app.vault.createBinary("first.png", new Uint8Array([1, 1]).buffer);
		});
		const before = await digest("first.png");
		await edit("first.png", 2);
		await edit("first.png", 3);
		await rename("first.png", "later/face.png");
		expect(await undo(0)).toEqual({ restored: 1, skipped: [] });
		expect(await undo(1)).toEqual({ restored: 1, skipped: [] });
		expect(await digest("later/first.png")).toBe(before);
	});

	it("deletes every uncovered version, wherever the picture has been", async () => {
		const left = await browser.executeObsidian(async ({ app }) => {
			const { actions, history } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			await history.clearOriginals();
			const bytes = (n: number) => new Uint8Array([8, n]).buffer;
			const file = await v.createBinary("private.png", bytes(0));
			await actions.saveEdit(file, bytes(1), "png", false, bytes(0));
			const [run] = await history.runs();
			await history.restore(run!.id);
			await actions.saveEdit(v.getFileByPath("private.png")!, bytes(2), "png", false, bytes(0));
			await v.rename(v.getFileByPath("private.png")!, "later/private.png");
			await actions.saveEdit(v.getFileByPath("later/private.png")!, bytes(3), "png", false, bytes(2));
			await history.forget("later/private.png");
			return history.storedBytes();
		});
		expect(left).toBe(0);
	});

	it("reads its records once for a whole folder of notes", async () => {
		const reads = await browser.executeObsidian(async ({ app }) => {
			const { history } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			const folder = await v.createFolder("many");
			for (let n = 0; n < 60; n++) await v.create("many/" + n + ".md", "Hi");
			const runs = (await history.runs()).length;
			const read = v.adapter.read;
			let count = 0;
			v.adapter.read = function (path) {
				if (path.endsWith(".json")) count++;
				return read.call(v.adapter, path);
			};
			try {
				await v.rename(folder, "moved");
				await history.runs();
			} finally {
				v.adapter.read = read;
			}
			return { enough: runs > 3, passes: Math.ceil(count / runs) };
		});
		expect(reads.enough).toBe(true);
		expect(reads.passes).toBeLessThan(8);
	});
});

describe("closing Obsidian halfway", () => {
	const closeDuring = async (folder: string, damage: boolean) => {
		await browser.executeObsidian(async ({ app }, folder) => {
			const { actions, settings } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			await v.createFolder(folder);
			const files = [];
			for (let n = 0; n < 4; n++) {
				const canvas = new OffscreenCanvas(120, 80),
					context = canvas.getContext("2d")!;
				for (let i = 0; i < 40; i++) {
					context.fillStyle = `hsl(${(i * 47 + n * 90) % 360} 60% 50%)`;
					context.fillRect((i * 31) % 120, (i * 17) % 80, 30, 20);
				}
				const bytes = await (await canvas.convertToBlob()).arrayBuffer();
				files.push(await v.createBinary(folder + "/" + n + ".png", bytes));
			}
			const create = v.createBinary;
			let count = 0;
			const state = window as unknown as { halted?: boolean };
			state.halted = false;
			v.createBinary = function (...args) {
				if (++count < 3) return create.apply(v, args);
				state.halted = true;
				return new Promise(() => {});
			};
			void actions.optimize(files, { ...settings.recipe, method: "same-type", minSavingPercent: 0 });
		}, folder);
		await browser.waitUntil(() => browser.execute(() => (window as unknown as { halted?: boolean }).halted));
		if (damage)
			await browser.executeObsidian(async ({ app }) => {
				const disk = app.vault.adapter;
				const { files } = await disk.list(".image-station");
				const journal = JSON.parse(await disk.read(".image-station/pending.json")) as { run: { id: string } };
				const first = files.find((path) => path.endsWith(journal.run.id + "-0.bin"))!;
				await disk.writeBinary(first, new ArrayBuffer(3));
			});
		await browser.reloadObsidian();
		return () =>
			withPlugin(async ({ app, history }, folder) => {
				await history.runs();
				const files = app.vault.getFiles().filter((file) => file.path.startsWith(folder + "/"));
				return files.map(({ name }) => name.replace(/[\da-f-]{36}/, "…")).sort();
			}, folder);
	};

	it("puts the originals back without a pile of copies", async () => {
		const files = await closeDuring("halfway", false);
		expect(await files()).toEqual(["0.png", "1.png", "2.png", "3.png"]);
	});

	it("does not make more copies each time when a stored original is damaged", async () => {
		const files = await closeDuring("damaged", true);
		const once = await files();
		await files();
		expect(await files()).toEqual(once);
		expect(once).toEqual(expect.arrayContaining(["1.png", "2.png", "3.png"]));
	});

	it("counts and clears originals that no change came to need", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { history } = (app as Host).plugins.plugins["image-station"],
				disk = app.vault.adapter;
			await history.clearOriginals();
			const path = ".image-station/" + crypto.randomUUID() + "-0.bin";
			await disk.writeBinary(path, new ArrayBuffer(70));
			const before = await history.storedBytes();
			await history.prune();
			const recent = await disk.exists(path);
			await history.clearOriginals();
			return { before, recent, after: await disk.exists(path), bytes: await history.storedBytes() };
		});
		expect(result).toEqual({ before: 70, recent: true, after: false, bytes: 0 });
	});
});

describe("what stays on screen", () => {
	// Obsidian keeps the other view of a note hidden in the same tab.
	const shown = (mode: "preview" | "source") =>
		browser.executeObsidian(async ({ app }, mode) => {
			const image = activeDocument.querySelector<HTMLImageElement>(
				`.workspace-leaf.mod-active .markdown-${mode === "preview" ? "preview" : "source"}-view .internal-embed img`,
			);
			const file = app.vault.getFileByPath("shown.png")!;
			await image?.decode().catch(() => {});
			return { current: image?.src === app.vault.getResourcePath(file), width: image?.naturalWidth };
		}, mode);
	const replace = () =>
		browser.executeObsidian(async ({ app }) => {
			const { actions } = (app as Host).plugins.plugins["image-station"];
			const file = app.vault.getFileByPath("shown.png")!;
			const canvas = new OffscreenCanvas(123, 45);
			canvas.getContext("2d")!.fillRect(0, 0, 60, 45);
			const bytes = await (await canvas.convertToBlob()).arrayBuffer();
			await actions.saveEdit(file, bytes, "png", false, await app.vault.readBinary(file));
		});

	it("shows an edited picture in the open note at once, and the original after undo", async () => {
		await createPicture("shown.png", 300, 200);
		await createNote("Shown.md", "![[shown.png]]");
		for (const mode of ["preview", "source"] as const) {
			await openNote("Shown.md", mode);
			await browser.waitUntil(async () => (await shown(mode)).width === 300);
			await replace();
			await browser.waitUntil(async () => (await shown(mode)).width === 123, { timeout: 2000 });
			expect((await shown(mode)).current).toBe(true);
			await undo();
			await browser.waitUntil(async () => (await shown(mode)).width === 300, { timeout: 2000 });
		}
	});

	it("keeps the tab of an open picture, also when it changes type", async () => {
		const open = () =>
			browser.executeObsidian(({ app }) => {
				const tabs: unknown[] = [];
				app.workspace.iterateRootLeaves((leaf) => void tabs.push(leaf.getViewState().state?.file));
				return { tabs, active: app.workspace.getActiveFile()?.path };
			});
		await browser.executeObsidian(async ({ app }) => {
			const leaf = app.workspace.getLeaf(true);
			app.workspace.detachLeavesOfType("markdown");
			await leaf.openFile(app.vault.getFileByPath("shown.png")!);
			app.workspace.setActiveLeaf(leaf as View["leaf"], { focus: true });
		});
		const before = await open();
		expect(before.active).toBe("shown.png");
		await replace();
		expect(await open()).toEqual(before);
		await browser.executeObsidian(async ({ app }) => {
			const { actions, settings } = (app as Host).plugins.plugins["image-station"];
			const file = app.vault.getFileByPath("shown.png")!;
			await actions.optimize([file], { ...settings.recipe, method: "convert", format: "webp" }).done;
		});
		expect((await open()).active).toBe("shown.webp");
		await undo();
		expect(await open()).toEqual(before);
	});
});

describe("a picture folder on another disk", () => {
	const dir = process.platform === "linux" && existsSync("/dev/shm") ? mkdtempSync("/dev/shm/image-station-") : null;
	after(() => dir && rmSync(dir, { recursive: true, force: true }));

	it("undoes and deletes there with Obsidian's own trash", async function () {
		if (!dir) return this.skip();
		const base = await browser.executeObsidian(({ app }) =>
			(app.vault.adapter as unknown as { getBasePath(): string }).getBasePath(),
		);
		if (!existsSync(base)) return this.skip();
		symlinkSync(dir, join(base, "elsewhere"));
		await browser.reloadObsidian();
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions, history, settings } = (app as Host).plugins.plugins["image-station"];
			const v = app.vault as typeof app.vault & { setConfig(key: string, value: string): void };
			v.setConfig("trashOption", "local");
			const bytes = (n: number) => new Uint8Array([6, n]).buffer;
			const file = await v.createBinary("elsewhere/far.png", bytes(1));
			await actions.saveEdit(file, bytes(2), "png", false, bytes(1));
			const [run] = await history.runs();
			const back = await history.restore(run!.id);
			const kept = settings.originals;
			settings.originals = { ...kept, keep: "never" };
			try {
				await actions.saveEdit(v.getFileByPath("elsewhere/far.png")!, bytes(3), "png", false, bytes(1));
			} finally {
				settings.originals = kept;
			}
			const now = [...new Uint8Array(await v.readBinary(v.getFileByPath("elsewhere/far.png")!))];
			const { files } = await v.adapter.list(".trash");
			const trashed = [];
			for (const path of files.filter((path) => /far/.test(path)))
				trashed.push([...new Uint8Array(await v.adapter.readBinary(path))].join());
			return { back, now, trashed: trashed.sort() };
		});
		expect(result).toEqual({ back: { restored: 1, skipped: [] }, now: [6, 3], trashed: ["6,1", "6,2"] });
	});
});

describe("typing while links change", () => {
	it("reads each other note once, not again for every picture", async () => {
		await createPicture("read0.png");
		await createNote("Busy.md", "![[read0.png]]\n\n");
		await openNote("Busy.md", "source");
		const reads = await browser.executeObsidian(async ({ app }) => {
			const { actions } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			for (let n = 0; n < 40; n++) await v.create("Quiet " + n + ".md", "Hi");
			const editor = app.workspace.activeEditor!.editor!;
			const read = v.read;
			let count = 0;
			v.read = async function (file) {
				if (file.name.startsWith("Quiet")) count++;
				editor.replaceRange("a", editor.offsetToPos(editor.getValue().length));
				return read.call(v, file);
			};
			try {
				for (let n = 1; n < 4; n++)
					await actions.rename([{ file: v.getFileByPath(`read${n - 1}.png`)!, newPath: `read${n}.png` }]);
			} finally {
				v.read = read;
			}
			return count;
		});
		// Obsidian can announce a new note late, which makes one more read right.
		expect(reads).toBeLessThan(60);
	});

	it("keeps every key, even from someone impossibly fast", async () => {
		// This is about losing nothing. A busy computer may take its time.
		await browser.setTimeout({ script: 120_000 });
		await createPicture("typed.png");
		await createNote("Typing.md", "![[typed.png]]\n\n");
		await openNote("Typing.md", "source");
		const result = await browser.executeObsidian(async ({ app }) => {
			const { actions } = (app as Host).plugins.plugins["image-station"];
			const editor = app.workspace.activeEditor!.editor!;
			let typed = "";
			const timer = window.setInterval(() => {
				const key = String.fromCharCode(97 + (typed.length % 26));
				typed += key;
				editor.replaceRange(key, editor.offsetToPos(editor.getValue().length));
			}, 4);
			const failures: string[] = [];
			try {
				for (let n = 0; n < 6; n++) {
					const file = app.vault.getFiles().find((f) => f.name.startsWith("typed"))!;
					await actions
						.rename([{ file, newPath: "typed" + n + ".png" }])
						.catch((error) => failures.push(String(error)));
				}
			} finally {
				window.clearInterval(timer);
			}
			return {
				failures,
				kept: editor.getValue() === "![[typed5.png]]\n\n" + typed,
				copies: app.vault.getFiles().filter((f) => f.name.startsWith("Recovered") && f.extension === "md")
					.length,
			};
		});
		expect(result).toEqual({ failures: [], kept: true, copies: 0 });
	});
});
