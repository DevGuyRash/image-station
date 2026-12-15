import { createServer } from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { browser, expect } from "@wdio/globals";
import type ImageStation from "../../../src/main";
import type { SizeRule } from "../../../src/contracts";
type Host = { plugins: { plugins: { "image-station": ImageStation } } };
describe("picture display", () => {
	before(async () => {
		await browser.executeObsidian(async ({ app }) => {
			const p = (app as unknown as Host).plugins.plugins["image-station"];
			await app.vault.createFolder("Art");
			await app.vault.createFolder("Notes");
			await app.vault.create(
				"Art/tower.svg",
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100"/></svg>',
			);
			await app.vault.create(
				"Art/tiny.svg",
				'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"></svg>',
			);
			await app.vault.create("Notes/Inside.md", "---\nimage-size: 90px\n---\n\n![[tower.svg|Inside]]");
			const file = await app.vault.create(
				"Outside.md",
				[
					"Start",
					"![[tower.svg]]",
					"![[tiny.svg]]",
					"![[tower.svg|Tower|50%|center]]",
					"![Hill|h=10%](Art/tower.svg)",
					"> [!note]\n> ![[tower.svg|300]]",
					"| Art |\n|---|\n| ![[tower.svg\\|Cap\\|80px]] |",
					"![[Inside]]",
				].join("\n\n"),
			);
			p.settings.sizeRules = [
				{
					id: "art",
					enabled: true,
					recursive: false,
					reach: "stored",
					folder: "Art",
					fit: "exact",
					size: { width: { value: 360, unit: "px" }, align: "right" },
				},
			];
			p.settings.captions = true;
			p.display.refresh();
			const leaf = app.workspace.getLeaf(false);
			await leaf.openFile(file);
			await leaf.setViewState({ type: "markdown", state: { file: file.path, mode: "preview" } });
		});
		await browser.waitUntil(() =>
			browser.executeObsidian(
				({ app }) =>
					app.workspace
						.getLeaf(false)
						.view.containerEl.querySelectorAll(".markdown-reading-view .image-embed img").length >= 7,
			),
		);
	});
	it("sizes shortest links, Markdown, native pixels, callouts, tables and nested notes", async () => {
		const result = await browser.executeObsidian(({ app }) => {
			const p = (app as unknown as Host).plugins.plugins["image-station"];
			const root = app.workspace.getLeaf(false).view.containerEl.querySelector(".markdown-reading-view")!;
			const images = Array.from(root.querySelectorAll("img"));
			const first = images[0]!;
			const widths = images.map((i) => i.offsetWidth);
			const nested = p.display.findPicture(images[6]!);
			const text = root.textContent;
			// A phone's text column is narrower than some of these sizes, and a picture never leaves it.
			const room = (index: number) => images[index]!.closest("p")!.clientWidth;
			const expected = [
				Math.min(360, room(0)),
				Math.min(360, room(1)),
				Math.round(images[2]!.closest("p")!.clientWidth / 2),
				Math.round(innerHeight * 0.2),
				Math.min(300, room(4)),
				80,
				90,
			];
			p.settings.sizeRules[0]!.fit = "limit";
			p.display.refresh();
			const limited = images[1]!.offsetWidth;
			p.display.preview(first, { width: { value: 180, unit: "px" } });
			const preview = [first.offsetWidth, first.offsetHeight];
			p.display.preview(first, null);
			return {
				widths,
				expected,
				limited,
				preview,
				note: nested?.note.path,
				source: p.display.explain(images[6]!).source,
				text,
				restored: first.offsetWidth,
			};
		});

		expect(result.widths).toEqual(result.expected);
		expect(result.limited).toBe(40);
		expect(result.preview).toEqual([180, 90]);
		expect(result.note).toBe("Notes/Inside.md");
		expect(result.source).toBe("note");
		expect(result.text).toContain("Tower");
		expect(result.text).not.toContain("50%");
		expect(result.restored).toBe(result.expected[0]);
	});
	it("uses the containing note for shown rules and embedded link edits", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const p = (app as unknown as Host).plugins.plugins["image-station"];
			const root = app.workspace.getLeaf(false).view.containerEl.querySelector(".markdown-reading-view")!;
			const el = root.querySelector(".markdown-embed img") as HTMLImageElement;
			const link = p.display.findPicture(el)!;
			p.settings.sizeRules.push({
				id: "inner",
				enabled: true,
				recursive: false,
				reach: "shown",
				folder: "Notes",
				fit: "exact",
				size: { align: "left" },
			});
			p.display.refresh();
			const tie = p.display.explain(el).size.align;
			p.settings.sizeRules[0]!.enabled = false;
			p.display.refresh();
			const size = p.display.explain(el).size;
			await p.display.setLinkSize(link, { height: { value: 25, unit: "vh" } });
			return [tie, size, await app.vault.read(link.note)];
		});
		expect(result).toEqual([
			"right",
			{ width: { value: 90, unit: "px" }, align: "left" },
			"---\nimage-size: 90px\n---\n\n![[tower.svg|Inside|25vh]]",
		]);
	});
	it("edits a repeated table embed without changing another occurrence", async () => {
		const note = await browser.executeObsidian(async ({ app }) => {
			const p = (app as unknown as Host).plugins.plugins["image-station"];
			const el = app.workspace.getLeaf(false).view.containerEl.querySelector(".markdown-reading-view td img");
			const link = p.display.findPicture(el)!;
			const original = await app.vault.read(link.note);
			await p.display.setLinkSize(link, { width: { value: 150, unit: "px" } });
			return [original, await app.vault.read(link.note)];
		});
		expect(note[1]).toBe(note[0]!.replace("Cap\\|80px", "Cap\\|150"));
	});
	it("uses the open editor for the second identical embed and supports undo", async () => {
		await browser.executeObsidian(async ({ app }) => {
			const file = await app.vault.create("Editor.md", "First\n\n![[tower.svg|50%]]\n\n![[tower.svg|50%]]");
			const leaf = app.workspace.getLeaf(false);
			await leaf.openFile(file);
			await leaf.setViewState({ type: "markdown", state: { file: file.path, mode: "source", source: false } });
		});
		await browser.waitUntil(() =>
			browser.executeObsidian(
				({ app }) =>
					app.workspace.getLeaf(false).view.containerEl.querySelectorAll(".cm-content .image-embed img")
						.length === 2 && !!app.metadataCache.getFileCache(app.workspace.getActiveFile()!)?.embeds,
			),
		);
		const result = await browser.executeObsidian(async ({ app }) => {
			const p = (app as unknown as Host).plugins.plugins["image-station"];
			const view = app.workspace.getLeaf(false).view as import("obsidian").MarkdownView;
			const el = view.containerEl.querySelectorAll(".cm-content .image-embed img")[1] as HTMLImageElement;
			const width = el.offsetWidth,
				expected = Math.round(el.closest(".cm-line")!.clientWidth / 2);
			await p.display.setLinkSize(p.display.findPicture(el)!, { width: { value: 100, unit: "px" } });
			const changed = view.editor.getValue();
			view.editor.undo();
			return { width, expected, changed, undo: view.editor.getValue() };
		});
		expect(result.changed).toBe("First\n\n![[tower.svg|50%]]\n\n![[tower.svg|100]]");
		expect(result.undo).toBe("First\n\n![[tower.svg|50%]]\n\n![[tower.svg|50%]]");
		expect(result.width).toBe(result.expected);
	});
	it("does not rewrite an earlier copy while the editor is ahead of metadata", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const p = (app as unknown as Host).plugins.plugins["image-station"];
			const view = app.workspace.getLeaf(false).view as import("obsidian").MarkdownView;
			const original = view.editor.getValue();
			view.editor.replaceRange("\n\n![[tower.svg|50%]]\n\nEnd", view.editor.offsetToPos(original.length));
			view.editor.setCursor({ line: 0, ch: 0 });
			const el = view.containerEl.querySelectorAll(".cm-content .image-embed img")[2];
			if (!el) throw new Error("No third embed");
			await p.display.setLinkSize(p.display.findPicture(el)!, null);
			return view.editor.getValue();
		});
		expect(result).toBe("First\n\n![[tower.svg|50%]]\n\n![[tower.svg|50%]]\n\n![[tower.svg]]\n\nEnd");
	});
	it("edits a live preview callout without touching the identical link above", async () => {
		await browser.executeObsidian(async ({ app }) => {
			const file = await app.vault.create(
				"Callout.md",
				"Start\n\n![[tower.svg|Dog|100px]]\n\n> [!note]\n> ![[tower.svg|Dog|100px]]",
			);
			await app.workspace.getLeaf(false).openFile(file);
		});
		await browser.waitUntil(() =>
			browser.executeObsidian(
				({ app }) =>
					!!app.workspace.getLeaf(false).view.containerEl.querySelector(".cm-content .callout img") &&
					!!app.metadataCache.getFileCache(app.workspace.getActiveFile()!)?.embeds,
			),
		);
		const text = await browser.executeObsidian(async ({ app }) => {
			const p = (app as unknown as Host).plugins.plugins["image-station"];
			const view = app.workspace.getLeaf(false).view as import("obsidian").MarkdownView;
			const el = view.containerEl.querySelector(".cm-content .callout img")!;
			await p.display.setLinkSize(p.display.findPicture(el)!, null);
			return view.editor.getValue();
		});
		expect(text).toBe("Start\n\n![[tower.svg|Dog|100px]]\n\n> [!note]\n> ![[tower.svg|Dog]]");
	});
	it("sizes a video and edits the second web picture in a list", async () => {
		const server = createServer((_req, res) => {
			res.setHeader("Content-Type", "image/svg+xml");
			res.end('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"></svg>');
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		try {
			const address = server.address();
			if (!address || typeof address === "string") throw new Error("No test port.");
			const url = "http://127.0.0.1:" + address.port + "/picture.svg";
			const bytes = readFileSync("tests/fixtures/display/blue.webm");
			await browser.executeObsidian(
				async ({ app }, data, url) => {
					await app.vault.createBinary("blue.webm", Uint8Array.from(data).buffer);

					const file = await app.vault.create(
						"Web.md",
						`![[blue.webm|240px]]\n\n- ![Sky|120px](${url}) ![Sea|140px](${url})`,
					);
					const leaf = app.workspace.getLeaf(false);
					await leaf.openFile(file);
					await leaf.setViewState({ type: "markdown", state: { file: file.path, mode: "preview" } });
				},
				Array.from(bytes),
				url,
			);
			await browser.waitUntil(() =>
				browser.executeObsidian(
					({ app }) =>
						!!app.workspace
							.getLeaf(false)
							.view.containerEl.querySelector<HTMLVideoElement>(".markdown-reading-view video")
							?.videoWidth &&
						!!app.workspace
							.getLeaf(false)
							.view.containerEl.querySelector<HTMLImageElement>(
								".markdown-reading-view li img:last-of-type",
							)?.naturalWidth,
				),
			);
			const result = await browser.executeObsidian(async ({ app }) => {
				const p = (app as unknown as Host).plugins.plugins["image-station"];
				const root = app.workspace.getLeaf(false).view.containerEl.querySelector(".markdown-reading-view")!;
				const v = root.querySelector("video")!;
				const el = root.querySelectorAll("li img")[1] as HTMLImageElement;
				const before = [v.offsetWidth, v.offsetHeight, el.offsetWidth];
				const link = p.display.findPicture(el)!;
				await p.display.setLinkSize(link, null);
				return { before, text: await app.vault.read(link.note) };
			});
			expect(result.before).toEqual([240, 120, 140]);
			expect(result.text).toBe(`![[blue.webm|240px]]\n\n- ![Sky|120px](${url}) ![Sea](${url})`);
		} finally {
			server.close();
			server.closeAllConnections();
		}
	});
	it("renders picture links on canvas text cards", async () => {
		await browser.executeObsidian(async ({ app }) => {
			const file = await app.vault.create(
				"Board.canvas",
				JSON.stringify({
					nodes: [
						{
							id: "abcd1234",
							type: "text",
							text: "![[tower.svg|132px]]",
							x: 0,
							y: 0,
							width: 350,
							height: 260,
						},
					],
					edges: [],
				}),
			);
			await app.workspace.getLeaf(false).openFile(file);
		});
		await browser.waitUntil(() =>
			browser.executeObsidian(
				({ app }) => !!app.workspace.getLeaf(false).view.containerEl.querySelector(".canvas-node img"),
			),
		);
		const result = await browser.executeObsidian(({ app }) => {
			const p = (app as unknown as Host).plugins.plugins["image-station"];
			const el = app.workspace
				.getLeaf(false)
				.view.containerEl.querySelector<HTMLImageElement>(".canvas-node img")!;
			return [el.offsetWidth, p.display.findPicture(el)?.note.path];
		});
		expect(result).toEqual([132, "Board.canvas"]);
	});
	it("knows which picture is meant when a name holds a percent sign", async () => {
		const names = await browser.executeObsidian(async ({ app }) => {
			const { plugins } = (app as unknown as Host).plugins;
			const svg = (width: number) =>
				'<svg xmlns="http://www.w3.org/2000/svg" width="' +
				width +
				'" height="40"><rect width="9" height="9"/></svg>';
			await app.vault.create("odd%20name.svg", svg(100));
			await app.vault.create("odd name.svg", svg(200));
			await app.vault.create("plain name.svg", svg(50));
			const note = await app.vault.create(
				"Odd.md",
				"![[odd%20name.svg]]\n\n![[odd name.svg]]\n\n![](plain%20name.svg)",
			);
			const leaf = app.workspace.getLeaf(true);
			await leaf.openFile(note, { state: { mode: "preview" } });
			const find = () => [
				...leaf.view.containerEl.querySelectorAll(".markdown-reading-view .internal-embed img"),
			];
			for (let n = 0; n < 100 && find().length < 3; n++) await new Promise((r) => window.setTimeout(r, 50));
			const found = find().map((el) => plugins["image-station"].display.findPicture(el)?.file?.name);
			leaf.detach();
			return found;
		});
		expect(names).toEqual(["odd%20name.svg", "odd name.svg", "plain name.svg"]);
	});

	it("tells pictures a folder setting changes from those with a closer size", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { plugins } = (app as unknown as Host).plugins;
			const plugin = plugins["image-station"];
			const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 60"/>';
			for (const folder of ["Reach", "Reach/Deep", "Away"]) await app.vault.createFolder(folder);
			for (const name of [
				"Reach/plain",
				"Reach/sized",
				"Reach/both",
				"Reach/unused",
				"Reach/Deep/deep",
				"Away/far",
			])
				await app.vault.create(name + ".svg", svg);
			const indexed = new Promise<void>((resolve) => {
				const ref = app.metadataCache.on("changed", (file) => {
					if (file.path !== "Reach/Last.md") return;
					app.metadataCache.offref(ref);
					resolve();
				});
			});
			await app.vault.create(
				"Reach/Note.md",
				"![[plain.svg]] ![[sized.svg|300]] ![[both.svg|20%]] ![[deep.svg]] ![[far.svg]]",
			);
			await app.vault.create("Reach/Set.md", "---\nimage-size: 40%\n---\n![[plain.svg]]");
			await app.vault.create("Away/poster.svg", svg);
			await app.vault.create("Reach/Last.md", "![[both.svg|Both]] See [[poster.svg]] for more");
			await indexed;
			const base = { enabled: true, recursive: true, reach: "stored", fit: "limit" } as const;
			const size = { height: { value: 50, unit: "vh" } } as const;
			const wide: SizeRule = { ...base, id: "wide", folder: "Reach", size };
			const deep: SizeRule = { ...base, id: "deep", folder: "Reach/Deep", size };
			const shown: SizeRule = { ...base, id: "shown", folder: "Reach", reach: "shown", size };
			const before = plugin.settings.sizeRules;
			const names = async (rule: SizeRule) => {
				const { changed, kept } = await plugin.display.reachOf(rule);
				return [changed, kept].map((files) => files.map((file) => file.basename).sort());
			};
			plugin.settings.sizeRules = [wide, deep];
			const rows = [await names(wide)];
			wide.enabled = false;
			rows.push(await names(wide));
			wide.size = { align: "center" };
			rows.push(await names(wide));
			plugin.settings.sizeRules = [shown];
			rows.push(await names(shown));
			plugin.settings.sizeRules = before;
			return rows;
		});
		expect(result).toEqual([
			[
				["both", "plain", "unused"],
				["deep", "sized"],
			],
			[
				["both", "plain", "unused"],
				["deep", "sized"],
			],
			[["both", "deep", "plain", "sized", "unused"], []],
			[["both", "deep", "far", "plain"], ["sized"]],
		]);
	});
	if (process.env.IMAGE_STATION_E2E_PROFILE !== "mobile")
		it("keeps sizes across scroll and refresh in a separate window", async () => {
			// On its own, because the driver may send the next call twice while a window is opening.
			await browser.executeObsidian(async ({ app }) => {
				const pictures = Array.from({ length: 100 }, (_, n) => "![[tower.svg|Picture " + n + "|152px]]");
				await app.vault.create("Long.md", pictures.join("\n\n"));
			});
			const result = await browser.executeObsidian(async ({ app }) => {
				const file = app.vault.getFileByPath("Long.md")!;
				const leaf = app.workspace.openPopoutLeaf();
				try {
					await leaf.openFile(file);
					await leaf.setViewState({ type: "markdown", state: { file: file.path, mode: "preview" } });
					const p = (app as unknown as Host).plugins.plugins["image-station"];
					const root = leaf.view.containerEl;
					async function read(n: number, atEnd = false) {
						for (let count = 0; count < 100; count++) {
							const el = root.querySelector<HTMLImageElement>(
								'.markdown-reading-view .image-embed[alt^="Picture ' + n + ' "] img',
							);
							if (el?.naturalWidth) return [el.offsetWidth, p.display.findPicture(el)?.note.path];
							// The end moves as sections are drawn and turn out taller than guessed.
							if (atEnd) scroller.scrollTop = scroller.scrollHeight;
							// The main window is covered by now, which slows its timers down.
							await new Promise((r) => root.win.setTimeout(r, 50));
						}
						throw new Error("Missing picture " + n);
					}
					const scroller = root.querySelector<HTMLElement>(".markdown-reading-view .markdown-preview-view")!;
					const top = await read(0);
					const bottom = await read(99, true);
					p.display.refresh();
					scroller.scrollTop = 0;
					return [top, bottom, await read(0)];
				} finally {
					leaf.detach();
				}
			});
			expect(result).toEqual([
				[152, "Long.md"],
				[152, "Long.md"],
				[152, "Long.md"],
			]);
		});
});
