import type { PictureEngine, PictureInfo } from "../contracts";
import { PictureError } from "../contracts";

/** Stand-in used until the codec engine lands: WebP through a canvas, nothing else. */
export function createEngine(): PictureEngine {
	const open = async (bytes: ArrayBuffer): Promise<ImageBitmap> => {
		try {
			return await createImageBitmap(new Blob([bytes]));
		} catch {
			throw new PictureError("This file could not be read as a picture.");
		}
	};
	const info = (bitmap: ImageBitmap, kind: PictureInfo["kind"]): PictureInfo => ({
		kind,
		width: bitmap.width,
		height: bitmap.height,
		animated: false,
		transparent: null,
		hasMetadata: false,
	});
	const webp = async (bitmap: ImageBitmap): Promise<Blob> => {
		const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
		canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
		return canvas.convertToBlob({ type: "image/webp", quality: 0.8 });
	};
	return {
		concurrency: 2,
		inspect: async (bytes) => info(await open(bytes), "png"),
		optimize: async (bytes) => {
			const bitmap = await open(bytes);
			const before = info(bitmap, "png");
			const output = new Uint8Array(await (await webp(bitmap)).arrayBuffer());
			if (output.byteLength >= bytes.byteLength) return { status: "unchanged", reason: "already-small", before };
			return {
				status: "optimized",
				bytes: output,
				kind: "webp",
				extension: "webp",
				before,
				after: { ...before, kind: "webp" },
				similarity: null,
				technique: "WebP",
			};
		},
		preview: async (bytes) => webp(await open(bytes)),
		encode: async (pixels) => {
			const bitmap = await createImageBitmap(pixels);
			return new Uint8Array(await (await webp(bitmap)).arrayBuffer());
		},
		dispose: () => undefined,
	};
}
