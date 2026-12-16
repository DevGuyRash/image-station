import { cameraDetails } from "./tiff";
import { enlargedSVG, openSVG, shrinkSVG, svgHasDetails } from "./svg";
import { browserTakes, decode, encode, requestPage, resumeRequest, scale, matte } from "./codecs";
import { hasDetails, header, metadata, unpackXMP, withoutDetails, type Header } from "./container";
import { similarity, transparent, classify, fewColours, patches, assess } from "./quality";
import { animation, stillGif } from "./animation";
import { OUTPUT_FORMATS, targetType } from "../recipe";
import { deepPNG, encodePNG, loadShrink, samples } from "./shrink";
import { copyAs, trace, load as loadFormats } from "./formats";
import { contentBox, cutOut, develop, suggestTone } from "./retouch";
import { dimensions, type Bytes, type ResponseData, type Task, type Result } from "./protocol";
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
): Extract<OptimizeOutcome, { status: "optimized" }> {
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
type OnFit = (candidate: ReturnType<typeof changed>) => void;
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
	onFit?: OnFit,
): Promise<OptimizeOutcome> {
	if ((h.kind === "hdr" || h.kind === "exr") && !targetType(r)) return unchanged(before, "unsupported");
	if (h.editable && !(targetType(r) && r.drawings)) return unchanged(before, "editable");
	if (h.kind === "ico" && h.extra && (!targetType(r) || r.detail === "every-pixel"))
		return unchanged(before, "unsupported");
	// Refiltering preserves all sixteen bits but cannot resize. Do not fall
	// through to a metadata-only success at the wrong size either.
	if (
		h.kind === "png" &&
		h.deep &&
		r.detail === "every-pixel" &&
		r.maxEdge &&
		Math.max(before.width, before.height) > r.maxEdge
	)
		return unchanged(before, "unsupported");
	const result = await shrink(bytes, h, source, before, r, mobile, onFit);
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
async function repackJPEG(
	bytes: Bytes,
	h: Header,
	source: ImageData,
	before: PictureInfo,
	r: Recipe,
	maxBytes: number,
) {
	const base = r.keepMetadata ? bytes : withoutDetails(bytes, h);
	const out = base && ((await loadShrink()).repack(base) as Bytes | undefined);
	if (!out || out.length > maxBytes || !saves(bytes.length, out.length, r)) return;
	const made = header(out),
		checked = await decode(out, made);
	if ((await similarity(source, checked)) === 1)
		return changed(out, before, info(checked, made), 1, "JPEG, every pixel kept");
}

// A native-resolution sample estimates bytes per pixel. The first full
// encode calibrates that estimate for the real scene and its metadata.
async function fitLarge(
	input: ImageData,
	probe: ImageData,
	kind: StillFormat,
	high: number,
	budget: number,
	trial: (q: number) => Promise<number>,
	hasWinner: () => boolean,
) {
	const sizes = new Map<number, number>();
	async function estimate(q: number) {
		const cached = sizes.get(q);
		if (cached !== undefined) return cached;
		const size = (await encode(probe, kind, q)).length;
		sizes.set(q, size);
		return size;
	}

	// AVIF spends a larger fraction of a small file on headers and edges
	// between unrelated patches.
	let allowance = ((kind === "avif" ? 1.2 : 1) * budget * probe.width * probe.height) / (input.width * input.height);
	let low = 1;
	for (let attempt = 0; low <= high && attempt < 2; attempt++) {
		let left = low,
			right = high;
		while (left < right) {
			const mid = (left + right + 1) >> 1;
			if ((await estimate(mid)) <= allowance) left = mid;
			else right = mid - 1;
		}
		const q = left;
		const size = await trial(q);
		if (size <= budget) {
			if (size > budget * 0.9) return;
			low = q + 1;
		} else high = q - 1;
		if (attempt === 0 && low <= high) allowance = (((await estimate(q)) * budget) / size) * 0.96;
	}
	// A sample cannot prove that the requested dimensions are impossible.
	if (!hasWinner() && high >= 1) await trial(1);
}

async function fit(
	bytes: Bytes,
	h: Header,
	source: ImageData,
	before: PictureInfo,
	r: Recipe,
	mobile: boolean,
	target: StillFormat | null,
	onFit?: OnFit,
) {
	const become = target !== null && target !== h.kind;
	const budget = Math.min(
		r.targetBytes,
		become ? Infinity : Math.min(bytes.length - 1, Math.floor((bytes.length * (100 - r.minSavingPercent)) / 100)),
	);
	const kinds: StillFormat[] = target ? [target] : ["webp"];
	if (!target && !before.animated && !(r.keepMetadata && before.hasMetadata)) kinds.push("avif");
	if (!become && (!r.maxEdge || Math.max(source.width, source.height) <= r.maxEdge)) {
		const fits = bytes.length <= r.targetBytes;
		if (fits && (r.keepMetadata || !before.hasMetadata)) return unchanged(before, "already-small");
		if (!r.keepMetadata && before.hasMetadata) {
			const bare = withoutDetails(bytes, h);
			if (bare && bare.length <= (fits ? r.targetBytes : budget))
				return changed(bare, before, { ...before, hasMetadata: false }, 1, "Camera details removed");
		}
		if (h.kind === "jpeg" && !h.extra) {
			const packed = await repackJPEG(bytes, h, source, before, r, budget);
			if (packed) return packed;
		}
	}
	let edge = Math.min(r.maxEdge ?? Infinity, Math.max(source.width, source.height));
	while (budget > 0) {
		const pixels = before.animated ? source : await scale(source, edge);
		let best: OptimizeOutcome | undefined,
			score = -1,
			smallest = Infinity;
		const alpha = transparent(pixels);
		async function weigh(out: Bytes, kind: StillFormat, input: ImageData, quality = 0) {
			if (r.keepMetadata) {
				const dimensions = before.animated ? header(out) : pixels;
				out = metadata(out, kind, h, dimensions.width, dimensions.height, before.animated || alpha);
			}
			smallest = Math.min(smallest, out.length);
			if (out.length > budget) return out.length;
			const made = header(out);
			const decoded = before.animated ? null : await decode(out, made, input.colorSpace);
			const match = decoded ? await similarity(input, decoded) : quality;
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
				// Only publish files that have passed the byte and decode checks.
				// Keep our own buffer to compare against later trials.
				onFit?.(best);
			}
			return out.length;
		}

		// Lossless and indexed encoders have independent size curves. Even
		// the lowest lossy quality can cost more than a perfect copy.
		const large = !before.animated && pixels.width * pixels.height >= 1000000;
		const sample = large ? patches(pixels, 96) : null;
		// Avoid compressing a whole photograph losslessly at implausibly
		// low rates. Artwork is worth it, because a pattern can repeat in ways
		// that no sample shows. A soft photo looks like artwork unless every
		// colour is counted, and a large one would cost a phone a minute.
		const tryExact =
			!sample ||
			fewColours(sample) ||
			(!(mobile && pixels.width * pixels.height > 8e6) && (classify(sample).flat || fewColours(sample, 3))) ||
			budget >= pixels.width * pixels.height ||
			((!target || target === "webp") &&
				(await encode(sample, "webp", 100, true)).length * pixels.width * pixels.height <=
					2 * budget * sample.width * sample.height);
		if (!before.animated && tryExact) {
			if (!target || target === "webp") {
				await weigh(await encode(pixels, "webp", 100, true), "webp", pixels);
				if (best && score === 1) return best;
			}
			if (!target) {
				await weigh(await encode(pixels, "png", 100), "png", pixels);
				if (best && score === 1) return best;
				if (!h.profile && !fewColours(pixels)) {
					for (const limit of [256, 128, 64, 32, 16, 8, 4, 2]) {
						const palette = await encodePNG(pixels, limit);
						if (!palette || (await weigh(palette, "png", pixels)) <= budget) break;
					}
				}
			}
		}
		for (const kind of kinds) {
			const input = kind === "jpeg" && alpha ? matte(pixels, r.matte) : pixels;
			if (kind === "avif" && !fitsAvif(pixels, mobile)) {
				if (target) throw new Error(AVIF_TOO_LARGE);
				continue;
			}
			let low = 1,
				high = !before.animated && kind === "webp" ? 99 : 100;
			if (sample) {
				// A second full-size encoder earns its cost when the first
				// one missed or produced a visibly degraded picture.
				if (kind === "avif" && score >= profiles.smallest.min) break;
				const probe = input === pixels ? sample : matte(sample, r.matte);
				await fitLarge(
					input,
					probe,
					kind,
					high,
					budget,
					async (q) => weigh(await encode(input, kind, q), kind, input, q),
					() => !!best,
				);
				continue;
			}
			while (low <= high) {
				const q = low === 1 ? 1 : (low + high) >> 1;
				const out = before.animated
					? await animation(bytes, h, { ...r, maxEdge: edge }, q, 0, mobile)
					: await encode(input, kind, q);
				if (!out) return unchanged(before, "animation");
				if ((await weigh(out, kind, input, q)) <= budget) low = q + 1;
				else high = q - 1;
			}
		}
		if (best) return best;
		if (edge === 1) break;
		edge = Math.max(1, Math.floor(edge * Math.min(0.9, Math.sqrt(budget / smallest))));
	}
	return unchanged(before, "already-small");
}
const AVIF_TOO_LARGE = "This picture is too large to become an AVIF on a phone. Try WebP or a smaller size.";
/** The AVIF encoder needs about twice the memory of any other: 1.5 GB for 24 megapixels, which is all a phone allows. */
function fitsAvif({ width, height }: ImageData, mobile: boolean) {
	return !mobile || width * height <= 16e6;
}
async function shrink(
	bytes: Bytes,
	h: Header,
	source: ImageData,
	before: PictureInfo,
	r: Recipe,
	mobile: boolean,
	onFit?: OnFit,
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

		return fit(bytes, h, source, before, r, mobile, requested, onFit);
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
		const input = await scale(source, r.maxEdge);
		const out = await trace(input, r.detail);
		if (!out) return unchanged(before, "unsupported");
		const svg = await openSVG(out, mobile);
		if (!(await loadFormats()).keeps_marks(samples(input), samples(svg.pixels), input.width))
			return unchanged(before, "unsupported");
		return changed(out, before, svg.info, null, "SVG");
	}
	if (r.type === "gif" || (r.type === "keep" && h.kind === "gif")) {
		if (exact) return unchanged(before, "unsupported");
		const out = await stillGif(await scale(source, r.maxEdge));
		if (!become && !saves(bytes.length, out.length, r)) return unchanged(before, "already-small");
		const made = header(out);
		return changed(out, before, info(await decode(out, made), made), null, "GIF");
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
			(await similarity(source, await decode(out, header(out)))) === 1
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
	const roomForAvif = fitsAvif(pixels, mobile);
	if (target === "avif" && !roomForAvif) throw new Error(AVIF_TOO_LARGE);
	const allowAvif = roomForAvif && !(r.keepMetadata && before.hasMetadata);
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
		const decoded = await decode(out, made, input.colorSpace);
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
				(score === 1 && pixels === source && pixels === input && !h.deep && !h.extra && !h.profile
					? ", every pixel kept"
					: ""),
		);
		// Should time run out, the best so far is what counts.
		onFit?.(best);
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
			const decoded = await decode(probe, header(probe), sample.colorSpace);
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
		if ((!smart || hard) && can("jpeg") && (target === "jpeg" || (suitsJpeg && (!smart || browserTakes(pixels)))))
			await searchQuality("jpeg");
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
		const packed = await repackJPEG(bytes, h, source, before, r, limit - 1);
		if (packed) {
			best = packed;
			onFit?.(best);
			limit = packed.bytes.length;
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
		dimensions(task.pixels.width, task.pixels.height);
		if (task.format === "avif" && !fitsAvif(task.pixels, mobile)) throw new Error(AVIF_TOO_LARGE);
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
		return copyAs(task.format, task.count, mobile, async (index) => {
			const picture = await requestPage(index);
			const bytes = new Uint8Array(picture.bytes),
				h = header(bytes, picture.name);
			if (task.format === "pdf" && h.kind === "jpeg") return { bytes, header: h, pixels: null };
			const pixels = h.kind === "svg" ? (await openSVG(bytes, mobile)).pixels : await decode(bytes, h, "srgb");
			return { pixels, bytes, header: h };
		});
	}
	const bytes = new Uint8Array(task.bytes),
		h = header(bytes, task.name);
	const svg = h.kind === "svg" ? await openSVG(bytes, mobile) : null;
	// These writers consume sRGB samples. Ask the browser to convert while decoding.
	const srgb = task.op === "optimize" && (task.recipe.type === "gif" || task.recipe.type === "svg");
	const pixels = svg?.pixels ?? (await decode(bytes, h, srgb ? "srgb" : undefined));
	const before = svg?.info ?? info(pixels, h);
	if (task.op === "inspect") return before;
	if (task.op === "preview") {
		const shown = svg ? await enlargedSVG(svg, task.edge) : pixels;
		return new Blob([await encode(await scale(shown, task.edge), "png", 100)], { type: "image/png" });
	}
	const r = task.recipe;
	// Only a whole-file result can replace the source on timeout. An
	// embedded image still needs to be put back into its enclosing SVG.
	const onFit: OnFit = (candidate) => self.postMessage({ candidate });
	if (svg) {
		if (before.animated) return unchanged(before, "animation");
		if (targetType(r) && r.type !== "svg" && !r.drawings) return unchanged(before, "drawing");
		if (targetType(r) && r.type !== "svg")
			return optimize(bytes, h, pixels, before, { ...r, maxEdge: null }, mobile, onFit);
		const result = await shrinkSVG(
			svg,
			r,
			r.detail === "number" || r.detail === "size" ? 0 : profiles[r.detail].min,
			async (b, recipe) => {
				const embedded = header(b),
					image = await decode(b, embedded);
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
	return optimize(bytes, h, pixels, before, r, mobile, onFit);
}

self.onmessage = ({ data }: MessageEvent<{ task: Task; mobile: boolean } | { response: ResponseData }>) => {
	if ("response" in data) {
		resumeRequest(data.response);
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
