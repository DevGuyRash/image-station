import * as retouch from "../../wasm/retouch.js";
import binary from "../../wasm/retouch.wasm";
import type { Cut, Development, PixelBox, Tone } from "../contracts";
import { lazy } from "./wasm";

export const load = lazy(retouch, binary);

export function develop(pixels: ImageData, _development: Development): Promise<ImageData> {
	return Promise.resolve(pixels);
}

export function suggestTone(_pixels: ImageData): Promise<Tone> {
	return Promise.resolve({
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
	});
}

export function cutOut(pixels: ImageData, _cuts: Cut[]): Promise<ImageData> {
	return Promise.resolve(pixels);
}

export function contentBox(pixels: ImageData): Promise<PixelBox> {
	return Promise.resolve({ x: 0, y: 0, width: pixels.width, height: pixels.height });
}
