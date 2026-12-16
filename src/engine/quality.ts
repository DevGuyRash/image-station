import { loadShrink, samples } from "./shrink";

export async function similarity(a: ImageData, b: ImageData) {
	if (a.width !== b.width || a.height !== b.height) return 0;
	return (await loadShrink()).similarity(samples(a), samples(b), a.width, a.height);
}

export function transparent(image: ImageData) {
	for (let i = 3; i < image.data.length; i += 4) if (image.data[i] !== 255) return true;
	return false;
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
