import { browser, expect } from "@wdio/globals";
import type ImageStation from "../../../src/main";
import type { App } from "obsidian";
it("indexes 5000 notes and 2000 pictures", async () => {
	for (let offset = 0; offset < 7000; offset += 500) {
		await browser.executeObsidian(async ({ app }, offset) => {
			const v = app.vault;
			for (let start = offset; start < offset + 500; start += 10) {
				await Promise.all(
					Array.from({ length: 10 }, (_, i) => {
						const n = start + i;
						return n < 2000
							? v.createBinary("p" + n + ".png", new ArrayBuffer(2))
							: v.create(
									"n" + n + ".md",
									"Text here ".repeat(300) + "\n~~~\n![[p" + (n % 2000) + ".png]]\n~~~",
								);
					}),
				);
			}
		}, offset);
	}
	const result = await browser.executeObsidian(async ({ app }) => {
		const { library } = (app as App & { plugins: { plugins: Record<"image-station", ImageStation> } }).plugins
			.plugins["image-station"];
		let ticks = 0;
		const timer = window.setInterval(() => ticks++, 16);
		const timings = [],
			uses = [];
		for (let i = 0; i < 5; i++) {
			const start = performance.now();
			const scan = await library.scan();
			timings.push(Math.round(performance.now() - start));
			uses.push(scan.pictures.reduce((n, p) => n + p.uses.length, 0));
			if (i === 0) window.clearInterval(timer);
		}
		return { timings, ticks, uses };
	});
	console.log("Scan measurements", JSON.stringify(result));
	expect(result.uses).toEqual([5000, 5000, 5000, 5000, 5000]);
	expect(result.ticks).toBeGreaterThan(0);
});
