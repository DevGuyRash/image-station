import { browser, expect } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import type ImageStation from "../../../src/main";
import type { Recipe } from "../../../src/contracts";
import { DEFAULT_RECIPE } from "../../../src/recipe";

type Phone = "iphone" | "small-android" | "old-android" | "empty" | null;
interface Job {
	width: number;
	height: number;
	wide?: boolean;
	/** What the photo is kept as. A JPEG unless said otherwise. */
	from?: "png";
	/** A detailed square of few colors that repeats, instead of a photo. */
	pattern?: boolean;
	recipe?: Partial<Recipe>;
	/** Runs out of time as soon as there is a first good file. */
	hurry?: boolean;
}
interface Outcome {
	kind?: string;
	size?: [number, number];
	share?: number;
	/** How far the average color of a part is from the original, from 0 to 255. */
	off?: number;
	wide?: boolean;
	reason?: string;
	/** Not called an error, or the test runner would throw it. */
	failure?: string;
}

/** Makes a photo, optimizes it on a fresh engine that runs on `phone`, and opens the result without the plugin. */
async function optimize(phone: Phone, job: Job): Promise<Outcome> {
	const start = Date.now();
	const outcome = await browser.executeObsidian(
		async ({ app }, phone, job, defaults) => {
			const { plugins } = app as unknown as {
				plugins: {
					plugins: Record<string, ImageStation>;
					disablePlugin(id: string): Promise<void>;
					enablePlugin(id: string): Promise<void>;
				};
			};
			async function fresh() {
				await plugins.disablePlugin("image-station");
				await plugins.enablePlugin("image-station");
				return plugins.plugins["image-station"]!.engine;
			}
			// Safari draws nothing on a canvas of more than 4096 x 4096 pixels and writes PNG when asked for WebP.
			const iphone = () => {
				const context = OffscreenCanvasRenderingContext2D.prototype as unknown as Record<
					string,
					(...args: unknown[]) => void
				>;
				const over = ({ canvas }: { canvas: OffscreenCanvas }) => canvas.width * canvas.height > 4096 * 4096;
				for (const name of ["drawImage", "putImageData", "fillRect"]) {
					const real = context[name]!;
					context[name] = function (this: OffscreenCanvasRenderingContext2D, ...args: unknown[]) {
						if (!over(this)) real.apply(this, args);
					};
				}
				const convert = OffscreenCanvas.prototype.convertToBlob;
				OffscreenCanvas.prototype.convertToBlob = function (options) {
					return convert.call(this, options?.type === "image/webp" ? { type: "image/png" } : options);
				};
			};
			// Android opens a JPEG at seven eighths of its size when memory is short.
			const smallAndroid = () => {
				const open = self.createImageBitmap as (
					blob: Blob,
					options?: ImageBitmapOptions,
				) => Promise<ImageBitmap>;
				self.createImageBitmap = (async (blob: Blob, options?: ImageBitmapOptions) => {
					if (blob.type !== "image/jpeg") return open(blob, options);
					const { width } = await open(blob);
					return open(blob, { ...options, resizeWidth: Math.round((width * 7) / 8) });
				}) as typeof createImageBitmap;
			};
			// Without these two the worker asks the page to open pictures.
			const oldAndroid = () => {
				Object.assign(self, { OffscreenCanvas: undefined, createImageBitmap: undefined });
			};
			const empty = () => {
				const open = self.createImageBitmap as (blob: Blob) => Promise<ImageBitmap>;
				self.createImageBitmap = (async (blob: Blob) => {
					const { width, height } = await open(blob);
					const clear = new OffscreenCanvas(width, height);
					clear.getContext("2d");
					return open(await clear.convertToBlob());
				}) as typeof createImageBitmap;
			};
			const RealWorker = window.Worker;
			const RealImage = window.Image;
			const setups = { iphone, "small-android": smallAndroid, "old-android": oldAndroid, empty };
			const setup = phone && setups[phone];
			if (phone === "old-android")
				window.Image = class extends RealImage {
					override get naturalWidth() {
						return Math.round((super.naturalWidth * 7) / 8);
					}
				};
			if (setup)
				window.Worker = class extends RealWorker {
					constructor(url: string | URL) {
						// The test runner compiles names into its functions with a helper that the worker does not have.
						const code = `self.__name=(f)=>f;(${setup!.toString()})();importScripts(${JSON.stringify(String(url))});`;
						super(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
					}
					override postMessage(message: object, transfer?: unknown) {
						super.postMessage({ ...message, mobile: true }, transfer as Transferable[]);
					}
				};
			// The average color of every part, in 16 rows of 16. Shrinking would skip pixels where there is no graphics card.
			const look = async (blob: Blob) => {
				const bitmap = await createImageBitmap(blob);
				const { width, height } = bitmap;
				const rows = Math.floor(height / 16);
				const columns = Math.floor(width / 16);
				const context = new OffscreenCanvas(width, rows).getContext("2d", { willReadFrequently: true })!;
				const parts: number[] = [];
				for (let row = 0; row < 16; row++) {
					context.clearRect(0, 0, width, rows);
					context.drawImage(bitmap, 0, -row * rows);
					const { data } = context.getImageData(0, 0, width, rows);
					const sums = new Float64Array(16 * 4);
					for (let y = 0; y < rows; y++)
						for (let x = 0; x < columns * 16; x++)
							for (let c = 0; c < 4; c++)
								sums[Math.floor(x / columns) * 4 + c]! += data[(y * width + x) * 4 + c]!;
					parts.push(...sums.map((sum) => sum / rows / columns));
				}
				bitmap.close();
				return { size: [width, height] as [number, number], parts };
			};
			try {
				const engine = await fresh();
				const { width, height, wide, from, pattern, recipe, hurry } = job;
				{
					const colorSpace = wide ? "display-p3" : "srgb";
					const canvas = new OffscreenCanvas(width, height);
					const context = canvas.getContext("2d", { colorSpace })!;
					let seed = 5;
					const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24;
					const repeat = (side: number, color: (i: number) => number[]) => {
						const square = new ImageData(side, side, { colorSpace });
						for (let i = 0; i < square.data.length; i += 4) square.data.set(color(i), i);
						const tile = new OffscreenCanvas(side, side);
						tile.getContext("2d", { colorSpace })!.putImageData(square, 0, 0);
						context.fillStyle = context.createPattern(tile, "repeat")!;
						context.fillRect(0, 0, width, height);
					};
					if (pattern) repeat(128, () => [random() & 240, 90, 160, 255]);
					else {
						const sky = context.createLinearGradient(0, 0, width, height);
						sky.addColorStop(0, wide ? "color(display-p3 0 0.9 0.2)" : "#3070c0");
						sky.addColorStop(1, "#d08040");
						context.fillStyle = sky;
						context.fillRect(0, 0, width, height);
						// Grain, so that only a lossy file can be much smaller.
						repeat(256, () => [random(), random(), random(), 20]);
					}
					let photo = await canvas.convertToBlob({ type: `image/${from ?? "jpeg"}`, quality: 0.95 });
					if (!wide && !from) {
						// Leave out the color profile, the second kind of application data.
						const bytes = new Uint8Array(await photo.arrayBuffer());
						const kept: Uint8Array<ArrayBuffer>[] = [bytes.subarray(0, 2)];
						let at = 2;
						while (bytes[at + 1] !== 0xda) {
							const end = at + 2 + bytes[at + 2]! * 256 + bytes[at + 3]!;
							if (bytes[at + 1] !== 0xe2) kept.push(bytes.subarray(at, end));
							at = end;
						}
						photo = new Blob([...kept, bytes.subarray(at)], { type: photo.type });
					}
					canvas.width = canvas.height = 0;

					const post = RealWorker.prototype.postMessage;
					const timer = window.setTimeout;
					let expire: (() => void) | undefined;
					if (hurry) {
						window.setTimeout = new Proxy(timer, {
							apply(target, self, args) {
								if (args[1] === 60000) expire = args[0];
								return Reflect.apply(target, self, args);
							},
						});
						RealWorker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
							this.addEventListener("message", ({ data }: MessageEvent) => {
								if (data.candidate) expire?.();
							});
							Reflect.apply(post, this, args);
						} as typeof post;
					}
					try {
						const chosen = { ...defaults, ...recipe };
						const out = await engine.optimize(await photo.arrayBuffer(), `photo.${from ?? "jpg"}`, chosen);
						if (out.status !== "optimized") return { reason: out.reason };
						{
							const [before, after] = [await look(photo), await look(new Blob([out.bytes]))];
							const off = before.parts.reduce(
								(sum, part, i) => sum + Math.abs(part - after.parts[i]!),
								0,
							);
							return {
								kind: out.kind,
								size: after.size,
								share: out.bytes.length / photo.size,
								off: off / before.parts.length,
								wide: new TextDecoder("latin1").decode(out.bytes.subarray(0, 64)).includes("ICCP"),
							};
						}
					} catch (error) {
						return { failure: String(error) };
					} finally {
						window.setTimeout = timer;
						RealWorker.prototype.postMessage = post;
					}
				}
			} finally {
				window.Image = RealImage;
				window.Worker = RealWorker;
				await fresh();
			}
		},
		phone,
		job,
		DEFAULT_RECIPE,
	);
	console.log(phone, JSON.stringify(job), Date.now() - start, "ms", JSON.stringify(outcome));
	return outcome;
}

/** What phones call 24 megapixels. */
const PHOTO = { width: 5712, height: 4284 };

describe("Large photos", () => {
	before(async () => {
		await obsidianPage.resetVault();
		// A busy computer needs more than the usual half a minute for a photo this large.
		await browser.setTimeout({ script: 120_000 });
	});
	after(() => browser.setTimeout({ script: 30_000 }));

	it("makes a 24 megapixel photo smaller at its full size", async () => {
		const photo = await optimize(null, PHOTO);
		expect(photo).toMatchObject({ kind: "webp", size: [5712, 4284] });
		expect(photo.share).toBeLessThan(0.8);
		expect(photo.off).toBeLessThan(1);
		const small = await optimize(null, { ...PHOTO, recipe: { maxEdge: 1600 } });
		expect(small).toMatchObject({ kind: "webp", size: [1600, 1200] });
		expect(small.off).toBeLessThan(1);
	});

	it("refuses what is larger still", async () => {
		const { failure } = await optimize(null, { width: 6200, height: 4300 });
		expect(failure).toContain("too large to open safely");
	});

	it("keeps the best file so far when a thorough search runs out of time", async () => {
		const outcome = await optimize(null, { width: 1200, height: 900, hurry: true, recipe: { effort: "thorough" } });
		expect(outcome).toMatchObject({ kind: "webp", size: [1200, 900] });
	});

	for (const wide of [false, true])
		for (const size of [{ width: 1600, height: 1200 }, PHOTO])
			it(`writes a small WebP of ${size.width} pixels on an iPhone${wide ? ", with its wide colors" : ""}`, async () => {
				const outcome = await optimize("iphone", { ...size, wide });
				expect(outcome).toMatchObject({ kind: "webp", size: [size.width, size.height], wide });
				expect(outcome.share).toBeLessThan(0.8);
				expect(outcome.off).toBeLessThan(1);
			});

	it("refuses a type that an iPhone can only save empty at this size", async () => {
		const recipe = { type: "jpeg", detail: "number", quality: 80 } as const;
		const { failure } = await optimize("iphone", { ...PHOTO, recipe });
		expect(failure).toContain("Try WebP or a smaller size");
	});

	it("fits a large photo under a size on an iPhone", async () => {
		const recipe = { detail: "size", targetBytes: 3_000_000 } as const;
		const outcome = await optimize("iphone", { ...PHOTO, wide: true, recipe });
		expect(outcome).toMatchObject({ kind: "webp", size: [5712, 4284] });
		expect(outcome.off).toBeLessThan(1);
	});

	it("says why an iPhone leaves a large JPEG that has to stay one alone", async () => {
		const { failure } = await optimize("iphone", { ...PHOTO, recipe: { type: "keep" } });
		expect(failure).toContain("Try WebP or a smaller size");
	});

	for (const phone of ["small-android", "old-android"] as const)
		it(`does not take a photo that ${phone} shrank for the whole photo`, async () => {
			const { failure } = await optimize(phone, { width: 1600, height: 1200 });
			expect(failure).toContain("too large for the memory of this device");
		});

	it("does not take an empty picture for the photo", async () => {
		const { failure } = await optimize("empty", { width: 1600, height: 1200 });
		expect(failure).toContain("too large for this device");
	});

	it("keeps a good file when a later try fails", async () => {
		// The photo itself opens. The JPEG that a thorough search tries last comes back too small.
		const outcome = await optimize("small-android", {
			width: 1600,
			height: 1200,
			from: "png",
			recipe: { effort: "thorough", detail: "smallest" },
		});
		expect(outcome).toMatchObject({ size: [1600, 1200] });
	});

	it("keeps a pattern exact under a size, however detailed each piece is", async () => {
		const outcome = await optimize(null, {
			width: 3840,
			height: 2560,
			from: "png",
			pattern: true,
			recipe: { detail: "size", targetBytes: 20_000, type: "webp" },
		});
		expect(outcome).toMatchObject({ kind: "webp", size: [3840, 2560], off: 0 });
	});

	it("keeps the AVIF encoder away from the largest photos on a phone", async () => {
		if (!(await browser.executeObsidian(({ obsidian }) => obsidian.Platform.isMobile))) return;
		const { failure } = await optimize(null, { ...PHOTO, recipe: { type: "avif" } });
		expect(failure).toContain("too large to become an AVIF on a phone");
		// The editor hands over its pixels.
		const edited = await browser.executeObsidian(({ app }, { width, height }) => {
			const { plugins } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins;
			return plugins["image-station"]!.engine.encode(new ImageData(width, height), "avif", 80).then(
				() => "saved",
				String,
			);
		}, PHOTO);
		expect(edited).toContain("too large to become an AVIF on a phone");
	});
});
