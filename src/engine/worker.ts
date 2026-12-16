import { cameraDetails } from "./tiff";
import { openSVG, shrinkSVG, svgHasDetails } from "./svg";
import { decode, encode, rendered, scale, matte } from "./codecs";
import { hasDetails, header, metadata, unpackXMP, withoutDetails, type Header } from "./container";
import { similarity, transparent, hasFlatAreas } from "./quality";
import { animation, stillGif } from "./animation";
import { OUTPUT_FORMATS, targetType } from "../recipe";
import { deepPNG, encodePNG, loadShrink } from "./shrink";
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
	balanced: { webp: [84, 91], jpeg: [88, 94], avif: [68, 82], min: 0.955 },
	smallest: { webp: [70, 80], jpeg: [68, 82], avif: [52, 62], min: 0.89 },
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
	if (
		result.status === "optimized" ||
		r.detail === "size" ||
		r.type === "svg" ||
		r.keepMetadata ||
		!before.hasMetadata
	)
		return result;
	const bare = r.detail === "every-pixel" && h.extra ? null : withoutDetails(bytes, h);
	return bare ? changed(bare, before, { ...before, hasMetadata: false }, 1, "Camera details removed") : result;
}
// Search quality at a fixed size first. Only a miss at the bottom of the
// quality range permits reducing the dimensions. Always resample the original.
async function fit(
	bytes: Bytes,
	h: Header,
	source: ImageData,
	before: PictureInfo,
	r: Recipe,
	mobile: boolean,
	target: StillFormat | null,
) {
	const become = target !== null && target !== h.kind;
	const budget = Math.min(
		r.targetBytes,
		become ? Infinity : Math.min(bytes.length - 1, Math.floor((bytes.length * (100 - r.minSavingPercent)) / 100)),
	);
	const kinds: StillFormat[] = target ? [target] : ["webp"];
	if (!target && !before.animated && !(r.keepMetadata && before.hasMetadata)) kinds.push("avif");
	if (
		!become &&
		bytes.length <= r.targetBytes &&
		(!r.maxEdge || Math.max(source.width, source.height) <= r.maxEdge)
	) {
		if (r.keepMetadata || !before.hasMetadata) return unchanged(before, "already-small");
		const bare = withoutDetails(bytes, h);
		if (bare && bare.length <= r.targetBytes)
			return changed(bare, before, { ...before, hasMetadata: false }, 1, "Camera details removed");
	}
	let edge = Math.min(r.maxEdge ?? Infinity, Math.max(source.width, source.height));
	while (budget > 0) {
		const pixels = before.animated ? source : await scale(source, edge);
		let best: OptimizeOutcome | undefined,
			score = -1,
			smallest = Infinity;
		for (const kind of kinds) {
			const alpha = transparent(pixels);
			const input = kind === "jpeg" && alpha ? matte(pixels, r.matte) : pixels;
			let low = 1,
				high = 100;
			while (low <= high) {
				// Probe the floor first so an impossible budget only costs one encode.
				const q = low === 1 ? 1 : (low + high) >> 1;
				let out = before.animated
					? await animation(bytes, h, { ...r, maxEdge: edge }, q, 0, mobile)
					: await encode(input, kind, q);
				if (!out) return unchanged(before, "animation");
				const dimensions = before.animated ? header(out) : pixels;
				if (r.keepMetadata)
					out = metadata(out, kind, h, dimensions.width, dimensions.height, before.animated || alpha);
				smallest = Math.min(smallest, out.length);
				if (out.length > budget) {
					high = q - 1;
					continue;
				}
				low = q + 1;
				const made = header(out);
				const decoded = before.animated ? null : await decode(out, made, mobile, input.colorSpace);
				const match = decoded ? await similarity(input, decoded) : q;
				if (match > score) {
					const after = decoded
						? info(decoded, made)
						: {
								...before,
								width: made.width,
								height: made.height,
								kind: made.kind,
								hasMetadata: hasDetails(made),
							};
					best = changed(
						out,
						before,
						after,
						decoded ? match : null,
						kind === "webp" ? "WebP" : kind.toUpperCase(),
					);
					score = match;
				}
			}
		}
		if (best) return best;
		if (edge === 1) break;
		edge = Math.max(1, Math.floor(edge * Math.min(0.9, Math.sqrt(budget / smallest))));
	}
	return unchanged(before, "already-small");
}
async function shrink(
	bytes: Bytes,
	h: Header,
	source: ImageData,
	before: PictureInfo,
	r: Recipe,
	mobile: boolean,
): Promise<OptimizeOutcome> {
	const smart = r.type === "smart",
		exact = r.detail === "every-pixel";
	const requested = targetType(r);
	const become = requested !== null && requested !== h.kind;
	if (r.keepMetadata && requested !== "gif" && requested !== "svg") {
		await unpackXMP(h);
		if (h.kind === "tiff" && h.camera) h.exif = cameraDetails(bytes);
	}
	if (r.detail === "size") {
		if (
			requested === "gif" ||
			requested === "svg" ||
			requested === "png" ||
			r.type === "keep" ||
			(before.animated && requested && requested !== "webp")
		)
			return unchanged(before, "unsupported");

		return fit(bytes, h, source, before, r, mobile, requested);
	}
	if (before.animated) {
		const level = r.detail === "number" ? null : profiles[r.detail];
		let out = await animation(bytes, h, r, level?.webp[0] ?? r.quality, level?.min ?? 0, mobile);
		if (out) {
			const made = header(out);
			if (r.keepMetadata && (made.kind === "webp" || made.kind === "png")) {
				out = metadata(out, made.kind, h, made.width, made.height, true);
			}
			if (become || saves(bytes.length, out.length, r))
				return changed(
					out,
					before,
					{
						...before,
						kind: made.kind,
						width: made.width,
						height: made.height,
						hasMetadata: hasDetails(header(out)),
					},
					exact ? 1 : null,
					"Animated " + (made.kind === "webp" ? "WebP" : made.kind.toUpperCase()),
				);
		}
		return unchanged(before, "animation");
	}
	if (r.type === "svg") {
		if (r.detail === "number" || r.detail === "every-pixel" || h.kind === "svg")
			return unchanged(before, "unsupported");
		const out = await trace(await scale(source, r.maxEdge), r.detail);
		if (!out) return unchanged(before, "unsupported");
		const svg = await openSVG(out, mobile);
		return changed(out, before, svg.info, null, "SVG");
	}
	if (r.type === "gif" || (r.type === "keep" && h.kind === "gif")) {
		if (exact) return unchanged(before, "unsupported");
		const out = await stillGif(await scale(source, r.maxEdge));
		if (!become && !saves(bytes.length, out.length, r)) return unchanged(before, "already-small");
		const made = header(out);
		return changed(out, before, info(await decode(out, made, mobile), made), null, "GIF");
	}
	const target = r.type === "keep" || r.type === "smart" ? null : r.type;
	const kinds: PictureKind[] = exact ? ["webp", "png", "jpeg"] : OUTPUT_FORMATS;
	if (r.type === "keep" && !kinds.includes(h.kind)) return unchanged(before, "unsupported");
	if (exact && h.deep && h.kind === "png" && (smart || r.type === "keep" || target === "png")) {
		const base = r.keepMetadata ? bytes : withoutDetails(bytes, h);
		const out = base && (await deepPNG(base, h.width, h.height, r.effort === "thorough"));
		if (
			out &&
			saves(bytes.length, out.length, r) &&
			(await similarity(source, await decode(out, header(out), mobile))) === 1
		)
			return changed(
				out,
				before,
				{ ...before, hasMetadata: hasDetails(header(out)) },
				1,
				"16-bit PNG, every pixel kept",
			);
		return unchanged(before, "already-small");
	}
	if (exact && (h.deep || h.extra)) return unchanged(before, "unsupported");

	const pixels = await scale(source, r.maxEdge);
	const alpha = transparent(pixels);
	const labels = { jpeg: "JPEG", avif: "AVIF", png: "PNG", webp: "WebP" };
	// A picture that has to become another type does so whatever it weighs. Otherwise only a smaller file is worth it.

	let best: OptimizeOutcome | undefined;
	let limit = become ? Infinity : bytes.length;
	let hard = false;
	/** Only try a higher quality when the smaller file failed the visual check. */
	async function consider(
		kind: StillFormat,
		q: number,
		{ min, lossless = false, palette = false }: { min: number; lossless?: boolean; palette?: boolean },
	): Promise<boolean> {
		const input = kind === "jpeg" && alpha ? matte(pixels, r.matte) : pixels;
		let out = palette ? await encodePNG(input, 256, hard) : await encode(input, kind, q, lossless, hard);
		if (!out) return false;
		if (r.keepMetadata) out = metadata(out, kind, h, input.width, input.height, kind !== "jpeg" && alpha);
		if (out.length >= limit || (!become && !saves(bytes.length, out.length, r))) return false;
		const made = header(out);
		const decoded = await decode(out, made, mobile, input.colorSpace);
		const score = await similarity(input, decoded);
		if (score < min || (palette && score < 0.977)) return true;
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
		if (target) {
			await consider(target, r.quality, { min: 0 });
			if (r.effort === "thorough") {
				hard = true;
				await consider(target, r.quality, { min: 0 });
			}
		}
		return best ?? unchanged(before, "already-small");
	}
	if (h.kind === "jpeg" && !h.extra && !become && pixels === source && (exact || r.effort === "thorough")) {
		const base = r.keepMetadata ? bytes : withoutDetails(bytes, h);
		const out = base && ((await loadShrink()).repack(base) as Bytes | undefined);
		if (out && saves(bytes.length, out.length, r)) {
			const made = header(out),
				checked = await decode(out, made, mobile);
			if ((await similarity(source, checked)) === 1) {
				best = changed(out, before, info(checked, made), 1, "JPEG, every pixel kept");
				limit = out.length;
			}
		}
	}
	const detail = r.detail,
		{ min } = profiles[detail];
	async function climb(kind: "webp" | "jpeg" | "avif") {
		// With other types to fall back on, only WebP is worth more than one try.
		const qualities = ladder(detail, kind);
		for (const [i, q] of qualities.entries()) {
			if (smart && i && best && kind !== "webp") return;
			if (!(await consider(kind, q, { min }))) return;
		}
	}
	const only = target ?? h.kind;
	const can = (kind: StillFormat) => smart || only === kind;
	const flat = hasFlatAreas(pixels);
	async function search() {
		if (!h.profile && can("png") && !exact && (!smart || hard))
			await consider("png", 100, { min, lossless: exact, palette: true });
		if (can("webp") && (exact || (flat && (h.kind !== "jpeg" || hard))))
			await consider("webp", 100, { min, lossless: true });
		if (can("webp")) await climb("webp");
		// JPEG has no transparency and little room for camera details, so it only takes part where it loses neither.
		const suitsJpeg =
			!alpha && !(r.keepMetadata && ((h.exif?.length ?? 0) > 65527 || (h.xmp?.length ?? 0) > 65504));
		if ((!smart || hard) && can("jpeg") && (target === "jpeg" || suitsJpeg)) await climb("jpeg");
		if (
			can("avif") &&
			(target === "avif" || !(r.keepMetadata && before.hasMetadata)) &&
			(!smart || hard || (!mobile && !flat && pixels.width * pixels.height <= 500000))
		)
			await climb("avif");
		if (!flat && !best && can("webp") && !exact && h.kind !== "jpeg")
			await consider("webp", 100, { min, lossless: true });
		if (can("png") && (!smart || hard || (!best && h.kind !== "jpeg" && (!exact || flat))))
			await consider("png", 100, { min });
		// It has to become this type, so the best this type can do is taken even if the check would want more.
		if (target && become && !best && !exact) await consider(target, 100, { min: 0 });
	}
	await search();
	if (r.effort === "thorough") {
		hard = true;
		await search();
	}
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
		if (targetType(r) && r.type !== "svg" && !r.drawings) return unchanged(before, "drawing");
		if (targetType(r) && r.type !== "svg")
			return optimize(bytes, h, pixels, before, { ...r, maxEdge: null }, mobile);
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
		if (
			!result ||
			(r.detail === "size" && result.bytes.length > r.targetBytes) ||
			(!cleaned && !saves(bytes.length, result.bytes.length, r))
		)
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
