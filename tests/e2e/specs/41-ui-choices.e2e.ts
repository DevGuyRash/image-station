import { $, $$, browser, expect } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import { formatBytes } from "../../../src/ui/format";
import { createNote, createPicture, digest, openTab, paths, press, runs, withPlugin } from "../ui-helpers";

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
		await browser.execute(() => {
			const style = document.head.createEl("style", { attr: { id: "loud-theme" } });
			style.textContent = `body button:not(.clickable-icon, [aria-label="Sticker"]):not(.markdown-rendered button.copy, .x .y) {
				background: rgb(1, 2, 3); color: rgb(4, 5, 6); animation: loud 1s infinite; }
				@keyframes loud { to { opacity: 0.2; } }`;
		});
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
			await browser.execute(() => document.getElementById("loud-theme")?.remove());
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
		await choose("number");
		await expect($('.ims-group input[type="range"]')).toBeDisplayed();
	});
});
