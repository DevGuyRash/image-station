import { browser, expect } from "@wdio/globals";
import type ImageStation from "../../../src/main";

describe("Picture editor", () => {
	it("keeps the source, respects alpha, hides only inside the rectangle and removes the border", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const picture = new ImageData(32, 24);
			picture.data.fill(255);
			for (let y = 6; y < 18; y++)
				for (let x = 5; x < 27; x++) picture.data.set([180, 40, 10, 255], 4 * (y * 32 + x));
			const center = 4 * (12 * 32 + 16);
			picture.data.set([255, 255, 255, 255], center);
			const tone = await engine.suggestTone(picture);
			const developed = await engine.develop(picture, {
				tone: { ...tone, saturation: -100 },
				scale: 1,
				hidden: [],
			});
			const grey = developed.data.slice(center + 4, center + 8);
			const cut = async (connected: boolean) => engine.cutOut(picture, [{ x: 0, y: 0, tolerance: 3, connected }]);
			const outside = await cut(true),
				all = await cut(false);
			const hidden = [];
			for (const how of ["blur", "pixelate"] as const) {
				const image = await engine.develop(picture, {
					tone,
					scale: 1,
					hidden: [{ x: 10, y: 9, width: 12, height: 6, how }],
				});
				hidden.push(image.data[center]! < 220 && image.data[0] === 255);
			}
			return {
				box: await engine.contentBox(picture),
				paper: Object.values(tone).every((x) => !x),
				grey: Array.from(grey),
				alpha: [outside.data[3], outside.data[center + 3], all.data[center + 3], picture.data[3]],
				hidden,
			};
		});
		expect(result).toEqual({
			box: { x: 5, y: 6, width: 22, height: 12 },
			paper: true,
			grey: [67, 67, 67, 255],
			alpha: [0, 255, 0, 255],
			hidden: [true, true],
		});
	});
	it("applies tone and detail at preview size", async () => {
		const samples = await browser.executeObsidian(async ({ app }) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const picture = new ImageData(1600, 1000);
			for (let i = 0; i < picture.data.length; i += 4) picture.data.set([(i >> 2) % 256, 120, 80, 255], i);
			const tone = { ...(await engine.suggestTone(picture)), brightness: 15, shadows: 10, contrast: 12 };
			const neutral = { ...tone, brightness: 0, shadows: 0, highlights: 0, contrast: 0 };
			const times: number[][] = [[], [], []];
			for (let j = 0; j < 10; j++)
				for (const k of [j % 3, (j + 1) % 3, (j + 2) % 3]) {
					const start = performance.now();
					const out = await engine.develop(picture, {
						tone: k === 2 ? neutral : { ...tone, sharpness: 30 * k },
						scale: 0.5,
						hidden: [],
					});
					if (j > 0) times[k]!.push(performance.now() - start);
					if (
						(k === 2 ? out.data[1] !== 120 : out.data[1]! <= 120) ||
						out.data[3] !== 255 ||
						picture.data[1] !== 120
					)
						throw new Error("Wrong preview");
				}
			return times;
		});
		console.log("Preview milliseconds, tone, tone with sharpening, neutral", JSON.stringify(samples));
		expect(samples.map((s) => s.length)).toEqual([9, 9, 9]);
	});
});
