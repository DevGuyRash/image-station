import { browser, expect } from "@wdio/globals";
import type ImageStation from "../../../src/main";
import type { App } from "obsidian";
import type * as FS from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
type Host = App & {
	plugins: {
		plugins: Record<"image-station", ImageStation>;
		disablePlugin(id: string): Promise<void>;
		enablePlugin(id: string): Promise<void>;
	};
};
describe("interrupted changes", () => {
	it("keeps one writer through disable and re-enable", async () => {
		const r = await browser.executeObsidian(async ({ app }) => {
			const manager = (app as Host).plugins,
				{ actions } = manager.plugins["image-station"],
				v = app.vault;
			const file = await v.createBinary("reload.png", new ArrayBuffer(14));
			const read = v.readBinary;
			let hit = false;
			v.readBinary = async function (f) {
				const bytes = await read.call(v, f);
				if (!hit && f.path === "reload.png" && v.getFileByPath("reload2.png")) {
					hit = true;
					await manager.disablePlugin("image-station");
					await manager.enablePlugin("image-station");
					await new Promise((resolve) => window.setTimeout(resolve, 150));
				}
				return bytes;
			};
			try {
				await actions.rename([{ file, newPath: "reload2.png" }]).catch(() => {});
			} finally {
				v.readBinary = read;
			}
			await manager.plugins["image-station"].history.runs();
			return {
				hit,
				safe:
					(await v.adapter.stat("reload.png"))?.size === 14 ||
					(await v.adapter.stat("reload2.png"))?.size === 14,
			};
		});
		expect(r).toEqual({ hit: true, safe: true });
	});
	it("keeps the version that arrives just before removal", async () => {
		const r = await browser.executeObsidian(async ({ app }) => {
			const { actions } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			const file = await v.createBinary("sync.png", new ArrayBuffer(5));
			const rename = v.rename,
				remove = v.delete;
			let hit = false;
			const arrive = async () => {
				if (!hit) {
					hit = true;
					await v.modifyBinary(file, new Uint8Array([99, 98]).buffer);
				}
			};
			v.rename = async function (f, to) {
				if (f === file) await arrive();
				return rename.call(v, f, to);
			};
			v.delete = async function (f, force) {
				if (f === file) await arrive();
				return remove.call(v, f, force);
			};
			try {
				await actions.rename([{ file, newPath: "sync2.png" }]).catch(() => {});
			} finally {
				v.rename = rename;
				v.delete = remove;
			}
			const copies = [];
			for (const f of v.getFiles().filter((f) => f.extension === "png"))
				copies.push([...new Uint8Array(await v.readBinary(f))]);
			return { hit, copies };
		});
		expect(r.hit).toBe(true);
		expect(r.copies).toContainEqual([99, 98]);
		expect(r.copies).toContainEqual([0, 0, 0, 0, 0]);
	});
	it("protects a link saved during the last removal", async () => {
		const r = await browser.executeObsidian(async ({ app }) => {
			const { actions, library } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			const file = await v.createBinary("last.png", new ArrayBuffer(4)),
				note = await v.create("late.md", "");
			const remove = v.delete;
			let hit = false;
			v.delete = async function (f, force) {
				if (!hit) {
					hit = true;
					await v.modify(note, "![[last.png]]");
				}
				return remove.call(v, f, force);
			};
			try {
				await actions.rename([{ file, newPath: "last2.png" }]).catch(() => {});
			} finally {
				v.delete = remove;
			}
			return { hit, text: await v.read(note), resolved: (await library.picturesIn(note)).length };
		});
		expect(r.hit).toBe(true);
		expect(r.text).toContain("last");
		expect(r.resolved).toBe(1);
	});
	it("returns all the note text after a torn write", async () => {
		const r = await browser.executeObsidian(async ({ app }) => {
			const { actions } = (app as Host).plugins.plugins["image-station"],
				v = app.vault;
			const file = await v.createBinary("essay.png", new ArrayBuffer(1)),
				note = await v.create("essay.md", "Important work\n![[essay.png]]\nFinal notes here");
			const process = v.process;
			let hit = false;
			v.process = async function (f, fn, options) {
				if (f === note && !hit) {
					hit = true;
					await process.call(v, f, (t) => fn(t).slice(0, 9), options);
					throw new Error("Disk full");
				}
				return process.call(v, f, fn, options);
			};
			try {
				await actions.rename([{ file, newPath: "essay2.png" }]).catch(() => {});
			} finally {
				v.process = process;
			}
			return { hit, text: await v.adapter.read(note.path), picture: await v.adapter.exists("essay.png") };
		});
		expect(r).toEqual({ hit: true, text: "Important work\n![[essay.png]]\nFinal notes here", picture: true });
	});
	it("detects aliases across two symlinks and keeps the underlying file", async () => {
		const dir = mkdtempSync(tmpdir() + "/image-station-");
		try {
			const r = await browser.executeObsidian(async ({ app }, dir) => {
				const { actions, library } = (app as Host).plugins.plugins["image-station"],
					v = app.vault;
				const fs = (window as Window & typeof globalThis & { require(name: string): typeof FS }).require("fs");
				const adapter = v.adapter as typeof v.adapter & {
					getBasePath(): string;
					reconcileFolderCreation(a: string, b: string): Promise<void>;
				};
				const base = adapter.getBasePath();
				fs.mkdirSync(dir + "/course");
				fs.writeFileSync(dir + "/course/only.png", new Uint8Array([1, 2, 3]));
				const paths = ["alias-media", "alias-course"];
				try {
					for (const path of paths) {
						fs.symlinkSync(path === paths[0] ? dir : dir + "/course", base + "/" + path);
						await adapter.reconcileFolderCreation(path, path).catch(() => {});
					}
					for (let i = 0; i < 100 && v.getFiles().filter((f) => f.name === "only.png").length < 2; i++)
						await new Promise((r) => window.setTimeout(r, 25));
					const files = v.getFiles().filter((f) => f.name === "only.png");
					const groups = await library.duplicates(files);
					const merged =
						groups.length &&
						(await actions.mergeDuplicates(files[0]!, [files[1]!]).then(
							() => true,
							() => false,
						));
					return { count: files.length, merged, exists: fs.existsSync(dir + "/course/only.png") };
				} finally {
					for (const path of paths)
						if (fs.lstatSync(base + "/" + path, { throwIfNoEntry: false })?.isSymbolicLink())
							fs.unlinkSync(base + "/" + path);
				}
			}, dir);
			expect(r).toEqual({ count: 2, merged: false, exists: true });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
	it("restores an interrupted replacement, keeps disputed bytes and stays usable after reload", async () => {
		const r = await browser.executeObsidian(async ({ app }) => {
			const manager = (app as Host).plugins,
				{ actions } = manager.plugins["image-station"],
				v = app.vault;
			const bytes = new Uint8Array(30).fill(7).buffer;
			const file = await v.createBinary("torn.png", bytes);
			const modify = v.modifyBinary,
				create = v.createBinary;
			let hit = false;
			v.modifyBinary = async function (f, data, opts) {
				if (!hit && f.path === "torn.png") {
					hit = true;
					await modify.call(v, f, data.slice(0, 8), opts);
					throw new Error("Full");
				}
				return modify.call(v, f, data, opts);
			};
			v.createBinary = async function (path, data, opts) {
				if (!hit && path === "torn.png") {
					hit = true;
					await create.call(v, path, data.slice(0, 8), opts);
					throw new Error("Full");
				}
				return create.call(v, path, data, opts);
			};
			try {
				await actions.saveEdit(file, new Uint8Array(21).fill(9).buffer, "png", false, bytes).catch(() => {});
			} finally {
				v.modifyBinary = modify;
				v.createBinary = create;
			}
			await manager.disablePlugin("image-station");
			await manager.enablePlugin("image-station");
			const p = manager.plugins["image-station"];
			const history = await p.history.runs().then(
				() => true,
				() => false,
			);
			const scan = await p.library.scan().then(
				() => true,
				() => false,
			);
			const sizes = v
				.getFiles()
				.filter((f) => f.extension === "png")
				.map((f) => f.stat.size);
			return {
				hit,
				history,
				scan,
				size: (await v.adapter.stat("torn.png"))?.size,
				disputed: sizes.includes(8),
				replacement: sizes.includes(21),
			};
		});
		expect(r).toEqual({ hit: true, history: true, scan: true, size: 30, disputed: true, replacement: true });
	});
});

it("keeps a link written while the run record is being published", async () => {
	const result = await browser.executeObsidian(async ({ app }) => {
		const { actions } = (app as Host).plugins.plugins["image-station"],
			v = app.vault;
		const file = await v.createBinary("publishing.png", new ArrayBuffer(6));
		const note = await v.create("publication.md", "");
		const rename = v.adapter.rename;
		let hit = false;
		v.adapter.rename = async function (from, to) {
			if (!hit && /^\.image-station\/[\da-f-]{36}\.json$/.test(to)) {
				hit = true;
				await v.modify(note, "![[publishing.png]]");
			}
			return rename.call(v.adapter, from, to);
		};
		try {
			await actions.remove([file]).catch(() => {});
		} finally {
			v.adapter.rename = rename;
		}
		return { hit, text: await v.read(note), size: (await v.adapter.stat("publishing.png"))?.size };
	});
	expect(result).toEqual({ hit: true, text: "![[publishing.png]]", size: 6 });
});
