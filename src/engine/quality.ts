import { loadShrink, samples } from "./shrink";

export async function assess(a: ImageData, b: ImageData) {
	if (a.width !== b.width || a.height !== b.height) return { score: 0, distance: Infinity };
	const { width, height } = a;
	const { Judge } = await loadShrink();
	const judge = new Judge(width);
	try {
		// In strips of whole blocks: the numbers stay the same, and only a strip of each picture is copied at a time.
		const strip = 512 * width * 4;
		const [left, right] = [samples(a), samples(b)];
		for (let at = 0; at < 4 * width * height; at += strip)
			if (!judge.compare(left.subarray(at, at + strip), right.subarray(at, at + strip)))
				return { score: 0, distance: Infinity };
		return { score: judge.score(), distance: judge.distance() };
	} finally {
		judge.free();
	}
}
export async function similarity(a: ImageData, b: ImageData) {
	return (await assess(a, b)).score;
}

/** False when every pixel is clear. */
export function visible({ data }: ImageData) {
	for (let i = 3; i < data.length; i += 4) if (data[i]) return true;
	return false;
}
export function transparent(image: ImageData) {
	for (let i = 3; i < image.data.length; i += 4) if (image.data[i] !== 255) return true;
	return false;
}

// Uniform runs are typical of pages and illustrations, even those with thousands of anti-alias colours.
export function classify(image: ImageData) {
	const values = new Uint32Array(image.data.buffer, image.data.byteOffset, image.data.length / 4);
	const stride = Math.max(1, Math.floor(values.length / 4096));
	let matches = 0,
		dim = 0,
		colourEdges = 0,
		samples = 0;
	for (let i = 1; i < values.length; i += stride) {
		if (values[i] === values[i - 1]) matches++;
		const k = 4 * i;
		const r = image.data[k]! - image.data[k - 4]!,
			g = image.data[k + 1]! - image.data[k - 3]!,
			b = image.data[k + 2]! - image.data[k - 2]!;
		if (Math.max(r, g, b) - Math.min(r, g, b) > 48) colourEdges++;
		if (image.data[k + 3]! > 192 && image.data[k]! + 2 * image.data[k + 1]! + image.data[k + 2]! < 320) dim++;
		samples++;
	}
	// Bright coloured edges are particularly visible on a dark field.
	const dark = dim > samples * 0.5;
	return {
		flat: values.length < 65536 || matches > samples * 0.18,
		graphics: matches > samples * 0.5 && colourEdges > samples * (dark ? 0.01 : 0.02),
		dark,
	};
}

// Cheap early exit on photos. On small palettes an exact WebP can beat
// even a low-quality lossy version, especially for diagrams and icons.
export function fewColours(image: ImageData, ignoreBits = 0) {
	const mask = ((255 << ignoreBits) & 255) * 0x01010101;
	const colors = new Set<number>();
	const pixels = new Uint32Array(image.data.buffer, image.data.byteOffset, image.data.length / 4);
	for (let i = 0; i < pixels.length; i++) {
		colors.add(pixels[i]! & mask);
		if (colors.size > 256) return false;
	}
	return true;
}

// Sample at native resolution. Downscaling before encoding would hide the
// strokes, texture and colour boundaries whose survival we want to test.
// Even origins and 32px tiles preserve the codec's chroma and block alignment.
export function patches(image: ImageData, side = 32) {
	if (image.width * image.height <= 128 * 128) return image;
	function origins(n: number) {
		const count = Math.max(1, Math.min(4, Math.floor(n / side)));
		return Array.from({ length: count }, (_, i) =>
			Math.max(0, 16 * Math.floor((((i + 0.5) * n) / count - side / 2) / 16)),
		);
	}
	const xs = origins(image.width),
		ys = origins(image.height);
	const w = Math.min(image.width, side),
		h = Math.min(image.height, side);
	const out = new ImageData(xs.length * w, ys.length * h, { colorSpace: image.colorSpace });
	for (const [j, y] of ys.entries())
		for (const [i, x] of xs.entries()) {
			for (let k = 0; k < h; k++) {
				const src = ((y + k) * image.width + x) * 4;
				out.data.set(image.data.subarray(src, src + w * 4), ((j * h + k) * out.width + i * w) * 4);
			}
		}
	return out;
}
