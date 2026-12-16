import { cameraDetails } from "./tiff";
import { openSVG, shrinkSVG, svgHasDetails } from "./svg";
import { decode, encode, rendered, scale, matte } from "./codecs";
import { hasDetails, header, metadata, unpackXMP, withoutDetails, type Header } from "./container";
import { similarity, indexed, transparent, hasFlatAreas } from "./quality";
import { animation } from "./animation";
import { OUTPUT_FORMATS, targetType } from "../recipe";
import { copyAs, trace } from "./formats";
import { contentBox, cutOut, develop, suggestTone } from "./retouch";
import { dimensions, type Bytes, type Task, type Result } from "./protocol";
import type {
	PictureInfo,
	OptimizeOutcome,
	Recipe,
	StillFormat,
	Detail,
	PictureKind,
	UnchangedReason,
} from "../contracts";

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
/** Qualities to try in turn, and how alike the result has to look. Nothing lossy can keep every pixel. */
const profiles: Record<
	Exclude<Detail, "number" | "size">,
	{ webp: number[]; jpeg: number[]; avif: number[]; min: number }
> = {
	"every-pixel": { webp: [], jpeg: [], avif: [], min: 1 },
	highest: { webp: [96], jpeg: [97], avif: [88], min: 0.985 },
	balanced: { webp: [84, 92], jpeg: [88, 94], avif: [68, 82], min: 0.955 },
	smallest: { webp: [58, 76], jpeg: [68, 82], avif: [45, 62], min: 0.89 },
};
/**
 * Less detail never takes more bytes than more detail would: once its own qualities fail, it goes on with those of the
 * next one up.
 */
function ladder(detail: keyof typeof profiles, kind: "webp" | "jpeg" | "avif"): number[] {
	const upward = ["smallest", "balanced", "highest", "every-pixel"] as const;
	return upward.slice(upward.indexOf(detail)).flatMap((each) => profiles[each][kind]);
}
/** Camera details go even when nothing else about the picture can be improved. */
async function optimize(
	bytes: Bytes,
	h: Header,
	source: ImageData,
	before: PictureInfo,
	r: Recipe,
	mobile: boolean,
): Promise<OptimizeOutcome> {
	if (h.editable && !(targetType(r) && r.drawings)) return unchanged(before, "editable");
	const result = await shrink(bytes, h, source, before, r, mobile);
	if (result.status === "optimized" || r.keepMetadata || !before.hasMetadata) return result;
	const bare = r.detail === "every-pixel" && h.extra ? null : withoutDetails(bytes, h);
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
	// Only trace an explicit request for a drawing.
	if (r.type === "svg") {
		if (before.animated) return unchanged(before, "animation");
		if (h.kind === "svg" || r.detail === "every-pixel" || r.detail === "size")
			return unchanged(before, "unsupported");
		const out = await trace(await scale(source, r.maxEdge), r.detail === "number" ? "balanced" : r.detail);
		if (!out) return unchanged(before, "unsupported");
		return changed(out, before, (await openSVG(out, mobile)).info, null, "SVG");
	}
	if (r.type === "gif" || r.detail === "size") return unchanged(before, "unsupported");
	const target = targetType(r) as StillFormat | null,
		smart = r.type === "smart",
		exact = r.detail === "every-pixel";
	if (before.animated) {
		if (h.kind === "gif" && (smart || target === "webp")) {
			const out = await animation(bytes, h, r.maxEdge);
			if (out && out.length < bytes.length && (target || saves(bytes.length, out.length, r))) {
				const { width, height } = header(out);
				return changed(out, before, { ...before, kind: "webp", width, height }, 1, "Animated WebP");
			}
		}
		return unchanged(before, "animation");
	}
	const kinds: PictureKind[] = exact ? ["webp", "png"] : OUTPUT_FORMATS;
	if (r.type === "keep" && !kinds.includes(h.kind)) return unchanged(before, "unsupported");
	if (exact && (h.deep || h.extra)) return unchanged(before, "unsupported");
	if (r.keepMetadata) await unpackXMP(h);
	if (r.keepMetadata && h.kind === "tiff" && h.camera) h.exif = cameraDetails(bytes);
	const pixels = await scale(source, r.maxEdge);
	const alpha = transparent(pixels);
	const labels = { jpeg: "JPEG", avif: "AVIF", png: "PNG", webp: "WebP" };
	// A picture that has to become another type does so whatever it weighs. Otherwise only a smaller file is worth it.
	const become = target !== null && target !== h.kind;
	let best: OptimizeOutcome | undefined;
	let limit = become ? Infinity : bytes.length;
	/** Says whether a better quality is worth a try, which it is only when this one did not look alike enough. */
	async function consider(
		kind: StillFormat,
		q: number,
		{ min, lossless = false, palette = false }: { min: number; lossless?: boolean; palette?: boolean },
	): Promise<boolean> {
		const input = kind === "jpeg" && alpha ? matte(pixels, r.matte) : pixels;
		let out = palette ? await indexed(input, lossless) : await encode(input, kind, q, lossless);
		if (!out) return false;
		if (r.keepMetadata) out = metadata(out, kind, h, input.width, input.height, kind !== "jpeg" && alpha);
		if (out.length >= limit || (!become && !saves(bytes.length, out.length, r))) return false;
		const made = header(out);
		const decoded = await decode(out, made, mobile, input.colorSpace);
		const score = similarity(input, decoded);
		if (score < min) return true;
		limit = out.length;
		best = changed(
			out,
			before,
			info(decoded, made),
			score,
			labels[kind] +
				(palette ? " with a palette" : "") +
				(score === 1 && pixels === source && pixels === input && !h.deep && !h.profile
					? ", every pixel kept"
					: ""),
		);
		return false;
	}
	if (r.detail === "number") {
		if (target) await consider(target, r.quality, { min: 0 });
		return best ?? unchanged(before, "already-small");
	}
	const detail = r.detail,
		{ min } = profiles[detail];
	async function climb(kind: "webp" | "jpeg" | "avif") {
		// With other types to fall back on, only WebP is worth more than one try.
		const qualities = smart && kind !== "webp" ? profiles[detail][kind].slice(0, 1) : ladder(detail, kind);
		for (const [i, q] of qualities.entries()) {
			if (smart && i && best) return;
			if (!(await consider(kind, q, { min }))) return;
		}
	}
	const only = target ?? h.kind;
	const can = (kind: StillFormat) => smart || only === kind;
	const flat = hasFlatAreas(pixels);
	if (!h.profile && can("png") && (flat || !smart))
		await consider("png", 100, { min, lossless: exact, palette: true });
	if (can("webp") && (exact || flat)) await consider("webp", 100, { min, lossless: true });
	if (can("webp")) await climb("webp");
	// JPEG has no transparency and little room for camera details, so it only takes part where it loses neither.
	const suitsJpeg = !alpha && !(r.keepMetadata && ((h.exif?.length ?? 0) > 65527 || (h.xmp?.length ?? 0) > 65504));
	if (can("jpeg") && (target === "jpeg" || suitsJpeg)) await climb("jpeg");
	if (
		can("avif") &&
		(target === "avif" || !(r.keepMetadata && before.hasMetadata)) &&
		(!smart || (!mobile && !flat && pixels.width * pixels.height <= 500000))
	)
		await climb("avif");
	if (!flat && !best && smart && !exact && h.kind !== "jpeg") await consider("webp", 100, { min, lossless: true });
	if (can("png") && (!smart || exact || !best)) await consider("png", 100, { min });
	// It has to become this type, so the best this type can do is taken even if the check would want more.
	if (become && !best && !exact) await consider(target, 100, { min: 0 });
	return best ?? unchanged(before, become ? "unsupported" : "already-small");
}

async function run(task: Task, mobile: boolean): Promise<Result> {
	if (task.op === "encode") {
		dimensions(task.pixels.width, task.pixels.height, mobile);
		const pixels = task.format === "jpeg" ? matte(task.pixels, "#ffffff") : task.pixels;
		return encode(pixels, task.format, task.quality ?? 100, task.quality === null);
	}
	if (task.op === "develop" || task.op === "cutOut") {
		const pixels = await (task.op === "develop"
			? develop(task.pixels, task.development)
			: cutOut(task.pixels, task.cuts));
		return new Uint8Array(pixels.data.buffer);
	}
	if (task.op === "suggestTone") return suggestTone(task.pixels);

	if (task.op === "contentBox") return contentBox(task.pixels);
	if (task.op === "copyAs") {
		const pages = [];
		let remaining = (mobile ? 16 : 48) * 1e6;
		for (const picture of task.pictures) {
			const bytes = new Uint8Array(picture.bytes),
				h = header(bytes, picture.name);
			const pixels = h.kind === "svg" ? (await openSVG(bytes, mobile)).pixels : await decode(bytes, h, mobile);
			remaining -= pixels.width * pixels.height;
			if (remaining < 0) throw new Error("This set of pictures is too large. Try fewer pages at a time.");
			pages.push({ pixels, bytes, header: h });
		}
		return copyAs(pages, task.format);
	}
	const bytes = new Uint8Array(task.bytes),
		h = header(bytes, task.name);
	const svg = h.kind === "svg" ? await openSVG(bytes, mobile) : null;
	const pixels = svg?.pixels ?? (await decode(bytes, h, mobile));
	const before = svg?.info ?? info(pixels, h);
	if (task.op === "inspect") return before;
	if (task.op === "preview")
		return new Blob([await encode(await scale(pixels, task.edge), "png", 100)], { type: "image/png" });
	const r = task.recipe;
	if (svg) {
		if (before.animated) return unchanged(before, "animation");
		if (targetType(r) && !r.drawings) return unchanged(before, "drawing");
		if (targetType(r)) return optimize(bytes, h, pixels, before, { ...r, maxEdge: null }, mobile);
		const result = await shrinkSVG(
			svg,
			r,
			r.detail === "number" || r.detail === "size" ? 0 : profiles[r.detail].min,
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
					: result instanceof ImageData
						? result.data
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
