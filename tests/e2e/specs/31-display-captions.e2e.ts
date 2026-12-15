import { browser, expect } from "@wdio/globals";
import { readFileSync } from "node:fs";
import type ImageStation from "../../../src/main";

interface Plugins {
	plugins: { "image-station": ImageStation };
	loadManifests(): Promise<void>;
	enablePlugin(id: string): Promise<void>;
	disablePlugin(id: string): Promise<void>;
}

// Supply the unmodified plugin entry point locally. No third-party code ships with this test.
const entry = process.env.IMAGE_STATION_CAPTIONS_JS;
(entry ? describe : describe.skip)("Image Captions (IMAGE_STATION_CAPTIONS_JS)", () => {
	before(async () => {
		const source = readFileSync(entry!, "utf8");
		await browser.executeObsidian(async ({ app }, js) => {
			const dir = app.vault.configDir + "/plugins/image-captions";
			const adapter = app.vault.adapter;
			await adapter.mkdir(dir);
			await adapter.write(
				dir + "/manifest.json",
				JSON.stringify({
					id: "image-captions",
					name: "Image Captions",
					version: "1.0.0",
					minAppVersion: "1.0.0",
					author: "test",
					description: "fixture",
					isDesktopOnly: false,
				}),
			);
			await adapter.write(dir + "/main.js", js);
			const plugins = (app as unknown as { plugins: Plugins }).plugins;
			await plugins.loadManifests();
			await plugins.enablePlugin("image-captions");
			await app.vault.create(
				"photo.svg",
				'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"></svg>',
			);
		}, source);
	});
	for (const first of ["station", "captions"]) {
		it("keeps a single clean caption with " + first + " first", async () => {
			await browser.executeObsidian(async ({ app }, order) => {
				const plugins = (app as unknown as { plugins: Plugins }).plugins;
				if (order === "captions") {
					await plugins.disablePlugin("image-station");
					await plugins.enablePlugin("image-station");
				}
				const p = plugins.plugins["image-station"];
				p.settings.captions = true;
				p.display.refresh();
				const file = await app.vault.create(
					order + ".md",
					"![[photo.svg|River|160px|center]]\n\n![[photo.svg|60vh]]\n\n![[photo.svg]]",
				);
				const leaf = app.workspace.getLeaf(false);
				await leaf.openFile(file);
				await leaf.setViewState({ type: "markdown", state: { file: file.path, mode: "preview" } });
			}, first);
			await browser.waitUntil(() =>
				browser.executeObsidian(
					({ app }) =>
						!!app.workspace
							.getLeaf(false)
							.view.containerEl.querySelector(".markdown-reading-view .image-captions-figure img"),
				),
			);
			const result = await browser.executeObsidian(({ app }) => {
				const root = app.workspace.getLeaf(false).view.containerEl.querySelector(".markdown-reading-view")!;
				return Array.from(root.querySelectorAll(".image-embed"), (el) => [
					el.textContent?.trim(),
					el.querySelector("img")?.offsetWidth,
				]);
			});
			expect(result.map((r) => r[0])).toEqual(["River", "", ""]);
			expect(result[0]?.[1]).toBe(160);
		});
	}
});

describe("caption cleanup", () => {
	it("restores the page on unload after refreshing captions", async () => {
		await browser.executeObsidian(async ({ app }) => {
			const plugins = (app as unknown as { plugins: Plugins }).plugins;
			if ("image-captions" in plugins.plugins) await plugins.disablePlugin("image-captions");
			const p = plugins.plugins["image-station"];
			p.settings.captions = true;
			p.display.refresh();
			await app.vault.create(
				"clean.svg",
				'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"></svg>',
			);
			const file = await app.vault.create("Clean.md", "![[clean.svg|Cloud|170px|center]]");
			const leaf = app.workspace.getLeaf(false);
			await leaf.openFile(file);
			await leaf.setViewState({ type: "markdown", state: { file: file.path, mode: "preview" } });
		});
		await browser.waitUntil(() =>
			browser.executeObsidian(
				({ app }) =>
					!!app.workspace
						.getLeaf(false)
						.view.containerEl.querySelector(".markdown-reading-view .image-station-caption"),
			),
		);
		const info = await browser.executeObsidian(async ({ app }) => {
			const plugins = (app as unknown as { plugins: Plugins }).plugins;
			const root = app.workspace.getLeaf(false).view.containerEl.querySelector(".markdown-reading-view")!;
			const img = root.querySelector("img")!;
			const r = img.getBoundingClientRect(),
				parent = img.closest("p")!.getBoundingClientRect();
			const before = [
				img.offsetWidth,
				root.querySelector(".image-station-caption")?.textContent,
				Math.round(r.left + r.right - parent.left - parent.right),
			];
			const p = plugins.plugins["image-station"];
			p.settings.captions = false;
			p.display.refresh();
			const caption = !!root.querySelector(".image-station-caption");
			await plugins.disablePlugin("image-station");
			return {
				before,
				caption,
				alt: img.alt,
				remaining: !!root.querySelector('[class*="image-station-"],[style*="--image-station-"]'),
			};
		});
		expect(info).toEqual({
			before: [170, "Cloud", 0],
			caption: false,
			alt: "Cloud|170px|center",
			remaining: false,
		});
	});
});
