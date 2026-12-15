import { join, numberBytes, png, signature } from "./binary";
import type { Bytes } from "./protocol";

// Compare small neighbourhoods so a lost stroke can't hide in a mostly blank page.
// SSIM constants for 8-bit samples, with population variance in each window.
export function similarity(a: ImageData, b: ImageData) {
	if (a.width !== b.width || a.height !== b.height) return 0;
	const { width, height, data: x } = a,
		y = b.data;
	let sum = 0,
		worst = 1,
		count = 0,
		changed = false;
	for (let row = 0; row < height; row += 8)
		for (let col = 0; col < width; col += 8) {
			let sx = 0,
				sy = 0,
				xx = 0,
				yy = 0,
				xy = 0,
				n = 0,
				color = 0;
			for (let j = row; j < Math.min(height, row + 8); j++) {
				const end = 4 * (j * width + Math.min(width, col + 8));
				for (let i = 4 * (j * width + col); i < end; i += 4) {
					if (x[i + 3] !== y[i + 3]) return 0;
					const r = x[i]!,
						g = x[i + 1]!,
						blue = x[i + 2]!,
						dr = r - y[i]!,
						dg = g - y[i + 1]!,
						db = blue - y[i + 2]!;
					const l = (54 * r + 183 * g + 19 * blue) / 256;
					const dl = (54 * dr + 183 * dg + 19 * db) / 256;
					const m = l - dl;
					if (dr || dg || db) changed = true;
					color += Math.abs(dr - dl) + Math.abs(db - dl);
					sx += l;
					sy += m;
					xx += l * l;
					yy += m * m;
					xy += l * m;
					n++;
				}
			}
			const structure =
				(2 * (xy - (sx * sy) / n) + 58.5225 * n) / (xx + yy - (sx * sx + sy * sy) / n + 58.5225 * n);
			const light = (2 * sx * sy + 6.5025 * n * n) / (sx * sx + sy * sy + 6.5025 * n * n);
			const score = structure * light - color / (510 * n);
			sum += score;
			worst = Math.min(worst, score);
			count++;
		}
	return changed ? Math.max(0, Math.min(0.99999999, sum / count, 1 - (1 - worst) * 0.1)) : 1;
}

export function transparent(image: ImageData) {
	for (let i = 3; i < image.data.length; i += 4) if (image.data[i] !== 255) return true;
	return false;
}

// First try the exact palette. Merge nearby RGB bins only when the exact set overflows.
// Keep full alpha in the key, and use the mean colour of each bin.
export async function indexed(image: ImageData, lossless: boolean): Promise<Bytes | undefined> {
	const { data, width, height } = image;
	for (const shift of lossless ? [0] : [0, 2, 4, 5, 6]) {
		const bins = new Map<number, number>();
		const table = new Float64Array(256 * 4),
			alpha = new Uint8Array(256);
		const key = (i: number) =>
			((data[i]! >> shift) << 24) |
			((data[i + 1]! >> shift) << 16) |
			((data[i + 2]! >> shift) << 8) |
			data[i + 3]!;
		for (let i = 0; i < data.length; i += 4) {
			const k = key(i);
			let index = bins.get(k);
			if (index === undefined) {
				index = bins.size;
				bins.set(k, index);
				if (index === 256) break;
				alpha[index] = data[i + 3]!;
			}
			for (let j = 0; j < 3; j++) table[index * 4 + j] = table[index * 4 + j]! + data[i + j]!;
			table[index * 4 + 3] = table[index * 4 + 3]! + 1;
		}
		if (bins.size > 256) continue;
		const palette = new Uint8Array(3 * bins.size);
		for (let i = 0; i < bins.size; i++)
			for (let c = 0; c < 3; c++) palette[i * 3 + c] = Math.round(table[i * 4 + c]! / table[i * 4 + 3]!);
		const depth = bins.size <= 2 ? 1 : bins.size <= 4 ? 2 : bins.size <= 16 ? 4 : 8;
		const stride = 1 + Math.ceil((width * depth) / 8);
		const rows = new Uint8Array(stride * height);
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) {
				const offset = y * stride + 1 + ((x * depth) >> 3);
				rows[offset] = rows[offset]! | (bins.get(key((y * width + x) * 4))! << (8 - depth - ((x * depth) % 8)));
			}
		const stream = new Blob([rows]).stream().pipeThrough(new CompressionStream("deflate"));
		const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
		const info = join(
			numberBytes(width, 4, false),
			numberBytes(height, 4, false),
			new Uint8Array([depth, 3, 0, 0, 0]),
		);
		return join(
			signature,
			png("IHDR", info),
			png("PLTE", palette),
			transparent(image) ? png("tRNS", alpha.slice(0, bins.size)) : new Uint8Array(),
			png("IDAT", compressed),
			png("IEND", new Uint8Array()),
		);
	}
}

// Uniform runs are typical of pages and illustrations, even those with thousands of anti-alias colours.
export function hasFlatAreas(image: ImageData) {
	const values = new Uint32Array(image.data.buffer);
	const stride = Math.max(1, Math.floor(values.length / 4096));
	let matches = 0,
		samples = 0;
	for (let i = 1; i < values.length; i += stride) {
		if (values[i] === values[i - 1]) matches++;
		samples++;
	}
	return values.length < 65536 || matches > samples * 0.18;
}
