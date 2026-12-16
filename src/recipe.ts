import type { Detail, Fidelity, OutputFormat, Recipe } from "./contracts";

export const DEFAULT_RECIPE: Recipe = {
	type: "smart",
	detail: "balanced",
	quality: 82,
	targetBytes: 500_000,
	effort: "normal",
	drawings: false,
	maxEdge: null,
	keepMetadata: false,
	matte: "#ffffff",
	minSavingPercent: 5,
};

export const OUTPUT_FORMATS: OutputFormat[] = ["webp", "avif", "jpeg", "png", "gif", "svg"];
/** From most to least. */
export const FIDELITIES: Fidelity[] = ["highest", "balanced", "smallest"];

/** The type every picture becomes, or null when each one gets or keeps its own. */
export function targetType({ type }: Recipe): OutputFormat | null {
	return type === "smart" || type === "keep" ? null : type;
}

/** Whether a file type can deliver a detail. A number only means something to one lossy encoder. */
export function allows(type: Recipe["type"], detail: Detail): boolean {
	if (detail === "every-pixel") return ["smart", "keep", "webp", "png"].includes(type);
	if (detail === "number") return ["webp", "avif", "jpeg"].includes(type);
	if (detail === "size") return ["smart", "webp", "avif", "jpeg"].includes(type);
	return true;
}

/** The same recipe with a detail its file type can deliver. */
export function tidy(recipe: Recipe): Recipe {
	if (allows(recipe.type, recipe.detail)) return recipe;
	const detail = recipe.detail === "every-pixel" ? "highest" : recipe.type === "png" ? "every-pixel" : "balanced";
	return { ...recipe, detail };
}

const KEYS = Object.keys(DEFAULT_RECIPE) as (keyof Recipe)[];

/** The same text for the same choices, whatever order they were made in. */
export function recipeKey(recipe: Recipe): string {
	return JSON.stringify(KEYS.map((key) => recipe[key]));
}

export function sameRecipe(a: Recipe, b: Recipe): boolean {
	return recipeKey(a) === recipeKey(b);
}

/**
 * Whether a file these choices already made would gain nothing from new ones. Making it again would only lose detail.
 */
export function covers(previous: Recipe, next: Recipe): boolean {
	if (
		(next.type !== previous.type && next.type !== "keep") ||
		(previous.keepMetadata && !next.keepMetadata) ||
		(next.maxEdge ?? Infinity) < (previous.maxEdge ?? Infinity)
	)
		return false;
	if (next.detail === "number" || previous.detail === "number")
		return next.detail === "every-pixel" || (next.detail === previous.detail && next.quality >= previous.quality);
	if (next.detail === "size" || previous.detail === "size")
		return next.detail === previous.detail && next.targetBytes >= previous.targetBytes;
	// Packing pixels harder loses nothing, so it is always worth another go.
	if (next.detail === "every-pixel" && next.effort === "thorough" && previous.effort !== "thorough") return false;
	const order: Detail[] = ["every-pixel", ...FIDELITIES];
	return order.indexOf(next.detail) <= order.indexOf(previous.detail);
}

function between(value: unknown, low: number, high: number, fallback: number): number {
	return typeof value === "number" && value >= low && value <= high ? value : fallback;
}

/** Version 0.1.0 had four methods instead of a type and a detail. */
function fromMethod({ method, format, fidelity }: Record<string, unknown>): { type: unknown; detail: unknown } {
	if (method === "convert") return { type: format, detail: "number" };
	if (method === "lossless") return { type: "smart", detail: "every-pixel" };
	return { type: method === "same-type" ? "keep" : "smart", detail: fidelity };
}

/** Choices as they were stored, by this version or an earlier one, with anything damaged replaced by its default. */
export function readRecipe(value: unknown): Recipe {
	const stored = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
	const { type, detail } = "method" in stored && !("type" in stored) ? fromMethod(stored) : stored;
	const base = DEFAULT_RECIPE;
	const types: unknown[] = ["smart", "keep", ...OUTPUT_FORMATS];
	const details: unknown[] = ["every-pixel", ...FIDELITIES, "number", "size"];
	return tidy({
		type: types.includes(type) ? (type as Recipe["type"]) : base.type,
		detail: details.includes(detail) ? (detail as Detail) : base.detail,
		quality: between(stored.quality, 1, 100, base.quality),
		targetBytes: between(stored.targetBytes, 10_000, 100_000_000, base.targetBytes),
		effort: stored.effort === "thorough" ? "thorough" : base.effort,
		drawings: stored.drawings === true,
		maxEdge: typeof stored.maxEdge === "number" && stored.maxEdge >= 1 ? stored.maxEdge : null,
		keepMetadata: stored.keepMetadata === true,
		matte: typeof stored.matte === "string" && /^#[0-9a-f]{6}$/i.test(stored.matte) ? stored.matte : base.matte,
		minSavingPercent: between(stored.minSavingPercent, 0, 90, base.minSavingPercent),
	});
}
