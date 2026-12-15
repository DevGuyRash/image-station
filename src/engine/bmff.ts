import type { Bytes } from "./protocol";
import { requireValid, string } from "./binary";
import { type Header } from "./container";

// ISO base media item properties and metadata extents, used by AVIF and HEIC.
export function readItems(bytes: Bytes, h: Header, start: number, end: number) {
	const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
	const u32 = (i: number) => v.getUint32(i);
	const items = new Map<number, "exif" | "xmp">();
	let locations = 0;
	function boxes(from: number, to: number, parent: string) {
		for (let i = from; i + 8 <= to;) {
			const n = u32(i),
				id = string(bytes, i + 4, 4),
				data = i + 8;
			requireValid(n >= 8 && i + n <= to);
			if ((parent === "meta" && id === "iprp") || (parent === "iprp" && id === "ipco")) boxes(data, i + n, id);
			if (parent === "ipco" && (id === "irot" || id === "imir")) h.transformed = true;
			if (
				parent === "ipco" &&
				id === "colr" &&
				(string(bytes, data, 4) !== "nclx" || [9, 11, 12].includes(v.getUint16(data + 4)))
			)
				h.profile = true;
			if (parent === "ipco" && id === "pixi" && bytes[data + 5]! > 8) h.deep = true;
			if (parent === "ipco" && id === "ispe") {
				h.width = Math.max(h.width, u32(data + 4));
				h.height = Math.max(h.height, u32(data + 8));
			}
			if (parent === "meta" && id === "iinf") boxes(data + (bytes[data] === 0 ? 6 : 8), i + n, id);
			if (parent === "meta" && id === "iloc") locations = data;
			if (parent === "iinf" && id === "infe" && bytes[data]! >= 2) {
				const large = bytes[data] === 3;
				const key = large ? u32(data + 4) : v.getUint16(data + 4);
				const type = string(bytes, data + (large ? 10 : 8), 4);
				if (type === "Exif") items.set(key, "exif");
				if (type === "mime" && string(bytes, data, Math.min(256, n - 8)).includes("application/rdf+xml"))
					items.set(key, "xmp");
			}
			i += n;
		}
	}
	boxes(start, end, "meta");
	if (!locations || !items.size) return;
	let p = locations;
	const read = (size: number) => {
		requireValid(size <= 8 && p + size <= end);
		let value = 0;
		for (let i = 0; i < size; i++) value = value * 256 + bytes[p++]!;
		return value;
	};
	const version = read(1);
	p += 3;
	const sizes = read(1),
		base = read(1),
		idSize = version < 2 ? 2 : 4,
		count = read(idSize);
	requireValid(count <= 65536);
	for (let i = 0; i < count; i++) {
		const key = read(idSize),
			method = version ? read(2) : 0,
			ref = read(2),
			offset = read(base >> 4),
			extents = read(2);
		requireValid(extents < 4096);
		for (let j = 0; j < extents; j++) {
			if (version) read(base & 15);
			const at = offset + read(sizes >> 4),
				n = read(sizes & 15);
			const type = items.get(key);
			if (!type || method || ref || extents !== 1) continue;
			requireValid(at + n <= bytes.length);
			if (type === "exif") {
				const pos = at + 4 + u32(at);
				requireValid(pos < at + n);
				h.exif = bytes.subarray(pos, at + n);
			} else h.xmp = bytes.subarray(at, at + n);
		}
	}
}
