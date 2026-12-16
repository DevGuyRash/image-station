import * as retouch from "../../wasm/retouch.js";
import binary from "../../wasm/retouch.wasm";
import type { Cut, Development, PixelBox, Tone } from "../contracts";
import { lazy } from "./wasm";

export const load = lazy(retouch, binary);

// The worker receives a private pixel buffer, so it can edit its copy in place.
const bytes = ({ data }: ImageData) => new Uint8Array(data.buffer, data.byteOffset, data.length);
export async function develop(pixels: ImageData, { tone: t, scale, hidden }: Development): Promise<ImageData> {
	const tone = [
		t.brightness,
		t.contrast,
		t.highlights,
		t.shadows,
		t.saturation,
		t.warmth,
		t.tint,
		t.sharpness,
		t.sepia,
		Number(t.invert),
	];
	if (hidden.length || tone.some(Boolean))
		(await load()).develop(
			bytes(pixels),
			pixels.width,
			tone,
			scale,
			hidden.flatMap((a) => [a.x, a.y, a.width, a.height, Number(a.how === "pixelate")]),
		);
	return pixels;
}

export async function suggestTone(pixels: ImageData): Promise<Tone> {
	const [brightness = 0, contrast = 0, highlights = 0, shadows = 0] = (await load()).suggest(bytes(pixels));
	return {
		brightness,
		contrast,
		highlights,
		shadows,
		saturation: 0,
		warmth: 0,
		tint: 0,
		sharpness: 0,
		sepia: 0,
		invert: false,
	};
}

export async function cutOut(pixels: ImageData, cuts: Cut[]): Promise<ImageData> {
	if (cuts.length)
		(await load()).cut(
			bytes(pixels),
			pixels.width,
			cuts.flatMap((c) => [c.x, c.y, c.tolerance, Number(c.connected)]),
		);
	return pixels;
}

export async function contentBox(pixels: ImageData): Promise<PixelBox> {
	const [x = 0, y = 0, width = pixels.width, height = pixels.height] = (await load()).bounds(
		bytes(pixels),
		pixels.width,
	);
	return { x, y, width, height };
}
