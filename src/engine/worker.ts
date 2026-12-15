import { cameraDetails } from "./tiff";
import { openSVG, shrinkSVG, svgHasDetails } from "./svg";
import { decode, encode, rendered, scale, matte } from "./codecs";
import { hasDetails, header, metadata, unpackXMP, withoutDetails, type Header } from "./container";
import { similarity, indexed, transparent, hasFlatAreas } from "./quality";
import { animation } from "./animation";
import { dimensions, type Bytes, type Task, type Result } from "./protocol";
import type { PictureInfo, OptimizeOutcome, Recipe, OutputFormat, UnchangedReason } from "../contracts";

function info(pixels: ImageData, h: Header): PictureInfo {
	return {
		kind: h.kind,
		width: pixels.width,
		height: pixels.height,
		animated: h.animated,
		transparent: h.animated ? null : transparent(pixels),
		hasMetadata: hasDetails(h),
	};
}
function changed(
	bytes: Bytes,
	before: PictureInfo,
	after: PictureInfo,
	score: number | null,
	technique: string,
): OptimizeOutcome {
	return {
		status: "optimized",
		bytes,
		before,
		after,
		similarity: score,
		technique,
		kind: after.kind,
		extension: after.kind === "jpeg" ? "jpg" : after.kind,
	};
}
function unchanged(before: PictureInfo, reason: UnchangedReason): OptimizeOutcome {
	return { status: "unchanged", before, reason };
}
function saves(original: number, output: number, r: Recipe) {
	return output < original && (original - output) * 100 >= original * r.minSavingPercent;
}
const profiles = {
	highest: { webp: 96, jpeg: 97, avif: 88, min: 0.985 },
	balanced: { webp: 84, jpeg: 88, avif: 68, min: 0.955 },
	smallest: { webp: 58, jpeg: 68, avif: 45, min: 0.89 },
};
/** Camera details go even when nothing else about the picture can be improved. */
async function optimize(
	bytes: Bytes,
	h: Header,
	source: ImageData,
	before: PictureInfo,
	r: Recipe,
	mobile: boolean,
): Promise<OptimizeOutcome> {
	if (h.editable && !(r.method === "convert" && r.drawings)) return unchanged(before, "editable");
	const result = await shrink(bytes, h, source, before, r, mobile);
	if (result.status === "optimized" || r.keepMetadata || !before.hasMetadata) return result;
	const bare = r.method === "lossless" && h.extra ? null : withoutDetails(bytes, h);
	return bare ? changed(bare, before, { ...before, hasMetadata: false }, 1, "Camera details removed") : result;
}
async function shrink(
	bytes: Bytes,
	h: Header,
	source: ImageData,
	before: PictureInfo,
	r: Recipe,
	mobile: boolean,
): Promise<OptimizeOutcome> {
	if (before.animated) {
		if (h.kind === "gif" && r.method !== "same-type" && (r.method !== "convert" || r.format === "webp")) {
			const out = await animation(bytes, h, r.maxEdge);
			if (out && out.length < bytes.length && (r.method === "convert" || saves(bytes.length, out.length, r))) {
				const { width, height } = header(out);
				return changed(out, before, { ...before, kind: "webp", width, height }, 1, "Animated WebP");
			}
		}
		return unchanged(before, "animation");
	}
	if (r.method === "same-type" && !["webp", "png", "jpeg", "avif"].includes(h.kind))
		return unchanged(before, "unsupported-for-method");
	if (r.method === "lossless" && (h.deep || h.extra)) return unchanged(before, "unsupported-for-method");
	if (r.keepMetadata) await unpackXMP(h);
	if (r.keepMetadata && h.kind === "tiff" && h.camera) h.exif = cameraDetails(bytes);
	const pixels = await scale(source, r.maxEdge);
	const alpha = transparent(pixels);
	const profile = profiles[r.fidelity];
	const labels = { jpeg: "JPEG", avif: "AVIF", png: "PNG", webp: "WebP" };
	let best: OptimizeOutcome | undefined;
	let limit = bytes.length;
	async function consider(kind: OutputFormat, q: number, exact = false, palette = false) {
		const input = kind === "jpeg" && alpha ? matte(pixels, r.matte) : pixels;
		let out = palette ? await indexed(input, exact) : await encode(input, kind, q, exact);
		if (!out) return;
		if (r.keepMetadata) out = metadata(out, kind, h, input.width, input.height, kind !== "jpeg" && alpha);
		if (r.method !== "convert" && (out.length >= limit || !saves(bytes.length, out.length, r))) return;
		const target = header(out);
		const decoded = await decode(out, target, mobile, input.colorSpace);
		const score = similarity(input, decoded);
		if (r.method !== "convert" && score < (r.method === "lossless" ? 1 : profile.min)) return;
		limit = out.length;
		best = changed(
			out,
			before,
			info(decoded, target),
			score,
			labels[kind] +
				(palette ? " with a palette" : "") +
				(score === 1 && pixels === source && pixels === input && !h.deep && !h.profile
					? ", every pixel kept"
					: ""),
		);
	}
	if (r.method === "convert") await consider(r.format, r.quality);
	else {
		const can = (kind: OutputFormat) => r.method !== "same-type" || h.kind === kind;
		const flat = hasFlatAreas(pixels);
		if (!h.profile && can("png") && (flat || r.method === "same-type"))
			await consider("png", 100, r.method === "lossless", true);
		if (can("webp") && (r.method === "lossless" || flat)) await consider("webp", 100, true);
		if (r.method !== "lossless") {
			if (can("webp")) {
				await consider("webp", profile.webp);
				if (!best && r.fidelity !== "highest") await consider("webp", r.fidelity === "balanced" ? 92 : 76);
			}
			if (
				can("jpeg") &&
				!alpha &&
				!(r.keepMetadata && ((h.exif?.length ?? 0) > 65527 || (h.xmp?.length ?? 0) > 65504))
			) {
				await consider("jpeg", profile.jpeg);
				if (!best && r.method === "same-type" && r.fidelity !== "highest")
					await consider("jpeg", r.fidelity === "balanced" ? 94 : 82);
			}
			if (
				can("avif") &&
				!(r.keepMetadata && before.hasMetadata) &&
				(r.method === "same-type" || (!mobile && !flat && pixels.width * pixels.height <= 500000))
			)
				await consider("avif", profile.avif);
		}
		if (!flat && !best && r.method === "smart" && h.kind !== "jpeg") await consider("webp", 100, true);
		if (can("png") && (r.method !== "smart" || !best)) await consider("png", 100);
	}
	return best ?? unchanged(before, "already-small");
}

async function run(task: Task, mobile: boolean): Promise<Result> {
	if (task.op === "encode") {
		dimensions(task.pixels.width, task.pixels.height, mobile);
		return encode(task.format === "jpeg" ? matte(task.pixels, "#ffffff") : task.pixels, task.format, task.quality);
	}
	const bytes = new Uint8Array(task.bytes),
		h = header(bytes);
	const svg = h.kind === "svg" ? await openSVG(bytes, mobile) : null;
	const pixels = svg?.pixels ?? (await decode(bytes, h, mobile));
	const before = svg?.info ?? info(pixels, h);
	if (task.op === "inspect") return before;
	if (task.op === "preview")
		return new Blob([await encode(await scale(pixels, task.edge), "png", 100)], { type: "image/png" });
	const r = task.recipe;
	if (svg) {
		if (before.animated) return unchanged(before, "animation");
		if (r.method === "convert" && !r.drawings) return unchanged(before, "drawing");
		if (r.method === "convert") return optimize(bytes, h, pixels, before, { ...r, maxEdge: null }, mobile);
		const result = await shrinkSVG(
			svg,
			r,
			r.method === "lossless" ? 1 : profiles[r.fidelity].min,
			async (b, recipe) => {
				const embedded = header(b),
					image = await decode(b, embedded, mobile);
				return optimize(b, embedded, image, info(image, embedded), recipe, mobile);
			},
		);
		const hasMetadata = !!result && svgHasDetails(new TextDecoder().decode(result.bytes));
		const cleaned = before.hasMetadata && !hasMetadata && !r.keepMetadata;
		if (!result || (!cleaned && !saves(bytes.length, result.bytes.length, r)))
			return unchanged(before, "already-small");
		return changed(
			result.bytes,
			before,
			{ ...before, hasMetadata, transparent: transparent(result.pixels) },
			result.score,
			"SVG",
		);
	}
	return optimize(bytes, h, pixels, before, r, mobile);
}

self.onmessage = ({ data }: MessageEvent<{ task: Task; mobile: boolean } | { rendered: ImageData | Blob }>) => {
	if ("rendered" in data) {
		rendered(data.rendered);
		return;
	}
	void run(data.task, data.mobile)
		.then((result) => {
			const out =
				result instanceof Uint8Array
					? result
					: "status" in result && result.status === "optimized"
						? result.bytes
						: null;
			self.postMessage({ result }, { transfer: out ? [out.buffer] : [] });
		})
		.catch((e: unknown) => {
			const error =
				e instanceof Error && /^This |^The camera /.test(e.message)
					? e.message
					: "This picture could not be read. It may be damaged or incomplete.";
			self.postMessage({ error });
		});
};
