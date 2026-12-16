import { browser, expect } from "@wdio/globals";
import { spawnSync, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import type ImageStation from "../../../src/main";
import { DEFAULT_RECIPE } from "../../../src/recipe";

// Independent encoders (ImageMagick and cjxl -d 0). A 12x8 picture split down the middle, black then white.
const files: Record<string, string> = {
	exr: "di8xAQIAAABjaGFubmVscwBjaGxpc3QANwAAAEIAAQAAAAAAAAABAAAAAQAAAEcAAQAAAAAAAAABAAAAAQAAAFIAAQAAAAAAAAABAAAAAQAAAABjb21wcmVzc2lvbgBjb21wcmVzc2lvbgABAAAAAGRhdGFXaW5kb3cAYm94MmkAEAAAAAAAAAAAAAAACwAAAAcAAABkaXNwbGF5V2luZG93AGJveDJpABAAAAAAAAAAAAAAAAsAAAAHAAAAbGluZU9yZGVyAGxpbmVPcmRlcgABAAAAAHBpeGVsQXNwZWN0UmF0aW8AZmxvYXQABAAAAAAAgD9zY3JlZW5XaW5kb3dDZW50ZXIAdjJmAAgAAAAAAAAAAAAAAHNjcmVlbldpbmRvd1dpZHRoAGZsb2F0AAQAAAAAAIA/AHkBAAAAAAAAyQEAAAAAAAAZAgAAAAAAAGkCAAAAAAAAuQIAAAAAAAAJAwAAAAAAAFkDAAAAAAAAqQMAAAAAAAAAAAAASAAAAAAAAAAAAAAAAAAAAAA8ADwAPAA8ADwAPAAAAAAAAAAAAAAAAAA8ADwAPAA8ADwAPAAAAAAAAAAAAAAAAAA8ADwAPAA8ADwAPAEAAABIAAAAAAAAAAAAAAAAAAAAADwAPAA8ADwAPAA8AAAAAAAAAAAAAAAAADwAPAA8ADwAPAA8AAAAAAAAAAAAAAAAADwAPAA8ADwAPAA8AgAAAEgAAAAAAAAAAAAAAAAAAAAAPAA8ADwAPAA8ADwAAAAAAAAAAAAAAAAAPAA8ADwAPAA8ADwAAAAAAAAAAAAAAAAAPAA8ADwAPAA8ADwDAAAASAAAAAAAAAAAAAAAAAAAAAA8ADwAPAA8ADwAPAAAAAAAAAAAAAAAAAA8ADwAPAA8ADwAPAAAAAAAAAAAAAAAAAA8ADwAPAA8ADwAPAQAAABIAAAAAAAAAAAAAAAAAAAAADwAPAA8ADwAPAA8AAAAAAAAAAAAAAAAADwAPAA8ADwAPAA8AAAAAAAAAAAAAAAAADwAPAA8ADwAPAA8BQAAAEgAAAAAAAAAAAAAAAAAAAAAPAA8ADwAPAA8ADwAAAAAAAAAAAAAAAAAPAA8ADwAPAA8ADwAAAAAAAAAAAAAAAAAPAA8ADwAPAA8ADwGAAAASAAAAAAAAAAAAAAAAAAAAAA8ADwAPAA8ADwAPAAAAAAAAAAAAAAAAAA8ADwAPAA8ADwAPAAAAAAAAAAAAAAAAAA8ADwAPAA8ADwAPAcAAABIAAAAAAAAAAAAAAAAAAAAADwAPAA8ADwAPAA8AAAAAAAAAAAAAAAAADwAPAA8ADwAPAA8AAAAAAAAAAAAAAAAADwAPAA8ADwAPAA8",
	hdr: "Iz9SQURJQU5DRQpHQU1NQT0xClBSSU1BUklFUz0wIDAgMCAwIDAgMCAwIDAKRk9STUFUPTMyLWJpdF9ybGVfcmdiZQoKLVkgOCArWCAxMgoCAgAMhgCGgIYAhoCGAIaAhgCGgQICAAyGAIaAhgCGgIYAhoCGAIaBAgIADIYAhoCGAIaAhgCGgIYAhoECAgAMhgCGgIYAhoCGAIaAhgCGgQICAAyGAIaAhgCGgIYAhoCGAIaBAgIADIYAhoCGAIaAhgCGgIYAhoECAgAMhgCGgIYAhoCGAIaAhgCGgQICAAyGAIaAhgCGgIYAhoCGAIaB",
	jp2: "AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAACAAAAAwAAwcHAAAAAAAPY29scgEAAAAAABAAAAC0anAyY/9P/1EALwAAAAAADAAAAAgAAAAAAAAAAAAAAAwAAAAIAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAQMEBAAB/1wADUBASEhQSEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAAMwAB/5PfgBgFeG+AgM/ADAb/f4CAx9oKAA0J2wytgIDH2ggAHE3FP4CA/9k=",
	jxl: "/woBQSQIAAEAeABLGIsVANQgY4xl1AVCAHAkiTHy73cYEw9rRH2AwQA=",
	pam: "UDcKV0lEVEggMTIKSEVJR0hUIDgKREVQVEggMwpNQVhWQUwgMjU1ClRVUExUWVBFIFJHQgpFTkRIRFIKAAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////",
	pbm: "UDQKMTIgOAr8APwA/AD8APwA/AD8APwA",
	pgm: "UDUKMTIgOAoyNTUKAAAAAAAA////////AAAAAAAA////////AAAAAAAA////////AAAAAAAA////////AAAAAAAA////////AAAAAAAA////////AAAAAAAA////////AAAAAAAA////////",
	ppm: "UDYKMTIgOAoyNTUKAAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////",
	psd: "OEJQUwABAAAAAAAAAAEAAAAIAAAADAAIAAEAAAAAAAAAAAAAAFIAAABKAAEAAAAAAAAAAAAAAAgAAAAMAAEAAAAAABM4QklNbm9ybf8AAAAAAAAMAAAAAAAAAAACTDEAAAJ4nGNgAIH/YMBAAzYAgFAv0QAAAAAAAAEABQAFAAUABQAFAAUABQAF+wD7/4D7APv/gPsA+/+A+wD7/4D7APv/gPsA+/+A+wD7/4D7APv/gA==",
	qoi: "cW9pZgAAAAwAAAAIAwDFVcR/xCbENcQmxDXEJsQ1xCbENcQmxDXEJsQ1xCbEAAAAAAAAAAE=",
	tga: "AAACAAAAAAAAAAAADAAIABggAAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////AAAAAAAAAAAAAAAAAAAAAAAA////////////////////////",
	tiff: "SUkqACgBAAAAAAAAAAAAAAAAAAAAAAAAAAD///////////////////////8AAAAAAAAAAAAAAAAAAAAAAAD///////////////////////8AAAAAAAAAAAAAAAAAAAAAAAD///////////////////////8AAAAAAAAAAAAAAAAAAAAAAAD///////////////////////8AAAAAAAAAAAAAAAAAAAAAAAD///////////////////////8AAAAAAAAAAAAAAAAAAAAAAAD///////////////////////8AAAAAAAAAAAAAAAAAAAAAAAD///////////////////////8AAAAAAAAAAAAAAAAAAAAAAAD///////////////////////8PAAABAwABAAAADAAAAAEBAwABAAAACAAAAAIBAwADAAAA4gEAAAMBAwABAAAAAQAAAAYBAwABAAAAAgAAAAoBAwABAAAAAQAAABEBBAABAAAACAAAABIBAwABAAAAAQAAABUBAwABAAAAAwAAABYBAwABAAAACAAAABcBBAABAAAAIAEAABwBAwABAAAAAQAAACkBAwACAAAAAAABAD4BBQACAAAAGAIAAD8BBQAGAAAA6AEAAAAAAAAIAAgACACF61EAAACAAMP1qAAAAAACzcxMAAAAAAHNzEwAAACAAM3MTAAAAAACj8L1AAAAABA3GqAAAAAAAiuHCgAAACAA",
};

// Keep signatures intact while making the declared width (or height) too large.
function oversized(ext: string, source: string) {
	const b = Buffer.from(source, "base64");
	switch (ext) {
		case "exr":
			b.writeInt32LE(20000, b.indexOf("displayWindow") + 14 + 6 + 4 + 8);
			break;
		case "jxl":
			b.set([254, 255, 255, 255, 1], 2);
			break;
		case "tga":
			b.writeUInt16LE(20000, 12);
			break;
		case "tiff":
			b.writeUInt16LE(20000, b.readUInt32LE(4) + 10);
			break;
		case "jp2":
			b.writeUInt32BE(20000, b.indexOf("jp2c") + 12);
			break;
		case "psd":
			b.writeUInt32BE(20000, 18);
			break;
		case "qoi":
			b.writeUInt32BE(20000, 4);
			break;
		default:
			return Buffer.from(b.toString("latin1").replace("12", "20000"), "latin1").toString("base64");
	}
	return b.toString("base64");
}

describe("Extra picture formats", () => {
	for (const [ext, source] of Object.entries(files)) {
		it("opens, previews, converts and rejects damage in " + ext, async () => {
			const result = await browser.executeObsidian(
				async ({ app }, source, name, recipe, large) => {
					const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } })
						.plugins.plugins["image-station"]!;
					const bytes = Uint8Array.from(atob(source), (c) => c.charCodeAt(0)).buffer;
					const info = await engine.inspect(bytes, name);
					const canvas = new OffscreenCanvas(12, 8).getContext("2d")!;
					canvas.drawImage(await createImageBitmap(await engine.preview(bytes, name, 12)), 0, 0);
					const pixels = canvas.getImageData(0, 0, 12, 8).data;
					const out = await engine.optimize(bytes, name, { ...recipe, type: "png", detail: "number" });
					const bad = Uint8Array.from(new Uint8Array(bytes), (_, i) => (i * 73 + 37) % 256);
					const damaged = bytes.slice(0);
					new Uint8Array(damaged).fill(255, 0, 20);
					for (const input of [
						bytes.slice(0, Math.floor(bytes.byteLength / 2)),
						bad.buffer,
						damaged,
						Uint8Array.from(atob(large), (c) => c.charCodeAt(0)).buffer,
					]) {
						let rejected = false;
						try {
							await engine.inspect(input, name);
						} catch {
							rejected = true;
						}
						if (!rejected) throw new Error("Accepted damaged " + name);
					}
					return [
						info.kind,
						info.width,
						info.height,
						pixels[0],
						pixels[44],
						out.status === "optimized" && out.kind,
					];
				},
				source,
				"sample." + ext,
				DEFAULT_RECIPE,
				oversized(ext, source),
			);
			expect(result).toEqual([
				/^p[bpag]m$/.test(ext) ? "pnm" : ext,
				12,
				8,
				0,
				["hdr", "exr"].includes(ext) ? 188 : 255,
				"png",
			]);
		});
	}
	it("requires both a chosen type and permission before flattening a layered Photoshop file", async () => {
		// ImageMagick RGB composite and two layers (green and blue).
		const results = await browser.executeObsidian(
			async ({ app }, encoded, recipe) => {
				const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
					.plugins["image-station"]!;
				const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)).buffer;
				const results = [];
				for (const type of ["smart", "png"] as const)
					for (const drawings of [false, true]) {
						const out = await engine.optimize(bytes, "work.psd", { ...recipe, type, drawings });
						results.push(out.status === "optimized" ? out.kind : out.reason);
					}
				return results;
			},
			"OEJQUwABAAAAAAAAAAMAAAAIAAAADAAIAAMAAAAAAAAAAAAAAYYAAAF+AAIAAAAAAAAAAAAAAAgAAAAMAAMAAAAAACoAAQAAACoAAgAAACo4QklNbXJvbv8AAAAAAAAMAAAAAAAAAAACTDEAAAAAAAAAAAAAAAAIAAAADAADAAAAAAAqAAEAAAAqAAIAAAAqOEJJTW1yb27/AAAAAAAADAAAAAAAAAAAAkwyAAABAAMAAwADAAMAAwADAAMAA/UAgPUAgPUAgPUAgPUAgPUAgPUAgPUAgAABAAMAAwADAAMAAwADAAMAA/WAgPWAgPWAgPWAgPWAgPWAgPWAgPWAgAABAAMAAwADAAMAAwADAAMAA/UAgPUAgPUAgPUAgPUAgPUAgPUAgPUAgAABAAMAAwADAAMAAwADAAMAA/UAgPUAgPUAgPUAgPUAgPUAgPUAgPUAgAABAAMAAwADAAMAAwADAAMAA/UAgPUAgPUAgPUAgPUAgPUAgPUAgPUAgAABAAMAAwADAAMAAwADAAMAA/X/gPX/gPX/gPX/gPX/gPX/gPX/gPX/gAAAAAAAAQADAAMAAwADAAMAAwADAAMAAwADAAMAAwADAAMAAwADAAMAAwADAAMAAwADAAMAA/X/gPX/gPX/gPX/gPX/gPX/gPX/gPX/gPUAgPUAgPUAgPUAgPUAgPUAgPUAgPUAgPUAgPUAgPUAgPUAgPUAgPUAgPUAgPUAgA==",
			DEFAULT_RECIPE,
		);
		expect(results).toEqual(["editable", "editable", "editable", "png"]);
	});

	it("keeps all icon sizes unless explicitly converting the largest picture", async () => {
		const results = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const pixels = new ImageData(32, 32);
			pixels.data.fill(255);
			const bytes = (await engine.encode(pixels, "png", null)).buffer;
			const icon = await engine.copyAs([{ bytes, name: "flat.png" }], "ico");
			const results = [];
			for (const type of ["smart", "webp"] as const)
				for (const detail of ["every-pixel", "balanced"] as const) {
					const out = await engine.optimize(icon.buffer, "copy.ico", { ...recipe, type, detail });
					results.push(
						out.status === "optimized"
							? [out.kind, out.after.width, out.after.height, out.technique]
							: out.status,
					);
				}
			return results;
		}, DEFAULT_RECIPE);
		expect(results).toEqual(["unchanged", "unchanged", "unchanged", ["webp", 256, 256, "WebP"]]);
	});

	it("sends one picture at a time to the PDF worker", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const pixels = new ImageData(32, 32);
			const source = await engine.encode(pixels, "png", null);
			const pages = Array.from({ length: 12 }, (_, i) => ({ name: i + ".png", bytes: source.slice().buffer }));
			const post = Worker.prototype.postMessage;
			const batches: number[] = [];
			// Count original file buffers crossing the real worker boundary.
			Worker.prototype.postMessage = new Proxy(post, {
				apply(target, worker, args) {
					let count = 0;
					JSON.stringify(args[0], (_, value: unknown) => {
						if (value instanceof ArrayBuffer) count++;
						return value;
					});
					if (count) batches.push(count);
					return Reflect.apply(target, worker, args);
				},
			});
			try {
				const pdf = await engine.copyAs(pages, "pdf");
				return [new TextDecoder().decode(pdf).includes("/Count 12"), batches];
			} finally {
				Worker.prototype.postMessage = post;
			}
		});
		expect(result).toEqual([true, Array(12).fill(1)]);
	});

	it("displays a tagged red sample in every copy, conversion and editor output", async () => {
		const result = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const canvas = new OffscreenCanvas(64, 64);
			const ctx = canvas.getContext("2d", { colorSpace: "display-p3" })!;
			ctx.fillStyle = "red";
			ctx.fillRect(8, 8, 48, 48);
			const bytes = await (await canvas.convertToBlob()).arrayBuffer();
			const view = new OffscreenCanvas(64, 64).getContext("2d", { willReadFrequently: true })!;
			const rows: Record<string, number[]> = {};
			async function sample(key: string, blob: Blob) {
				const bitmap = await createImageBitmap(blob);
				view.clearRect(0, 0, 64, 64);
				view.drawImage(bitmap, 0, 0, 64, 64);
				bitmap.close();
				rows[key] = [...view.getImageData(32, 32, 1, 1).data];
			}
			await sample("original", new Blob([bytes]));
			for (const type of ["png", "webp", "avif", "jpeg", "gif", "svg"] as const) {
				if (type !== "gif" && type !== "svg") {
					const output = await engine.encode(
						ctx.getImageData(0, 0, 64, 64, { colorSpace: "display-p3" }),
						type,
						95,
					);
					await sample("editor-" + type, new Blob([output]));
				}
				// Ask for PNG from another type so that the savings threshold cannot skip it.
				const input =
					type === "png"
						? await (await canvas.convertToBlob({ type: "image/webp", quality: 1 })).arrayBuffer()
						: bytes;
				const out = await engine.optimize(input, type === "png" ? "red.webp" : "red.png", {
					...recipe,
					type,
					detail: type === "gif" || type === "svg" ? "balanced" : type === "png" ? "every-pixel" : "number",
					quality: 95,
					minSavingPercent: 0,
				});
				if (out.status === "optimized")
					await sample(type, await engine.preview(out.bytes.buffer, "red." + type, 64));
				else throw new Error(type + " " + out.reason);
			}
			for (const type of ["bmp", "ico", "tiff", "jxl", "pdf"] as const) {
				const out = await engine.copyAs([{ bytes, name: "red.png" }], type);
				if (type === "pdf") {
					const text = new TextDecoder("latin1").decode(out);
					const start = text.indexOf("stream\n", text.indexOf("/FlateDecode")) + 7;
					const rgb = new Uint8Array(
						await new Response(
							new Blob([out.slice(start, text.indexOf("\nendstream", start))])
								.stream()
								.pipeThrough(new DecompressionStream("deflate")),
						).arrayBuffer(),
					);
					const offset = (32 * 64 + 32) * 3;
					rows.pdf = [...rgb.slice(offset, offset + 3), 255];
				} else {
					await sample(type, await engine.preview(out.buffer, "red." + type, 64));
					if (type === "ico") {
						const v = new DataView(out.buffer);
						for (let i = 0; i < 7; i++) {
							const start = v.getUint32(18 + 16 * i, true);
							const length = v.getUint32(14 + 16 * i, true);
							await sample("ico-" + i, new Blob([out.slice(start, start + length)]));
						}
					}
				}
			}
			return rows;
		}, DEFAULT_RECIPE);
		const wrong = Object.entries(result).filter(([, p]) => p[0]! < 245 || p[1]! > 10 || p[2]! > 10 || p[3] !== 255);
		expect(wrong).toEqual([]);
	});

	it("keeps JPEG samples and tells PDF readers how to display their colours", async () => {
		const encoded = await browser.executeObsidian(async ({ app }) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const canvas = new OffscreenCanvas(64, 64);
			const ctx = canvas.getContext("2d", { colorSpace: "display-p3" })!;
			ctx.fillStyle = "red";
			ctx.fillRect(0, 0, 64, 64);
			const jpeg = await (await canvas.convertToBlob({ type: "image/jpeg", quality: 1 })).arrayBuffer();
			const pdf = await engine.copyAs([{ bytes: jpeg, name: "red.jpg" }], "pdf");
			return [jpeg, pdf.buffer].map((b) => btoa(String.fromCharCode(...new Uint8Array(b))));
		});
		const jpeg = Buffer.from(encoded[0]!, "base64"),
			pdf = Buffer.from(encoded[1]!, "base64");
		expect(jpeg.includes("ICC_PROFILE")).toBe(true);
		expect(pdf.includes(jpeg.subarray(jpeg.indexOf(Buffer.from([255, 218]))))).toBe(true);
		if (!spawnSync("pdftoppm", ["-v"]).error) {
			const rendered = execFileSync("pdftoppm", ["-singlefile", "-r", "96", "-"], { input: pdf });
			const center = rendered.subarray(-64 * 32 * 3 + 32 * 3);
			expect(Math.max(255 - center[0]!, center[1]!, center[2]!)).toBeLessThan(12);
		}
		expect(pdf.includes("/ICCBased")).toBe(true);
	});
	it("maps packed palette entries and refuses a second TIFF page", async () => {
		const result = await browser.executeObsidian(
			async ({ app }, source, sample) => {
				const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
					.plugins["image-station"]!;
				const input = Uint8Array.from(atob(source), (c) => c.charCodeAt(0));
				const canvas = new OffscreenCanvas(24, 16).getContext("2d")!;
				canvas.drawImage(await createImageBitmap(await engine.preview(input.buffer, "palette.tiff", 24)), 0, 0);
				const multi = Uint8Array.from(atob(sample), (c) => c.charCodeAt(0));
				const view = new DataView(multi.buffer),
					start = view.getUint32(4, true);
				view.setUint32(start + 2 + 12 * view.getUint16(start, true), start, true);
				let refused = false;
				try {
					await engine.inspect(multi.buffer, "multi.tiff");
				} catch (error) {
					refused = String(error).includes("several pages");
				}
				return [refused, ...canvas.getImageData(0, 0, 1, 1).data, ...canvas.getImageData(23, 15, 1, 1).data];
			},
			"SUkqAGgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKqqqoqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqpVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUQAAABAwABAAAAGAAAAAEBAwABAAAAEAAAAAIBAwABAAAAAgAAAAMBAwABAAAAAQAAAAYBAwABAAAAAwAAAAoBAwABAAAAAQAAABEBBAABAAAACAAAABIBAwABAAAAAQAAABUBAwABAAAAAQAAABYBAwABAAAAEAAAABcBBAABAAAAYAAAABwBAwABAAAAAQAAACkBAwACAAAAAAABAD4BBQACAAAAdgEAAD8BBQAGAAAARgEAAEABAwAMAAAALgEAAAAAAADMzCIiZmYAAAAAAAAAAAAARETu7qqqAACF61EAAACAAMP1qAAAAAACzcxMAAAAAAHNzEwAAACAAM3MTAAAAAACj8L1AAAAABA3GqAAAAAAAiuHCgAAACAA",
			files.tiff!,
		);
		expect(result).toEqual([true, 204, 0, 68, 255, 34, 0, 238, 255]);
	});
	it("writes five copies and reopens a traced drawing", async () => {
		const jpeg = readFileSync("tests/fixtures/engine/oriented.jpg");
		const copies = await browser.executeObsidian(
			async ({ app }, encoded, recipe) => {
				const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
					.plugins["image-station"]!;
				const pixels = new ImageData(32, 24);
				for (let y = 4; y < 20; y++)
					for (let x = 4; x < 28; x++) pixels.data.set([255, 0, 0, 255], (y * 32 + x) * 4);
				const bytes = (await engine.encode(pixels, "png", null)).buffer;
				const source = { bytes, name: "drawing.png" };
				const outputs: Record<string, string> = {};
				for (const format of ["tiff", "jxl", "bmp", "ico", "pdf"] as const) {
					const out = await engine.copyAs(
						format === "pdf"
							? [
									source,
									{
										bytes: Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)).buffer,
										name: "photo.jpg",
									},
								]
							: [source],
						format,
					);
					outputs[format] = await new Promise<string>((resolve) => {
						const reader = new FileReader();
						reader.onload = () => resolve(String(reader.result).split(",")[1]!);
						reader.readAsDataURL(new Blob([out]));
					});
					if (format === "tiff" || format === "jxl") {
						const check = await engine.inspect(out.buffer, format);
						if (!check.transparent || check.width !== 32 || check.height !== 24)
							throw new Error("Lost dimensions or transparency in " + format);
					}
				}
				const svg = await engine.optimize(bytes, source.name, { ...recipe, type: "svg", detail: "balanced" });
				if (svg.status !== "optimized" || svg.kind !== "svg") throw new Error("No SVG");
				const canvas = new OffscreenCanvas(32, 24).getContext("2d")!;
				canvas.drawImage(await createImageBitmap(await engine.preview(svg.bytes.buffer, "test.svg", 32)), 0, 0);
				if (canvas.getImageData(0, 0, 1, 1).data[3] !== 0 || canvas.getImageData(16, 12, 1, 1).data[0] !== 255)
					throw new Error("Wrong trace");
				return outputs;
			},
			jpeg.toString("base64"),
			DEFAULT_RECIPE,
		);
		const output = (name: string) => Buffer.from(copies[name]!, "base64");
		const pdf = output("pdf");
		expect(pdf.includes("Test-camera")).toBe(false);
		expect(pdf.includes(jpeg.subarray(jpeg.indexOf(Buffer.from([255, 218]))))).toBe(true);
		expect(pdf.toString("latin1")).toContain("0 -60 38 0 0 60 cm /I Do Q");
		expect(output("pdf").toString("latin1")).toContain("/Count 2");
		expect(output("bmp").readUInt32LE(66)).toBe(0xff000000);
		expect(output("ico").readUInt16LE(4)).toBe(7);
		const dir = mkdtempSync(join(tmpdir(), "image-station-copies-"));
		try {
			const path = (kind: string) => join(dir, "picture." + kind);
			for (const format of Object.keys(copies)) writeFileSync(path(format), output(format));
			const available = (tool: string) => !spawnSync(tool, ["--version"]).error;
			if (available("file"))
				for (const kind of ["bmp", "ico", "pdf", "tiff", "jxl"])
					expect(execFileSync("file", ["-b", path(kind)], { encoding: "utf8" })).not.toContain("empty");
			if (available("pdftoppm")) {
				// With EXIF orientation applied the red half is above the blue half.
				const page = execFileSync("pdftoppm", [
					"-f",
					"2",
					"-singlefile",
					"-scale-to-x",
					"50",
					"-scale-to-y",
					"80",
					path("pdf"),
				]).subarray(-50 * 80 * 3);
				expect(page[3 * (10 * 50 + 25)]).toBeGreaterThan(240);
				expect(page[3 * (70 * 50 + 25) + 2]).toBeGreaterThan(240);
			}
			if (available("pdfinfo"))
				expect(execFileSync("pdfinfo", [path("pdf")], { encoding: "utf8" })).toMatch(/Pages:\s+2/);
			if (available("djxl")) execFileSync("djxl", [path("jxl"), path("png"), "--num_threads=1"]);
			if (available("magick")) {
				for (const kind of ["tiff", "bmp", ...(available("djxl") ? ["png"] : [])]) {
					const data = execFileSync("magick", [path(kind), "-depth", "8", "rgba:-"]);
					expect(data.length).toBe(32 * 24 * 4);
					expect(data[3]).toBe(0);
					expect(Array.from(data.subarray(4 * 400, 4 * 401))).toEqual([255, 0, 0, 255]);
				}
				const sizes = execFileSync("magick", ["identify", "-format", "%wx%h ", path("ico")], {
					encoding: "utf8",
				});
				expect(sizes.trim()).toBe("16x16 24x24 32x32 48x48 64x64 128x128 256x256");
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("Vector tracing", () => {
	it("keeps a smooth fill, a pointed hole and a transparent margin on a 1024px logo", async () => {
		const samples = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const canvas = new OffscreenCanvas(1024, 1024);
			const ctx = canvas.getContext("2d")!;
			ctx.beginPath();
			ctx.roundRect(64, 64, 896, 896, 175);
			ctx.moveTo(512, 260);
			ctx.lineTo(650, 730);
			ctx.lineTo(374, 730);
			ctx.closePath();
			const gradient = ctx.createLinearGradient(0, 64, 0, 960);
			gradient.addColorStop(0, "#3050ff");
			gradient.addColorStop(1, "#30f0ff");
			ctx.fillStyle = gradient;
			ctx.fill("evenodd");
			const bytes = await (await canvas.convertToBlob()).arrayBuffer();
			const results = [];
			for (const detail of ["balanced", "highest", "smallest"] as const) {
				const start = performance.now();
				const out = await engine.optimize(bytes, "mark.png", { ...recipe, maxEdge: null, type: "svg", detail });
				const ms = performance.now() - start;
				if (out.status !== "optimized" || out.kind !== "svg") throw new Error("The logo was refused");
				const text = new TextDecoder().decode(out.bytes);
				if (!text.includes("<linearGradient") || text.includes("<image"))
					throw new Error("The fill was flattened");
				ctx.clearRect(0, 0, 1024, 1024);
				ctx.drawImage(await createImageBitmap(await engine.preview(out.bytes.buffer, "mark.svg", 1024)), 0, 0);
				const strip = ctx.getImageData(210, 160, 1, 704).data;
				const greens = new Set<number>();
				for (let i = 0; i < 704; i++) {
					const green = strip[i * 4 + 1]!;
					if (Math.abs(green - (80 + (160 * (i + 96.5)) / 896)) > 4) throw new Error("Wrong linear ramp");
					greens.add(green);
				}
				const alpha = (x: number, y: number) => ctx.getImageData(x, y, 1, 1).data[3];
				results.push({
					detail,
					ms,
					size: out.bytes.length,
					steps: greens.size,
					alpha: [alpha(0, 0), alpha(512, 248), alpha(512, 280), alpha(512, 740)],
				});
			}
			return results;
		}, DEFAULT_RECIPE);
		console.log("1024px logo", JSON.stringify(samples));
		for (const s of samples) {
			expect(s.alpha).toEqual([0, 255, 0, 255]);
			expect(s.steps).toBeGreaterThan(110);
		}
		expect(new Set(samples.map((s) => s.size)).size).toBe(3);
	});
	it("reopens radial shading, fine strokes and translucent edges at four times the size", async () => {
		const result = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const canvas = new OffscreenCanvas(192, 192);
			const ctx = canvas.getContext("2d")!;
			const view = new OffscreenCanvas(768, 768).getContext("2d")!;
			const samples = [];
			for (const shape of ["radial", "ring", "line", "alpha"]) {
				ctx.clearRect(0, 0, 192, 192);
				ctx.beginPath();
				if (shape === "radial") {
					const fill = ctx.createRadialGradient(83, 88, 0, 83, 88, 90);
					fill.addColorStop(0, "#ffe070");
					fill.addColorStop(1, "#9f3040");
					ctx.fillStyle = fill;
					ctx.fillRect(0, 0, 192, 192);
				} else if (shape === "ring") {
					ctx.arc(96, 96, 74, 0, Math.PI * 2);
					ctx.stroke();
				} else if (shape === "line") {
					ctx.fillStyle = "black";
					ctx.fillRect(10, 95, 172, 1);
				} else {
					ctx.fillStyle = "rgba(10,40,80,0.5)";
					ctx.fillRect(15, 25, 100, 100);
				}
				const bytes = await (await canvas.convertToBlob()).arrayBuffer();
				const out = await engine.optimize(bytes, shape + ".png", {
					...recipe,
					type: "svg",
					detail: "balanced",
				});
				if (out.status !== "optimized" || out.kind !== "svg") throw new Error("Lost " + shape);
				const svg = new TextDecoder().decode(out.bytes);
				if (shape === "radial" && !svg.includes("radialGradient")) throw new Error("Lost radial shading");
				const img = new Image();
				img.src = URL.createObjectURL(new Blob([out.bytes], { type: "image/svg+xml" }));
				try {
					await img.decode();
					view.clearRect(0, 0, 768, 768);
					view.drawImage(img, 0, 0, 768, 768);
				} finally {
					URL.revokeObjectURL(img.src);
				}
				const at = (x: number, y: number) => view.getImageData(x, y, 1, 1).data;
				if (shape === "radial") samples.push(at(332, 352)[1]! > 210 && at(700, 352)[1]! < 60);
				if (shape === "ring")
					samples.push(
						[0, 1, 2, 3].every(
							(j) =>
								at(
									384 + 296 * Math.cos((j * Math.PI) / 2),
									384 + 296 * Math.sin((j * Math.PI) / 2),
								)[3]! > 200,
						),
					);
				if (shape === "line")
					samples.push(at(250, 379)[3] === 0 && at(250, 382)[3] === 255 && at(250, 384)[3] === 0);
				if (shape === "alpha") samples.push(Math.abs(at(200, 200)[3]! - 128) <= 1 && at(200, 80)[3] === 0);
			}
			return samples;
		}, DEFAULT_RECIPE);
		expect(result).toEqual([true, true, true, true]);
	});
});

describe("Protecting original detail", () => {
	it("requires a chosen type for HDR and EXR and never claims to keep their full precision", async () => {
		const rows = await browser.executeObsidian(
			async ({ app }, samples, recipe) => {
				const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
					.plugins["image-station"]!;
				const rows = [];
				for (const [name, file] of Object.entries(samples)) {
					const bytes = Uint8Array.from(atob(file), (c) => c.charCodeAt(0)).buffer;
					for (const type of ["smart", "keep", "webp"] as const) {
						const out = await engine.optimize(bytes, name, { ...recipe, type });
						rows.push(out.status === "optimized" ? out.technique : out.status);
					}
				}
				return rows;
			},
			{ "page.hdr": files.hdr!, "page.exr": files.exr! },
			DEFAULT_RECIPE,
		);
		expect(rows).toEqual(["unchanged", "unchanged", "WebP", "unchanged", "unchanged", "WebP"]);
	});
	it("declines a trace that loses small lettering or borrows the colour of a nearby shape", async () => {
		const rows = await browser.executeObsidian(async ({ app }, recipe) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const ctx = new OffscreenCanvas(1920, 1080).getContext("2d", { willReadFrequently: true })!;
			const rows = [];
			for (const bar of ["white", "#cceeff", "#0044cc"]) {
				ctx.fillStyle = "white";
				ctx.fillRect(0, 0, 1920, 1080);
				ctx.fillStyle = bar;
				ctx.fillRect(0, 0, 1920, 60);
				ctx.font = "15px sans-serif";
				for (let i = 0; i < 4; i++) {
					ctx.fillStyle = i === 3 ? "red" : bar === "#0044cc" ? "#333" : "black";
					ctx.fillText("Line 12. Pick up at 4 pm.", 90, 120 + 30 * i);
				}
				const input = await (await ctx.canvas.convertToBlob()).arrayBuffer();
				const out = await engine.optimize(input, "page.png", { ...recipe, type: "svg" });
				if (out.status === "unchanged") {
					rows.push(out.reason);
					continue;
				}
				const bitmap = await createImageBitmap(await engine.preview(out.bytes.buffer, "page.svg", 1920));
				ctx.clearRect(0, 0, 1920, 1080);
				ctx.drawImage(bitmap, 0, 0);
				bitmap.close();
				const ink = [];
				for (let i = 0; i < 4; i++) {
					const data = ctx.getImageData(85, 104 + 30 * i, 200, 20).data;
					let count = 0;
					for (let j = 0; j < data.length; j += 4)
						if (
							data[j + 3]! > 220 &&
							data[j + 1]! < 90 &&
							data[j + 2]! < 90 &&
							(i === 3 ? data[j]! > 190 : data[j]! < 90)
						)
							count++;
					ink.push(count);
				}
				rows.push(ink);
			}
			return rows;
		}, DEFAULT_RECIPE);
		for (const row of rows) {
			if (row === "unsupported") continue;
			expect(Array.isArray(row) && row.length === 4 && row.every((count) => count >= 75)).toBe(true);
		}
	});
	it("rejects a JPEG page without a scan", async () => {
		const original = readFileSync("tests/fixtures/engine/oriented.jpg");
		const truncated = Buffer.concat([
			original.subarray(0, original.indexOf(Buffer.from([255, 218]))),
			Buffer.from([255, 217]),
		]);
		const rejected = await browser.executeObsidian(async ({ app }, encoded) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)).buffer;
			try {
				await engine.copyAs([{ bytes, name: "incomplete.jpg" }], "pdf");
				return false;
			} catch {
				return true;
			}
		}, truncated.toString("base64"));
		expect(rejected).toBe(true);
	});
	it("writes more than 48 megapixels of pages one at a time", async () => {
		const result = await browser.executeObsidian(async ({ app }) => {
			const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } }).plugins
				.plugins["image-station"]!;
			const canvas = new OffscreenCanvas(2500, 2000);
			const ctx = canvas.getContext("2d")!;
			ctx.fillStyle = "blue";
			ctx.fillRect(0, 0, 2500, 2000);
			const jpeg = await (await canvas.convertToBlob({ type: "image/jpeg" })).arrayBuffer();
			const png = await (await canvas.convertToBlob()).arrayBuffer();
			const pages = Array.from({ length: 11 }, (_, i) => ({
				bytes: i === 5 ? png : jpeg,
				name: i === 5 ? "a.png" : "a.jpg",
			}));
			try {
				const pdf = await engine.copyAs(pages, "pdf");
				const text = new TextDecoder("latin1").decode(pdf);
				return [
					text.includes("/Count 11"),
					text.split("/DCTDecode").length - 1,
					text.split("/FlateDecode").length - 1,
				];
			} catch (error) {
				return String(error);
			}
		});
		expect(result).toEqual([true, 10, 1]);
	});
});
