import { dimensions } from "./protocol";
import { requireValid, ascii, join, numberBytes } from "./binary";
import { orient, tiffDirectory } from "./tiff";
import { orientation, withoutDetails } from "./container";
import { encode, scale } from "./codecs";

import * as formats from "../../wasm/formats.js";
import binary from "../../wasm/formats.wasm";
import type { CopyFormat } from "../contracts";
import type { Header } from "./container";
import type { Bytes } from "./protocol";
import { lazy } from "./wasm";

export const load = lazy(formats, binary);

/** A page of a copy: its pixels, and the file itself for types that can hold it as it is. */
interface Page {
	pixels: ImageData | null;
	bytes: Bytes;
	header: Header;
}

export async function readRare(bytes: Bytes, h: Header, mobile: boolean): Promise<ImageData> {
	dimensions(h.width, h.height, mobile);
	const t = h.kind === "tiff" ? tiffDirectory(bytes, h, mobile) : null;
	if (t && h.extra) throw new Error("This TIFF has several pages. Export a single page first.");
	if (h.kind === "exr" && h.extra) throw new Error("This picture has several layers. Export a flat copy first.");
	if (t?.palette) {
		// Read indices as grey samples. The TIFF reader otherwise refuses indexed colour.
		requireValid(t.bits <= 8 && t.palette.length === 3 * 2 ** t.bits);
		bytes = bytes.slice();
		new DataView(bytes.buffer).setUint16(t.photo, 1, t.le);
	}
	const data = (await load()).read(h.kind, bytes, h.width, h.height);
	requireValid(data && data.length === h.width * h.height * 4);
	const pixels = new ImageData(
		new Uint8ClampedArray(data.buffer as ArrayBuffer, data.byteOffset, data.length),
		h.width,
		h.height,
	);
	if (t?.palette) {
		const length = 2 ** t.bits;
		for (let i = 0; i < data.length; i += 4) {
			const index = Math.round((data[i]! * (length - 1)) / 255);
			for (let k = 0; k < 3; k++) data[i + k] = Math.round(t.palette[k * length + index]! / 257);
		}
	}
	if (t?.associated)
		for (let i = 0; i < data.length; i += 4) {
			const a = data[i + 3]!;
			if (a > 0 && a < 255) for (let k = 0; k < 3; k++) pixels.data[i + k] = (data[i + k]! * 255) / a;
		}
	if (h.kind === "qoi" && bytes[13] === 1) {
		const lut = Uint8Array.from({ length: 256 }, (_, i) =>
			Math.round(i <= 0.8 ? 12.92 * i : 255 * (1.055 * (i / 255) ** (1 / 2.4) - 0.055)),
		);
		for (let i = 0; i < data.length; i++) if (i % 4 !== 3) data[i] = lut[data[i]!]!;
	}
	return orient(pixels, t?.rotation ?? ((h.kind === "psd" || h.kind === "jp2") && h.exif ? orientation(h.exif) : 1));
}

function bmp({ width, height, data }: ImageData) {
	// Top-down BITMAPV5HEADER with explicit BGRA masks and sRGB colour space.
	const out = new Uint8Array(138 + data.length),
		v = new DataView(out.buffer);
	out.set(ascii("BM"));
	v.setUint32(2, out.length, true);
	[
		138,
		124,
		width,
		-height,
		0x200001,
		3,
		data.length,
		3780,
		3780,
		0,
		0,
		0xff0000,
		0xff00,
		255,
		0xff000000,
		0x73524742,
	].forEach((n, i) => v.setUint32(10 + 4 * i, n, true));
	v.setUint32(122, 4, true);
	for (let i = 0; i < data.length; i += 4) {
		out[138 + i] = data[i + 2]!;
		out[139 + i] = data[i + 1]!;
		out[140 + i] = data[i]!;
		out[141 + i] = data[i + 3]!;
	}
	return out;
}

async function icon(image: ImageData) {
	const sizes = [16, 24, 32, 48, 64, 128, 256];
	const entries = [new Uint8Array([0, 0, 1, 0, sizes.length, 0])],
		pictures: Bytes[] = [];
	let offset = 6 + 16 * sizes.length;
	for (const side of sizes) {
		const scaled = await scale(image, side, true),
			square = new ImageData(side, side, { colorSpace: image.colorSpace });
		const x = Math.floor((side - scaled.width) / 2),
			y = Math.floor((side - scaled.height) / 2);
		for (let j = 0; j < scaled.height; j++)
			square.data.set(
				scaled.data.subarray(j * scaled.width * 4, (j + 1) * scaled.width * 4),
				((j + y) * side + x) * 4,
			);
		const png = await encode(square, "png", 100);
		entries.push(
			join(new Uint8Array([side, side, 0, 0, 1, 0, 32, 0]), numberBytes(png.length, 4), numberBytes(offset, 4)),
		);
		pictures.push(png);
		offset += png.length;
	}
	return join(...entries, ...pictures);
}

async function compressed(data: Bytes) {
	return new Uint8Array(
		await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer(),
	);
}

type ReadPage = (index: number) => Promise<Page>;
async function pdf(count: number, mobile: boolean, read: ReadPage) {
	const parts = [ascii("%PDF-1.4\n%âãÏÓ\n")],
		offsets = [0];
	let length = parts[0]!.length;
	function object(body: string, stream?: Bytes, id = offsets.length) {
		offsets[id] = length;
		const chunk = join(
			ascii(id + " 0 obj\n<<" + body),
			...(stream
				? [ascii(" /Length " + stream.length + ">>\nstream\n"), stream, ascii("\nendstream")]
				: [ascii(">>")]),
			ascii("\nendobj\n"),
		);
		parts.push(chunk);
		length += chunk.length;
	}
	object("/Type /Catalog /Pages 2 0 R");
	// A page can have its own ICC profile object. Write the list of page
	// references once all their object numbers are known.
	offsets.push(0);
	const kids: string[] = [];
	async function append({ pixels, bytes, header: h }: Page) {
		// A JPEG page uses the original DCT stream. Its dimensions in the
		// image object are unrotated, even when the page is portrait.
		const jpeg = h.kind === "jpeg",
			rotation = jpeg && h.exif ? orientation(h.exif) : 1;
		const { width, height } = pixels ?? h;
		const scale = Math.min(0.75, 792 / Math.max(width, height));
		const w = Math.max(1, Math.round((rotation >= 5 ? height : width) * scale)),
			y = Math.max(1, Math.round((rotation >= 5 ? width : height) * scale));
		const transform = [
			"",
			w + " 0 0 " + y + " 0 0",
			-w + " 0 0 " + y + " " + w + " 0",
			-w + " 0 0 " + -y + " " + w + " " + y,
			w + " 0 0 " + -y + " 0 " + y,
			"0 " + -y + " " + -w + " 0 " + w + " " + y,
			"0 " + -y + " " + w + " 0 0 " + y,
			"0 " + y + " " + w + " 0 0 0",
			"0 " + y + " " + -w + " 0 " + w + " 0",
		][rotation];
		requireValid(transform);
		kids.push(offsets.length + " 0 R");
		object(
			`/Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${y}] /Resources << /XObject << /I ${offsets.length + 2} 0 R >> >> /Contents ${offsets.length + 1} 0 R`,
		);
		object("", ascii("q " + transform + " cm /I Do Q"));
		let payload = bytes,
			color = "/DeviceRGB";
		if (pixels) {
			const { data } = pixels;
			const rgb = new Uint8Array(width * height * 3);
			for (let i = 0, j = 0; i < data.length; i += 4) {
				const a = data[i + 3]!;
				for (let k = 0; k < 3; k++) rgb[j++] = 255 - Math.round(((255 - data[i + k]!) * a) / 255);
			}
			payload = await compressed(rgb);
		} else {
			requireValid(jpeg && width && height && [1, 3, 4].includes(h.jpegChannels ?? 0));
			const clean = withoutDetails(bytes, h);
			requireValid(clean);
			payload = clean;
			if (h.jpegChannels === 1) color = "/DeviceGray";
			if (h.jpegChannels === 4) color = "/DeviceCMYK";
		}
		// PDF readers use the XObject colour space even when the embedded
		// JPEG contains its own profile. Preserve the encoded samples.
		const profile = jpeg && h.icc?.length && h.icc.every((part) => part.length) ? join(...h.icc) : null;
		if (profile) color = `[/ICCBased ${offsets.length + 1} 0 R]`;
		if (jpeg && h.jpegChannels === 4) color += " /Decode [1 0 1 0 1 0 1 0]";
		object(
			`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${color} /BitsPerComponent 8 /Filter /${jpeg ? "DCTDecode" : "FlateDecode"}`,
			payload,
		);
		if (profile) object("/N " + h.jpegChannels, profile);
	}
	// Bound what accumulates, independently of the caller's input limit.
	for (let index = 0; index < count; index++) {
		await append(await read(index));
		if (length > (mobile ? 100 : 400) * 1e6) throw new Error("This PDF is too large. Try fewer pages at a time.");
	}
	object(`/Type /Pages /Count ${count} /Kids [${kids.join(" ")}]`, undefined, 2);
	const table = offsets
		.slice(1)
		.map((at) => String(at).padStart(10, "0") + " 00000 n \n")
		.join("");
	parts.push(
		ascii(
			`xref\n0 ${offsets.length}\n0000000000 65535 f \n${table}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`,
		),
	);
	return join(...parts);
}

export async function copyAs(format: CopyFormat, count: number, mobile: boolean, read: ReadPage): Promise<Bytes> {
	requireValid(count > 0);
	if (format === "pdf") return pdf(count, mobile, read);
	requireValid(count === 1);
	const { pixels } = await read(0);
	requireValid(pixels);
	if (format === "bmp") return bmp(pixels);
	if (format === "ico") return icon(pixels);
	if (format === "jxl" && Math.min(pixels.width, pixels.height) < 2)
		throw new Error("This picture is too narrow for JPEG XL. Try a TIFF copy instead.");
	const bytes = (await load()).copy(
		format,
		new Uint8Array(pixels.data.buffer, pixels.data.byteOffset, pixels.data.length),
		pixels.width,
		pixels.height,
	);
	requireValid(bytes);
	return bytes as Bytes;
}

export async function trace(pixels: ImageData, closeness: "highest" | "balanced" | "smallest"): Promise<Bytes | null> {
	const { data, width } = pixels;
	const svg = (await load()).trace(
		new Uint8Array(data.buffer, data.byteOffset, data.length),
		width,
		["highest", "balanced", "smallest"].indexOf(closeness),
	);
	return svg ? ascii(svg) : null;
}
