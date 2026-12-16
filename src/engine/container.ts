import { readItems } from "./bmff";
import type { PictureKind, StillFormat } from "../contracts";
import { rareHeader } from "./rare";
import type { Bytes } from "./protocol";
import { ascii, string, join, numberBytes, requireValid, png, riff, webp } from "./binary";
const xmpKey = "XML:com.adobe.xmp\0";
const jpegKey = "http://ns.adobe.com/xap/1.0/\0";
// ImageMagick writes what it knows about a photo as plain PNG text.
const personal =
	/^(?:Raw profile type (?!ic[cm])|(?:exif|iptc|xmp|photoshop|tiff|dc):|(?:Author|Artist|Location|GPS)\b)/i;
const drawingSource = /^(?:application\/vnd\.excalidraw|mxfile|mxGraphModel|plantuml)/i;
export interface Header {
	kind: PictureKind;
	width: number;
	height: number;
	animated: boolean;
	transformed?: boolean;
	profile?: boolean;
	/** Needed when a JPEG stream is placed directly into a PDF. */
	jpegChannels?: number;
	icc?: Bytes[];
	camera?: boolean;
	/** More than 8 bits per channel, which decoding rounds. */
	deep?: boolean;
	/** Holds more than the one picture that decoding returns, such as a stereo pair, a motion clip or more pages. */
	extra?: boolean;
	/** Directory offset of the largest image in an icon. */
	iconEntry?: number;
	/** A picture of a drawing that carries the drawing itself, so that its app can open it again. */
	editable?: boolean;
	exif?: Bytes;
	xmp?: Bytes;
	compressedXMP?: boolean;
	delays?: number[];
	loops?: number;
}
export function orientation(data: Bytes, reset = false) {
	const v = new DataView(data.buffer, data.byteOffset, data.length),
		le = data[0] === 73;
	if (data.length < 8) return 1;
	const start = v.getUint32(4, le);
	if (start + 2 > data.length) return 1;
	const count = v.getUint16(start, le);
	for (let i = start + 2; i + 12 <= data.length && i < start + 2 + count * 12; i += 12) {
		if (v.getUint16(i, le) === 274 && v.getUint16(i + 2, le) === 3 && v.getUint32(i + 4, le) === 1) {
			const value = v.getUint16(i + 8, le);
			if (reset) v.setUint16(i + 8, 1, le);
			return value;
		}
	}
	return 1;
}
export function resetOrientation(data: Bytes) {
	const copy = data.slice();
	orientation(copy, true);
	return copy;
}

function gif(b: Bytes, v: DataView, h: Header) {
	h.width = v.getUint16(6, true);
	h.height = v.getUint16(8, true);
	const table = (i: number) => (b[i]! & 128 ? 6 << (b[i]! & 7) : 0);
	let i = 13 + table(10),
		delay = 0;
	h.delays = [];
	h.loops = 1;
	while (i < b.length && b[i] !== 59) {
		const marker = b[i++];
		if (marker === 44) {
			requireValid(
				v.getUint16(i, true) + v.getUint16(i + 4, true) <= h.width &&
					v.getUint16(i + 2, true) + v.getUint16(i + 6, true) <= h.height,
			);
			i += 10 + table(i + 8);
			h.delays.push(delay);
			delay = 0;
		} else {
			requireValid(marker === 33);
			const ext = b[i++];
			if (ext === 249) delay = v.getUint16(i + 2, true) * 10;
			if (ext === 255 && ["NETSCAPE2.0", "ANIMEXTS1.0"].includes(string(b, i + 1, 11))) {
				const repeats = v.getUint16(i + 14, true);
				h.loops = repeats ? repeats + 1 : 0;
			}
		}
		while (b[i]) i += 1 + b[i]!;
		i++;
	}
	requireValid(b[i] === 59 && h.delays.length);
	h.animated = h.delays.length > 1;
}

export function header(b: Bytes, name = ""): Header {
	const rare = rareHeader(b, name);
	if (rare) return rare;
	const v = new DataView(b.buffer, b.byteOffset, b.length);
	const s = (i: number, n: number) => string(b, i, n);
	const h: Header = { kind: "png", width: 0, height: 0, animated: false };
	if (s(1, 3) === "PNG") {
		h.width = v.getUint32(16);
		h.height = v.getUint32(20);
		h.deep = b[24] === 16;
		let i = 8;
		for (; i + 12 <= b.length;) {
			const n = v.getUint32(i),
				id = s(i + 4, 4),
				data = b.subarray(i + 8, i + 8 + n);
			requireValid(i + 12 + n <= b.length);
			if (id === "iCCP" || id === "cICP") h.profile = true;
			if (id === "acTL") {
				requireValid(n === 8);
				h.animated = true;
				h.loops = v.getUint32(i + 12);
				h.delays = [];
			}
			if (id === "fcTL") {
				requireValid(n === 26 && h.delays);
				const ms = (1000 * v.getUint16(i + 28)) / (v.getUint16(i + 30) || 100);
				h.delays.push(ms);
			}
			if (["tEXt", "zTXt", "iTXt"].includes(id)) {
				const key = string(data, 0, 80).split("\0")[0]!;
				if (personal.test(key)) h.camera = true;
				if (drawingSource.test(key)) h.editable = true;
			}
			if (id === "eXIf") h.exif = data;
			if (id === "iTXt" && string(data, 0, xmpKey.length) === xmpKey) {
				let start = xmpKey.length + 2;
				for (let j = 0; j < 2; j++) {
					start = data.indexOf(0, start) + 1;
					requireValid(start);
				}
				h.xmp = data.subarray(start);
				h.compressedXMP = !!data[xmpKey.length];
			}
			if (id === "IEND") break;
			i += 12 + n;
		}
		requireValid(i + 12 <= b.length);
	} else if (v.getUint16(0) === 0xffd8) {
		h.kind = "jpeg";
		let i = 2,
			scan = false;
		while (i < b.length && b[i] === 255) {
			while (b[i] === 255) i++;
			const marker = b[i++]!;
			const length = v.getUint16(i);
			requireValid(length >= 2 && i + length <= b.length);
			if (marker === 218) {
				// A PDF can embed a JPEG without a decoder to catch an empty scan.
				requireValid(length >= 8 && i + length < b.length - 2);
				i += length;
				scan = true;
				break;
			}
			if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker)) {
				requireValid(length >= 8 && length === 8 + 3 * b[i + 7]!);
				h.height = v.getUint16(i + 3);
				h.width = v.getUint16(i + 5);
				h.deep = b[i + 2]! > 8;
				// PDF's DCT filter takes eight-bit sequential or progressive frames.
				if (marker <= 194 && b[i + 2] === 8) h.jpegChannels = b[i + 7];
			}
			if (marker === 226 && s(i + 2, 4) === "MPF\0") h.extra = true;
			if (marker === 226 && length > 16 && s(i + 2, 12) === "ICC_PROFILE\0") {
				h.profile = true;
				// APP2 segments are numbered from one, not necessarily in file order.
				const part = b[i + 14]!,
					count = b[i + 15]!;
				h.icc ??= Array.from({ length: count }, () => new Uint8Array());
				if (count === h.icc.length && part > 0 && part <= count)
					h.icc[part - 1] = b.subarray(i + 16, i + length);
			}
			// Photoshop resources, where 8BIM 0x0404 holds the caption, city and photographer.
			if (marker === 237 && s(i + 2, length - 2).includes("8BIM\x04\x04")) h.camera = true;
			if (marker === 225) {
				if (s(i + 2, 6) === "Exif\0\0") h.exif = b.subarray(i + 8, i + length);
				if (s(i + 2, jpegKey.length) === jpegKey) h.xmp = b.subarray(i + 2 + jpegKey.length, i + length);
			}
			i += length;
		}
		while (i < b.length - 1 && (b[i] !== 255 || b[i + 1] !== 217)) i++;
		requireValid(scan && i < b.length - 1 && h.width);
		// Some cameras pad the end with a few bytes.
		if (b.length - i > 1024) h.extra = true;
	} else if (s(0, 4) === "RIFF" && s(8, 4) === "WEBP") {
		h.kind = "webp";
		requireValid(v.getUint32(4, true) + 8 <= b.length);
		for (let i = 12; i + 8 <= b.length;) {
			const id = s(i, 4),
				n = v.getUint32(i + 4, true),
				data = b.subarray(i + 8, i + 8 + n);
			requireValid(n === data.length);
			if (id === "VP8X") {
				h.animated = !!(data[0]! & 2);
				h.width = 1 + (v.getUint32(i + 12, true) & 0xffffff);
				h.height = 1 + (v.getUint32(i + 14, true) >>> 8);
			}
			if (id === "VP8 ") {
				h.width = v.getUint16(i + 14, true) & 16383;
				h.height = v.getUint16(i + 16, true) & 16383;
			}
			if (id === "VP8L") {
				const bits = v.getUint32(i + 9, true);
				h.width = 1 + (bits & 16383);
				h.height = 1 + ((bits >>> 14) & 16383);
			}
			if (id === "ICCP") h.profile = true;
			if (id === "ANIM") {
				requireValid(n === 6);
				h.animated = true;
				h.loops = v.getUint16(i + 12, true);
				h.delays = [];
			}
			if (id === "ANMF") {
				requireValid(n >= 16 && h.delays);
				h.delays.push(v.getUint32(i + 20, true) & 0xffffff);
			}
			if (id === "EXIF") h.exif = string(data, 0, 6) === "Exif\0\0" ? data.subarray(6) : data;
			if (id === "XMP ") h.xmp = data;
			i += 8 + n + (n % 2);
		}
	} else if (s(0, 3) === "GIF") {
		h.kind = "gif";
		gif(b, v, h);
	} else if (s(0, 2) === "BM") {
		h.kind = "bmp";
		h.width = v.getInt32(18, true);
		h.height = Math.abs(v.getInt32(22, true));
		requireValid(v.getUint32(2, true) <= b.length);
	} else if (v.getUint32(0) === 256) {
		h.kind = "ico";
		const count = v.getUint16(4, true);
		requireValid(count > 0 && 6 + 16 * count <= b.length);
		h.extra = count > 1;
		for (let i = 6; i < 6 + 16 * count; i += 16) {
			const width = b[i] || 256,
				height = b[i + 1] || 256;
			if (width * height > h.width * h.height) {
				h.width = width;
				h.height = height;
				h.iconEntry = i;
			}
		}
	} else if (s(0, 4) === "II*\0" || s(0, 4) === "MM\0*") h.kind = "tiff";
	else if (s(4, 4) === "ftyp") {
		const brands = s(8, Math.min(128, v.getUint32(0) - 8));
		h.kind = /avif|avis/.test(brands) ? "avif" : "heic";
		h.animated = /avis|msf1|hevc|hevx/.test(brands);
		for (let i = 0; i + 8 <= b.length;) {
			const size = v.getUint32(i);
			requireValid(size >= 8 && i + size <= b.length);
			if (s(i + 4, 4) === "moov") h.animated = true;
			if (s(i + 4, 4) === "meta") {
				readItems(b, h, i + 12, i + size);
			}
			i += size;
		}
	} else if (/<svg[\s>]/i.test(new TextDecoder().decode(b.subarray(0, 65536)))) h.kind = "svg";
	else throw new Error("This file is not a recognized picture. Try a different file.");
	return h;
}

/** Whether anything says where, when or with what the picture was taken. Only knowing which way is up does not. */
export function hasDetails(h: Header): boolean {
	if (h.xmp || h.camera) return true;
	if (!h.exif || h.exif.length < 10) return !!h.exif;
	const v = new DataView(h.exif.buffer, h.exif.byteOffset, h.exif.length),
		le = h.exif[0] === 73,
		start = v.getUint32(4, le);
	if (start + 4 > h.exif.length) return true;
	return !(v.getUint16(start, le) === 1 && v.getUint16(start + 2, le) === 274);
}

/** The same picture without camera details, pixels untouched. Null for types whose layout makes that unsafe. */
export function withoutDetails(b: Bytes, h: Header): Bytes | null {
	const v = new DataView(b.buffer, b.byteOffset, b.length);
	const turned = h.exif ? orientation(h.exif) : 1;
	const upright =
		turned === 1
			? null
			: new Uint8Array([73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, turned, 0, 0, 0, 0, 0, 0, 0]);
	const parts: Bytes[] = [];
	if (h.kind === "png") {
		for (let i = 8; i + 12 <= b.length;) {
			const id = string(b, i + 4, 4),
				end = i + 12 + v.getUint32(i);
			if (!["eXIf", "tEXt", "zTXt", "iTXt", "tIME"].includes(id)) parts.push(b.subarray(i, end));
			if (id === "IHDR" && upright) parts.push(png("eXIf", upright));
			if (id === "IEND") break;
			i = end;
		}
		return join(b.subarray(0, 8), ...parts);
	}
	if (h.kind === "jpeg") {
		if (upright) parts.push(new Uint8Array([255, 225, 0, upright.length + 8]), ascii("Exif\0\0"), upright);
		for (let i = 2; ;) {
			requireValid(b[i] === 255);
			while (b[i] === 255) i++;
			const marker = b[i++]!;
			// What follows the end can be a whole second picture or video with details of its own.
			if (marker === 217) return join(b.subarray(0, 2), ...parts, new Uint8Array([255, 217]));
			requireValid(i + 2 <= b.length);
			let end = i + v.getUint16(i);
			const isData = (at: number) => b[at] !== 255 || b[at + 1] === 0 || (b[at + 1]! >= 208 && b[at + 1]! <= 215);
			if (marker === 218) while (end < b.length && isData(end)) end++;
			const secondary = marker === 226 && string(b, i + 2, 4) === "MPF\0";
			if (![225, 237, 254].includes(marker) && !secondary)
				parts.push(new Uint8Array([255, marker]), b.subarray(i, end));
			i = end;
		}
	}
	if (h.kind === "webp") {
		for (let i = 12; i + 8 <= b.length;) {
			const id = string(b, i, 4),
				end = i + 8 + v.getUint32(i + 4, true) + (v.getUint32(i + 4, true) % 2);
			const chunk = b.slice(i, end);
			if (id === "VP8X") chunk[8] = (chunk[8]! & ~12) | (upright ? 8 : 0);
			if (id !== "EXIF" && id !== "XMP ") parts.push(chunk);
			i = end;
		}
		if (upright) parts.push(riff("EXIF", upright));
		return webp(join(...parts));
	}
	return null;
}

export async function unpackXMP(h: Header) {
	if (!h.compressedXMP || !h.xmp) return;
	const reader = new Blob([h.xmp]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
	const parts: Bytes[] = [];
	let length = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			length += value.length;
			requireValid(length <= 4 * 1024 * 1024);
			parts.push(value);
		}
		h.xmp = join(...parts);
		h.compressedXMP = false;
	} finally {
		await reader.cancel();
	}
}

/** A WebP says which colors its numbers mean in a chunk right after its extended header. */
export function withProfile(b: Bytes, profile: Bytes, width: number, height: number, alpha: boolean) {
	const extended = string(b, 12, 4) === "VP8X";
	const flags = 32 | (extended ? b[20]! : alpha ? 16 : 0);
	return webp(
		join(
			riff("VP8X", join(numberBytes(flags, 4), numberBytes(width - 1, 3), numberBytes(height - 1, 3))),
			riff("ICCP", profile),
			b.subarray(extended ? 30 : 12),
		),
	);
}

export function metadata(b: Bytes, kind: StillFormat, h: Header, width: number, height: number, alpha: boolean) {
	if (!h.exif && !h.xmp) return b;
	const exif = h.exif ? resetOrientation(h.exif) : null;
	const xmp = h.xmp
		? ascii(new TextDecoder().decode(h.xmp).replace(/(tiff:Orientation(?:\s*=\s*["']|>))\d/g, "$11"))
		: null;
	const parts: Bytes[] = [];
	if (kind === "png") {
		if (exif) parts.push(png("eXIf", exif));
		if (xmp) parts.push(png("iTXt", join(ascii(xmpKey), new Uint8Array(4), xmp)));
		return join(b.subarray(0, 33), ...parts, b.subarray(33));
	}
	if (kind === "jpeg") {
		function app(key: string, data: Bytes) {
			const n = key.length + data.length + 2;
			if (n > 65535) throw new Error("The camera details are too large for JPEG. Try PNG or WebP.");
			parts.push(new Uint8Array([255, 225]), numberBytes(n, 2, false), ascii(key), data);
		}
		if (exif) app("Exif\0\0", exif);
		if (xmp) app(jpegKey, xmp);
		return join(b.subarray(0, 2), ...parts, b.subarray(2));
	}
	if (kind === "avif") return b;
	if (exif) parts.push(riff("EXIF", exif));
	if (xmp) parts.push(riff("XMP ", xmp));
	const flags = (exif ? 8 : 0) | (xmp ? 4 : 0);
	if (string(b, 12, 4) === "VP8X") {
		b[20] = b[20]! | flags;
		return webp(join(b.subarray(12), ...parts));
	}
	const extended = riff(
		"VP8X",
		join(numberBytes(flags | (alpha ? 16 : 0), 4), numberBytes(width - 1, 3), numberBytes(height - 1, 3)),
	);
	return webp(join(extended, b.subarray(12), ...parts));
}
