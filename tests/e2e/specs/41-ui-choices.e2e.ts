import { $, $$, browser, expect } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import { formatBytes } from "../../../src/ui/format";
import {
	chooseMenuItem,
	createNote,
	createPicture,
	digest,
	loudTheme,
	openTab,
	paths,
	press,
	runs,
	withPlugin,
} from "../ui-helpers";

const row = (name: string) =>
	$(`//*[contains(@class,"ims-row") and @role="option"][.//*[contains(@class,"ims-row-name") and text()="${name}"]]`);
const choice = (value: string, within = ".ims-bench") => $(within).$(`.ims-choice[data-value="${value}"]`);
const choose = async (value: string, within?: string) => {
	const button = choice(value, within);
	await button.scrollIntoView({ block: "center" });
	await button.click();
};
const status = async (name: string) => await row(name).getAttribute("data-status");
const note = async (name: string) => await row(name).$(".ims-row-foot").getText();
const kindOf = (path: string) =>
	withPlugin(async (plugin, target) => {
		const file = plugin.app.vault.getFileByPath(target)!;
		return (await plugin.engine.inspect(await plugin.app.vault.readBinary(file), file.name)).kind;
	}, path);

/** Until every picture on the list has its new size. */
const settled = async () =>
	await browser.waitUntil(
		async () => (await $$(".ims-row").length) > 0 && (await $$('.ims-row[data-status="unknown"]').length) === 0,
		{ timeout: 90_000, timeoutMsg: "some new sizes never appeared" },
	);

async function optimizeAll(): Promise<void> {
	await withPlugin((plugin) => plugin.openOptimize(plugin.library.picturesUnder("", true)));
	await $(".ims-row").waitForDisplayed();
}

describe("choosing what happens to pictures", () => {
	let phone = false;

	before(async () => {
		phone = await browser.executeObsidian(({ obsidian }) => obsidian.Platform.isPhone);
	});

	beforeEach(async () => {
		await obsidianPage.resetVault();
		await withPlugin(async (plugin) => {
			plugin.station.stop();
			while (plugin.station.busy) await new Promise((resolve) => window.setTimeout(resolve, 20));
			plugin.station.clear();
			plugin.station.setRecipe({ ...plugin.settings.recipe });
			plugin.settings.sizeRules = [];
			await plugin.saveSettings();
		});
	});

	it("shows what each picture would weigh without touching it, then delivers exactly that", async () => {
		await createPicture("a.png", 600, 400, 1);
		await createPicture("b.png", 500, 400, 2);
		await createPicture("c.png", 400, 400, 3);
		const before = [await digest("a.png"), await digest("b.png"), await digest("c.png")];
		await optimizeAll();
		await settled();
		const promised = new Map<string, string>();
		for (const name of ["a", "b", "c"]) {
			expect(await status(`${name}.png`)).toBe("changed");
			promised.set(name, (await row(`${name}.png`).$(".ims-row-size").getText()).split(" to ")[1]!);
		}
		await expect($(".ims-total-size")).toHaveText(expect.stringMatching(/^3 pictures, .+ to /));
		expect([await digest("a.png"), await digest("b.png"), await digest("c.png")]).toEqual(before);
		expect(await runs()).toEqual([]);

		await press("Optimize 3 pictures");
		await $(".ims-headline").waitForDisplayed({ timeout: 60_000 });
		const sizes = await browser.executeObsidian(({ app }) =>
			app.vault
				.getFiles()
				.filter(({ extension }) => extension !== "md")
				.map(({ basename, stat }) => [basename, stat.size] as const),
		);
		expect(new Map(sizes.map(([name, size]) => [name, formatBytes(size)]))).toEqual(promised);
	});

	it("lets one picture break away from the shared settings and come back", async () => {
		await createPicture("a.png", 600, 400, 1);
		await createPicture("b.png", 500, 400, 2);
		await createPicture("c.png", 400, 400, 3);
		await optimizeAll();
		await row("b.png").click();
		await expect(choice("all")).toHaveAttribute("aria-pressed", "true");
		await choose("one");
		await choose("avif");
		await expect(row("b.png").$(".ims-own")).toHaveText("Own settings");

		// Shared changes reach the others only, also after looking at another picture.
		await row("a.png").click();
		await expect(choice("all")).toHaveAttribute("aria-pressed", "true");
		await expect(choice("smart")).toHaveAttribute("aria-pressed", "true");
		await choose("jpeg");
		await settled();
		expect(await note("a.png")).toContain("JPEG");
		expect(await note("b.png")).toContain("AVIF");
		expect(await note("c.png")).toContain("JPEG");

		await row("b.png").click();
		await expect(choice("one")).toHaveAttribute("aria-pressed", "true");
		await expect(choice("avif")).toHaveAttribute("aria-pressed", "true");
		await $(".ims-scope").scrollIntoView({ block: "center" });
		await press("Use the shared settings again");
		await expect(choice("jpeg")).toHaveAttribute("aria-pressed", "true");
		await expect(row("b.png").$(".ims-own")).not.toBeExisting();
		await settled();
		expect(await note("b.png")).toContain("JPEG");

		await choose("one");
		await choose("webp");
		await choose("every-pixel");
		await press("Optimize 3 pictures");
		await $(".ims-headline").waitForDisplayed({ timeout: 60_000 });
		expect(await paths()).toEqual(["Start.md", "a.jpg", "b.webp", "c.jpg"]);
		expect([await kindOf("a.jpg"), await kindOf("b.webp")]).toEqual(["jpeg", "webp"]);
		expect(await note("b.webp")).toContain("every pixel kept");
	});

	it("shows at once when a slider gives one picture its own settings", async () => {
		await createPicture("a.png", 300, 200, 1);
		await createPicture("b.png", 300, 200, 2);
		await optimizeAll();
		await choose("webp");
		await choose("webp");
		await choose("number");
		await choose("one");
		await browser.execute(() => {
			const slider = document.querySelector<HTMLInputElement>('.ims-group input[type="range"]')!;
			slider.value = "40";
			slider.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await expect($(".ims-quality")).toHaveText("40");
		await $(".ims-scope").scrollIntoView({ block: "center" });
		await press("Use the shared settings again");
		await expect($(".ims-quality")).toHaveText("82");
	});

	it("keeps the list and its own settings when pictures are added, renamed or deleted", async () => {
		await createPicture("a.png", 300, 200, 1);
		await createPicture("b.png", 300, 200, 2);
		await createPicture("c.png", 300, 200, 3);
		const open = (...names: string[]) =>
			withPlugin((plugin, names) => {
				const { vault } = plugin.app;
				plugin.openOptimize(names.map((name) => vault.getFileByPath(name)!));
			}, names);
		await open("a.png", "b.png");
		await row("b.png").click();
		await choose("one");
		await choose("avif");
		await open("c.png");
		await withPlugin(async ({ app: { vault } }) => {
			await vault.rename(vault.getFileByPath("b.png")!, "renamed.png");
			await vault.delete(vault.getFileByPath("a.png")!);
		});
		await expect(row("a.png")).not.toBeExisting();
		await expect(row("renamed.png").$(".ims-own")).toHaveText("Own settings");
		await press("Optimize 2 pictures");
		await $(".ims-headline").waitForDisplayed({ timeout: 60_000 });
		expect(await kindOf("renamed.avif")).toBe("avif");
		expect(await status("renamed.avif")).toBe("changed");
	});

	it("keeps the button to start in sight, however long the choices are", async () => {
		await createPicture("a.png", 300, 200);
		await optimizeAll();
		await expect($(".ims-run .mod-cta")).toBeDisplayed({ withinViewport: true });
	});

	it("shows every choice in full when a theme cuts setting rows", async () => {
		await createPicture("a.png", 300, 200);
		await optimizeAll();
		await choose("webp");
		await choose("number");
		await loudTheme(true);
		try {
			const rows = await browser.execute(() =>
				Array.from(document.querySelectorAll(".ims-bench .setting-item-name"), (name) => {
					let cut = false;
					for (let each = name.parentElement; each; each = each.parentElement)
						cut ||= getComputedStyle(each).clipPath !== "none";
					return cut;
				}),
			);
			expect(rows.length).toBeGreaterThan(3);
			expect(rows).not.toContain(true);
			const slider = await $('.ims-bench input[type="range"]').getSize("width");
			expect(slider).toBeGreaterThanOrEqual(120);
		} finally {
			await loudTheme(false);
		}
	});

	it("cuts the picture at the slider without moving it", async () => {
		await createPicture("a.png", 900, 600);
		await optimizeAll();
		const stage = $(".ims-bench .ims-stage.has-after");
		await stage.waitForExist({ timeout: 30_000 });
		await stage.scrollIntoView({ block: "center" });
		const measure = () =>
			browser.execute(() => {
				const element = document.querySelector(".ims-bench .ims-stage")!;
				const origin = element.getBoundingClientRect();
				const [before, after] = [...element.querySelectorAll("img")].map((image) => {
					const { left, width } = image.getBoundingClientRect();
					const layer = image.closest(".ims-stage-layer")!;
					const side = layer.getBoundingClientRect();
					return {
						cut: getComputedStyle(layer).overflowX === "hidden",
						picture: [left - origin.left, width].map(Math.round),
						from: Math.round(((side.left - origin.left) / origin.width) * 100),
						to: Math.round(((side.right - origin.left) / origin.width) * 100),
					};
				});
				return { before: before!, after: after! };
			});
		const start = await measure();
		expect(start.after.picture).toEqual(start.before.picture);
		expect([start.before.cut, start.after.cut]).toEqual([true, true]);
		expect([start.before.to, start.after.from]).toEqual([50, 50]);
		await stage.$(".ims-stage-divider").click();
		for (let i = 0; i < 4; i++) await browser.keys("ArrowLeft");
		const moved = await measure();
		expect([moved.before.to, moved.after.from]).toEqual([30, 30]);
		expect([moved.before.picture, moved.after.picture]).toEqual([start.before.picture, start.before.picture]);
	});

	it("shows choices that were changed elsewhere, such as in the settings", async () => {
		await createPicture("a.png", 300, 200);
		await optimizeAll();
		await choose("webp");
		await withPlugin((plugin) => plugin.station.setRecipe({ type: "jpeg", detail: "highest" }));
		await expect(choice("jpeg")).toHaveAttribute("aria-pressed", "true");
		await expect(choice("highest")).toHaveAttribute("aria-pressed", "true");
	});

	it("promises only what it can keep", async () => {
		await createPicture("a.png", 300, 200);
		const { originals } = await withPlugin((plugin) => plugin.settings);
		// Read in one go, because these are drawn again when the list or a choice changes.
		const saysOnRun = (words: string) =>
			browser.waitUntil(
				() =>
					browser.execute(
						(text) =>
							document.querySelector(".ims-run .mod-cta")?.getAttribute("aria-label")?.includes(text) ??
							false,
						words,
					),
				{ timeoutMsg: `the Optimize button does not say "${words}"` },
			);
		const keepsDetails = (possible: boolean) =>
			browser.waitUntil(
				() =>
					browser.execute((possible) => {
						const keeps = document.querySelector(
							'.ims-recipe .checkbox-container[aria-label^="Keep camera details"]',
						);
						if (!keeps || keeps.classList.contains("is-disabled") === possible) return false;
						return keeps.getAttribute("aria-label")!.includes("cannot hold camera details") !== possible;
					}, possible),
				{ timeoutMsg: `keeping camera details is not ${possible ? "possible" : "blocked with a reason"}` },
			);
		await optimizeAll();
		await saysOnRun("You can undo it");
		await choose("avif");
		await keepsDetails(false);
		await choose("webp");
		await keepsDetails(true);
		await withPlugin((plugin) => {
			plugin.settings.originals = { keep: "never" };
			return plugin.openStation("library");
		});
		try {
			await openTab("optimize");
			await saysOnRun("cannot be undone");
		} finally {
			await withPlugin((plugin, value) => void (plugin.settings.originals = value), originals);
		}
	});

	it("shows growth in red and savings in green", async () => {
		await createPicture("saved.png", 600, 400, 1);
		await withPlugin(async (plugin) => {
			const image = new ImageData(400, 300);
			for (let i = 0; i < image.data.length; i += 4)
				image.data.set([(i * 7) % 251, (i * 13) % 241, (i * 3) % 239, 255], i);
			const bytes = await plugin.engine.encode(image, "jpeg", 40);
			await plugin.app.vault.createBinary("grows.jpg", bytes.slice().buffer);
		});
		await optimizeAll();
		await row("grows.jpg").click();
		await choose("one");
		await choose("png");
		await settled();
		await browser.waitUntil(async () => (await note("grows.jpg")).includes("bigger"));
		expect(await note("saved.png")).toContain("smaller");
		const colors = await browser.execute(() => {
			const probe = document.body.createDiv();
			const resolved = (color: string) => {
				probe.style.color = `var(${color})`;
				return getComputedStyle(probe).color;
			};
			const bar = (name: string) => {
				const row = Array.from(document.querySelectorAll(".ims-row")).find((each) =>
					each.querySelector(".ims-row-name")?.textContent?.startsWith(name),
				)!;
				const part = row.querySelector(".ims-bar-differs")!;
				return [getComputedStyle(part).backgroundColor, part.getBoundingClientRect().width > 1];
			};
			const result = {
				grows: bar("grows"),
				saved: bar("saved"),
				red: resolved("--color-red"),
				green: resolved("--color-green"),
			};
			probe.remove();
			return result;
		});
		expect(colors.red).not.toBe(colors.green);
		expect(colors.grows).toEqual([colors.red, true]);
		expect(colors.saved).toEqual([colors.green, true]);
	});

	it("keeps the chosen option apart from the others under a theme that paints every button alike", async () => {
		await createPicture("a.png", 300, 200);
		await optimizeAll();
		await loudTheme(true);
		try {
			await choose("highest");
			const look = await browser.execute(() =>
				Array.from(document.querySelectorAll('[aria-label="Detail to keep"] .ims-choice'), (button) => {
					const { backgroundColor, color, animationName } = getComputedStyle(button);
					return {
						value: button.getAttribute("data-value"),
						on: button.getAttribute("aria-pressed") === "true",
						check: button.querySelector(".lucide-check") !== null,
						backgroundColor,
						color,
						animationName,
					};
				}),
			);
			const on = look.filter((each) => each.on);
			expect(on.map(({ value, check }) => [value, check])).toEqual([["highest", true]]);
			for (const other of look.filter((each) => !each.on)) {
				expect(other.check).toBe(false);
				expect(other.backgroundColor).not.toBe(on[0]!.backgroundColor);
				expect(other.animationName).toBe("none");
			}
			expect(on[0]!.color).not.toBe(on[0]!.backgroundColor);
		} finally {
			await loudTheme(false);
		}
	});

	it("explains every button, and every option in a menu", async () => {
		await createPicture("Trip/a.png", 300, 200, 1);
		await createPicture("Trip/b.png", 300, 200, 2);
		await createNote("Day.md", "![[a.png]]\n");
		await withPlugin(async (plugin) => {
			plugin.addSizeRule("Trip");
			plugin.settings.sizeRules.at(-1)!.size.width = { value: 50, unit: "%" };
			await plugin.saveSettings();
			await plugin.actions.rename([
				{ file: plugin.app.vault.getFileByPath("Trip/b.png")!, newPath: "Trip/c.png" },
			]);
		});
		await optimizeAll();
		for (const tab of ["optimize", "library", "sizes", "history"] as const) {
			await openTab(tab);
			await browser.pause(500);
			const silent = await browser.execute(() =>
				Array.from(document.querySelectorAll<HTMLElement>(".ims-station button, .ims-station input"))
					.filter((each) => each.offsetParent !== null && !each.closest("[aria-label]"))
					.map((each) => each.outerHTML.slice(0, 160)),
			);
			expect([tab, silent]).toEqual([tab, []]);
		}
		await openTab("sizes");
		await $(".ims-rule .ims-picker").click();
		const menu = await $$(".menu .menu-item").map(async (item) => [
			(await item.$(".ims-menu-name").getText()).length > 0,
			(await item.$(".ims-menu-detail").getText()).length > 10,
		]);
		expect(menu.length).toBeGreaterThan(1);
		expect(menu.every(([name, detail]) => name && detail)).toBe(true);
		await browser.keys("Escape");
		if (phone) return;
		await choice("right", ".ims-rule").moveTo();
		await $(".tooltip").waitForDisplayed();
		await expect($(".tooltip")).toHaveText(expect.stringMatching(/^Right\n.{10,}/));
	});

	it("says why a detail cannot be chosen, and picks a possible one when the type changes", async () => {
		await createPicture("a.png", 300, 200);
		await optimizeAll();
		await choose("every-pixel");
		await choose("jpeg");
		await expect(choice("highest")).toHaveAttribute("aria-pressed", "true");
		await expect(choice("every-pixel")).toHaveAttribute("aria-disabled", "true");
		await choose("every-pixel");
		await expect($(".notice")).toHaveText(expect.stringContaining("Pick WebP or PNG"));
		await expect(choice("highest")).toHaveAttribute("aria-pressed", "true");
		await choose("webp");
		await choose("number");
		await expect($('.ims-group input[type="range"]')).toBeDisplayed();
	});

	it("keeps a picture under the size someone picked, and says what it will weigh first", async () => {
		await createPicture("big.png", 1600, 1200, 4);
		await optimizeAll();
		await choose("size");
		const limit = $('.ims-bench .ims-picker[data-value="500000"]');
		await limit.scrollIntoView({ block: "center" });
		await limit.click();
		await chooseMenuItem("100 KB");
		await expect($('.ims-bench .ims-picker[data-value="100000"]')).toBeExisting();
		await settled();
		await press("Optimize 1 picture", ".ims-station");
		await browser.waitUntil(async () => !(await paths()).includes("big.png"), { timeout: 60_000 });
		const [saved] = (await paths()).filter((path) => path.startsWith("big."));
		const { size, kind } = await withPlugin(async (plugin, path) => {
			const bytes = await plugin.app.vault.adapter.readBinary(path);
			return { size: bytes.byteLength, kind: (await plugin.engine.inspect(bytes, path)).kind };
		}, saved!);
		expect(size).toBeLessThanOrEqual(100_000);
		expect(size).toBeGreaterThan(50_000);
		expect(["webp", "avif", "jpeg"]).toContain(kind);
	});

	it("saves copies in other types from the right-click menu without touching the picture", async () => {
		await createPicture("photo.png", 300, 200, 1);
		const before = await digest("photo.png");
		await withPlugin(async (plugin) => {
			const file = plugin.app.vault.getFileByPath("photo.png")!;
			for (const format of ["tiff", "jxl", "ico", "bmp"] as const) await plugin.copyAs([file], format);
			await plugin.copyAs([file, plugin.app.vault.getFileByPath("photo.tiff")!], "pdf");
		});
		expect(await paths()).toEqual(
			expect.arrayContaining(["photo.bmp", "photo.ico", "photo.jxl", "photo.pdf", "photo.tiff"]),
		);
		expect(await digest("photo.png")).toBe(before);
		expect(await kindOf("photo.jxl")).toBe("jxl");
		// A copy can be taken back, also after it moved.
		await withPlugin(async (plugin) => {
			const { app, history } = plugin;
			await app.fileManager.renameFile(app.vault.getFileByPath("photo.pdf")!, "album.pdf");
			const [run] = await history.runs();
			await plugin.putBack(run!.id);
		});
		expect((await paths()).filter((path) => path.endsWith(".pdf"))).toEqual([]);
		// A note that shows the PDF keeps it, and more pictures than fit in memory are refused before they are read.
		const refused = await withPlugin(async (plugin) => {
			const { app, history } = plugin;
			const file = app.vault.getFileByPath("photo.png")!;
			await plugin.copyAs([file], "pdf");
			await app.vault.create("Scan.md", "![[photo.pdf]]\n");
			const [run] = await history.runs();
			await plugin.putBack(run!.id);
			const copying = plugin.actions.copyAs([{ ...file, stat: { ...file.stat, size: 1e9 } } as never], "pdf");
			return copying.then(() => "", String);
		});
		expect(await paths()).toContain("photo.pdf");
		expect(refused).toContain("picture");
		// Types Obsidian cannot draw still show up, and can be looked at and edited.
		await withPlugin((plugin) => plugin.view(plugin.app.vault.getFileByPath("photo.jxl")!));
		const shown = $(".ims-wide-modal .ims-stage img");
		await browser.waitUntil(async () => (await shown.getProperty("naturalWidth")) === 300);
	});
});
