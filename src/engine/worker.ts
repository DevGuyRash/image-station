import { cameraDetails } from "./tiff";
import { openSVG, shrinkSVG, svgHasDetails } from "./svg";
import { decode, encode, rendered, scale, matte } from "./codecs";
import { hasDetails, header, metadata, unpackXMP, withoutDetails, type Header } from "./container";
import { similarity, transparent, classify, fewColours, patches, assess } from "./quality";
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
type Lossy = Exclude<StillFormat, "png">;
type Level = Exclude<Detail, "number" | "size">;
// The local score protects isolated marks. The distance sets the overall
// error budget. Floors limit how far a very easy sample can lower quality.
const profiles: Record<
	Level,
	{ min: number; budget: number; animation: number; floor: Record<Lossy | "edges", number> }
> = {
	"every-pixel": { min: 1, budget: 0, animation: 100, floor: { webp: 100, edges: 100, jpeg: 100, avif: 100 } },
	highest: { min: 0.985, budget: 0.12, animation: 96, floor: { webp: 90, edges: 96, jpeg: 88, avif: 76 } },
	balanced: { min: 0.955, budget: 0.19, animation: 84, floor: { webp: 72, edges: 78, jpeg: 72, avif: 52 } },
	smallest: { min: 0.89, budget: 0.27, animation: 70, floor: { webp: 38, edges: 56, jpeg: 40, avif: 28 } },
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
		let out = await animation(bytes, h, r, level?.animation ?? r.quality, level?.min ?? 0, mobile);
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
	const level = r.detail === "number" ? null : profiles[r.detail];
	const { flat, graphics, dark } = classify(pixels);
	const allowAvif = !(r.keepMetadata && before.hasMetadata);
	const fullChroma = graphics && r.detail === "highest" && h.kind !== "jpeg";
	const preferAvif = smart && !mobile && allowAvif && graphics && !exact && h.kind !== "jpeg" && (dark || fullChroma);
	const jpegInput = alpha && target === "jpeg" ? matte(pixels, r.matte) : pixels;
	const inputFor = (kind: StillFormat) => (kind === "jpeg" ? jpegInput : pixels);
	// Only a visual miss calls for an increase. A candidate too large to
	// win can still supply an upper bound for a finer search.
	async function consider(
		kind: StillFormat,
		q: number,
		{ min, lossless = false, palette = 0 }: { min: number; lossless?: boolean; palette?: number },
	): Promise<"large" | "miss" | "won"> {
		const input = inputFor(kind);
		// Keep the lossy encoder fixed while searching. Its quality numbers
		// need not mean the same thing at a different speed setting.
		const slow = hard && (lossless || kind === "png" || r.detail === "number");
		let out = palette
			? await encodePNG(input, palette, hard)
			: await encode(input, kind, q, lossless, slow, fullChroma);
		if (!out) return "large";
		if (r.keepMetadata) out = metadata(out, kind, h, input.width, input.height, kind !== "jpeg" && alpha);
		if (out.length >= limit || (!become && !saves(bytes.length, out.length, r))) return "large";
		const made = header(out);
		const decoded = await decode(out, made, mobile, input.colorSpace);
		const { score, distance } = await assess(input, decoded);
		if (score < min || (palette && score < 0.977)) return "miss";
		// Allow for variation between the sampled patches and the full scene.
		if (level && min > 0 && distance > level.budget * 1.12) return "miss";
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
		return "won";
	}
	if (!level) {
		if (target) {
			await consider(target, r.quality, { min: 0 });
			if (r.effort === "thorough") {
				hard = true;
				await consider(target, r.quality, { min: 0 });
			}
		}
		return best ?? unchanged(before, "already-small");
	}
	const { min, budget, floor } = level;
	const brackets = new Map<Lossy, { low: number; high: number }>();
	async function searchQuality(kind: Lossy) {
		if (exact) return;
		// Chromium uses lossless WebP at 100. That is a separate candidate.
		const ceiling = kind === "webp" ? 99 : 100;
		const minimum = floor[kind === "webp" && graphics ? "edges" : kind];
		const bracket = brackets.get(kind);
		if (bracket) {
			// Spend more full encodes only inside the interval left by normal.
			// A losing file still tells us to try fewer bytes.
			let { low, high } = bracket;
			const tries = kind === "avif" ? 2 : 3;
			for (let i = 0; i < tries && low < high; i++) {
				const q = (low + high) >> 1;
				if ((await consider(kind, q, { min })) === "miss") low = q + 1;
				else high = q;
			}
			return;
		}
		const step = kind === "avif" ? 6 : 2;
		const sample = patches(inputFor(kind));
		let low = minimum,
			high = ceiling;
		// AVIF probes include extra boundaries between unrelated patches.
		// Allow for these here but always judge the complete frame normally.
		const probeBudget = kind === "avif" ? budget * 1.2 : budget;
		// At the softer levels, check the floor itself on easy WebP
		// samples. Highest keeps the more conservative end of the interval.
		const checkFloor = kind === "webp" && r.detail !== "highest";
		while (high - low > step || (checkFloor && low === minimum && high > low)) {
			const q = (low + high) >> 1;
			const probe = await encode(sample, kind, q, false, false, fullChroma);
			const decoded = await decode(probe, header(probe), mobile, sample.colorSpace);
			if ((await assess(sample, decoded)).distance <= probeBudget) high = q;
			else low = q + 1;
		}
		// Only real failures on the whole picture can rule out lower settings.
		let q = high;
		low = minimum;
		for (let attempt = 0; ; attempt++) {
			const result = await consider(kind, q, { min });
			if (result !== "miss") {
				// When WebP is the only choice, use one full trial to check the
				// margin left by the patch estimate, especially on colour edges.
				if (result === "won" && kind === "webp" && !smart && q > low) {
					const next = graphics ? low + Math.floor((q - low) / 4) : Math.max(low, q - 3);
					if ((await consider(kind, next, { min })) === "miss") low = next + 1;
					else q = next;
				}
				brackets.set(kind, { low, high: q });
				return;
			}
			if (q === ceiling || (hard && attempt >= 1)) return;
			low = q + 1;
			const increment = Math.ceil((ceiling - q) / (kind === "avif" ? 4 : 2));
			q = checkFloor && q === minimum ? q + 1 : Math.min(ceiling, q + Math.max(step, increment));
		}
	}
	const only = target ?? h.kind;
	const can = (kind: StillFormat) => smart || only === kind;
	const lossless = exact || (can("webp") && flat && fewColours(pixels));

	async function search() {
		if (!h.profile && can("png") && !exact && (!smart || (hard && flat && !best))) {
			const result = await consider("png", 100, { min, palette: 256 });
			if (hard && result === "won" && best?.status === "optimized" && best.similarity !== 1) {
				for (const palette of [128, 64, 32, 16])
					if ((await consider("png", 100, { min, palette })) === "miss") break;
			}
		}

		if (can("webp") && lossless) await consider("webp", 100, { min, lossless: true });
		// WebP can spend many extra bytes without correcting colour bleed
		// around bright marks on a dark background.
		if (preferAvif && !hard) await searchQuality("avif");
		if (can("webp") && (!preferAvif || !best || hard)) await searchQuality("webp");
		// JPEG has no transparency and little room for camera details, so it only takes part where it loses neither.
		const suitsJpeg =
			!alpha && !(r.keepMetadata && ((h.exif?.length ?? 0) > 65527 || (h.xmp?.length ?? 0) > 65504));
		if ((!smart || hard) && can("jpeg") && (target === "jpeg" || suitsJpeg)) await searchQuality("jpeg");
		if (
			can("avif") &&
			(target === "avif" || allowAvif) &&
			(!smart || hard || (!best && !mobile && !flat && pixels.width * pixels.height <= 500000))
		)
			await searchQuality("avif");
		if (!best && can("webp") && !lossless && h.kind !== "jpeg")
			await consider("webp", 100, { min, lossless: true });
		if (can("png") && (!smart || (hard && exact) || (!best && h.kind !== "jpeg" && (!exact || flat))))
			await consider("png", 100, { min });
		// It has to become this type, so the best this type can do is taken even if the check would want more.
		if (target && become && !best && !exact) await consider(target, 100, { min: 0 });
	}
	await search();
	if (h.kind === "jpeg" && !h.extra && !become && pixels === source && (exact || r.effort === "thorough")) {
		const base = r.keepMetadata ? bytes : withoutDetails(bytes, h);
		const out = base && ((await loadShrink()).repack(base) as Bytes | undefined);
		if (out && out.length < limit && saves(bytes.length, out.length, r)) {
			const made = header(out),
				checked = await decode(out, made, mobile);
			if ((await similarity(source, checked)) === 1) {
				best = changed(out, before, info(checked, made), 1, "JPEG, every pixel kept");
				limit = out.length;
			}
		}
	}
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
