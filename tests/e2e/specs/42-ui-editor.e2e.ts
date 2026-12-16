import { $, $$, browser, expect } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import {
	chooseMenuItem,
	createNote,
	digest,
	loudTheme,
	openEditor,
	paths,
	press,
	readNote,
	withPlugin,
} from "../ui-helpers";

type Rect = [color: string, x: number, y: number, width: number, height: number];
type Spot = [x: number, y: number];

/** A picture made of plain rectangles, so that every pixel of the result can be predicted. */
const paint = (path: string, width: number, height: number, rects: Rect[]) =>
	browser.executeObsidian(
		async ({ app }, target, w, h, all) => {
			const canvas = new OffscreenCanvas(w, h);
			const context = canvas.getContext("2d")!;
			for (const [color, ...rect] of all) {
				context.fillStyle = color;
				context.fillRect(...rect);
			}
			const blob = await canvas.convertToBlob({ type: "image/png" });
			await app.vault.createBinary(target, await blob.arrayBuffer());
		},
		path,
		width,
		height,
		rects,
	);

/** Size and some pixels of a saved picture, as the browser shows them. */
const look = (path: string, spots: Spot[] = []) =>
	browser.executeObsidian(
		async ({ app }, target, at) => {
			const bitmap = await createImageBitmap(new Blob([await app.vault.adapter.readBinary(target)]));
			const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
			context.drawImage(bitmap, 0, 0);
			const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
			let clear = 0;
			let red = 0;
			const ink = { left: bitmap.width, top: bitmap.height, right: 0, bottom: 0 };
			for (let i = 0; i < data.length; i += 4) {
				if (data[i + 3]! < 255) clear++;
				if (data[i]! > data[i + 1]! + 40 && data[i]! > data[i + 2]! + 40) red++;
				if (data[i]! + data[i + 1]! + data[i + 2]! > 380) continue;
				const x = (i / 4) % bitmap.width;
				const y = Math.floor(i / 4 / bitmap.width);
				ink.left = Math.min(ink.left, x);
				ink.right = Math.max(ink.right, x);
				ink.top = Math.min(ink.top, y);
				ink.bottom = Math.max(ink.bottom, y);
			}
			return {
				size: [bitmap.width, bitmap.height],
				pixels: at.map(([x, y]) => Array.from(context.getImageData(x, y, 1, 1).data)),
				clear,
				red,
				/** The box around everything dark. */
				ink,
			};
		},
		path,
		spots,
	);

const tool = (name: string) => $(`.ims-rail-tool[data-tool="${name}"]`).click();
const choose = (value: string) => $(`.ims-editor-panel .ims-choice[data-value="${value}"]`).click();
const swatch = (name: string) => $(`.ims-editor-panel .ims-swatch[aria-label="${name}"]`).click();

/** Moves a slider the way a person does: some steps on the way, then letting go. */
const slide = (name: string, value: number) =>
	browser.execute(
		(label, to) => {
			const bar = document.querySelector<HTMLInputElement>(`.ims-editor-panel input[aria-label="${label}"]`)!;
			for (const step of [to / 2, to]) {
				bar.value = String(step);
				bar.dispatchEvent(new Event("input", { bubbles: true }));
			}
			bar.dispatchEvent(new Event("change", { bubbles: true }));
		},
		name,
		value,
	);

/** The picture is drawn on the next frame, and a click there has to find it. */
const drawn = () =>
	browser.execute(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** Points are parts of what is on screen: 0, 0 is its top left corner and 1, 1 its bottom right one. */
async function stroke(...points: Spot[]): Promise<void> {
	await drawn();
	const origin = $(".ims-editor-canvas");
	const { width, height } = await origin.getSize();
	const spots = points.map(([x, y]) => ({
		origin,
		x: Math.round((x - 0.5) * width),
		y: Math.round((y - 0.5) * height),
	}));
	const [first, ...rest] = spots;
	const action = browser.action("pointer").move(first!).down();
	for (const spot of rest) action.move({ ...spot, duration: 60 });
	await action.up().perform();
}

/** The box for words takes the keyboard a moment after it appears. */
const typing = () => browser.waitUntil(() => $(".ims-editor-text").isFocused());

async function save(button = "Save"): Promise<void> {
	await press(button, ".ims-editor");
	await $(".ims-editor").waitForExist({ reverse: true, timeout: 30_000 });
}

const WHITE = [255, 255, 255, 255];
const BLACK = [17, 17, 17, 255];
const isRed = ([r, g, b]: number[] = []) => r! > 200 && g! < 100 && b! < 100;

describe("editing a picture", () => {
	beforeEach(() => obsidianPage.resetVault());
	afterEach(async () => {
		await browser.execute(() =>
			document.querySelectorAll<HTMLElement>(".modal-container").forEach((modal) => modal.remove()),
		);
	});

	it("draws what was drawn on screen, in the same place, and leaves the rest alone", async () => {
		await paint("page.png", 800, 600, [["#ffffff", 0, 0, 800, 600]]);
		await openEditor("page.png");
		await tool("arrow");
		await stroke([0.25, 0.5], [0.75, 0.5]);
		await tool("shape");
		await choose("solid");
		await swatch("Black");
		await stroke([0.5, 0.75], [0.75, 1]);
		await save();
		const { size, pixels } = await look("page.png", [
			[400, 300],
			[500, 525],
			[400, 200],
			[150, 300],
		]);
		expect(size).toEqual([800, 600]);
		expect(isRed(pixels[0])).toBe(true);
		expect(pixels.slice(1)).toEqual([BLACK, WHITE, WHITE]);
	});

	it("takes back, repeats, moves and removes what was drawn", async () => {
		await paint("page.png", 800, 600, [["#ffffff", 0, 0, 800, 600]]);
		await openEditor("page.png");
		await tool("cover");
		await swatch("Black");
		await stroke([0.1, 0.1], [0.3, 0.3]);
		await stroke([0.6, 0.6], [0.8, 0.8]);
		await browser.keys(["Control", "z"]);
		await browser.keys(["Control", "z"]);
		await browser.keys(["Control", "y"]);
		// The first one is left. It is dragged to the right, copied, and the copy is thrown away.
		await tool("move");
		await stroke([0.2, 0.2], [0.5, 0.2]);
		await browser.keys(["Control", "d"]);
		await browser.keys("Delete");
		await save();
		const { pixels, ink } = await look("page.png", [
			[160, 120],
			[400, 120],
			[560, 420],
		]);
		expect(pixels).toEqual([WHITE, BLACK, WHITE]);
		expect(Math.abs(ink.right - ink.left - 160)).toBeLessThan(6);
	});

	it("straightens without leaving empty corners", async () => {
		await paint("horizon.png", 800, 600, [
			["#dddddd", 0, 0, 800, 600],
			["#111111", 0, 300, 800, 300],
		]);
		await openEditor("horizon.png");
		await slide("Tilt", 10);
		await save();
		const { size, clear, pixels } = await look("horizon.png", [
			[2, 2],
			[300, 450],
		]);
		expect(clear).toBe(0);
		expect(size[0]).toBeLessThan(760);
		expect(Math.abs(size[0]! / size[1]! - 4 / 3)).toBeLessThan(0.01);
		expect(pixels).toEqual([[221, 221, 221, 255], BLACK]);
	});

	it("goes on hiding all of what was covered when the picture is straightened afterwards", async () => {
		await paint("a.png", 800, 600, [
			["#ffffff", 0, 0, 800, 600],
			["#e00000", 200, 290, 400, 20],
		]);
		expect((await look("a.png")).red).toBe(8000);
		await openEditor("a.png");
		await tool("cover");
		await choose("solid");
		await swatch("Black");
		await stroke([0.24, 0.47], [0.76, 0.53]);
		await tool("crop");
		await slide("Tilt", 10);
		await save();
		const { red, ink } = await look("a.png");
		expect(red).toBe(0);
		// It leans with the picture: 416 by 36 at 10 degrees is about 416 by 108.
		expect(ink.right - ink.left).toBeGreaterThan(400);
		expect(Math.abs(ink.bottom - ink.top - 108)).toBeLessThan(6);
	});

	it("covers something up without a mouse", async () => {
		await paint("a.png", 800, 600, [
			["#ffffff", 0, 0, 800, 600],
			["#e00000", 420, 310, 60, 30],
		]);
		await openEditor("a.png");
		await tool("cover");
		await swatch("Black");
		await browser.keys("h");
		await browser.keys("ArrowRight");
		await expect($(".ims-editor-cross")).toBeDisplayed();
		await browser.keys("Enter");
		await expect($(".ims-editor-spoken")).toHaveText(expect.stringContaining("Cover up"));
		await browser.keys(["Alt", "Shift", "ArrowRight"]);
		await browser.keys(["Alt", "ArrowDown"]);
		const said = await $(".ims-editor-spoken").getProperty("textContent");
		const [width, height, left, top] = String(said).match(/\d+/g)!.map(Number) as [number, number, number, number];
		// Done with it, and with the Move tool back to it.
		await browser.keys("Enter");
		await expect($(".ims-mark-box")).not.toBeDisplayed();
		await browser.keys("v");
		await browser.keys("Enter");
		await expect($(".ims-mark-box")).toBeDisplayed();
		await save();
		expect((await look("a.png")).red).toBe(0);
		const { ink } = await look("a.png");
		for (const [found, wanted] of [
			[ink.left, left],
			[ink.top, top],
			[ink.right + 1 - ink.left, width],
			[ink.bottom + 1 - ink.top, height],
		] as const)
			expect(Math.abs(found - wanted)).toBeLessThanOrEqual(1);
	});

	it("saves the type that was chosen when Save was pressed", async () => {
		await paint("a.png", 80, 60, [["#ffffff", 0, 0, 80, 60]]);
		await openEditor("a.png");
		await withPlugin((plugin) => {
			const { engine } = plugin;
			const encode = engine.encode.bind(engine);
			const gate = new Promise<void>((open) => Object.assign(window, { openGate: open }));
			engine.encode = async (...args) => {
				engine.encode = encode;
				const bytes = await encode(...args);
				await gate;
				return bytes;
			};
		});
		await press("Right", ".ims-editor-panel");
		await press("Save", ".ims-editor");
		await expect($(".ims-editor-message")).toHaveText("Saving");
		expect(await $(".ims-editor .modal-content").getProperty("inert")).toBe(true);
		await browser.execute(() => document.querySelector<HTMLElement>(".ims-editor-footer .ims-picker")!.click());
		await chooseMenuItem("WebP");
		await browser.execute(() => (window as unknown as { openGate(): void }).openGate());
		await $(".ims-editor").waitForExist({ reverse: true });
		expect((await paths()).filter((path) => path.startsWith("a."))).toEqual(["a.png"]);
		expect((await look("a.png")).size).toEqual([60, 80]);
	});

	it("shows its colors and the chosen tool under a theme that paints every button alike", async () => {
		await paint("a.png", 80, 60, [["#ffffff", 0, 0, 80, 60]]);
		await loudTheme(true);
		try {
			await openEditor("a.png");
			await tool("arrow");
			const { swatches, tools, moving } = await browser.execute(() => {
				const fills = (selector: string) =>
					Array.from(document.querySelectorAll(selector), (each) => getComputedStyle(each).backgroundColor);
				return {
					swatches: fills(".ims-swatch"),
					tools: [...fills(".ims-rail-tool.is-chosen"), ...fills(".ims-rail-tool:not(.is-chosen)")],
					moving: Array.from(
						document.querySelectorAll(".ims-swatch, .ims-rail-tool"),
						(each) => getComputedStyle(each).animationName,
					).filter((name) => name !== "none"),
				};
			});
			expect(new Set(swatches).size).toBe(9);
			expect(tools.slice(1)).not.toContain(tools[0]);
			expect(moving).toEqual([]);
		} finally {
			await loudTheme(false);
		}
	});

	it("keeps words upright and where they were typed on a turned picture", async () => {
		await paint("page.png", 800, 600, [["#ffffff", 0, 0, 800, 600]]);
		await openEditor("page.png");
		await press("Right", ".ims-editor-panel");
		await tool("text");
		await swatch("Black");
		await stroke([0.1, 0.5]);
		await typing();
		await browser.keys("A long line".split(""));
		await browser.keys(["Control", "Enter"]);
		await save();
		const { size, ink } = await look("page.png");
		expect(size).toEqual([600, 800]);
		expect(ink.right - ink.left).toBeGreaterThan(3 * (ink.bottom - ink.top));
		expect(ink.left).toBeGreaterThan(50);
		expect(ink.left).toBeLessThan(80);
		expect(ink.top).toBeGreaterThan(390);
	});

	it("numbers steps by itself and lets words be changed later", async () => {
		await paint("page.png", 800, 600, [["#ffffff", 0, 0, 800, 600]]);
		await openEditor("page.png");
		await tool("step");
		await swatch("Red");
		await stroke([0.2, 0.2]);
		await stroke([0.8, 0.2]);
		await tool("text");
		await swatch("Black");
		await stroke([0.2, 0.6]);
		await typing();
		await browser.keys("Hi".split(""));
		await tool("move");
		await drawn();
		const origin = $(".ims-editor-canvas");
		const { width, height } = await origin.getSize();
		const spot = { origin, x: Math.round(-0.29 * width), y: Math.round(0.13 * height) };
		await browser.action("pointer").move(spot).down().up().pause(30).down().up().perform();
		await typing();
		expect(await $(".ims-editor-text").getValue()).toBe("Hi");
		await browser.keys(["Control", "a"]);
		await browser.keys("Much longer words".split(""));
		await save();
		const { pixels, ink } = await look("page.png", [
			[148, 120],
			[628, 120],
		]);
		expect(pixels.every(isRed)).toBe(true);
		expect(ink.right - ink.left).toBeGreaterThan(250);
	});

	it("makes a background clear and keeps what touches nothing of it", async () => {
		await paint("logo.png", 400, 400, [
			["#fafafa", 0, 0, 400, 400],
			["#0055cc", 100, 100, 200, 200],
			["#fafafa", 175, 175, 50, 50],
		]);
		await openEditor("logo.png");
		await tool("background");
		await stroke([0.05, 0.05]);
		await save();
		const { pixels } = await look("logo.png", [
			[10, 10],
			[390, 200],
			[130, 130],
			[200, 200],
		]);
		expect(pixels.map((pixel) => pixel[3])).toEqual([0, 0, 255, 255]);
		expect(pixels[2]).toEqual([0, 85, 204, 255]);
	});

	it("saves a look the way it was shown", async () => {
		await paint("colors.png", 400, 300, [
			["#cc3322", 0, 0, 200, 300],
			["#2233cc", 200, 0, 200, 300],
		]);
		await openEditor("colors.png");
		await tool("light");
		await $(`//button[contains(@class,"ims-look") and normalize-space()="Black and white"]`).click();
		await save();
		const { pixels } = await look("colors.png", [
			[100, 150],
			[300, 150],
		]);
		for (const [r, g, b] of pixels) expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!)).toBeLessThan(3);
		expect(pixels[0]![0]).toBeGreaterThan(pixels[1]![0]! + 10);
	});

	it("blurs only what was covered", async () => {
		const stripes = Array.from({ length: 100 }, (_, i): Rect => ["#111111", i * 8, 0, 4, 600]);
		await paint("stripes.png", 800, 600, [["#ffffff", 0, 0, 800, 600], ...stripes]);
		await openEditor("stripes.png");
		await tool("cover");
		await choose("blur");
		await stroke([0.25, 0.25], [0.75, 0.75]);
		await save();
		const across = (y: number) => Array.from({ length: 16 }, (_, i): Spot => [392 + i, y]);
		const { pixels } = await look("stripes.png", [...across(300), ...across(50)]);
		const spread = (some: number[][]) => Math.max(...some.map(([r]) => r!)) - Math.min(...some.map(([r]) => r!));
		expect(spread(pixels.slice(0, 16))).toBeLessThan(40);
		expect(spread(pixels.slice(16))).toBe(238);
	});

	it("darkens everything around the spotlights, not where they overlap and not what is clear", async () => {
		await paint("page.png", 800, 600, [["#ffffff", 0, 0, 800, 500]]);
		await openEditor("page.png");
		await tool("shape");
		await choose("ellipse");
		await choose("spotlight");
		await stroke([0.1, 0.1], [0.5, 0.5]);
		await stroke([0.7, 0.1], [0.3, 0.5]);
		await save();
		const { pixels } = await look("page.png", [
			[160, 180],
			[320, 180],
			[480, 180],
			[320, 480],
			[85, 65],
			[400, 560],
		]);
		const dark = [102, 102, 102, 255];
		expect(pixels.slice(0, 3)).toEqual([WHITE, WHITE, WHITE]);
		expect(pixels.slice(3, 5)).toEqual([dark, dark]);
		expect(pixels[5]![3]).toBe(0);
	});

	it("puts a border around a picture, saves it as another type, and notes follow", async () => {
		await paint("shot.png", 1000, 500, [["#ffffff", 0, 0, 1000, 500]]);
		await createNote("A.md", "![[shot.png]]\n");
		await openEditor("shot.png");
		await tool("border");
		await slide("Border", 10);
		await slide("Round corners", 20);
		await swatch("Blue");
		const type = $(".ims-editor-save-as .ims-picker");
		await type.click();
		await chooseMenuItem("WebP");
		await expect(type).toHaveText("WebP");
		await save();
		expect(await paths()).toContain("shot.webp");
		expect(await readNote("A.md")).toBe("![[shot.webp]]\n");
		const { size, pixels } = await look("shot.webp", [
			[5, 5],
			[104, 104],
			[600, 350],
		]);
		expect(size).toEqual([1200, 700]);
		for (const [r, g, b] of pixels.slice(0, 2)) {
			expect(r).toBeLessThan(20);
			expect(Math.abs(g! - 145)).toBeLessThan(12);
			expect(b).toBeGreaterThan(240);
		}
		expect(Math.min(...pixels[2]!)).toBeGreaterThan(250);
	});

	it("zooms in to work on a detail, and what is drawn there lands there", async () => {
		await paint("map.png", 2000, 1500, [["#ffffff", 0, 0, 2000, 1500]]);
		await openEditor("map.png");
		await tool("cover");
		await choose("solid");
		await swatch("Black");
		for (let i = 0; i < 5; i++) await $('.ims-editor-bar [aria-label^="Zoom in"]').click();
		await browser.pause(100);
		// In the middle of the view, whatever part of the picture the canvas holds now.
		const origin = $(".ims-editor-board");
		await browser
			.action("pointer")
			.move({ origin, x: -50, y: -40 })
			.down()
			.move({ origin, x: 50, y: 40, duration: 100 })
			.up()
			.perform();
		await save();
		const { ink } = await look("map.png");
		expect(Math.abs((ink.left + ink.right) / 2 - 1000)).toBeLessThan(4);
		expect(Math.abs((ink.top + ink.bottom) / 2 - 750)).toBeLessThan(4);
		expect(ink.right - ink.left).toBeLessThan(100);
	});

	it("cannot lose the picture off the board, however far it is moved", async () => {
		await paint("plain.png", 800, 600, [["#ffffff", 0, 0, 800, 600]]);
		await openEditor("plain.png");
		await tool("move");
		for (let i = 0; i < 4; i++) await stroke([0.2, 0.2], [0.98, 0.98]);
		const overlap = await browser.execute(() => {
			const board = document.querySelector(".ims-editor-board")!.getBoundingClientRect();
			const shown = document.querySelector(".ims-editor-canvas")!.getBoundingClientRect();
			return Math.min(shown.right, board.right) - Math.max(shown.left, board.left);
		});
		expect(overlap).toBeGreaterThan(50);
	});

	it("keeps the tools where they are when the weight of the new file appears", async () => {
		await paint("plain.png", 800, 600, [["#3366aa", 0, 0, 800, 600]]);
		await openEditor("plain.png");
		const rail = $(".ims-editor-rail");
		const before = (await rail.getLocation()).y;
		await tool("shape");
		await stroke([0.2, 0.2], [0.6, 0.6]);
		const weight = $(".ims-editor-weight");
		await browser.waitUntil(async () => /\d/.test(await weight.getText()));
		expect((await rail.getLocation()).y).toBe(before);
	});

	it("asks before throwing work away, and only then", async () => {
		await paint("page.png", 400, 300, [["#ffffff", 0, 0, 400, 300]]);
		await openEditor("page.png");
		await browser.keys("Escape");
		await $(".ims-editor").waitForExist({ reverse: true });
		await openEditor("page.png");
		await press("Mirror", ".ims-editor-panel");
		await browser.keys("Escape");
		await press("Leave");
		await $(".ims-editor").waitForExist({ reverse: true });
	});

	it("walks through the pictures of a folder", async () => {
		for (const name of ["shot 2", "shot 10", "shot 1"])
			await paint(`${name}.png`, 50, 40, [["#111111", 0, 0, 50, 40]]);
		await withPlugin((plugin) => plugin.view(plugin.app.vault.getFileByPath("shot 2.png")!));
		const title = $(".ims-wide-modal .modal-title");
		await title.waitForDisplayed();
		await browser.keys("ArrowRight");
		await browser.waitUntil(async () => (await title.getText()) === "shot 10.png");
		await press("Next", ".ims-wide-modal");
		await browser.waitUntil(async () => (await title.getText()) === "shot 1.png");
		await press("Edit", ".ims-wide-modal");
		await $(".ims-editor").waitForDisplayed();
		// On a phone the viewer slides away while the editor is already there.
		await browser.waitUntil(async () => (await $$(".ims-wide-modal").length) === 1);
	});

	it("edits a 24 megapixel photo at its full size", async () => {
		await paint("photo.png", 5712, 4284, [["#808080", 0, 0, 5712, 4284]]);
		await openEditor("photo.png");
		await tool("light");
		await slide("Brightness", 50);
		await tool("cover");
		await swatch("Black");
		await stroke([0.25, 0.25], [0.75, 0.75]);
		await save();
		const { size, pixels } = await look("photo.png", [
			[2856, 2142],
			[300, 300],
			[5400, 4000],
		]);
		expect(size).toEqual([5712, 4284]);
		expect(pixels[0]).toEqual(BLACK);
		expect(pixels[1]![0]).toBeGreaterThan(140);
		expect(pixels[2]).toEqual(pixels[1]);
	});

	describe("on a device that leaves a large canvas empty, as an iPhone does", () => {
		const limited = (on: boolean) =>
			browser.execute((on) => {
				const context = CanvasRenderingContext2D.prototype as unknown as Record<
					string,
					((...args: unknown[]) => void) & { real?: (...args: unknown[]) => void }
				>;
				for (const name of ["fillRect", "fill", "drawImage", "putImageData"]) {
					const real = context[name]!.real ?? context[name]!;
					if (!on) {
						context[name] = real;
						continue;
					}
					context[name] = Object.assign(
						function (this: CanvasRenderingContext2D, ...args: unknown[]) {
							if (this.canvas.width * this.canvas.height <= 4096 * 4096) real.apply(this, args);
						},
						{ real },
					);
				}
			}, on);
		beforeEach(() => limited(true));
		afterEach(() => limited(false));
		const notices = () =>
			browser.execute(() => [...document.querySelectorAll(".notice")].map((notice) => notice.textContent).join());

		it("does not open a picture that is too large", async () => {
			await paint("photo.png", 5712, 4284, [["#808080", 0, 0, 5712, 4284]]);
			const before = await digest("photo.png");
			await withPlugin((plugin) => plugin.edit(plugin.app.vault.getFileByPath("photo.png")!));
			expect(await notices()).toContain("too large to edit on this device");
			expect(await $(".ims-editor").isExisting()).toBe(false);
			expect(await digest("photo.png")).toBe(before);
		});

		it("does not save a picture that grew too large while it was edited", async () => {
			await paint("photo.png", 4032, 3024, [["#808080", 0, 0, 4032, 3024]]);
			const before = await digest("photo.png");
			await openEditor("photo.png");
			await tool("border");
			await slide("Border", 10);
			await press("Save", ".ims-editor");
			await browser.waitUntil(async () => (await notices()).includes("too large for this device"));
			expect(await digest("photo.png")).toBe(before);
			// The editor is still there, and a border that fits is saved.
			await slide("Border", 4);
			await save();
			const { size, pixels } = await look("photo.png", [[2000, 1500]]);
			expect(size[0]).toBeGreaterThan(4032);
			expect(pixels[0]).toEqual([128, 128, 128, 255]);
		});
	});
});
