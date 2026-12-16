import { $, $$, browser, expect } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import {
	chooseMenuItem,
	createNote,
	createPicture,
	digest,
	menuItems,
	openEditor,
	openNote,
	openPictureMenu,
	openTab,
	paths,
	press,
	readNote,
	runs,
	shownPicture,
	withPlugin,
} from "../ui-helpers";

const size = (path: string) =>
	browser.executeObsidian(({ app }, target) => app.vault.getFileByPath(target)?.stat.size ?? 0, path);

async function imageSize(path: string): Promise<{ width: number; height: number }> {
	return browser.executeObsidian(async ({ app }, target) => {
		const bitmap = await createImageBitmap(new Blob([await app.vault.adapter.readBinary(target)]));
		return { width: bitmap.width, height: bitmap.height };
	}, path);
}

/** Gives an element a drop carrying real files, as a browser does for files from the computer. */
async function dropFiles(selector: string, names: string[]): Promise<void> {
	await browser.execute(
		async (target, fileNames) => {
			const transfer = new DataTransfer();
			for (const [index, name] of fileNames.entries()) {
				const canvas = document.createElement("canvas");
				canvas.width = canvas.height = 500;
				const context = canvas.getContext("2d")!;
				for (let i = 0; i < 300; i++) {
					context.fillStyle = `hsl(${(i * 37 + index * 90) % 360} 70% 50%)`;
					context.fillRect((i * 53) % 500, (i * 91) % 500, 60, 40);
				}
				const blob = await new Promise<Blob>((resolve) => canvas.toBlob((made) => resolve(made!)));
				transfer.items.add(new File([blob], name, { type: "image/png" }));
			}
			const element = document.querySelector(target)!;
			for (const type of ["dragenter", "dragover", "drop"]) {
				element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
			}
		},
		selector,
		names,
	);
}

async function finishRun(): Promise<void> {
	await $(".ims-headline").waitForDisplayed({ timeout: 120_000 });
}

describe("the station", () => {
	beforeEach(async () => {
		await obsidianPage.resetVault();
		await withPlugin(async (plugin) => {
			plugin.station.stop();
			while (plugin.station.busy) await new Promise((resolve) => window.setTimeout(resolve, 20));
			plugin.station.clear();
			plugin.settings.sizeRules = [];
			plugin.settings.optimizeOnAdd = false;
			await plugin.saveSettings();
			plugin.app.workspace.detachLeavesOfType("markdown");
		});
	});

	it("optimizes a folder, updates the notes and puts everything back", async () => {
		await createPicture("Media/a.png", 900, 600, 1);
		await createPicture("Media/Deep/b.png", 700, 500, 2);
		await createPicture("Elsewhere/c.png", 400, 300, 3);
		const note = "First ![[a.png|300]]\n\nthen ![[Media/Deep/b.png|The tower]] and ![[c.png]]\n";
		await createNote("Trip.md", note);
		const originals = [await digest("Media/a.png"), await digest("Media/Deep/b.png")];

		await withPlugin((plugin) => plugin.openOptimize(plugin.library.picturesUnder("Media", true)));
		await expect($$(".ims-row")).toBeElementsArrayOfSize(2);
		await $(".ims-verdict .ims-change").waitForDisplayed({ timeout: 60_000 });
		await press("Optimize 2 pictures");
		await finishRun();

		await expect($(".ims-headline")).toHaveText(expect.stringMatching(/^You saved/));
		const after = await paths();
		expect(after).toContain("Elsewhere/c.png");
		expect(after).not.toContain("Media/a.png");
		const changed = await readNote("Trip.md");
		expect(changed).toMatch(/!\[\[a\.(webp|avif)\|300\]\]/);
		expect(changed).toMatch(/!\[\[Media\/Deep\/b\.(webp|avif)\|The tower\]\]/);
		expect(changed).toContain("![[c.png]]");

		await press("Put everything back");
		await browser.waitUntil(async () => (await paths()).includes("Media/Deep/b.png"));
		await browser.waitUntil(async () => (await readNote("Trip.md")) === note);
		expect([await digest("Media/a.png"), await digest("Media/Deep/b.png")]).toEqual(originals);
		expect((await paths()).filter((path) => path.startsWith("Media/"))).toEqual([
			"Media/Deep/b.png",
			"Media/a.png",
		]);
	});

	it("takes pictures dropped from the computer and saves them smaller", async () => {
		await openTab("library");
		await dropFiles(".ims-station", ["boat.png", "harbor.png"]);
		await expect($(`.ims-tab[aria-selected="true"]`)).toHaveText("Optimize");
		await expect($$(".ims-row")).toBeElementsArrayOfSize(2);
		expect(await paths()).toEqual(["Start.md"]);
		await press("Optimize 2 pictures");
		await $(".ims-headline").waitForDisplayed({ timeout: 60_000 });
		await expect($(".ims-headline")).toHaveText(/^You saved /);
		expect(await paths()).toEqual(["Start.md", "boat.webp", "harbor.webp"]);
		expect(await $$(".ims-row-name").map((name) => name.getText())).toEqual(["boat.webp", "harbor.webp"]);
		await press("Put everything back");
		await browser.waitUntil(async () => !(await paths()).some((path) => path.endsWith(".webp")));
		expect(await paths()).toEqual(["Start.md", "boat.png", "harbor.png"]);
	});

	it("sizes a picture from its right-click menu in reading view", async () => {
		await createPicture("photo.png", 1600, 1200);
		await createNote("Look.md", "Words\n\n![[photo.png|At dusk]]\n");
		await openNote("Look.md");
		const picture = shownPicture();
		await picture.waitForDisplayed();
		const quarter = (await picture.getSize("width")) / 4;
		await openPictureMenu(picture);
		await chooseMenuItem("Picture size");
		await $(".ims-popover").waitForDisplayed();
		await press("Small", ".ims-popover");
		await browser.waitUntil(async () => Math.abs((await picture.getSize("width")) - quarter) < 2, {
			timeoutMsg: "the preview did not shrink the picture",
		});
		expect(await readNote("Look.md")).toContain("![[photo.png|At dusk]]");
		await press("Save", ".ims-popover");
		await browser.waitUntil(async () => (await readNote("Look.md")).includes("![[photo.png|At dusk|25%]]"));
		await browser.pause(300);
		expect(Math.abs((await shownPicture().getSize("width")) - quarter)).toBeLessThan(2);
	});

	it("keeps the size pop-up open while a unit is picked from its menu", async () => {
		await createPicture("photo.png", 1600, 1200);
		await createNote("Look.md", "![[photo.png]]\n");
		await openNote("Look.md");
		await shownPicture().waitForDisplayed();
		await openPictureMenu(shownPicture());
		await chooseMenuItem("Picture size");
		await press("Small", ".ims-popover");
		await $(".ims-popover .ims-picker").click();
		const pixels = $(`//*[contains(@class,"ims-menu-name") and text()="pixels"]`);
		await pixels.waitForDisplayed();
		await browser.pause(400);
		await pixels.click();
		await press("Save", ".ims-popover");
		await browser.waitUntil(async () => /!\[\[photo\.png\|600(px)?\]\]/.test(await readNote("Look.md")), {
			timeoutMsg: "the size in pixels was not written to the link",
		});
	});

	it("leaves a picture where its link puts it when only the size changes", async () => {
		await createPicture("Tall/tall.png", 600, 1800);
		await createNote("Look.md", "![[tall.png|right]]\n");
		await withPlugin(async (plugin) => {
			plugin.addSizeRule("Tall");
			const rule = plugin.settings.sizeRules.at(-1)!;
			rule.size = { height: { value: 20, unit: "vh" }, align: "center" };
			await plugin.saveSettings();
		});
		await openNote("Look.md");
		await shownPicture().waitForDisplayed();
		await openPictureMenu(shownPicture());
		await chooseMenuItem("Picture size");
		await $(".ims-popover").waitForDisplayed();
		await press("Medium", ".ims-popover");
		await press("Save", ".ims-popover");
		await browser.waitUntil(async () => (await readNote("Look.md")) === "![[tall.png|right|50%]]\n", {
			timeoutMsg: "the link was not written as expected",
		});
	});

	it("offers the picture menu in callouts and embedded notes, without zooming", async () => {
		await createPicture("photo.png", 400, 300);
		await createNote("Inner.md", "![[photo.png]]\n");
		await createNote("Outer.md", "Start\n\n> [!note] Look\n> ![[photo.png]]\n\n![[Inner]]\n\nEnd\n");
		for (const mode of ["source", "preview"] as const) {
			await openNote("Outer.md", mode);
			const view = mode === "source" ? ".markdown-source-view" : ".markdown-reading-view";
			for (const place of [".callout", ".markdown-embed"]) {
				await openPictureMenu($(`.workspace-leaf.mod-active ${view} ${place} img`));
				await $(".menu").waitForDisplayed();
				expect(await menuItems()).toEqual(expect.arrayContaining(["Picture size", "Edit picture"]));
				expect(await $(".lightbox").isExisting()).toBe(false);
				await browser.keys("Escape");
			}
		}
	});

	it("drops the size preview when the pop-up is closed", async () => {
		await createPicture("photo.png", 1600, 1200);
		await createNote("Look.md", "![[photo.png]]\n");
		await openNote("Look.md");
		const picture = shownPicture();
		await picture.waitForDisplayed();
		const before = await picture.getSize("height");
		await openPictureMenu(picture);
		await chooseMenuItem("Picture size");
		await press("Small", ".ims-popover");
		await browser.waitUntil(async () => (await picture.getSize("height")) < before);
		await browser.keys("Escape");
		await browser.waitUntil(async () => (await picture.getSize("height")) === before);
		expect(await readNote("Look.md")).toBe("![[photo.png]]\n");
	});

	it("shows a size only while the pointer is on it, then the size the folder gives", async () => {
		await createPicture("Small/photo.png", 200, 150);
		await createNote("Look.md", "![[photo.png]]\n");
		await withPlugin(async (plugin) => {
			plugin.addSizeRule("Small");
			plugin.settings.sizeRules.at(-1)!.size = { width: { value: 80, unit: "%" } };
			await plugin.saveSettings();
		});
		await openNote("Look.md");
		const width = () => shownPicture().getSize("width");
		const reaches = (wanted: number) =>
			browser.waitUntil(async () => (await width()) === wanted, {
				timeoutMsg: `the picture did not become ${wanted} pixels wide`,
			});
		await shownPicture().waitForDisplayed();
		await reaches(200);
		await openPictureMenu(shownPicture());
		await chooseMenuItem("Picture size");
		await $(".ims-popover").waitForDisplayed();
		const hover = (type: string) =>
			browser.execute((type) => {
				const button = document.querySelector('.ims-popover .ims-choice[data-value="small"]')!;
				button.dispatchEvent(new PointerEvent(type, { pointerType: "mouse" }));
			}, type);
		await hover("pointerenter");
		await browser.waitUntil(async () => (await width()) !== 200);
		await hover("pointerleave");
		await reaches(200);
		await press("Right", ".ims-popover");
		await reaches(200);
	});

	it("keeps the keyboard where it was after a choice in the sizes", async () => {
		await withPlugin((plugin) => plugin.addSizeRule(""));
		await openTab("sizes");
		const focused = () => browser.execute(() => document.activeElement?.textContent);
		await browser.execute(() => document.querySelector<HTMLElement>('.ims-choice[data-value="right"]')!.focus());
		await browser.keys("Enter");
		await expect($('.ims-choice[data-value="right"]')).toHaveAttribute("aria-pressed", "true");
		expect(await focused()).toBe("Right");
	});

	it("applies a folder size to a picture linked by name only", async () => {
		await createPicture("Media/Course/tall.png", 800, 2400);
		await createPicture("Media/other.png", 800, 2400, 5);
		await createNote("Lesson.md", "![[tall.png]]\n");
		await createNote("Plain.md", "![[other.png]]\n");
		await withPlugin((plugin) => plugin.addSizeRule("Media/Course"));
		await openTab("sizes");
		await expect($(".ims-reach summary")).toHaveText("Changes 1 picture", { wait: 10_000 });
		await openNote("Lesson.md");
		await shownPicture().waitForDisplayed();
		const limit = await browser.execute(() => window.innerHeight * 0.7);
		await browser.waitUntil(async () => Math.abs((await shownPicture().getSize("height")) - limit) < 2);
		await openNote("Plain.md");
		await shownPicture().waitForDisplayed();
		expect(await shownPicture().getSize("height")).toBeGreaterThan(limit * 1.5);
	});

	it("finds unused pictures and can bring back a deleted one", async () => {
		await createPicture("used.png", 300, 200, 1);
		await createPicture("spare.png", 300, 200, 2);
		await createNote("Note.md", "![[used.png]]\n");
		await openTab("library");
		const unused = $('.ims-choice[data-value="unused"]');
		await unused.waitForDisplayed();
		await browser.waitUntil(async () => (await unused.$(".ims-count").getText()) === "1");
		await unused.click();
		await expect($$(".ims-tile")).toBeElementsArrayOfSize(1);
		const tile = $(".ims-tile");
		await tile.moveTo();
		await tile.$(".ims-tile-tick").click();
		await press("Delete", ".ims-select-bar");
		await press("Delete", ".modal");
		await browser.waitUntil(async () => !(await paths()).includes("spare.png"));
		await openTab("history");
		await press("Put it back", ".ims-history");
		await browser.waitUntil(async () => (await paths()).includes("spare.png"));
	});

	it("merges duplicates and points every note at the one that stays", async () => {
		await createPicture("one.png", 300, 200, 9);
		await createPicture("Copies/two.png", 300, 200, 9);
		await createNote("A.md", "![[one.png]]\n");
		await createNote("B.md", "![[two.png|200]]\n");
		await openTab("library");
		const filter = $('.ims-choice[data-value="duplicates"]');
		await filter.waitForDisplayed({ timeout: 15_000 });
		await browser.waitUntil(async () => (await filter.$(".ims-count").getText()) === "1");
		await filter.click();
		const keep = $(
			`//*[contains(@class,"ims-tile") and @data-path="one.png"]//button[normalize-space()="Keep this one"]`,
		);
		await keep.waitForDisplayed();
		await keep.click();
		await browser.waitUntil(async () => !(await paths()).includes("Copies/two.png"));
		expect(await readNote("B.md")).toBe("![[one.png|200]]\n");
	});

	it("crops a picture and can undo it", async () => {
		await createPicture("shot.png", 800, 600);
		const before = await digest("shot.png");
		await openEditor("shot.png");
		await press("Square", ".ims-editor");
		await press("Save", ".ims-editor");
		await $(".ims-editor").waitForExist({ reverse: true, timeout: 30_000 });
		expect(await imageSize("shot.png")).toEqual({ width: 600, height: 600 });
		const [run] = await runs();
		expect(run?.action).toBe("edit");
		await withPlugin((plugin, id) => plugin.putBack(id), run!.id);
		expect(await digest("shot.png")).toBe(before);
	});

	it("covers up part of a picture for good, earlier versions included", async () => {
		await createPicture("photo.png", 800, 600);
		await withPlugin(async (plugin) => {
			const file = plugin.app.vault.getFileByPath("photo.png")!;
			await plugin.actions.rename([{ file, newPath: "secret.png" }]);
		});
		await openEditor("secret.png");
		await $('.ims-rail-tool[data-tool="cover"]').click();
		await $('.ims-swatch[aria-label="Black"]').click();
		const frame = $(".ims-editor-canvas");
		await browser
			.action("pointer")
			.move({ origin: frame, x: -80, y: -80 })
			.down()
			.move({ origin: frame, x: 80, y: 80, duration: 100 })
			.up()
			.perform();
		await press("Save", ".ims-editor");
		await press("Delete it", ".modal");
		await browser.waitUntil(
			() =>
				withPlugin(async (plugin) => {
					const runs = await plugin.history.runs();
					const versions = runs.flatMap(({ items }) => items).filter((i) => i.currentPath === "secret.png");
					return versions.length === 2 && versions.every(({ hasOriginal }) => !hasOriginal);
				}),
			{ timeoutMsg: "the uncovered picture is still stored" },
		);
		const middle = await browser.executeObsidian(async ({ app }) => {
			const bitmap = await createImageBitmap(new Blob([await app.vault.adapter.readBinary("secret.png")]));
			const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
			context.drawImage(bitmap, 0, 0);
			return Array.from(context.getImageData(bitmap.width / 2, bitmap.height / 2, 1, 1).data);
		});
		expect(middle).toEqual([17, 17, 17, 255]);
	});

	it("shrinks a pasted picture before saving it, while the person keeps typing", async () => {
		await withPlugin(async (plugin) => {
			plugin.settings.optimizeOnAdd = true;
			await plugin.saveSettings();
		});
		await createNote("Diary.md", "Today:\n");
		await openNote("Diary.md", "source");
		await browser.executeObsidian(async ({ app }) => {
			const editor = app.workspace.activeEditor!.editor!;
			editor.setCursor(editor.lastLine());
			const canvas = new OffscreenCanvas(700, 500);
			const context = canvas.getContext("2d")!;
			for (let i = 0; i < 300; i++) {
				context.fillStyle = `hsl(${(i * 31) % 360} 60% 50%)`;
				context.fillRect((i * 71) % 700, (i * 43) % 500, 70, 50);
			}
			const transfer = new DataTransfer();
			transfer.items.add(new File([await canvas.convertToBlob()], "image.png", { type: "image/png" }));
			const target = activeDocument.querySelector(".workspace-leaf.mod-active .cm-content")!;
			target.dispatchEvent(
				new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
			);
			editor.replaceRange("Earlier. ", { line: 0, ch: 0 });
		});
		const text = () => browser.executeObsidian(({ app }) => app.workspace.activeEditor!.editor!.getValue());
		await browser.waitUntil(async () => /!\[\[.*Pasted image \d{14}\.\w+\]\]/.test(await text()), {
			timeout: 60_000,
		});
		expect(await text()).toMatch(/^Earlier\. Today:\n!\[\[/);
		const added = (await paths()).find((path) => path.includes("Pasted image"))!;
		expect(await size(added)).toBeGreaterThan(0);
		expect(added).not.toMatch(/\.png$/);
	});

	it("replaces the selected words with a pasted picture", async () => {
		await withPlugin(async (plugin) => {
			plugin.settings.optimizeOnAdd = true;
			await plugin.saveSettings();
		});
		await createNote("Diary.md", "before words to replace after\n");
		await openNote("Diary.md", "source");
		const during = await browser.executeObsidian(async ({ app }) => {
			const editor = app.workspace.activeEditor!.editor!;
			editor.setSelection({ line: 0, ch: 7 }, { line: 0, ch: 23 });
			const transfer = new DataTransfer();
			const canvas = new OffscreenCanvas(60, 40);
			canvas.getContext("2d")!.fillRect(0, 0, 60, 40);
			transfer.items.add(new File([await canvas.convertToBlob()], "image.png", { type: "image/png" }));
			activeDocument
				.querySelector(".workspace-leaf.mod-active .cm-content")!
				.dispatchEvent(
					new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
				);
			return editor.getValue();
		});
		expect(during).toMatch(/^before words to replace%%adding 1 picture .*%% after\n$/);
		const text = () => browser.executeObsidian(({ app }) => app.workspace.activeEditor!.editor!.getValue());
		await browser.waitUntil(async () => !(await text()).includes("%%adding"));
		expect(await text()).toMatch(/^before !\[\[Pasted image \d{14}\.\w+\]\] after\n$/);
	});

	it("gives back the selected words when a pasted picture cannot be saved", async () => {
		await withPlugin(async (plugin) => {
			plugin.settings.optimizeOnAdd = true;
			await plugin.saveSettings();
		});
		await createNote("Diary.md", "before text to keep after\n");
		await openNote("Diary.md", "source");
		await browser.executeObsidian(async ({ app }) => {
			const { vault } = app;
			const { createBinary } = vault;
			// A full disk, for as long as this paste takes.
			vault.createBinary = () => Promise.reject(new Error("The disk is full."));
			(window as unknown as { restoreDisk(): void }).restoreDisk = () => void (vault.createBinary = createBinary);
			const editor = app.workspace.activeEditor!.editor!;
			editor.setSelection({ line: 0, ch: 7 }, { line: 0, ch: 19 });
			const transfer = new DataTransfer();
			const canvas = new OffscreenCanvas(60, 40);
			canvas.getContext("2d")!.fillRect(0, 0, 60, 40);
			transfer.items.add(new File([await canvas.convertToBlob()], "image.png", { type: "image/png" }));
			activeDocument
				.querySelector(".workspace-leaf.mod-active .cm-content")!
				.dispatchEvent(
					new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
				);
		});
		try {
			const text = () => browser.executeObsidian(({ app }) => app.workspace.activeEditor!.editor!.getValue());
			await browser.waitUntil(async () => !(await text()).includes("%%adding"));
			expect(await text()).toBe("before text to keep after\n");
		} finally {
			await browser.execute(() => (window as unknown as { restoreDisk(): void }).restoreDisk());
		}
	});

	it("renames a picture from the library and keeps its links", async () => {
		await createPicture("IMG_0001.png", 300, 200);
		await createNote("Garden.md", "![[IMG_0001.png|Roses]]\n");
		await openTab("library");
		await $(".ims-tile").click();
		await press("Rename", ".ims-side");
		await press("Note name and number", ".modal");
		await expect($(".ims-rename-row")).toHaveText(expect.stringContaining("Garden 1.png"));
		await press("Rename", ".modal");
		await browser.waitUntil(async () => (await readNote("Garden.md")) === "![[Garden 1.png|Roses]]\n");
		expect(await paths()).toContain("Garden 1.png");
	});

	it("numbers the pictures of each note from 1", async () => {
		for (const [index, name] of ["a", "b", "c"].entries()) await createPicture(`${name}.png`, 300, 200, index + 1);
		await createNote("Roses.md", "![[a.png]]\n![[c.png]]\n");
		await createNote("Tulips.md", "![[b.png]]\n");
		await openTab("library");
		await browser.waitUntil(async () => (await $$(".ims-tile").length) === 3);
		await $(".ims-tile").moveTo();
		await $(".ims-tile-tick").click();
		await press("Select all", ".ims-select-bar");
		await press("Rename", ".ims-select-bar");
		await expect($$(".ims-rename-row")).toBeElementsArrayOfSize(3);
		await press("Rename", ".modal");
		// The notes are written before the last picture has its new name.
		await browser.waitUntil(async () => (await paths()).filter((path) => / \d\.png$/.test(path)).length === 3);
		await browser.waitUntil(async () => (await readNote("Tulips.md")) === "![[Tulips 1.png]]\n");
		expect(await paths()).toEqual([
			"Roses 1.png",
			"Roses 2.png",
			"Roses.md",
			"Start.md",
			"Tulips 1.png",
			"Tulips.md",
		]);
	});

	it("remembers the station's choices only when asked", async () => {
		await createPicture("a.png", 300, 200);
		await withPlugin((plugin) => plugin.openOptimize(plugin.library.picturesUnder("", true)));
		await $('.ims-choice[data-value="every-pixel"]').click();
		expect(await withPlugin((plugin) => plugin.settings.recipe.detail)).toBe("balanced");
		await press("Use these choices every time");
		await browser.waitUntil(
			async () => (await withPlugin((plugin) => plugin.settings.recipe.detail)) === "every-pixel",
		);
		await withPlugin(async (plugin) => {
			plugin.settings.recipe = { ...plugin.settings.recipe, detail: "balanced" };
			await plugin.saveSettings();
		});
	});
});
