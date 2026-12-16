import * as shrink from "../../wasm/shrink.js";
import binary from "../../wasm/shrink.wasm";
import { lazy } from "./wasm";
import { join, numberBytes, png, requireValid, signature, string } from "./binary";
import type { Bytes } from "./protocol";

export const loadShrink = lazy(shrink, binary);
export function samples(image: ImageData) {
	return new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.length);
}
export async function palette(image: ImageData, gif: boolean, limit: number, hard = false) {
	const result = (await loadShrink()).palette(samples(image), image.width, image.height, gif, limit, hard);
	if (!result) return;
	const packed = result as Bytes;
	const count = 1 + packed[0]!;
	const rgb = new Uint8Array(count * 3),
		alpha = new Uint8Array(count);
	for (let i = 0; i < count; i++) {
		rgb.set(packed.subarray(1 + i * 4, 4 + i * 4), i * 3);
		alpha[i] = packed[4 + i * 4]!;
	}
	return { rgb, alpha, indices: packed.subarray(1 + 4 * count) };
}
export async function encodePNG(image: ImageData, limit: number, hard = false) {
	const { width, height } = image;
	const size = join(numberBytes(width, 4, false), numberBytes(height, 4, false));
	const make = (depth: number, type: number, data: Bytes, ...parts: Bytes[]) =>
		join(
			signature,
			png("IHDR", join(size, new Uint8Array([depth, type, 0, 0, 0]))),
			...parts,
			png("IDAT", data),
			png("IEND", new Uint8Array()),
		);
	const table = await palette(image, false, limit, hard);
	let indexed;
	if (table) {
		const { rgb, alpha, indices } = table;
		const n = alpha.length;
		let end = n;
		while (end && alpha[end - 1] === 255) end--;
		indexed = make(
			n <= 2 ? 1 : n <= 4 ? 2 : n <= 16 ? 4 : 8,
			3,
			indices,
			png("PLTE", rgb),
			end ? png("tRNS", alpha.subarray(0, end)) : new Uint8Array(),
		);
		if (limit || (!hard && n <= 16 && width * height > 4096)) return indexed;
	}
	if (limit) return;
	const rows = (await loadShrink()).scanlines(samples(image), width, height, hard);
	requireValid(rows);
	const direct = make(8, rows[0]!, rows.subarray(1) as Bytes);
	return indexed && indexed.length < direct.length ? indexed : direct;
}

// Replace only IDAT. Keep the original colour description, precision, and orientation.
export async function deepPNG(bytes: Bytes, w: number, h: number, hard: boolean) {
	const bpp = ({ 0: 2, 2: 6, 4: 4, 6: 8 } as Record<number, number>)[bytes[25]!];
	if (!bpp || bytes[28] !== 0) return;
	const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
	const parts: Bytes[] = [];
	let start = 0,
		end = 0;
	for (let i = 8; i + 12 <= bytes.length;) {
		const id = string(bytes, i + 4, 4),
			next = i + 12 + v.getUint32(i);
		if (id === "IEND") break;
		if (id === "IDAT") {
			if (end && end !== i) return;
			start ||= i;
			end = next;
			parts.push(bytes.subarray(i + 8, end - 4));
			if (parts.length > 8192) return;
		}
		i = next;
	}
	if (!start) return;
	const data = (await loadShrink()).refilter(join(...parts), w, h, bpp, hard);
	if (data) return join(bytes.subarray(0, start), png("IDAT", data as Bytes), bytes.subarray(end));
}
