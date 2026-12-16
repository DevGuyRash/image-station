import type { RareKind } from "../contracts";
import type { Header } from "./container";
import { dimensions, type Bytes } from "./protocol";
import { requireValid, string } from "./binary";
import { tiffDirectory } from "./tiff";

type Rare = Header & { kind: RareKind };
const picture = (kind: RareKind, width: number, height: number, deep = false): Rare => ({
	kind,
	width,
	height,
	animated: false,
	deep,
});

function jxl(b: Bytes, boxed: boolean) {
	const h = picture("jxl", 0, 0);
	let stream = b;
	if (boxed) {
		const v = new DataView(b.buffer, b.byteOffset, b.length);
		let found = false;
		for (let i = 12; i < b.length;) {
			const type = string(b, i + 4, 4),
				size = v.getUint32(i);
			const end = size === 0 ? b.length : i + (size === 1 ? Number(v.getBigUint64(i + 8)) : size);
			const start = i + (size === 1 ? 16 : 8);
			requireValid(end >= start && end <= b.length);
			if (!found && (type === "jxlc" || type === "jxlp")) {
				stream = b.subarray(start + (type === "jxlp" ? 4 : 0), end);
				found = true;
			}
			if (type === "Exif") h.exif = b.subarray(start + 4 + v.getUint32(start), end);
			if (type === "xml ") h.xmp = b.subarray(start, end);
			if (type === "brob" && ["Exif", "xml "].includes(string(b, start, 4))) h.camera = true;
			i = end;
		}
		requireValid(found);
	}
	requireValid(stream[0] === 255 && stream[1] === 10);
	let bit = 16;
	function bits(n: number) {
		requireValid(bit + n <= stream.length * 8);
		let value = 0;
		for (let j = 0; j < n; j++, bit++) value |= ((stream[bit >> 3]! >> (bit % 8)) & 1) << j;
		return value;
	}
	function size(preview = false) {
		const small = bits(1);
		function side() {
			if (!preview) return small ? 8 * (1 + bits(5)) : 1 + bits([9, 13, 18, 30][bits(2)]!);
			const s = bits(2);
			return small
				? 8 * ([16, 32, 1, 33][s]! + bits([0, 0, 5, 9][s]!))
				: [1, 65, 321, 1345][s]! + bits([6, 8, 10, 12][s]!);
		}
		const height = side(),
			ratio = bits(3);
		const width = ratio
			? Math.floor((height * [0, 1, 12, 4, 3, 16, 5, 2][ratio]!) / [1, 1, 10, 3, 2, 9, 4, 1][ratio]!)
			: side();
		return { width, height };
	}
	Object.assign(h, size());
	if (!bits(1)) {
		if (bits(1)) {
			if (bits(3) >= 4) [h.width, h.height] = [h.height, h.width];
			if (bits(1)) size();
			if (bits(1)) size(true);
			h.animated = !!bits(1);
		}
		if (h.animated) {
			bits([0, 0, 10, 30][bits(2)]!);
			bits([0, 0, 8, 10][bits(2)]!);
			h.loops = bits([0, 3, 16, 32][bits(2)]!) >>> 0;
			bits(1);
		}
		const floating = bits(1),
			depth = bits(2);
		h.deep = !!floating || (depth === 3 ? bits(6) + 1 : [8, 10, 12][depth]!) > 8;
		if (!floating) {
			bits(1); // modular 16-bit buffers
			const extra = bits(2);
			// A single default extra channel is ordinary, unassociated alpha.
			h.extra = extra >= 2 || (extra === 1 && !bits(1));
		}
	}
	return h;
}

function exr(b: Bytes, v: DataView) {
	const h = picture("exr", 0, 0, true);
	h.extra = !!(v.getUint32(4, true) & 0x1800);
	let at = 8;
	function word() {
		const begin = at;
		while (at < begin + 256 && b[at]) at++;
		requireValid(b[at] === 0);
		return string(b, begin, at++ - begin);
	}
	for (let n = 0; n < 1024; n++) {
		const key = word();
		if (!key) return h;
		word();
		const size = v.getUint32(at, true);
		at += 4;
		requireValid(at + size <= b.length);
		if (key === "displayWindow" || key === "dataWindow") {
			requireValid(size === 16);
			const width = v.getInt32(at + 8, true) - v.getInt32(at, true) + 1,
				height = v.getInt32(at + 12, true) - v.getInt32(at + 4, true) + 1;
			requireValid(width > 0 && height > 0);
			dimensions(width, height);
			if (key === "displayWindow") Object.assign(h, { width, height });
		}
		if (key === "channels") {
			let channels = 0;
			const end = at + size;
			while (at < end && b[at]) {
				word();
				at += 16;
				channels++;
			}
			requireValid(at + 1 === end && channels <= 16);
			h.extra ||= channels > 4;
			at = end;
			continue;
		}
		if (key === "owner" || key === "capDate" || key === "longitude" || key === "latitude") h.camera = true;
		at += size;
	}
	throw new Error("This picture has too many details to open safely.");
}

export function rareHeader(b: Bytes, name: string): Rare | null {
	const v = new DataView(b.buffer, b.byteOffset, b.length);
	const magic = string(b, 0, 4);
	if (magic === "II*\0" || magic === "MM\0*") {
		const h = picture("tiff", 0, 0);
		tiffDirectory(b, h);
		return h;
	}
	if (magic === "qoif") {
		requireValid([3, 4].includes(b[12]!) && b[13]! <= 1);
		return picture("qoi", v.getUint32(4), v.getUint32(8));
	}
	if (magic === "8BPS") {
		requireValid(v.getUint16(4) === 1);
		const h = picture("psd", v.getUint32(18), v.getUint32(14), v.getUint16(22) > 8);
		const start = 30 + v.getUint32(26),
			end = start + 4 + v.getUint32(start);
		requireValid(end <= b.length);
		for (let i = start + 4; i < end;) {
			requireValid(string(b, i, 4) === "8BIM");
			const id = v.getUint16(i + 4),
				p = i + 6 + ((b[i + 6]! + 2) & ~1),
				length = v.getUint32(p),
				data = b.subarray(p + 4, p + 4 + length);
			requireValid(p + 4 + length <= end);
			if (id === 1058 || id === 1059) h.exif = data;
			if (id === 1060) h.xmp = data;
			if (id === 1028) h.camera = true;
			i = p + 4 + length + (length % 2);
		}
		const layers = v.getUint32(end);
		requireValid(end + 4 + layers <= b.length);
		h.extra = layers > 0;
		if (layers) {
			// The signed count can be negative when the composite has transparency.
			// Deep documents may keep their layers in additional tagged blocks.
			requireValid(layers >= 4);
			const info = v.getUint32(end + 4);
			requireValid(info + 4 <= layers && (!info || info >= 2));
			h.editable = h.deep || (info > 0 && Math.abs(v.getInt16(end + 8)) > 1);
		}
		return h;
	}
	if (b[0] === 255 && b[1] === 10) return jxl(b, false);
	if (string(b, 0, 12) === "\0\0\0\fJXL \r\n\x87\n") return jxl(b, true);
	if (magic === "v/1\x01") return exr(b, v);
	if (magic === "\xffO\xffQ" || string(b, 4, 4) === "jP  ") {
		let i = 0;
		const h = picture("jp2", 0, 0);
		if (magic !== "\xffO\xffQ") {
			let found = false;
			for (let p = 12; p < b.length;) {
				const type = string(b, p + 4, 4),
					size = v.getUint32(p) || b.length - p;
				requireValid(size >= 8 && p + size <= b.length);
				if (type === "jp2c") {
					if (found) h.extra = true;
					else i = p + 8;
					found = true;
				}
				if (type === "xml ") h.xmp = b.subarray(p + 8, p + size);
				if (type === "uuid") {
					const uuid = string(b, p + 8, 16);
					if (uuid === "JpgTiffExif->JP2") h.exif = b.subarray(p + 24, p + size);
					else h.camera = true;
				}
				p += size;
			}
			requireValid(found);
		}
		const components = v.getUint16(i + 40);
		requireValid(string(b, i, 4) === "\xffO\xffQ" && components > 0 && components <= 5);
		h.width = v.getUint32(i + 8) - v.getUint32(i + 16);
		h.height = v.getUint32(i + 12) - v.getUint32(i + 20);
		for (let c = 0; c < components; c++) h.deep ||= (v.getUint8(i + 42 + c * 3) & 127) > 7;
		return h;
	}
	if (/^P[1-7]\s/.test(magic)) {
		const header = string(b, 0, 8192).replace(/#[^\n]*/g, " ");
		if (b[1] === 55) {
			const field = (key: string) => Number(new RegExp("\\s" + key + "\\s+(\\d+)").exec(header)?.[1]);
			requireValid(field("DEPTH") <= 4);
			return picture("pnm", field("WIDTH"), field("HEIGHT"), field("MAXVAL") > 255);
		}
		const [, w, h, max] = header.split(/\s+/, 4);
		return picture("pnm", Number(w), Number(h), ![49, 52].includes(b[1]!) && Number(max) > 255);
	}
	if (magic === "#?RA" || magic === "#?RG") {
		const match = /\n-Y (\d+) \+X (\d+)\r?\n/.exec(string(b, 0, 8192));
		requireValid(match);
		return picture("hdr", Number(match[2]), Number(match[1]), true);
	}
	if (/\.tga$/i.test(name) && [1, 2, 3, 9, 10, 11].includes(b[2]!) && b[1]! <= 1) {
		requireValid([8, 16, 24, 32].includes(b[16]!) && b[17]! < 64);
		return picture("tga", v.getUint16(12, true), v.getUint16(14, true));
	}
	return null;
}
