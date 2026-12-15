import { draw, encode, scale, scaledSize } from "./codecs";
import { join, numberBytes, requireValid, riff, string, webp } from "./binary";
import { type Header } from "./container";
import type { Bytes } from "./protocol";

// Decode composited frames, including restore-previous and background disposal.
// Full-canvas, no-blend WebP frames replace even pixels that have become transparent.
export async function animation(bytes: Bytes, h: Header, edge: number | null) {
	if (
		typeof ImageDecoder === "undefined" ||
		typeof OffscreenCanvas === "undefined" ||
		!h.delays ||
		h.loops === undefined ||
		h.loops > 65535
	)
		return;
	const { width, height } = scaledSize(h, edge);
	if (h.width * h.height * h.delays.length > 48e6 || h.delays.length > 500) return;
	const size = join(numberBytes(width - 1, 3), numberBytes(height - 1, 3));
	const parts = [
		riff("VP8X", join(numberBytes(0x12, 4), size)),
		riff("ANIM", join(new Uint8Array(4), numberBytes(h.loops, 2))),
	];
	if (!(await ImageDecoder.isTypeSupported("image/gif"))) return;
	const decoder = new ImageDecoder({ data: bytes, type: "image/gif" });
	try {
		await decoder.tracks.ready;
		requireValid(decoder.tracks.selectedTrack?.frameCount === h.delays.length);
		let total = 0;
		for (const [frameIndex, delay] of h.delays.entries()) {
			const { image } = await decoder.decode({ frameIndex });
			try {
				const encoded = await encode(await scale(draw(image, h.width, h.height), edge), "webp", 100, true);
				const chunk = encoded.subarray(string(encoded, 12, 4) === "VP8X" ? 30 : 12);
				const frame = riff(
					"ANMF",
					join(new Uint8Array(6), size, numberBytes(delay, 3), new Uint8Array([2]), chunk),
				);
				parts.push(frame);
				total += frame.length;
				if (total >= bytes.length) return;
			} finally {
				image.close();
			}
		}
		return webp(join(...parts));
	} finally {
		decoder.close();
	}
}
