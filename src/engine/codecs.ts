/// <reference types="@jsquash/avif/emscripten-types" />
import makeAvif from "@jsquash/avif/codec/enc/avif_enc.js";
import avifBinary from "@jsquash/avif/codec/enc/avif_enc.wasm";
import { defaultOptions as avifOptions } from "@jsquash/avif/meta.js";
import makeWebp from "@jsquash/webp/codec/enc/webp_enc_simd.js";
import webpBinary from "@jsquash/webp/codec/enc/webp_enc_simd.wasm";
import { defaultOptions as webpOptions } from "@jsquash/webp/meta.js";
import makeHeif from "libheif-js/libheif-wasm/libheif.js";
import heifBinary from "libheif-js/libheif-wasm/libheif.wasm";
import { canvasHolds, release } from "../canvas";
import { orient } from "./tiff";
import type { StillFormat } from "../contracts";
import { dimensions, type Bytes, type Picture, type ResponseData, type WorkerRequest } from "./protocol";
import { requireValid, png, join, string } from "./binary";
import { orientation, withProfile, type Header } from "./container";
import { readRare } from "./formats";
import { transparent, visible } from "./quality";
import { loadShrink, samples, encodePNG } from "./shrink";
import { inflate } from "./wasm";

let avif: Awaited<ReturnType<typeof makeAvif>>, webp: Awaited<ReturnType<typeof makeWebp>>;
interface HeifImage {
	is_primary(): boolean;
	get_width(): number;
	get_height(): number;
	display(image: ImageData, callback: (output: ImageData | null) => void): void;
	free(): void;
}
let decoder: { decode(b: Bytes): HeifImage[] };
async function heic(b: Bytes) {
	if (!decoder) {
		const lib = makeHeif({ wasmBinary: await inflate(heifBinary) }) as ReturnType<typeof makeHeif> & {
			HeifDecoder: new () => typeof decoder;
		};
		decoder = new lib.HeifDecoder();
	}
	const images = decoder.decode(b);
	try {
		const image = images.find((i) => i.is_primary()) ?? images[0];
		requireValid(image);
		const w = image.get_width(),
			h = image.get_height();
		dimensions(w, h);
		const pixels = await new Promise<ImageData | null>((resolve) => image.display(new ImageData(w, h), resolve));
		requireValid(pixels);
		return pixels;
	} finally {
		for (const i of images) i.free();
	}
}

let resume: ((result: ResponseData) => void) | undefined;
function request<T extends ResponseData>(message: WorkerRequest) {
	return new Promise<T>((resolve) => {
		resume = resolve as typeof resume;
		self.postMessage({ request: message });
	});
}
export function requestPage(index: number) {
	return request<Picture>({ op: "page", index });
}
export function resumeRequest(result: ResponseData) {
	resume?.(result);
	resume = undefined;
}

function canvas(w: number, h: number, colorSpace: PredefinedColorSpace = "srgb") {
	const ctx = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true, colorSpace });
	if (!ctx) throw new Error("This device cannot draw the picture.");
	return ctx;
}
/** Whether the browser's own encoders can take a picture of this size here. */
export function browserTakes({ width, height }: ImageData) {
	if (width * height <= 2 ** 24) return true;
	const ctx = canvas(width, height);
	const takes = canvasHolds(ctx);
	release(ctx.canvas);
	return takes;
}
export function draw(
	source: CanvasImageSource,
	width: number,
	height: number,
	colorSpace: PredefinedColorSpace = "srgb",
) {
	// In strips, so that the canvas stays small: a whole one takes as much memory as the picture, and an iPhone
	// leaves one over 16.7 megapixels empty.
	const rows = Math.min(height, 512);
	const ctx = canvas(width, rows, colorSpace);
	ctx.globalCompositeOperation = "copy";
	const pixels = new ImageData(width, height, { colorSpace });
	for (let y = 0; y < height; y += rows) {
		ctx.drawImage(source, 0, -y);
		const strip = ctx.getImageData(0, 0, width, Math.min(rows, height - y), { colorSpace });
		pixels.data.set(strip.data, y * width * 4);
	}
	release(ctx.canvas);
	return pixels;
}
export function rasterSVG(text: string, width: number, height: number) {
	return request<ImageData>({ op: "read", blob: new Blob([text], { type: "image/svg+xml" }), width, height });
}
export async function decode(
	b: Bytes,
	h: Header,
	colorSpace: PredefinedColorSpace = h.profile ? "display-p3" : "srgb",
) {
	// Normalize orientation ourselves so WebViews that ignore PNG or WebP EXIF
	// and browsers which already rotate the same format produce identical pixels.
	const rotation = h.exif ? orientation(h.exif) : 1;
	if (rotation !== 1 && h.exif && ["jpeg", "webp", "png"].includes(h.kind)) {
		const copy = b.slice();
		const offset = h.exif.byteOffset - b.byteOffset;
		const tag = copy.subarray(offset, offset + h.exif.length);
		orientation(tag, true);
		if (h.kind === "png") copy.set(png("eXIf", tag), offset - 8);
		return orient(await read(copy, h, colorSpace), rotation);
	}
	const image = await read(b, h, colorSpace);
	return h.kind === "heic" && !h.transformed ? orient(image, rotation) : image;
}
async function read(b: Bytes, h: Header, colorSpace: PredefinedColorSpace) {
	const pixels = await open(b, h, colorSpace);
	// Android opens a large JPEG at a fraction of its size when memory is short, and says nothing.
	if (h.kind === "jpeg" && pixels.width * pixels.height < h.width * h.height)
		throw new Error("This picture is too large for the memory of this device. Try it on a computer.");
	// A device that gives up on a picture can hand back nothing instead of failing. A JPEG is never see-through, and
	// another type only has to be doubted when it is large.
	const empty = h.kind === "jpeg" ? !pixels.data[3] : pixels.data.length > 2 ** 26 && !visible(pixels);
	if (empty) throw new Error("This picture is too large for this device. Try it on a computer.");
	return pixels;
}
async function open(b: Bytes, h: Header, colorSpace: PredefinedColorSpace) {
	dimensions(h.width, h.height);
	if (h.kind === "heic") return heic(b);
	if (["tiff", "jxl", "psd", "tga", "qoi", "pnm", "jp2", "hdr", "exr"].includes(h.kind)) return readRare(b, h);

	// Browser choices vary when several images share one directory. Give
	// the decoder only the largest entry, including for bitmap-based icons.
	if (h.kind === "ico" && h.extra && h.iconEntry) {
		const entry = b.slice(h.iconEntry, h.iconEntry + 16);
		const v = new DataView(entry.buffer);
		const start = v.getUint32(12, true),
			end = start + v.getUint32(8, true);
		requireValid(end <= b.length);
		v.setUint32(12, 22, true);
		b = join(new Uint8Array([0, 0, 1, 0, 1, 0]), entry, b.subarray(start, end));
	}
	const blob = new Blob([b], { type: h.kind === "ico" ? "image/x-icon" : "image/" + h.kind });
	if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined")
		return request<ImageData>({ op: "read", blob, colorSpace });
	// Each decoder blends half-clear pixels with its own rounding, so equal pictures would differ. Canvas does it alike.
	const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none" });
	try {
		dimensions(bitmap.width, bitmap.height);
		return draw(bitmap, bitmap.width, bitmap.height, colorSpace);
	} finally {
		bitmap.close();
	}
}
export function scaledSize(pixels: Pick<ImageData, "width" | "height">, edge: number | null, enlarge = false) {
	const longest = Math.max(pixels.width, pixels.height);
	if (edge === null || (!enlarge && longest <= edge)) return { width: pixels.width, height: pixels.height };
	requireValid(Number.isSafeInteger(edge) && edge > 0);
	const width = Math.max(1, Math.round((pixels.width * edge) / longest)),
		height = Math.max(1, Math.round((pixels.height * edge) / longest));
	return { width, height };
}
export async function scale(pixels: ImageData, edge: number | null, enlarge = false) {
	const { width, height } = scaledSize(pixels, edge, enlarge);
	if (width === pixels.width && height === pixels.height) return pixels;
	const result = (await loadShrink()).resize(samples(pixels), pixels.width, pixels.height, width, height);
	requireValid(result);
	return new ImageData(
		new Uint8ClampedArray(result.buffer as ArrayBuffer, result.byteOffset, result.length),
		width,
		height,
		{ colorSpace: pixels.colorSpace },
	);
}
export function matte(pixels: ImageData, hex: string) {
	const out = new ImageData(pixels.width, pixels.height, { colorSpace: pixels.colorSpace });
	const rgb = parseInt(hex.slice(1).replace(/^(.)(.)(.)$/, "$1$1$2$2$3$3"), 16);
	for (let i = 0; i < pixels.data.length; i += 4) {
		const a = pixels.data[i + 3]! / 255;
		for (let c = 0; c < 3; c++) out.data[i + c] = a * pixels.data[i + c]! + (1 - a) * ((rgb >> (16 - 8 * c)) & 255);
		out.data[i + 3] = 255;
	}
	return out;
}
// The browser colour-manages into Display P3, so export the browser's
// own P3 profile. Copying an input camera profile would mislabel these samples.
let p3: Bytes | undefined;
async function pngProfile() {
	if (p3) return p3;
	const bytes = await browserEncode(new ImageData(1, 1, { colorSpace: "display-p3" }), "png", 100, false);
	const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
	for (let i = 8; i + 12 <= bytes.length;) {
		const end = i + 12 + v.getUint32(i);
		if (string(bytes, i + 4, 4) === "iCCP") return (p3 = bytes.slice(i, end));
		i = end;
	}
}

export async function encode(
	pixels: ImageData,
	format: StillFormat,
	quality: number,
	lossless = false,
	hard = false,
	fullChroma = false,
): Promise<Bytes> {
	const { data, width, height } = pixels;
	const q = Math.max(1, Math.min(100, quality));
	if (format === "png") {
		const profile = pixels.colorSpace === "display-p3" ? await pngProfile() : null;
		if (profile === undefined) return browserEncode(pixels, format, q, lossless);
		const result = await encodePNG(pixels, 0, hard);
		requireValid(result);
		// An RGB profile cannot describe a grayscale PNG.
		if (profile && (result[25] === 0 || result[25] === 4)) return browserEncode(pixels, format, q, lossless);
		return profile ? join(result.subarray(0, 33), profile, result.subarray(33)) : result;
	}
	if (format === "avif") {
		if (!avif) {
			const options = { noInitialRun: true, wasmBinary: await inflate(avifBinary) };
			avif = await makeAvif(options);
		}
		const result = avif.encode(data, width, height, {
			...avifOptions,
			quality: q,
			qualityAlpha: 100,
			speed: hard ? 6 : 9,
			subsample: fullChroma ? 1 : 3,
		});
		requireValid(result);
		const bytes = result.slice();
		if (pixels.colorSpace === "display-p3") {
			// libavif emits a single nclx property with unspecified primaries. Tag these
			// Display P3 samples with D65 primaries and the sRGB transfer function.
			const at = new TextDecoder("latin1").decode(bytes.subarray(0, 4096)).indexOf("colrnclx");
			requireValid(at >= 0);
			bytes.set([0, 12, 0, 13], at + 8);
		}
		return bytes;
	}
	if (format === "webp" && (!writesWebp || ((lossless || hard) && pixels.colorSpace !== "display-p3")))
		return encodeWebp(pixels, q, lossless, hard);
	return browserEncode(pixels, format, q, lossless);
}
/** Safari, and with it every iPhone, reads WebP but cannot write it. */
let writesWebp = true;
async function encodeWebp(pixels: ImageData, q: number, lossless: boolean, hard: boolean): Promise<Bytes> {
	const { data, width, height } = pixels;
	if (!webp) {
		const options = { noInitialRun: true, wasmBinary: await inflate(webpBinary) };
		webp = await makeWebp(options);
	}
	const result = webp.encode(data, width, height, {
		...webpOptions,
		quality: lossless ? (hard ? 90 : 55) : q,
		method: hard ? 5 : lossless && width * height > 250000 ? 1 : 3,
		lossless: Number(lossless),
		use_sharp_yuv: Number(!lossless && hard),
		exact: 1,
	});
	requireValid(result);
	if (pixels.colorSpace !== "display-p3") return result.slice();
	const chunk = await pngProfile();
	requireValid(chunk);
	// The name of the profile, a zero, and the kind of compression come before the profile.
	const start = chunk.indexOf(0, 8) + 2;
	const stream = new Blob([chunk.subarray(start, -4)]).stream().pipeThrough(new DecompressionStream("deflate"));
	const profile = new Uint8Array(await new Response(stream).arrayBuffer());
	return withProfile(result.slice(), profile, width, height, transparent(pixels));
}
async function browserEncode(pixels: ImageData, format: StillFormat, q: number, lossless: boolean): Promise<Bytes> {
	const { width, height } = pixels;
	const type = "image/" + format;
	let blob: Blob;
	if (typeof OffscreenCanvas === "undefined")
		blob = await request<Blob>({ op: "write", pixels, type, quality: q / 100 });
	else {
		const ctx = canvas(width, height, pixels.colorSpace);
		if (!canvasHolds(ctx)) {
			release(ctx.canvas);
			if (format === "webp") return encodeWebp(pixels, q, lossless, false);
			throw new Error("This device cannot save a picture this large in that type. Try WebP or a smaller size.");
		}
		ctx.putImageData(pixels, 0, 0);
		blob = await ctx.canvas.convertToBlob({ type, quality: q / 100 });
		release(ctx.canvas);
	}
	if (blob.type !== type) {
		if (format === "webp") {
			writesWebp = false;
			return encodeWebp(pixels, q, lossless, false);
		}
		throw new Error("This device cannot save that kind of picture.");
	}
	return new Uint8Array(await blob.arrayBuffer());
}
