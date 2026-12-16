import { $, browser, expect } from "@wdio/globals";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
	chooseMenuItem,
	createNote,
	createPicture,
	menuItems,
	openEditor,
	openNote,
	openPictureMenu,
	openTab,
	paths,
	press,
	readNote,
	shownPicture,
	withPlugin,
} from "../ui-helpers";

/** Left half red and right half blue, so that size, colors and direction can all be told from the copy. */
const HALVES = (width: number, height: number) =>
	`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
	`<rect width="${width}" height="${height}" fill="#0000ff"/><rect width="${width / 2}" height="${height}" fill="#ff0000"/></svg>`;

const addFile = (path: string, bytes: Buffer) =>
	browser.executeObsidian(
		async ({ app }, target, data) => {
			await app.vault.createBinary(target, Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer);
		},
		path,
		bytes.toString("base64"),
	);

/** A PNG drawn by the browser, not by the plugin. */
const addHalves = (path: string, width: number, height: number) =>
	browser.executeObsidian(
		async ({ app }, target, w, h) => {
			const canvas = new OffscreenCanvas(w, h);
			const context = canvas.getContext("2d")!;
			context.fillStyle = "#0000ff";
			context.fillRect(0, 0, w, h);
			context.fillStyle = "#ff0000";
			context.fillRect(0, 0, w / 2, h);
			await app.vault.createBinary(target, await (await canvas.convertToBlob()).arrayBuffer());
		},
		path,
		width,
		height,
	);

const emptyClipboard = () => browser.execute(() => navigator.clipboard.writeText("nothing copied yet"));

type Copy = { size: [number, number]; left: number[]; right: number[]; top: number[]; bottom: number[] } | string;

/** What another app would get: the picture's size, and its color near the middle of each side. */
const clipboard = async (): Promise<Copy> =>
	await browser.execute(async () => {
		const [item] = await navigator.clipboard.read();
		if (!item?.types.includes("image/png")) return item ? (await item.getType("text/plain")).text() : "empty";
		const bitmap = await createImageBitmap(await item.getType("image/png"));
		const { width, height } = bitmap;
		const context = new OffscreenCanvas(width, height).getContext("2d")!;
		context.drawImage(bitmap, 0, 0);
		const at = (x: number, y: number) =>
			Array.from(context.getImageData(Math.floor(x * width), Math.floor(y * height), 1, 1).data);
		return {
			size: [width, height] as [number, number],
			left: at(0.1, 0.5),
			right: at(0.9, 0.5),
			top: at(0.5, 0.1),
			bottom: at(0.5, 0.9),
		};
	});

const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];

/** Does something that copies, and returns what arrived. The message means the clipboard has it. */
async function copied(how: () => Promise<unknown>): Promise<Copy> {
	await emptyClipboard();
	await browser.execute(() => document.querySelectorAll<HTMLElement>(".notice").forEach((each) => each.click()));
	await how();
	await $(`//*[contains(@class,"notice") and contains(.,"Copied. Paste it")]`).waitForExist({ timeout: 30_000 });
	return clipboard();
}

const viaMenu = (picture: ReturnType<typeof $>) =>
	copied(async () => {
		await picture.waitForDisplayed();
		await openPictureMenu(picture);
		await chooseMenuItem("Copy picture");
	});

const openFile = (path: string) =>
	browser.executeObsidian(async ({ app }, target) => {
		const leaf = app.workspace.getLeaf("tab");
		await leaf.openFile(app.vault.getFileByPath(target)!);
		app.workspace.setActiveLeaf(leaf, { focus: true });
	}, path);

const openViewer = async (path: string) => {
	await withPlugin((plugin, target) => plugin.view(plugin.app.vault.getFileByPath(target)!), path);
	await viewerShows(path);
};

const viewerShows = (path: string) =>
	browser.waitUntil(
		() =>
			browser.execute((name) => {
				const image = document.querySelector<HTMLImageElement>(".ims-stage-layer img");
				const title = document.querySelector(".ims-wide-modal .modal-title")?.textContent;
				return title === name && !!image?.naturalWidth && decodeURIComponent(image.src).includes(name);
			}, path.split("/").pop()!),
		{ timeout: 30_000, timeoutMsg: `the viewer does not show ${path}` },
	);

describe("copying pictures", () => {
	beforeEach(() => browser.reloadObsidian({ vault: "./tests/e2e/vault" }));

	it("copies all of a picture from every place that shows it", async () => {
		const whole = { size: [640, 400], left: RED, right: BLUE };
		await addHalves("photo.png", 640, 400);
		await createNote("Inner.md", "![[photo.png]]\n");
		// Small in the note, because the copy has to be the picture and not what is on screen.
		await createNote("Look.md", "![[photo.png|200]]\n\n> [!note] Look\n> ![[photo.png|200]]\n\n![[Inner]]\n");

		const note = ".workspace-leaf.mod-active .markdown-reading-view";
		await openNote("Look.md");
		for (const place of [".internal-embed", ".callout", ".markdown-embed"])
			expect([place, await viaMenu($(`${note} ${place} img`))]).toEqual([place, expect.objectContaining(whole)]);

		await shownPicture().click();
		const zoomed = $(".lightbox img");
		await zoomed.waitForDisplayed();
		expect(await viaMenu(zoomed)).toMatchObject(whole);
		await browser.keys("Escape");

		await openNote("Look.md", "source");
		const editing = $(".workspace-leaf.mod-active .markdown-source-view .internal-embed img");
		expect(await viaMenu(editing)).toMatchObject(whole);

		await openFile("photo.png");
		const tab = $('.workspace-leaf.mod-active [data-type="image"] img');
		expect(await viaMenu(tab)).toMatchObject(whole);
		// Everything else the station offers is in that menu too.
		await openPictureMenu(tab);
		await $(".menu").waitForDisplayed();
		expect(await menuItems()).toEqual(
			expect.arrayContaining(["Edit picture", "Convert picture", "Save a copy as"]),
		);
		await browser.keys("Escape");
		expect(
			await copied(() =>
				browser.executeObsidian(({ app }) => {
					(
						app as never as { commands: { executeCommandById(id: string): void } }
					).commands.executeCommandById("image-station:copy-picture");
				}),
			),
		).toMatchObject(whole);

		await openTab("library");
		expect(await viaMenu($(".ims-tile"))).toMatchObject(whole);
		expect(await copied(() => press("Copy", ".ims-side-buttons"))).toMatchObject(whole);

		await openViewer("photo.png");
		expect(await copied(() => press("Copy", ".ims-view-bar"))).toMatchObject(whole);
		expect(await viaMenu($(".ims-wide-modal .ims-stage"))).toMatchObject(whole);
		expect(await paths()).not.toContain("photo 1.png");
	});

	it("offers everything for a picture whose name Obsidian would cut short", async () => {
		await addHalves("shot #1.png", 640, 400);
		await openFile("shot #1.png");
		const tab = $('.workspace-leaf.mod-active [data-type="image"] img');
		expect(await viaMenu(tab)).toMatchObject({ size: [640, 400], left: RED, right: BLUE });
		await openPictureMenu(tab);
		await $(".menu").waitForDisplayed();
		const offered = await menuItems();
		expect(offered).toEqual(expect.arrayContaining(["Edit picture", "Convert picture"]));
		expect(offered.filter((item) => item === "Copy picture")).toHaveLength(1);
	});

	it("copies a picture on a canvas", async () => {
		await addHalves("photo.png", 640, 400);
		await browser.executeObsidian(({ app }) =>
			app.vault
				.create(
					"Board.canvas",
					JSON.stringify({
						nodes: [{ id: "a", type: "file", file: "photo.png", x: 0, y: 0, width: 640, height: 400 }],
						edges: [],
					}),
				)
				.then(() => undefined),
		);
		await openFile("Board.canvas");
		expect(await viaMenu($(".workspace-leaf.mod-active .canvas-node"))).toMatchObject({
			size: [640, 400],
			left: RED,
			right: BLUE,
		});
	});

	it("turns a photo the right way up, opens types other apps cannot, and keeps drawings sharp", async () => {
		// 80 by 50 pixels in the file, with a note that says to turn it: red is on top when it is shown.
		await addFile("turned.jpg", readFileSync("tests/fixtures/engine/oriented.jpg"));
		await addFile("phone.heic", readFileSync("tests/fixtures/engine/sample.heic"));
		await browser.executeObsidian(
			async ({ app }, small, large) => {
				await app.vault.create("icon.svg", small);
				await app.vault.create("poster.svg", large);
			},
			HALVES(24, 12),
			HALVES(3000, 1000),
		);
		await openTab("library");
		const copyOf = (name: string) => viaMenu($(`.ims-tile[data-path="${name}"]`));

		const turned = await copyOf("turned.jpg");
		expect(turned).toMatchObject({ size: [50, 80] });
		if (typeof turned === "string") throw new Error(turned);
		expect(turned.top[0]! - turned.top[2]!).toBeGreaterThan(150);
		expect(turned.bottom[2]! - turned.bottom[0]!).toBeGreaterThan(150);

		expect(await copyOf("phone.heic")).toMatchObject({ size: [96, 64] });
		expect(await copyOf("icon.svg")).toMatchObject({ size: [2048, 1024], left: RED, right: BLUE });
		const edge = await browser.execute(async () => {
			const [item] = await navigator.clipboard.read();
			const bitmap = await createImageBitmap(await item!.getType("image/png"));
			const context = new OffscreenCanvas(2048, 1024).getContext("2d")!;
			context.drawImage(bitmap, 0, 0);
			return [1022, 1025].map((x) => Array.from(context.getImageData(x, 512, 1, 1).data));
		});
		// Pixels that were scaled up would fade from one color into the other over more than eighty of them.
		expect(edge).toEqual([RED, BLUE]);
		expect(await copyOf("poster.svg")).toMatchObject({ size: [3000, 1000], left: RED, right: BLUE });
	});

	it("says why a picture cannot be copied, and leaves the clipboard alone", async () => {
		await addFile("broken.png", Buffer.from("this is not a picture"));
		await openTab("library");
		await emptyClipboard();
		await openPictureMenu($('.ims-tile[data-path="broken.png"]'));
		await chooseMenuItem("Copy picture");
		await expect($(".notice*=not a recognized picture")).toBeDisplayed();
		expect(await clipboard()).toBe("nothing copied yet");
	});

	describe("that are not in the vault", () => {
		let server: Server;
		let site = "";
		let served = 0;
		before(async () => {
			const bytes = readFileSync("tests/fixtures/engine/sample.png");
			// Like most websites, it does not say that others may read its pictures.
			server = createServer((_, response) => {
				served++;
				response.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(bytes);
			});
			await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
			site = `http://127.0.0.1:${(server.address() as AddressInfo).port}/gradient.png`;
		});
		after(() => server.close());

		it("copies one from a website, one written into the note, and one another plugin draws", async () => {
			const data = `data:image/svg+xml;base64,${Buffer.from(HALVES(90, 60)).toString("base64")}`;
			await createNote("Drawing.md", "A file that a plugin shows as a picture.\n");
			await createNote("Look.md", `![web](${site})\n\n![data](${data})\n\n![[Drawing.md]]\n`);
			await openNote("Look.md");
			const view = ".workspace-leaf.mod-active .markdown-reading-view";
			await $(`${view} img[alt="web"]`).waitForDisplayed();
			const before = await paths();

			const shown = served;
			expect(await viaMenu($(`${view} img[alt="web"]`))).toMatchObject({ size: [96, 64] });
			expect(served).toBeGreaterThan(shown);
			expect(await viaMenu($(`${view} img[alt="data"]`))).toMatchObject({
				size: [90, 60],
				left: RED,
				right: BLUE,
			});

			// Excalidraw puts a picture of its own making where the note would be.
			await browser.execute((selector) => {
				const embed = document.querySelector(`${selector} .internal-embed[src="Drawing.md"]`)!;
				const canvas = document.createElement("canvas");
				canvas.width = 300;
				canvas.height = 120;
				const context = canvas.getContext("2d")!;
				context.fillStyle = "#ff0000";
				context.fillRect(0, 0, 300, 120);
				return new Promise<void>((resolve) =>
					canvas.toBlob((blob) => {
						const image = createEl("img", { cls: "drawn" });
						image.onload = () => resolve();
						image.src = URL.createObjectURL(blob!);
						embed.className = "internal-embed image-embed";
						embed.replaceChildren(image);
					}),
				);
			}, view);
			expect(await viaMenu($(`${view} img.drawn`))).toMatchObject({ size: [300, 120], left: RED, right: RED });
			expect(await paths()).toEqual(before);
		});

		it("copies a drawing another plugin shows as shapes, in a note you read and one you edit", async () => {
			await browser.executeObsidian(
				async ({ app, obsidian }, drawing) => {
					const { embedRegistry } = app as never as {
						embedRegistry: {
							registerExtension(
								type: string,
								show: (place: { containerEl: HTMLElement }) => unknown,
							): void;
						};
					};
					embedRegistry.registerExtension("drawing", ({ containerEl }) =>
						Object.assign(new obsidian.Component(), {
							loadFile: () => {
								const shapes = new DOMParser().parseFromString(
									drawing,
									"image/svg+xml",
								).documentElement;
								shapes.classList.add("drawn");
								containerEl.classList.add("media-embed", "image-embed");
								containerEl.replaceChildren(shapes);
							},
						}),
					);
					await app.vault.create("Plan.drawing", "");
				},
				HALVES(300, 120),
			);
			await createNote("Look.md", "![[Plan.drawing]]\n\nThe end\n");
			for (const mode of ["preview", "source"] as const) {
				await openNote("Look.md", mode);
				const view = `.workspace-leaf.mod-active .markdown-${mode === "source" ? "source" : "reading"}-view`;
				expect([mode, await viaMenu($(`${view} svg.drawn`))]).toEqual([
					mode,
					expect.objectContaining({ size: [2048, 819], left: RED, right: BLUE }),
				]);
			}
		});
	});

	it("never shows one picture while the buttons are about the next", async () => {
		await createPicture("Trip/a.png", 900, 600, 1);
		await browser.executeObsidian(({ app }) => app.vault.createFolder("Trip").catch(() => undefined));
		// This type has to be opened by the plugin first, which takes a while.
		await addFile("Trip/b.heic", readFileSync("tests/fixtures/engine/sample.heic"));
		await openViewer("Trip/a.png");
		const right = await browser.execute(() => {
			const next = [...document.querySelectorAll<HTMLElement>(".ims-view-bar button")];
			next.find((each) => each.textContent === "Next")!.click();
			return [
				document.querySelector(".ims-wide-modal .modal-title")!.textContent,
				document.querySelector(".ims-stage-layer img")!.getAttribute("src"),
			];
		});
		expect(right).toEqual(["b.heic", null]);
		await $(".ims-wide-modal .ims-stage:not(.is-empty)").waitForExist({ timeout: 30_000 });
		expect(await copied(() => press("Copy", ".ims-view-bar"))).toMatchObject({ size: [96, 64] });
	});

	it("converts in the viewer, stays on the picture, and goes back with it", async () => {
		await createPicture("Trip/a.png", 900, 600, 1);
		await createPicture("Trip/b.png", 900, 600, 2);
		await createPicture("Trip/c.png", 900, 600, 3);
		// The new picture cannot have this name, so finding it by name would go wrong.
		await createPicture("Trip/b.webp", 90, 60, 4);
		await createNote("Day.md", "![[b.png]]\n");
		await openViewer("Trip/b.png");

		await press("Convert", ".ims-view-bar");
		await $(".menu").waitForDisplayed();
		const offered = await menuItems();
		expect(offered).toEqual(expect.arrayContaining(["To WebP", "To AVIF", "To JPEG", "Save a copy as PDF"]));
		expect(offered).not.toContain("To PNG");
		await chooseMenuItem("To WebP");
		await viewerShows("Trip/b 1.webp");
		expect(await readNote("Day.md")).toBe("![[b 1.webp]]\n");
		expect(await copied(() => press("Copy", ".ims-view-bar"))).toMatchObject({ size: [900, 600] });

		// Looking at another picture in between must not make it lose track.
		const start = (await paths()).filter((path) => path.startsWith("Trip/"));
		await press("Next", ".ims-view-bar");
		await viewerShows(start[(start.indexOf("Trip/b 1.webp") + 1) % start.length]!);
		await press("Previous", ".ims-view-bar");
		await viewerShows("Trip/b 1.webp");

		// The message with the way back may have been clicked away by then, so this uses what its button uses.
		await withPlugin(async (plugin) => plugin.putBack((await plugin.history.runs())[0]!.id));
		await viewerShows("Trip/b.png");
		expect(await readNote("Day.md")).toBe("![[b.png]]\n");
		expect(await copied(() => press("Copy", ".ims-view-bar"))).toMatchObject({ size: [900, 600] });

		await openPictureMenu($(".ims-wide-modal .ims-stage"));
		await $(".menu").waitForDisplayed();
		expect(await menuItems()).not.toContain("View picture");
		await chooseMenuItem("Optimize picture");
		await browser.waitUntil(async () => !(await paths()).includes("Trip/b.png"), { timeout: 30_000 });
		const now = (await paths()).find((path) => /^Trip\/b 1\./.test(path))!;
		await viewerShows(now);
		await press("Next", ".ims-view-bar");
		const after = (await paths()).filter((path) => path.startsWith("Trip/"));
		await viewerShows(after[(after.indexOf(now) + 1) % after.length]!);
	});

	it("copies the edited picture from the editor, and saves nothing", async () => {
		await addHalves("photo.png", 640, 400);
		await openEditor("photo.png");
		const before = await paths();
		await press("Right", ".ims-editor-panel");
		const turned = { size: [400, 640], top: RED, bottom: BLUE };
		expect(await copied(() => press("Copy", ".ims-editor-footer"))).toMatchObject(turned);
		if (!(await browser.executeObsidian(({ obsidian }) => obsidian.Platform.isPhone)))
			expect(await viaMenu($(".ims-editor-board"))).toMatchObject(turned);
		// Obsidian sends this on an iPhone when a finger is held still, which may be the start of a drawing.
		await browser.execute(() =>
			document
				.querySelector(".ims-editor-board")!
				.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
		);
		expect(await menuItems()).toEqual([]);
		expect(await paths()).toEqual(before);
	});
});
