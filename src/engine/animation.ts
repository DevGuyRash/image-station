import { encode, scale, scaledSize, decode } from "./codecs";
import { ascii, join, numberBytes, requireValid, riff, string, webp, png, signature } from "./binary";
import { header, orientation, type Header } from "./container";
import { palette, loadShrink, samples } from "./shrink";
import { similarity } from "./quality";
import type { Bytes } from "./protocol";
import type { Recipe } from "../contracts";

const short = (n: number) => numberBytes(n, 2);
const long = (n: number) => numberBytes(n, 4, false);
const triple = (n: number) => numberBytes(n, 3);

function gifStart(w: number, h: number, loops: number) {
	return join(
		ascii("GIF89a"),
		short(w),
		short(h),
		new Uint8Array([112, 0, 0]),
		loops === 1
			? new Uint8Array()
			: join(
					new Uint8Array([33, 255, 11]),
					ascii("NETSCAPE2.0"),
					new Uint8Array([3, 1]),
					short(loops ? loops - 1 : 0),
					new Uint8Array(1),
				),
	);
}
async function gifFrame(image: ImageData, delay: number, colors: number) {
	const table = await palette(image, true, colors);
	requireValid(table);
	const { rgb, alpha, indices } = table;
	const clear = alpha.indexOf(0);
	const bits = Math.max(1, Math.ceil(Math.log2(alpha.length)));
	const packed = new Uint8Array(indices.length + Math.ceil(indices.length / 255) + 1);
	for (let i = 0, j = 0; i < indices.length; i += 255) {
		const group = indices.subarray(i, i + 255);
		packed[j++] = group.length;
		packed.set(group, j);
		j += group.length;
	}
	// Transparent pixels in a GIF do not overwrite the previous frame. Restore
	// the background after each full frame so a moving shape leaves no trail.
	return join(
		new Uint8Array([33, 249, 4, 8 + Number(clear >= 0)]),
		short(delay / 10),
		new Uint8Array([Math.max(0, clear), 0, 44, 0, 0, 0, 0]),
		short(image.width),
		short(image.height),
		new Uint8Array([128 + bits - 1]),
		rgb,
		new Uint8Array(3 * (1 << bits) - rgb.length),
		new Uint8Array([Math.max(2, bits)]),
		packed,
	);
}
export async function stillGif(image: ImageData) {
	return join(gifStart(image.width, image.height, 1), await gifFrame(image, 0, 256), new Uint8Array([59]));
}

// Where all changed pixels are opaque, transparent holes can stand for
// unchanged pixels. A fade or an erasure needs a replacement rectangle.
function patch(image: ImageData, last?: ImageData) {
	const { width: w, height: h } = image;
	if (!last) return { image, x: 0, y: 0, blend: false };
	const a = new Uint32Array(image.data.buffer),
		b = new Uint32Array(last.data.buffer);
	let x = w,
		y = h,
		right = 0,
		bottom = 0,
		changes = 0,
		opaque = true;
	for (let i = 0; i < a.length; i++) {
		if (a[i] === b[i]) continue;
		changes++;
		if (image.data[4 * i + 3] !== 255) opaque = false;
		const col = i % w,
			row = Math.floor(i / w);
		x = Math.min(x, col);
		y = Math.min(y, row);
		right = Math.max(right, col + 1);
		bottom = row + 1;
	}
	// WebP offsets must be even. An identical frame still carries its own delay.
	if (!right) {
		x = y = 0;
		right = bottom = 1;
	}
	x &= ~1;
	y &= ~1;
	const blend = opaque && changes * 8 < (right - x) * (bottom - y);
	if (!blend && !x && !y && right === w && bottom === h) return { image, x, y, blend };
	const region = new ImageData(right - x, bottom - y);
	const dst = new Uint32Array(region.data.buffer);
	for (let i = y; i < bottom; i++) {
		const start = i * w + x;
		const offset = (i - y) * region.width;
		dst.set(a.subarray(start, start + region.width), offset);
		if (blend) for (let j = 0; j < region.width; j++) if (a[start + j] === b[start + j]) dst[offset + j] = 0;
	}
	return { image: region, x, y, blend };
}
async function webFrame(image: ImageData, q: number, min: number, mobile: boolean) {
	const exact = await encode(image, "webp", 100, true);
	if (min === 1 || exact.length < 300 || image.width * image.height < 1024) return exact;
	const lossy = await encode(image, "webp", q);
	if (lossy.length >= exact.length) return exact;
	const decoded = await decode(lossy, header(lossy), mobile);
	return (await similarity(image, decoded)) >= min ? lossy : exact;
}

export async function animation(bytes: Bytes, h: Header, r: Recipe, q: number, min: number, mobile: boolean) {
	const kind = r.type === "smart" ? "webp" : r.type === "keep" ? h.kind : r.type;
	const { delays, loops } = h;
	if (
		typeof ImageDecoder === "undefined" ||
		typeof OffscreenCanvas === "undefined" ||
		!delays?.length ||
		loops === undefined ||
		h.deep ||
		h.profile ||
		(h.exif && orientation(h.exif) !== 1) ||
		delays.length > 500 ||
		h.width * h.height * delays.length > (mobile ? 48e6 : 180e6)
	)
		return;
	const type = "image/" + h.kind;
	if (!(await ImageDecoder.isTypeSupported(type))) return;
	const { width, height } = scaledSize(h, r.maxEdge);
	const parts: Bytes[] = [];
	if (kind === "webp") {
		if (loops > 65535 || delays.some((d) => d > 0xffffff || !Number.isInteger(d))) return;
		parts.push(
			riff("VP8X", join(numberBytes(0x12, 4), triple(width - 1), triple(height - 1))),
			riff("ANIM", join(new Uint8Array(4), short(loops))),
		);
	} else if (kind === "gif") {
		if (min === 1 || loops > 65536 || delays.some((d) => d > 655350 || d % 10)) return;
		parts.push(gifStart(width, height, loops));
	} else if (kind === "png" && h.kind === "png" && r.type === "keep") {
		if (delays.some((d) => !Number.isInteger(d) || d > 65535)) return;
		parts.push(
			signature,
			png("IHDR", join(long(width), long(height), new Uint8Array([8, 6, 0, 0, 0]))),
			png("acTL", join(long(delays.length), long(loops))),
		);
	} else return;
	const ctx = new OffscreenCanvas(h.width, h.height).getContext("2d", { willReadFrequently: true });
	requireValid(ctx);
	ctx.globalCompositeOperation = "copy";
	const decoder = new ImageDecoder({ data: bytes, type, preferAnimation: true });
	try {
		await decoder.tracks.ready;
		requireValid(decoder.tracks.selectedTrack?.frameCount === delays.length);
		let last: ImageData | undefined,
			total = 0,
			seq = 0;
		for (const [frameIndex, delay] of delays.entries()) {
			const { image } = await decoder.decode({ frameIndex });
			try {
				ctx.drawImage(image, 0, 0);
				const frame = await scale(ctx.getImageData(0, 0, h.width, h.height), r.maxEdge);
				const { image: region, x, y, blend } = patch(frame, last);
				if (kind === "gif") parts.push(await gifFrame(frame, delay, r.detail === "smallest" ? 128 : 256));
				else if (kind === "png") {
					const rows = (await loadShrink()).rgba(
						samples(region),
						region.width,
						region.height,
						r.effort === "thorough",
					);
					requireValid(rows);
					parts.push(
						png(
							"fcTL",
							join(
								long(seq++),
								long(region.width),
								long(region.height),
								long(x),
								long(y),
								numberBytes(delay, 2, false),
								numberBytes(1000, 2, false),
								new Uint8Array([0, Number(blend)]),
							),
						),
					);
					parts.push(frameIndex ? png("fdAT", join(long(seq++), rows as Bytes)) : png("IDAT", rows as Bytes));
				} else {
					const encoded =
						r.detail === "number"
							? await encode(region, "webp", q)
							: await webFrame(region, q, min, mobile);
					const chunk = encoded.subarray(string(encoded, 12, 4) === "VP8X" ? 30 : 12);
					parts.push(
						riff(
							"ANMF",
							join(
								triple(x / 2),
								triple(y / 2),
								triple(region.width - 1),
								triple(region.height - 1),
								triple(delay),
								new Uint8Array([blend ? 0 : 2]),
								chunk,
							),
						),
					);
				}
				if (kind !== "gif") last = frame;
				total += parts[parts.length - 1]!.length;
				if (
					total > 96e6 ||
					(r.detail !== "size" && total >= bytes.length && (r.type === "smart" || kind === h.kind))
				)
					return;
			} finally {
				image.close();
			}
		}
		if (kind === "webp") return webp(join(...parts));
		return join(...parts, kind === "gif" ? new Uint8Array([59]) : png("IEND", new Uint8Array()));
	} finally {
		decoder.close();
	}
}
