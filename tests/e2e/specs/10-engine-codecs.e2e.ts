import { browser, expect } from "@wdio/globals";
import { crc32, deflateSync } from "node:zlib";
import { readFileSync } from "node:fs";
import type ImageStation from "../../../src/main";
import { DEFAULT_RECIPE } from "../../../src/recipe";

const fixture = (name: string) => readFileSync("tests/fixtures/engine/" + name).toString("base64");
describe("Picture engine", () => {
	it("reads bytes despite misleading names, previews, converts and decodes each output", async () => {
		for (const kind of ["png", "bmp", "ico", "tiff", "heic"]) {
			const result = await browser.executeObsidian(
				async ({ app }, base64, recipe) => {
					const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } })
						.plugins.plugins["image-station"]!;
					const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer;
					const info = await engine.inspect(bytes, "wrong.jpg");
					const preview = await createImageBitmap(await engine.preview(bytes, "wrong.jpg", 24));
					const ctx = new OffscreenCanvas(24, 16).getContext("2d")!;
					ctx.drawImage(preview, 0, 0);
					const top = ctx.getImageData(12, 1, 1, 1).data,
						bottom = ctx.getImageData(12, 14, 1, 1).data;
					if (top[0]! < 210 || top[1]! < 110 || bottom[2]! < 85 || bottom[1]! > 45)
						throw new Error("Wrong gradient in " + info.kind);
					const formats = [];
					if (info.kind === "png")
						for (const format of ["png", "jpeg", "webp", "avif"] as const) {
							const out = await engine.optimize(bytes, "wrong.jpg", {
								...recipe,
								type: format,
								detail: "number",
								maxEdge: 48,
							});
							if (out.status === "optimized") {
								const check = await createImageBitmap(new Blob([out.bytes]));
								formats.push([
									(await engine.inspect(out.bytes.buffer, "wrong")).kind,
									check.width,
									check.height,
								]);
							}
						}
					return [info.kind, info.width, info.height, preview.width, preview.height, formats];
				},
				fixture("sample." + kind),
				DEFAULT_RECIPE,
			);
			expect(result).toEqual([
				kind,
				96,
				64,
				24,
				16,
				kind === "png" ? ["png", "jpeg", "webp", "avif"].map((k) => [k, 48, 32]) : [],
			]);
		}
	});
});

describe("Displayed pixels", () => {
	it("preserves composited GIF frames, timing and finite looping and refuses to flatten animations", async () => {
		const result = await browser.executeObsidian(
			async ({ app }, base64, recipe) => {
				const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
					.plugins["image-station"]!;
				const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
				async function frames(data: Uint8Array<ArrayBuffer>, type: string) {
					const decoder = new ImageDecoder({ data, type });
					await decoder.tracks.ready;
					const track = decoder.tracks.selectedTrack!;
					const loops = track.repetitionCount;
					const result = [];
					for (let i = 0; i < track.frameCount; i++) {
						const { image } = await decoder.decode({ frameIndex: i });
						const ctx = new OffscreenCanvas(128, 96).getContext("2d")!;
						ctx.drawImage(image, 0, 0);
						const hash = await crypto.subtle.digest("SHA-256", ctx.getImageData(0, 0, 128, 96).data);
						result.push([image.duration, ...new Uint8Array(hash)]);
						image.close();
					}
					decoder.close();
					return { loops, result };
				}
				const still = await engine.optimize(bytes.buffer, "wrong", {
					...recipe,
					type: "png",
					detail: "number",
				});
				const out = await engine.optimize(bytes.buffer, "wrong", recipe);
				if (out.status !== "optimized") return out;
				const input = await frames(bytes, "image/gif");
				const output = await frames(out.bytes, "image/webp");
				const gif = await engine.optimize(out.bytes.slice().buffer, "wrong", { ...recipe, type: "gif" });
				if (gif.status !== "optimized") throw new Error(gif.reason);
				const roundTrip = await frames(gif.bytes, "image/gif");
				const again = await engine.optimize(out.bytes.buffer, "wrong", recipe);
				return {
					roundTrip,
					still: still.status === "unchanged" && still.reason,
					again: again.status === "unchanged" && again.reason,
					kind: out.kind,
					smaller: out.bytes.length < bytes.length,
					input,
					output,
				};
			},
			fixture("sequence.gif"),
			DEFAULT_RECIPE,
		);
		expect(result).toMatchObject({ still: "animation", again: "animation", kind: "webp", smaller: true });
		if ("input" in result) {
			expect(result.input.loops).toEqual(2);
			expect(result.input.result.map((x) => x[0])).toEqual([80000, 120000, 180000, 230000]);
			expect(result.output).toEqual(result.input);
			expect(result.roundTrip).toEqual(result.input);
		}
	});
	it("applies orientation exactly once and carries reset EXIF and XMP through JPEG, PNG and WebP", async () => {
		const results = await browser.executeObsidian(
			async ({ app }, base64, recipe) => {
				const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
					.plugins["image-station"]!;
				let b = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
				const rows = [];
				for (const format of ["png", "webp", "jpeg"] as const) {
					const out = await engine.optimize(b.buffer, "test", {
						...recipe,
						type: format,
						detail: "number",
						keepMetadata: true,
					});
					if (out.status !== "optimized") throw new Error();
					b = out.bytes;
					const bitmap = await createImageBitmap(new Blob([b]));
					const ctx = new OffscreenCanvas(50, 80).getContext("2d")!;
					ctx.drawImage(bitmap, 0, 0);
					const xml = new TextDecoder().decode(b);
					rows.push([
						out.before.width,
						out.before.height,
						bitmap.width,
						bitmap.height,
						ctx.getImageData(20, 10, 1, 1).data[0]! > 230,
						ctx.getImageData(20, 60, 1, 1).data[2]! > 230,
						out.after.hasMetadata,
						xml.includes("Test-camera"),
						xml.includes('tiff:Orientation="1"'),
						xml.includes("II*"),
					]);
				}
				return rows;
			},
			fixture("oriented.jpg"),
			DEFAULT_RECIPE,
		);
		expect(results).toEqual(Array(3).fill([50, 80, 50, 80, true, true, true, true, true, true]));
	});
	it("rewrites an embedded picture without changing the SVG structure, keeps animations and rasterizes only on request", async () => {
		const result = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const ctx = new OffscreenCanvas(480, 320).getContext("2d")!;
			ctx.fillStyle = "#ff0000";
			ctx.fillRect(0, 0, 480, 320);
			const encoded = await (await ctx.canvas.convertToBlob()).arrayBuffer();
			const svg =
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320"><style>text{font-size:12px}</style><image id="photo" width="480" height="320" href="data:image/png;base64,' +
				btoa(String.fromCharCode(...new Uint8Array(encoded))) +
				'"/><text x="30" y="40">Small label</text></svg>';
			const bytes = new TextEncoder().encode(svg).buffer;
			const out = await engine.optimize(bytes, "test", recipe);
			const converted = await engine.optimize(bytes, "test", {
				...recipe,
				type: "png",
				detail: "number",
				drawings: true,
				maxEdge: 1,
			});
			const left = await engine.optimize(bytes, "test", { ...recipe, type: "webp", detail: "number" });
			const animated = await engine.optimize(
				new TextEncoder().encode(
					svg.replace("</svg>", '<animate attributeName="opacity" dur="1s" values="0;1"/></svg>'),
				).buffer,
				"a",
				{ ...recipe, type: "webp", detail: "number" },
			);
			if (out.status !== "optimized" || converted.status !== "optimized") return null;
			const text = new TextDecoder().decode(out.bytes);
			return [
				out.kind,
				out.bytes.length < bytes.byteLength,
				out.similarity,
				text.replace(/data:image[^"]+/, "") === svg.replace(/data:image[^"]+/, ""),
				converted.kind,
				converted.after.width,
				converted.after.height,
				animated.status === "unchanged" && animated.reason,
				left.status === "unchanged" && left.reason,
			];
		}, DEFAULT_RECIPE);
		expect(result).toEqual(["svg", true, 1, true, "png", 480, 320, "animation", "drawing"]);
	});
});

describe("Colour profiles", () => {
	it("retains colours beyond sRGB on a Display P3 canvas", async () => {
		const channels = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const canvas = new OffscreenCanvas(64, 64);
			const ctx = canvas.getContext("2d", { colorSpace: "display-p3" })!;
			ctx.fillStyle = "color(display-p3 1 0.2 0.1)";
			ctx.fillRect(0, 0, 64, 64);
			const png = await (await canvas.convertToBlob()).arrayBuffer();
			const webp = await (await canvas.convertToBlob({ type: "image/webp", quality: 1 })).arrayBuffer();
			const rows = [];
			for (const [type, detail, bytes] of [
				["png", "every-pixel", webp],
				["jpeg", "number", png],
				["webp", "number", png],
				["avif", "number", png],
			] as const) {
				const result = await engine.optimize(bytes.slice(0), "test", { ...recipe, type, detail, quality: 95 });
				if (result.status !== "optimized") throw new Error(type);
				const img = await createImageBitmap(new Blob([result.bytes]));
				ctx.drawImage(img, 0, 0);
				rows.push([...ctx.getImageData(0, 0, 1, 1, { colorSpace: "display-p3" }).data]);
			}
			return rows;
		}, DEFAULT_RECIPE);
		for (const [red, green, blue] of channels) {
			expect(red).toBeGreaterThan(248);
			expect(Math.abs(green! - 51)).toBeLessThan(6);
			expect(Math.abs(blue! - 26)).toBeLessThan(6);
		}
	});
});

describe("Optimization and worker lifetime", () => {
	it("keeps every pixel of soft see-through edges when it changes the file type", async () => {
		const outcomes = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const canvas = new OffscreenCanvas(300, 300),
				ctx = canvas.getContext("2d")!;
			const fade = ctx.createLinearGradient(0, 0, 300, 300);
			fade.addColorStop(0, "rgb(200 40 90)");
			fade.addColorStop(1, "rgb(30 90 220 / 0%)");
			const drawings = [
				() => {
					ctx.fillStyle = "#2563eb";
					ctx.arc(150, 150, 120, 0, 7);
					ctx.fill();
				},
				() => {
					ctx.fillStyle = fade;
					ctx.fillRect(0, 0, 300, 300);
				},
			];
			const outcomes = [];
			for (const draw of drawings) {
				ctx.clearRect(0, 0, 300, 300);
				draw();
				const exact = { ...recipe, detail: "every-pixel" } as const;
				const png = await (await canvas.convertToBlob()).arrayBuffer();
				const webp = await engine.optimize(png, "a.png", { ...exact, type: "webp" });
				if (webp.status !== "optimized") return webp.reason;
				const back = await engine.optimize(webp.bytes.slice().buffer, "a.webp", { ...exact, type: "png" });
				if (back.status !== "optimized") return back.reason;
				outcomes.push([webp.kind, webp.similarity, back.kind, back.similarity]);
			}
			return outcomes;
		}, DEFAULT_RECIPE);
		expect(outcomes).toEqual([
			["webp", 1, "png", 1],
			["webp", 1, "png", 1],
		]);
	});

	it("keeps displayed RGBA exactly, writes a palette and honours the savings threshold and matte", async () => {
		const result = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const canvas = new OffscreenCanvas(321, 225),
				ctx = canvas.getContext("2d", { willReadFrequently: true })!;
			ctx.fillStyle = "#00ff00";
			ctx.fillRect(40, 40, 160, 90);
			ctx.fillStyle = "rgb(0 0 255 / 50%)";
			ctx.fillRect(150, 100, 140, 90);
			const pixels = ctx.getImageData(0, 0, 321, 225);
			const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
			const saved = await engine.encode(pixels, "png", null);
			if (saved[25] !== 3 || saved.length >= bytes.length) throw new Error("Editor did not pack the palette");
			ctx.clearRect(0, 0, 321, 225);
			ctx.drawImage(await createImageBitmap(new Blob([saved])), 0, 0);
			if (!ctx.getImageData(0, 0, 321, 225).data.every((v, i) => v === pixels.data[i]))
				throw new Error("Editor changed a pixel");
			const results = [];
			const choices: [string, Partial<typeof recipe>][] = [
				["lossless", { detail: "every-pixel" }],
				["same-type", { type: "keep" }],
				["smart", {}],
				["convert", { type: "jpeg", detail: "number", quality: 96 }],
			];
			for (const [method, choice] of choices) {
				const out = await engine.optimize(bytes.buffer, "test", {
					...recipe,
					...choice,
					matte: "#ff0000",
				});
				if (out.status !== "optimized") throw new Error(method);
				const image = await createImageBitmap(new Blob([out.bytes]));
				ctx.clearRect(0, 0, 321, 225);
				ctx.drawImage(image, 0, 0);
				const data = ctx.getImageData(0, 0, 321, 225).data;
				results.push([
					method,
					out.kind,
					out.bytes.length < bytes.length,
					out.after.transparent,
					method === "convert" ? data[0]! > 240 && data[1]! < 10 : data.every((v, i) => v === pixels.data[i]),
					method === "same-type" ? out.bytes[25] : null,
				]);
			}
			const skipped = await engine.optimize(bytes.buffer, "test", { ...recipe, minSavingPercent: 100 });
			return [results, skipped.status === "unchanged" && skipped.reason];
		}, DEFAULT_RECIPE);
		expect(result).toEqual([
			[
				["lossless", expect.stringMatching(/png|webp/), true, true, true, null],
				["same-type", "png", true, true, true, 3],
				["smart", expect.stringMatching(/png|webp/), true, true, true, null],
				["convert", "jpeg", false, false, true, null],
			],
			"already-small",
		]);
	});
	it("cancels running and waiting work, rejects bad inputs and starts a replacement worker", async () => {
		const result = await browser.executeObsidian(async ({ app }, base64) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
			const error = (e: Error) => e.name;
			const controller = new AbortController();
			const tasks = Array.from({ length: engine.concurrency + 2 }, () =>
				engine.encode(new ImageData(512, 512), "avif", 100, { signal: controller.signal }).catch(error),
			);
			controller.abort();
			const cancelled = await Promise.all(tasks);
			const huge = bytes.slice();
			new DataView(huge.buffer).setUint32(16, 9999999);
			const bad = await Promise.all(
				[huge.buffer, bytes.slice(0, -10).buffer, new ArrayBuffer(5)].map((b) =>
					engine.inspect(b, "test.png").catch(error),
				),
			);
			const info = await engine.inspect(bytes.buffer, "no extension");
			return [cancelled.every((x) => x === "AbortError"), bad, info.kind, info.width];
		}, fixture("sample.png"));
		expect(result).toEqual([true, ["PictureError", "PictureError", "PictureError"], "png", 96]);
	});
	it("spends more bytes when more detail is kept on a textured picture", async () => {
		const results = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const image = new ImageData(420, 300);
			let seed = 7;
			for (let i = 0; i < image.data.length; i += 4) {
				seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
				const value = seed >>> 24;
				image.data.set([value, value, value, 255], i);
			}
			const input = await engine.encode(image, "png", 100),
				rows = [];
			for (const detail of ["highest", "balanced", "smallest"] as const) {
				const out = await engine.optimize(input.buffer, "texture", { ...recipe, detail });
				if (out.status !== "optimized") throw new Error(detail);
				rows.push({ size: out.bytes.length, score: out.similarity });
			}
			return rows;
		}, DEFAULT_RECIPE);
		expect(results[0]!.size).toBeGreaterThan(results[1]!.size * 1.1);
		expect(results[1]!.size).toBeGreaterThan(results[2]!.size * 1.1);
		expect(results[0]!.score).toBeGreaterThan(0.984);
		expect(results[1]!.score).toBeGreaterThan(0.954);
		expect(results[2]!.score).toBeGreaterThan(0.889);
	});
});

describe("Converting with a chosen detail", () => {
	it("makes the chosen type at every detail it can deliver, and never more bytes for less detail", async () => {
		const rows = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const image = new ImageData(360, 240);
			let seed = 11;
			for (let i = 0; i < image.data.length; i += 4) {
				seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
				const x = (i / 4) % 360;
				image.data.set([(x * 0.6 + (seed >>> 27)) | 0, 90 + (seed >>> 28), 200 - ((x / 3) | 0), 255], i);
			}
			const input = await engine.encode(image, "png", 100);
			const rows: Record<string, { kind: string; sizes: number[] }> = {};
			for (const type of ["webp", "avif", "jpeg", "png"] as const) {
				const row = { kind: "", sizes: [] as number[] };
				for (const detail of ["highest", "balanced", "smallest"] as const) {
					// The PNG is made from a WebP, so that every result here is a change of type.
					const from = type === "png" ? await engine.encode(image, "webp", 95) : input;
					const out = await engine.optimize(from.slice().buffer, "a", { ...recipe, type, detail });
					if (out.status !== "optimized") throw new Error(`${type} ${detail} ${out.reason}`);
					row.kind = (await engine.inspect(out.bytes.slice().buffer, "a")).kind;
					row.sizes.push(out.bytes.length);
				}
				rows[type] = row;
			}
			const exact = await engine.optimize(input.slice().buffer, "a", {
				...recipe,
				type: "webp",
				detail: "every-pixel",
			});
			if (exact.status !== "optimized") throw new Error(exact.reason);
			const context = new OffscreenCanvas(360, 240).getContext("2d")!;
			context.drawImage(await createImageBitmap(new Blob([exact.bytes])), 0, 0);
			const pixels = context.getImageData(0, 0, 360, 240).data;
			const impossible = await engine.optimize(input.slice().buffer, "a", {
				...recipe,
				type: "jpeg",
				detail: "every-pixel",
			});
			return {
				rows,
				exact: pixels.every((value, index) => value === image.data[index]),
				impossible: impossible.status === "unchanged" && impossible.reason,
			};
		}, DEFAULT_RECIPE);
		for (const type of ["webp", "avif", "jpeg"]) {
			const { kind, sizes } = rows.rows[type]!;
			expect(kind).toBe(type);
			// Two levels may settle on the same quality, but less detail must never cost more.
			expect(sizes[0]).toBeGreaterThanOrEqual(sizes[1]!);
			expect(sizes[1]).toBeGreaterThanOrEqual(sizes[2]!);
			expect(sizes[0]).toBeGreaterThan(sizes[2]!);
		}
		expect(rows.rows.png!.kind).toBe("png");
		expect([rows.exact, rows.impossible]).toEqual([true, "unsupported"]);
	});
	it("converts even when the file grows, and keeps its type only when it shrinks", async () => {
		const result = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const image = new ImageData(300, 200);
			for (let i = 0; i < image.data.length; i += 4)
				image.data.set([(i * 7) % 251, (i * 13) % 241, (i * 3) % 239, 255], i);
			const jpeg = await engine.encode(image, "jpeg", 40);
			const png = await engine.optimize(jpeg.slice().buffer, "a", {
				...recipe,
				type: "png",
				detail: "every-pixel",
			});
			const same = await engine.optimize(jpeg.slice().buffer, "a", {
				...recipe,
				type: "jpeg",
				detail: "highest",
			});
			return [
				png.status === "optimized" && png.kind,
				png.status === "optimized" && png.bytes.length > jpeg.length,
				same.status === "unchanged" && same.reason,
			];
		}, DEFAULT_RECIPE);
		expect(result).toEqual(["png", true, "already-small"]);
	});
});

describe("Same-type output", () => {
	it("shrinks JPEG, WebP and AVIF at the requested edge without switching types", async () => {
		const result = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const canvas = new OffscreenCanvas(480, 320),
				ctx = canvas.getContext("2d")!;
			for (let x = 0; x < 480; x++) {
				ctx.fillStyle = "rgb(" + (x % 256) + ",80," + Math.floor(x / 2) + ")";
				ctx.fillRect(x, 0, 1, 320);
			}
			const rows = [];
			for (const format of ["jpeg", "webp", "avif"] as const) {
				const input = await engine.encode(ctx.getImageData(0, 0, 480, 320), format, 98);
				const out = await engine.optimize(input.buffer, "test.jpeg", {
					...recipe,
					type: "keep",
					maxEdge: 120,
					detail: "smallest",
				});
				if (out.status !== "optimized") throw new Error(format);
				const info = await engine.inspect(out.bytes.buffer, "test");
				rows.push([info.kind, out.extension, info.width, info.height, out.bytes.length < input.length]);
			}
			return rows;
		}, DEFAULT_RECIPE);
		expect(result).toEqual(["jpeg", "webp", "avif"].map((k) => [k, k, 120, 80, true]));
	});
	it("keeps SVG labels, styles, masks, filters and identifiers while compacting markup", async () => {
		const result = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const text =
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90"><!-- removable comment padding for this example --><defs><mask id="m"><rect width="160" height="90" fill="white"/></mask><filter id="f"><feGaussianBlur stdDeviation="0.4"/></filter></defs><style>text{font-family:serif}</style><text      x = "12"    y = "38" mask="url(#m)" filter="url(#f)">A   B</text></svg>';
			const out = await engine.optimize(new TextEncoder().encode(text).buffer, "test", {
				...recipe,
				type: "keep",
			});
			if (out.status !== "optimized") return null;
			return [
				out.kind,
				out.similarity,
				new TextDecoder().decode(out.bytes) ===
					text.replace(/<!--.*?-->/, "").replace('      x = "12"    y = ', ' x="12" y='),
			];
		}, DEFAULT_RECIPE);
		expect(result).toEqual(["svg", 1, true]);
	});
});

describe("Camera details", () => {
	const recipe = DEFAULT_RECIPE;

	it("removes them from pictures that cannot get any smaller, without turning or changing the picture", async () => {
		const rows = await browser.executeObsidian(
			async ({ app }, base64, recipe) => {
				const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
					.plugins["image-station"]!;
				const photo = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
				const pixels = async (bytes: BufferSource) => {
					const bitmap = await createImageBitmap(new Blob([bytes]));
					const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
					ctx.drawImage(bitmap, 0, 0);
					return [
						bitmap.width,
						bitmap.height,
						...ctx.getImageData(0, 0, bitmap.width, bitmap.height).data,
					].join();
				};
				const rows = [];
				for (const kind of ["jpeg", "png", "webp"] as const) {
					const withDetails =
						kind === "jpeg"
							? photo
							: await engine
									.optimize(photo.slice().buffer, "a", {
										...recipe,
										type: kind,
										detail: "number",
										keepMetadata: true,
									})
									.then((out) => (out.status === "optimized" ? out.bytes : null));
					if (!withDetails) throw new Error("not converted");
					// Nothing can save this much, so only the details can change.
					const strict = { ...recipe, type: "keep" as const, minSavingPercent: 90 };
					const out = await engine.optimize(withDetails.slice().buffer, "a", strict);
					const kept = await engine.optimize(withDetails.slice().buffer, "a", {
						...strict,
						keepMetadata: true,
					});
					if (out.status !== "optimized") throw new Error(kind + " still has its details");
					const text = new TextDecoder("latin1").decode(out.bytes);
					rows.push([
						out.before.hasMetadata,
						out.after.hasMetadata,
						(await engine.inspect(out.bytes.slice().buffer, "a")).hasMetadata,
						text.includes("Test-camera"),
						(await pixels(out.bytes)) === (await pixels(withDetails)),
						kept.status,
					]);
				}
				return rows;
			},
			fixture("oriented.jpg"),
			recipe,
		);
		expect(rows).toEqual(Array(3).fill([true, false, false, false, true, "unchanged"]));
	});

	it("removes a location from a drawing and from the pictures inside it", async () => {
		const result = await browser.executeObsidian(
			async ({ app }, base64, recipe) => {
				const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
					.plugins["image-station"]!;
				const drawing = (metadata: string) =>
					new TextEncoder().encode(
						'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 160">' +
							metadata +
							'<image width="100" height="160" href="data:image/jpeg;base64,' +
							base64 +
							'"/><text x="5" y="20">metadata</text></svg>',
					).buffer;
				const metadata =
					'<metadata id="m" xmlns:exif="http://ns.adobe.com/exif/1.0/"><exif:GPSLatitude>51.5</exif:GPSLatitude></metadata>';
				const out = await engine.optimize(drawing(metadata), "a", { ...recipe, minSavingPercent: 90 });
				const kept = await engine.optimize(drawing(metadata), "a", { ...recipe, keepMetadata: true });
				if (out.status !== "optimized") return null;
				const text = new TextDecoder().decode(out.bytes);
				return [
					out.after.hasMetadata,
					text.includes("GPS"),
					text.includes(">metadata</text>"),
					(await engine.inspect(out.bytes.slice().buffer, "a")).hasMetadata,
					kept.status === "unchanged" || new TextDecoder().decode(kept.bytes).includes("GPSLatitude"),
				];
			},
			fixture("oriented.jpg"),
			recipe,
		);
		expect(result).toEqual([false, false, true, false, true]);
	});

	it("reaches pictures inside a drawing that names its elements with a prefix, and says when details stay", async () => {
		const result = await browser.executeObsidian(
			async ({ app }, base64, recipe) => {
				const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
					.plugins["image-station"]!;
				const photo = `data:image/jpeg;base64,${base64}`;
				const drawing = (body: string) =>
					new TextEncoder().encode(
						'<svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg" viewBox="0 0 100 160"><!-- padding to take out -->' +
							body +
							"</svg>",
					).buffer;
				const image = await engine.optimize(
					drawing(`<s:image width="100" height="160" href="${photo}"/>`),
					"a",
					{ ...recipe, minSavingPercent: 0 },
				);
				const style = await engine.optimize(
					drawing(
						`<s:style>.a{fill:red;background:url(${photo})}</s:style><s:rect class="a" width="9" height="9"/>`,
					),
					"a",
					{ ...recipe, minSavingPercent: 0 },
				);
				return [image, style].map((out) => out.status === "optimized" && out.after.hasMetadata);
			},
			fixture("oriented.jpg"),
			recipe,
		);
		expect(result).toEqual([false, true]);
	});

	it("leaves a photo that holds a second picture whole when nothing may be lost", async () => {
		const result = await browser.executeObsidian(
			async ({ app }, base64, recipe) => {
				const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
					.plugins["image-station"]!;
				const photo = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
				const index = [255, 226, 0, 14, 77, 80, 70, 0, 73, 73, 42, 0, 8, 0, 0, 0];
				const pair = await new Blob([
					photo.slice(0, 2),
					new Uint8Array(index),
					photo.slice(2),
					photo,
				]).arrayBuffer();
				const whole = await engine.optimize(pair.slice(0), "a", { ...recipe, detail: "every-pixel" });
				const shrunk = await engine.optimize(pair.slice(0), "a", { ...recipe, type: "keep" });
				return [
					whole.status === "unchanged" && whole.reason,
					whole.before.hasMetadata,
					shrunk.status === "optimized" && shrunk.after.hasMetadata,
				];
			},
			fixture("oriented.jpg"),
			recipe,
		);
		expect(result).toEqual(["unsupported", true, false]);
	});

	it("finds what ImageMagick writes about a photo, and reads a JPEG with a full Photoshop block", async () => {
		const result = await browser.executeObsidian(
			async ({ app }, base64, recipe) => {
				const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
					.plugins["image-station"]!;
				const canvas = new OffscreenCanvas(40, 30);
				canvas.getContext("2d")!.fillRect(5, 5, 20, 9);
				const png = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
				const withText = (type: string, key: string) => {
					const text = new TextEncoder().encode(type + key + "\0" + "some value");
					const size = new DataView(new ArrayBuffer(4));
					size.setUint32(0, text.length - 4);
					// The header ends at byte 33. Readers here do not check the sum that follows a chunk.
					return new Blob([png.slice(0, 33), size, text, new Uint8Array(4), png.slice(33)]).arrayBuffer();
				};
				const found = [];
				for (const [type, key] of [
					["zTXt", "Raw profile type exif"],
					["iTXt", "Raw profile type iptc"],
					["tEXt", "exif:GPSLatitude"],
					["tEXt", "date:create"],
				] as const)
					found.push((await engine.inspect(await withText(type, key), "a.png")).hasMetadata);
				const bare = await engine.optimize(await withText("zTXt", "Raw profile type exif"), "a.png", {
					...recipe,
					type: "keep",
				});
				const photo = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
				const block = new Uint8Array([255, 237, 255, 255, ...new Uint8Array(65533)]);
				const full = await new Blob([photo.slice(0, 2), block, photo.slice(2)]).arrayBuffer();
				return {
					found,
					cleaned: bare.status === "optimized" && !bare.after.hasMetadata,
					width: (await engine.inspect(full, "a.jpg")).width > 0,
				};
			},
			fixture("oriented.jpg"),
			recipe,
		);
		expect(result).toEqual({ found: [true, true, true, false], cleaned: true, width: true });
	});

	it("keeps drawings that their app can still open, unless asked to flatten them", async () => {
		const result = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const scene =
				"<!-- payload-type:application/vnd.excalidraw+json --><!-- payload-start -->QUJD<!-- payload-end -->";
			const svg = new TextEncoder().encode(
				`<svg   xmlns="http://www.w3.org/2000/svg"     viewBox="0 0 90 60"><metadata>${scene}</metadata>` +
					'<rect     width="40"      height="20"      fill="red"/></svg>',
			).buffer;
			const drawing = await engine.optimize(svg, "a.svg", { ...recipe, minSavingPercent: 0 });
			const canvas = new OffscreenCanvas(40, 30);
			canvas.getContext("2d")!.fillRect(5, 5, 20, 9);
			const png = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
			const text = new TextEncoder().encode("tEXtmxfile\0<mxfile/>");
			const size = new DataView(new ArrayBuffer(4));
			size.setUint32(0, text.length - 4);
			const diagram = await new Blob([
				png.slice(0, 33),
				size,
				text,
				new Uint8Array(4),
				png.slice(33),
			]).arrayBuffer();
			const reasons = [];
			for (const choice of [
				{},
				{ type: "webp", detail: "number" },
				{ type: "webp", detail: "number", drawings: true },
			] as const) {
				const out = await engine.optimize(diagram.slice(0), "a.png", { ...recipe, ...choice });
				reasons.push(out.status === "unchanged" ? out.reason : out.status);
			}
			return {
				drawing: drawing.status === "optimized" && new TextDecoder().decode(drawing.bytes).includes(scene),
				reasons,
			};
		}, recipe);
		expect(result).toEqual({ drawing: true, reasons: ["editable", "editable", "optimized"] });
	});

	it("repacks 16-bit PNG without changing the low byte of any sample", async () => {
		const result = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const chunk = (id: string, data: Uint8Array) => {
				const body = new Uint8Array([...new TextEncoder().encode(id), ...data]);
				let crc = -1;
				for (const value of body) {
					crc ^= value;
					for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
				}
				const out = new DataView(new ArrayBuffer(body.length + 8));
				out.setUint32(0, data.length);
				new Uint8Array(out.buffer).set(body, 4);
				out.setUint32(body.length + 4, ~crc >>> 0);
				return new Uint8Array(out.buffer);
			};
			const size = 64;
			const head = new Uint8Array([0, 0, 0, size, 0, 0, 0, size, 16, 0, 0, 0, 0]);
			const rows = new Uint8Array(size * (1 + size * 2));
			for (let y = 0; y < size; y++)
				for (let x = 0; x < size; x++) {
					rows[y * (1 + size * 2) + 1 + x * 2] = y * 4;
					rows[y * (1 + size * 2) + 2 + x * 2] = x * 4;
				}
			const packed = await new Response(
				new Blob([rows]).stream().pipeThrough(new CompressionStream("deflate")),
			).arrayBuffer();
			const picture = await new Blob([
				new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
				chunk("IHDR", head),
				chunk("IDAT", new Uint8Array(packed)),
				chunk("IEND", new Uint8Array()),
			]).arrayBuffer();
			const limited = await engine.optimize(picture.slice(0), "a", {
				...recipe,
				detail: "every-pixel",
				maxEdge: 32,
			});
			if (limited.status === "optimized")
				throw new Error("Returned " + limited.after.width + " pixels for a 32 pixel limit");
			const exact = await engine.optimize(picture.slice(0), "a", { ...recipe, detail: "every-pixel" });
			const smart = await engine.optimize(picture.slice(0), "a", { ...recipe, minSavingPercent: 0 });
			if (exact.status !== "optimized") throw new Error(exact.reason);
			const offset = new TextDecoder("latin1").decode(exact.bytes).indexOf("IDAT");
			const length = new DataView(exact.bytes.buffer).getUint32(offset - 4);
			const unpacked = new Uint8Array(
				await new Response(
					new Blob([exact.bytes.slice(offset + 4, offset + 4 + length)])
						.stream()
						.pipeThrough(new DecompressionStream("deflate")),
				).arrayBuffer(),
			);
			// The fixture is a horizontal low-byte ramp and a vertical high-byte ramp.
			const stride = 1 + size * 2;
			for (let y = 0; y < size; y++) {
				const filter = unpacked[y * stride]!;
				for (let x = 0; x < size * 2; x++) {
					const i = y * stride + 1 + x;
					const a = x >= 2 ? unpacked[i - 2]! : 0,
						b = y ? unpacked[i - stride]! : 0,
						c = x >= 2 && y ? unpacked[i - stride - 2]! : 0;
					const dist = [a, b, c].map((v) => Math.abs(a + b - c - v));
					const predictor = [0, a, b, (a + b) >> 1, [a, b, c][dist.indexOf(Math.min(...dist))]][filter];
					if (predictor === undefined) throw new Error("Unknown filter");
					unpacked[i] = unpacked[i]! + predictor;
					if (unpacked[i] !== rows[i]) throw new Error("Sample changed");
				}
			}
			return [
				exact.bytes[24],
				exact.bytes.length < picture.byteLength,
				exact.similarity,
				smart.status === "optimized" && smart.technique.includes("every pixel"),
			];
		}, recipe);
		expect(result).toEqual([16, true, 1, false]);
	});
});

describe("Compression choices", () => {
	it("fits irregular black and white detail losslessly before reducing the dimensions", async () => {
		const results = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const image = new ImageData(800, 800);
			let seed = 17;
			for (let i = 0; i < image.data.length; i += 4) {
				seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
				const c = seed >>> 31 ? 255 : 0;
				image.data.set([c, c, c, 255], i);
			}
			const bytes = (
				await engine.copyAs(
					[{ bytes: (await engine.encode(image, "png", null)).buffer, name: "dots.png" }],
					"bmp",
				)
			).buffer;
			const rows = [];
			for (const type of ["webp", "smart"] as const) {
				const out = await engine.optimize(bytes, "dots.bmp", {
					...recipe,
					type,
					detail: "size",
					targetBytes: 100000,
				});
				if (out.status !== "optimized") throw new Error(out.reason);
				const bitmap = await createImageBitmap(new Blob([out.bytes]));
				const ctx = new OffscreenCanvas(800, 800).getContext("2d")!;
				ctx.drawImage(bitmap, 0, 0);
				rows.push([
					bitmap.width,
					bitmap.height,
					out.bytes.length <= 100000,
					ctx.getImageData(0, 0, 800, 800).data.every((c, i) => c === image.data[i]),
				]);
			}
			return rows;
		}, DEFAULT_RECIPE);
		expect(results).toEqual([
			[800, 800, true, true],
			[800, 800, true, true],
		]);
	});

	it("fits a full-size palette when lossless files miss the budget", async () => {
		const result = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const image = new ImageData(800, 800);
			let seed = 17;
			// Over 256 colours, all within seven steps of either black or white.
			for (let i = 0; i < image.data.length; i += 4) {
				seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
				const c = seed >>> 31 ? 248 : 0;
				image.data.set([c + (seed & 7), c + ((seed >>> 3) & 7), c + ((seed >>> 6) & 7), 255], i);
			}
			const input = await engine.encode(image, "png", null);
			const out = await engine.optimize(input.buffer, "dots.png", {
				...recipe,
				detail: "size",
				targetBytes: 100000,
			});
			if (out.status !== "optimized") throw new Error(out.reason);
			const bitmap = await createImageBitmap(new Blob([out.bytes]));
			const ctx = new OffscreenCanvas(800, 800).getContext("2d")!;
			ctx.drawImage(bitmap, 0, 0);
			return [
				bitmap.width,
				bitmap.height,
				out.bytes.length <= 100000,
				ctx.getImageData(0, 0, 800, 800).data.every((c, i) => Math.abs(c - image.data[i]!) <= 7),
			];
		}, DEFAULT_RECIPE);
		expect(result).toEqual([800, 800, true, true]);
	});

	it("replaces JPEG Huffman tables without changing a displayed sample or camera tag", async () => {
		// oriented.jpg with standard tables from jpegtran -copy all (no optimization).
		const standard =
			"/9j/4QAiRXhpZgAASUkqAAgAAAABABIBAwABAAAABgAAAAAAAAD/4QCaaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wLwA8eDp4bXBtZXRhIHhtbG5zOng9ImFkb2JlOm5zOm1ldGEvIiB4bWxuczp0aWZmPSJodHRwOi8vbnMuYWRvYmUuY29tL3RpZmYvMS4wLyIgdGlmZjpPcmllbnRhdGlvbj0iNiI+VGVzdC1jYW1lcmE8L3g6eG1wbWV0YT7/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAAyAFADAREAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD50r8MP9UwoAKACgAoA8Cr/cY/x0CgAoAKACgD32v8OT/YsKACgAoAKAPAq/3GP8dAoAKACgAoA99r/Dk/2LCgAoAKACgDwKv9xj/HQKACgAoAKAPfa/w5P9iwoAKACgAoA8Cr/cY/x0CgAoAKACgD32v8OT/YsKACgAoAKAPAq/3GP8dAoAKACgAoA99r/Dk/2LCgAoAKACgDwKv9xj/HQKACgAoAKAPfa/w5P9iwoAKACgAoA8Cr/cY/x0CgAoAKACgD/9k=";
		const result = await browser.executeObsidian(
			async ({ app }, file, recipe) => {
				const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
					.plugins["image-station"]!;
				const source = Uint8Array.from(atob(file), (c) => c.charCodeAt(0));
				const out = await engine.optimize(source.slice().buffer, "photo", {
					...recipe,
					type: "keep",
					keepMetadata: true,
					detail: "every-pixel",
				});
				if (out.status !== "optimized") throw new Error(out.reason);
				async function pixels(bytes: Uint8Array<ArrayBuffer>) {
					const bitmap = await createImageBitmap(new Blob([bytes]));
					const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
					ctx.drawImage(bitmap, 0, 0);
					return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
				}
				const original = await pixels(source),
					packed = await pixels(out.bytes);
				const fit = await engine.optimize(source.buffer, "photo.jpg", {
					...recipe,
					type: "jpeg",
					keepMetadata: true,
					detail: "size",
					targetBytes: out.bytes.length,
				});
				if (fit.status !== "optimized") throw new Error(fit.reason);
				const budgeted = await pixels(fit.bytes);
				return [
					fit.bytes.length <= out.bytes.length &&
						budgeted.length === original.length &&
						budgeted.every((v, i) => v === original[i]),
					out.kind,
					out.bytes.length < source.length,
					out.after.width,
					out.after.height,
					new TextDecoder().decode(out.bytes).includes("Test-camera"),
					packed.every((v, i) => v === original[i]),
				];
			},
			standard,
			DEFAULT_RECIPE,
		);
		expect(result).toEqual([true, "jpeg", true, 50, 80, true, true]);
	});
	it("fits a byte ceiling, tries quality before scaling, and keeps normal candidates in thorough mode", async () => {
		const result = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const image = new ImageData(240, 160);
			let seed = 17;
			for (let i = 0; i < image.data.length; i += 4) {
				seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
				image.data.set([seed >>> 24, (seed >>> 16) & 255, (seed >>> 8) & 255, 255], i);
			}
			const input = await engine.encode(image, "png", null);
			const sizes = [];
			for (const targetBytes of [22000, 1000]) {
				const out = await engine.optimize(input.slice().buffer, "test", {
					...recipe,
					type: "jpeg",
					detail: "size",
					targetBytes,
				});
				if (out.status !== "optimized") throw new Error(out.reason);
				const bitmap = await createImageBitmap(new Blob([out.bytes]));
				sizes.push([out.bytes.length <= targetBytes, bitmap.width === 240, bitmap.height === 160]);
			}
			for (const type of ["webp", "png", "smart"] as const) {
				let normal = Infinity;
				for (const effort of ["normal", "thorough"] as const) {
					const out = await engine.optimize(input.slice().buffer, "test", { ...recipe, type, effort });
					const size = out.status === "optimized" ? out.bytes.length : input.length;
					if (size > normal) throw new Error(type + " grew");
					normal = size;
				}
			}
			const gif = await engine.optimize(input.buffer, "test", { ...recipe, type: "gif" });
			if (gif.status !== "optimized") throw new Error(gif.reason);
			return [sizes, gif.kind, (await createImageBitmap(new Blob([gif.bytes]))).width];
		}, DEFAULT_RECIPE);
		expect(result).toEqual([
			[
				[true, true, true],
				[true, false, false],
			],
			"gif",
			240,
		]);
	});
});

// Two independently stored, opaque frames with only one changed pixel, repeated three times.
function animatedPng() {
	const word = (n: number) => {
		const b = Buffer.alloc(4);
		b.writeUInt32BE(n);
		return b;
	};
	const chunk = (name: string, ...parts: Buffer[]) => {
		const body = Buffer.concat([Buffer.from(name), ...parts]);
		return Buffer.concat([word(body.length - 4), body, word(crc32(body))]);
	};
	const w = 64,
		h = 48;
	const frame = (n: number, delay: number) =>
		chunk("fcTL", word(n), word(w), word(h), word(0), word(0), Buffer.from([0, delay, 0, 100, 0, 0]));
	const data = Buffer.alloc((4 * w + 1) * h, 255);
	for (let y = 0; y < h; y++) data[y * (4 * w + 1)] = 0;
	const first = deflateSync(data, { level: 0 });
	data[1] = 0;
	return Buffer.concat([
		Buffer.from("89504e470d0a1a0a", "hex"),
		chunk("IHDR", word(w), word(h), Buffer.from([8, 6, 0, 0, 0])),
		chunk("acTL", word(2), word(3)),
		frame(0, 8),
		chunk("IDAT", first),
		frame(1, 12),
		chunk("fdAT", word(2), deflateSync(data, { level: 0 })),
		chunk("IEND"),
	]).toString("base64");
}
describe("Animated PNG", () => {
	it("keeps frame placement, durations and play count in PNG, GIF and WebP", async () => {
		const rows = await browser.executeObsidian(
			async ({ app }, file, recipe) => {
				const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
					.plugins["image-station"]!;
				const bytes = Uint8Array.from(atob(file), (c) => c.charCodeAt(0));
				const rows = [];
				const sized = await engine.optimize(bytes.slice().buffer, "clip", {
					...recipe,
					type: "webp",
					detail: "size",
					targetBytes: 500,
				});
				if (
					sized.status !== "optimized" ||
					sized.bytes.length > 500 ||
					!sized.after.animated ||
					sized.after.width !== 64
				)
					throw new Error("Animated budget");
				for (const type of ["keep", "webp", "gif"] as const) {
					const out = await engine.optimize(bytes.slice().buffer, "clip", { ...recipe, type });
					if (out.status !== "optimized") throw new Error(type + " " + out.reason);
					const decoder = new ImageDecoder({ type: "image/" + out.kind, data: out.bytes });
					await decoder.tracks.ready;
					const track = decoder.tracks.selectedTrack!;
					const samples = [];
					for (let i = 0; i < track.frameCount; i++) {
						const { image } = await decoder.decode({ frameIndex: i });
						const ctx = new OffscreenCanvas(64, 48).getContext("2d")!;
						ctx.drawImage(image, 0, 0);
						const pixels = ctx.getImageData(0, 0, 2, 1).data;
						samples.push([image.duration, pixels[0], pixels[4]]);
						image.close();
					}
					rows.push([out.kind, track.repetitionCount, samples, out.bytes.length < bytes.length]);
					decoder.close();
				}
				return rows;
			},
			animatedPng(),
			DEFAULT_RECIPE,
		);
		expect(rows).toEqual(
			["png", "webp", "gif"].map((kind) => [
				kind,
				2,
				[
					[80000, 255, 255],
					[120000, 0, 255],
				],
				true,
			]),
		);
	});
});

describe("Downsampling", () => {
	it("averages light and preserves colour at a transparent edge through the editor and preview", async () => {
		const samples = await browser.executeObsidian(async ({ app }) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const samples = [];
			for (const data of [
				[0, 0, 0, 255, 255, 255, 255, 255],
				[255, 0, 0, 0, 0, 0, 255, 255],
			]) {
				const png = await engine.encode(new ImageData(new Uint8ClampedArray(data), 2, 1), "png", null);
				const bitmap = await createImageBitmap(await engine.preview(png.buffer, "two pixels", 1));
				const ctx = new OffscreenCanvas(1, 1).getContext("2d")!;
				ctx.drawImage(bitmap, 0, 0);
				samples.push([...ctx.getImageData(0, 0, 1, 1).data]);
			}
			return samples;
		});
		expect(samples).toEqual([
			[188, 188, 188, 255],
			[0, 0, 255, 128],
		]);
	});
});

describe("Choosing a quality for the picture", () => {
	it("uses fewer bytes than WebP 84 for simple shapes and keeps the checked winner when searching further", async () => {
		const result = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const canvas = new OffscreenCanvas(480, 320);
			const ctx = canvas.getContext("2d")!;
			ctx.fillStyle = "white";
			ctx.fillRect(0, 0, 480, 320);
			for (let x = 0; x < 480; x += 32) {
				ctx.fillStyle = "rgb(" + (x % 220) + ",90,160)";
				ctx.beginPath();
				ctx.arc(x, 140, 66, 0, 2 * Math.PI);
				ctx.fill();
			}
			const source = ctx.getImageData(0, 0, 480, 320);
			const fixed = await engine.encode(source, "webp", 84);
			const png = await (await canvas.convertToBlob()).arrayBuffer();
			let previous = Infinity;
			const rows = [];
			for (const effort of ["normal", "thorough"] as const) {
				const out = await engine.optimize(png.slice(0), "shapes.png", {
					...recipe,
					type: "webp",
					detail: "balanced",
					effort,
				});
				if (out.status !== "optimized") throw new Error(out.reason);
				const bitmap = await createImageBitmap(new Blob([out.bytes]));
				ctx.drawImage(bitmap, 0, 0);
				const data = ctx.getImageData(0, 0, 480, 320).data;
				let error = 0;
				for (let i = 0; i < data.length; i++) error += Math.abs(data[i]! - source.data[i]!);
				rows.push([
					out.kind,
					bitmap.width,
					bitmap.height,
					out.bytes.length < fixed.length,
					out.bytes.length <= previous,
					error / data.length < 3,
				]);
				previous = out.bytes.length;
				bitmap.close();
			}
			return rows;
		}, DEFAULT_RECIPE);
		expect(result).toEqual(Array(2).fill(["webp", 480, 320, true, true, true]));
	});
});

describe("Large pictures", () => {
	it("obscures large text in the saved PNG and agrees with the quarter-size preview", async () => {
		const results = await browser.executeObsidian(async ({ app }) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const canvas = new OffscreenCanvas(4000, 1900),
				ctx = canvas.getContext("2d", { willReadFrequently: true })!;
			ctx.fillStyle = "white";
			ctx.fillRect(0, 0, 4000, 1900);
			ctx.fillStyle = "black";
			ctx.font = "60px sans-serif";
			ctx.fillText("Account 0123456789", 140, 175);
			ctx.fillText("Sample 0123456789", 140, 375);
			const preview = new OffscreenCanvas(1000, 475).getContext("2d", { willReadFrequently: true })!;
			preview.imageSmoothingQuality = "high";
			preview.drawImage(canvas, 0, 0, 1000, 475);
			const tone = {
				brightness: 0,
				contrast: 0,
				highlights: 0,
				shadows: 0,
				saturation: 0,
				warmth: 0,
				tint: 0,
				sharpness: 0,
				sepia: 0,
				invert: false,
			};
			const settings = (scale: number) => ({
				tone,
				scale,
				hidden: (["blur", "pixelate"] as const).map((how, i) => ({
					x: 100 * scale,
					y: (100 + 200 * i) * scale,
					width: 800 * scale,
					height: 100 * scale,
					how,
				})),
			});
			const small = await engine.develop(preview.getImageData(0, 0, 1000, 475), settings(0.25));
			const full = await engine.develop(ctx.getImageData(0, 0, 4000, 1900), settings(1));
			const saved = await engine.encode(full, "png", null);
			const bitmap = await createImageBitmap(new Blob([saved]));
			preview.drawImage(bitmap, 0, 0, 1000, 475);
			bitmap.close();
			const scaled = preview.getImageData(0, 0, 1000, 475);
			const rows = [];
			for (const top of [25, 75]) {
				let darkest = 255,
					delta = 0;
				for (let y = top; y < top + 25; y++)
					for (let x = 25; x < 225; x++) {
						const i = (y * 1000 + x) * 4;
						darkest = Math.min(darkest, scaled.data[i]!);
						delta += Math.abs(scaled.data[i]! - small.data[i]!);
					}
				rows.push([darkest, delta / 5000]);
			}
			return rows;
		});
		console.log("Covered text minimum intensity and mean preview difference", results);
		for (const [darkest, delta] of results) {
			expect(darkest).toBeGreaterThan(180);
			expect(delta).toBeLessThan(6);
		}
	});

	it("returns a checked file under budget if the worker timer expires during refinement", async () => {
		const row = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const image = new ImageData(1024, 1024);
			let seed = 11;
			for (let i = 0; i < image.data.length; i += 4) {
				seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
				image.data.set([seed >>> 24, (seed >>> 16) & 255, (seed >>> 8) & 255, 255], i);
			}
			const input = await engine.encode(image, "png", null);
			const timer = window.setTimeout,
				post = Worker.prototype.postMessage;
			let expire: (() => void) | undefined;
			let expired = false;
			window.setTimeout = new Proxy(timer, {
				apply(target, self, args) {
					if (args[1] === 60000) expire = args[0];
					return Reflect.apply(target, self, args);
				},
			});
			Worker.prototype.postMessage = new Proxy(post, {
				apply(target, worker, args) {
					if (args[0]?.task?.op === "optimize")
						worker.addEventListener(
							"message",
							({ data }: MessageEvent) => {
								if (data.candidate && expire) {
									expired = true;
									expire();
								}
							},
							{ once: true },
						);
					return Reflect.apply(target, worker, args);
				},
			});
			try {
				const out = await engine.optimize(input.buffer, "noise.png", {
					...recipe,
					detail: "size",
					targetBytes: 200000,
				});
				if (out.status !== "optimized") return [expired, out.reason];
				const bitmap = await createImageBitmap(new Blob([out.bytes]));
				return [expired, out.bytes.length <= 200000, bitmap.width, bitmap.height];
			} finally {
				window.setTimeout = timer;
				Worker.prototype.postMessage = post;
			}
		}, DEFAULT_RECIPE);
		expect(row).toEqual([true, true, 1024, 1024]);
	});

	it("gives every page its own time, and does not call a slow picture damaged", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const { buffer } = await engine.encode(new ImageData(8, 8), "png", null);
			const timer = window.setTimeout;
			const clocks: (() => void)[] = [];
			window.setTimeout = new Proxy(timer, {
				apply(target, self, args) {
					if (args[1] === 60000) clocks.push(args[0]);
					return Reflect.apply(target, self, args);
				},
			});
			try {
				await engine.copyAs(
					[1, 2, 3].map((page) => ({ bytes: buffer.slice(0), name: `${page}.png` })),
					"pdf",
				);
				const started = clocks.length;
				const slow = engine.preview(buffer.slice(0), "slow.png", 8).then(() => "", String);
				clocks[started]!();
				return [started, await slow];
			} finally {
				window.setTimeout = timer;
			}
		});
		expect(result[0]).toBe(4);
		expect(result[1]).toContain("took too long");
	});
});

describe("SVG size search", () => {
	it("never offers an embedded bitmap as the timeout result for the whole drawing", async () => {
		const result = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const canvas = new OffscreenCanvas(256, 256);
			const ctx = canvas.getContext("2d")!;
			ctx.fillStyle = "black";
			ctx.fillRect(0, 0, 256, 256);
			ctx.fillStyle = "white";
			ctx.fillRect(64, 64, 128, 128);
			const blob = await canvas.convertToBlob();
			if (blob.size < 512) throw new Error("Fixture already fits");
			const encoded = btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
			const svg = new TextEncoder().encode(
				'<svg xmlns="http://www.w3.org/2000/svg" width="192" height="96"><image width="96" height="96" href="data:image/png;base64,' +
					encoded +
					'"/><rect x="100" width="40" height="40" fill="red"/></svg>',
			);
			const post = Worker.prototype.postMessage;
			const stop = new AbortController();
			const candidates: string[] = [];
			Worker.prototype.postMessage = new Proxy(post, {
				apply(target, worker, args) {
					if (args[0]?.task?.op === "optimize")
						worker.addEventListener(
							"message",
							({ data }: MessageEvent) => {
								if (data.candidate) candidates.push(data.candidate.kind);
							},
							{ signal: stop.signal },
						);
					return Reflect.apply(target, worker, args);
				},
			});
			try {
				const out = await engine.optimize(svg.buffer, "chart.svg", {
					...recipe,
					detail: "size",
					targetBytes: 512,
				});
				return [out.status === "optimized" ? out.kind : out.status, candidates];
			} finally {
				stop.abort();
				Worker.prototype.postMessage = post;
			}
		}, DEFAULT_RECIPE);
		expect(result).toEqual(["svg", []]);
	});
});
