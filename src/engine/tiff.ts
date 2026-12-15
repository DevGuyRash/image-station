import * as tiff from "utif2";
import { dimensions, type Bytes } from "./protocol";
import { requireValid } from "./binary";
import { type Header } from "./container";

export function orient(image: ImageData, orientation: number) {
	if (orientation < 2 || orientation > 8) return image;
	const { width: w, height: h } = image;
	const swap = orientation >= 5;
	const out = new ImageData(swap ? h : w, swap ? w : h, { colorSpace: image.colorSpace });
	const src = new Uint32Array(image.data.buffer),
		dest = new Uint32Array(out.data.buffer);
	const flipX = [2, 3, 7, 8].includes(orientation),
		flipY = [3, 4, 6, 7].includes(orientation);
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++) {
			const a = flipX ? w - x - 1 : x,
				b = flipY ? h - y - 1 : y;
			dest[swap ? a * h + b : b * w + a] = src[y * w + x]!;
		}
	return out;
}

// Read just one bounded image directory. UTIF's generic metadata parser follows
// arbitrary subdirectory pointers (including cycles) and trusts tag counts.
export async function readTiff(b: Bytes, h: Header, mobile: boolean) {
	const v = new DataView(b.buffer),
		le = b[0] === 73;
	const u16 = (i: number) => v.getUint16(i, le),
		u32 = (i: number) => v.getUint32(i, le);
	const base = u32(4),
		entries = u16(base),
		end = base + 2 + entries * 12;
	requireValid(base >= 8 && entries <= 1024);
	if (u32(end)) throw new Error("This TIFF has several pages. Export a single page first.");
	const tags: Record<string, number[] | Bytes> = {};
	let remaining = 1e6;
	for (let i = base + 2; i < end; i += 12) {
		const id = u16(i),
			type = u16(i + 2),
			count = u32(i + 4);
		if (id === 34665 || id === 34853 || id === 271 || id === 272 || id === 306) h.camera = true;
		if (id === 700) {
			const start = count > 4 ? u32(i + 8) : i + 8;
			requireValid(start + count <= b.length);
			h.xmp = b.subarray(start, start + count);
		}
		if (
			![
				256, 257, 258, 259, 262, 266, 273, 274, 277, 278, 279, 284, 317, 320, 322, 323, 324, 325, 338, 339, 347,
			].includes(id)
		)
			continue;
		requireValid([1, 3, 4, 7].includes(type) && count > 0 && (remaining -= count) >= 0);
		const unit = type === 3 ? 2 : type === 4 ? 4 : 1;
		const offset = count * unit <= 4 ? i + 8 : u32(i + 8);
		requireValid(offset + count * unit <= b.length);
		tags["t" + id] =
			unit === 1
				? b.subarray(offset, offset + count)
				: Array.from({ length: count }, (_, n) => (unit === 2 ? u16(offset + 2 * n) : u32(offset + 4 * n)));
	}
	const tag = (id: number) => tags["t" + id]?.[0] ?? 0;
	dimensions(tag(256), tag(257), mobile);
	if (tags.t322) dimensions(tag(322), tag(323), mobile);
	h.deep = tag(258) > 8;
	requireValid(
		tag(258) <= 16 &&
			tag(277) <= 4 &&
			tag(284) !== 2 &&
			[0, 1, 2, 3, 5].includes(tag(262)) &&
			[1, 3, 4, 5, 7, 8, 32773, 32946].includes(tag(259) || 1),
	);
	const offsets = tags.t324 ?? tags.t273,
		counts = tags.t325 ?? tags.t279;
	requireValid(offsets && counts && counts.length === offsets.length);
	const tileWidth = tag(322) || tag(256);
	const tileHeight = tag(323) || Math.min(tag(278) || tag(257), tag(257));
	const columns = Math.ceil(tag(256) / tileWidth);
	requireValid(offsets.length === columns * Math.ceil(tag(257) / tileHeight));
	const stride = Math.ceil((tileWidth * (tag(258) || 1) * (tag(277) || 1)) / 8);
	for (let i = 0; i < offsets.length; i++) {
		const start = offsets[i]!,
			length = counts[i]!;
		requireValid(length > 0 && start + length <= b.length);
		const rows = tag(322) ? tileHeight : Math.min(tileHeight, tag(257) - i * tileHeight);
		if ((tag(259) || 1) === 1) requireValid(length >= stride * rows);
		// UTIF inflates a complete strip before checking its size. Enforce the
		// geometry bound with a streaming pass before allowing that allocation.
		if (tag(259) === 8 || tag(259) === 32946) {
			const reader = new Blob([b.subarray(start, start + length)])
				.stream()
				.pipeThrough(new DecompressionStream("deflate"))
				.getReader();
			let left = stride * rows;
			try {
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					left -= value.length;
					requireValid(left >= 0);
				}
				requireValid(left === 0);
			} finally {
				await reader.cancel();
			}
		}
	}
	const page = tags as tiff.IFD;
	tiff.decodeImage(b.buffer, page);
	requireValid(page.data?.length);
	const pixels = new ImageData(new Uint8ClampedArray(tiff.toRGBA8(page)), page.width, page.height);
	return orient(pixels, tag(274) || 1);
}

// Rebase camera tags into a standalone EXIF TIFF. Never copy the file's strips,
// tiles or thumbnails into the metadata of a converted picture.
export function cameraDetails(b: Bytes) {
	const le = b[0] === 73,
		src = new DataView(b.buffer, b.byteOffset, b.length);
	const u16 = (i: number) => src.getUint16(i, le),
		u32 = (i: number) => src.getUint32(i, le);
	const chunks: Bytes[] = [b.slice(0, 8)];
	new DataView(chunks[0]!.buffer).setUint32(4, 8, le);
	let length = 8;
	function append(data: Bytes) {
		const start = length;
		length += data.length;
		requireValid(length <= 4 * 1024 * 1024);
		chunks.push(data);
		if (length % 2) {
			chunks.push(new Uint8Array(1));
			length++;
		}
		return start;
	}
	function directory(at: number, depth: number) {
		const count = u16(at);
		requireValid(count <= 1024 && at + 2 + count * 12 <= b.length);
		const entries = [];
		for (let i = at + 2; i < at + 2 + count * 12; i += 12) {
			const id = u16(i);
			if (depth === 0 && ![270, 271, 272, 274, 282, 283, 296, 305, 306, 315, 33432, 34665, 34853].includes(id))
				continue;
			entries.push(i);
		}
		const bytes = new Uint8Array(6 + entries.length * 12),
			view = new DataView(bytes.buffer);
		const start = append(bytes);
		view.setUint16(0, entries.length, le);
		for (const [index, i] of entries.entries()) {
			const target = 2 + index * 12,
				id = u16(i);
			bytes.set(b.subarray(i, i + 12), target);
			if (id === 34665 || id === 34853 || id === 40965) {
				requireValid(depth < 2 && u16(i + 2) === 4 && u32(i + 4) === 1);
				view.setUint32(target + 8, directory(u32(i + 8), depth + 1), le);
				continue;
			}
			const unit = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8][u16(i + 2)];
			requireValid(unit);
			const size = u32(i + 4) * unit;
			if (size <= 4) continue;
			const offset = u32(i + 8);
			requireValid(offset + size <= b.length);
			view.setUint32(target + 8, append(b.subarray(offset, offset + size)), le);
		}
		return start;
	}
	directory(u32(4), 0);
	const result = new Uint8Array(length);
	let p = 0;
	for (const part of chunks) {
		result.set(part, p);
		p += part.length;
	}
	return result;
}
