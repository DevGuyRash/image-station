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
		expect(output("pdf").includes(jpeg)).toBe(true);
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
