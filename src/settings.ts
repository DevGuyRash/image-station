import type { Align, ImageStationSettings, Recipe, SizeRule, SizeValue } from "./contracts";

export const DEFAULT_RECIPE: Recipe = {
	method: "smart",
	format: "webp",
	quality: 82,
	drawings: false,
	fidelity: "balanced",
	maxEdge: null,
	keepMetadata: false,
	matte: "#ffffff",
	minSavingPercent: 5,
};

export const DEFAULT_SETTINGS: ImageStationSettings = {
	schema: 1,
	recipe: DEFAULT_RECIPE,
	originals: { keep: "days", days: 30 },
	optimizeOnAdd: false,
	addNamePattern: "",
	ignoredFolders: [],
	sizeRules: [],
	captions: false,
};

export function sameRecipe(a: Recipe, b: Recipe): boolean {
	return (Object.keys(DEFAULT_RECIPE) as (keyof Recipe)[]).every((key) => a[key] === b[key]);
}

const OUTPUT_FORMATS = ["webp", "avif", "jpeg", "png"];
const METHODS = ["smart", "same-type", "lossless", "convert"];
const FIDELITIES = ["highest", "balanced", "smallest"];
const UNITS = ["px", "%", "vh", "vw", "vmin", "vmax", "em", "rem"];

function record(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function oneOf<T extends string>(value: unknown, options: string[], fallback: T): T {
	return typeof value === "string" && options.includes(value) ? (value as T) : fallback;
}

function between(value: unknown, low: number, high: number, fallback: number): number {
	return typeof value === "number" && value >= low && value <= high ? value : fallback;
}

function sizeValue(value: unknown): SizeValue | undefined {
	const { value: amount, unit } = record(value);
	if (typeof amount !== "number" || !(amount > 0) || typeof unit !== "string" || !UNITS.includes(unit))
		return undefined;
	return { value: amount, unit: unit as SizeValue["unit"] };
}

/** data.json can be hand-edited, synced from another version or damaged, so every field is checked on the way in. */
export function readSettings(stored: unknown): ImageStationSettings {
	const data = record(stored);
	const recipe = record(data.recipe);
	const originals = record(data.originals);
	const base = DEFAULT_RECIPE;
	return {
		schema: 1,
		recipe: {
			method: oneOf(recipe.method, METHODS, base.method),
			format: oneOf(recipe.format, OUTPUT_FORMATS, base.format),
			quality: between(recipe.quality, 1, 100, base.quality),
			drawings: recipe.drawings === true,
			fidelity: oneOf(recipe.fidelity, FIDELITIES, base.fidelity),
			maxEdge: typeof recipe.maxEdge === "number" && recipe.maxEdge >= 1 ? recipe.maxEdge : null,
			keepMetadata: recipe.keepMetadata === true,
			matte: typeof recipe.matte === "string" && /^#[0-9a-f]{6}$/i.test(recipe.matte) ? recipe.matte : base.matte,
			minSavingPercent: between(recipe.minSavingPercent, 0, 90, base.minSavingPercent),
		},
		originals:
			originals.keep === "forever" || originals.keep === "never"
				? { keep: originals.keep }
				: { keep: "days", days: between(originals.days, 1, 3650, 30) },
		optimizeOnAdd: data.optimizeOnAdd === true,
		addNamePattern: typeof data.addNamePattern === "string" ? data.addNamePattern : "",
		ignoredFolders: Array.isArray(data.ignoredFolders)
			? data.ignoredFolders.filter((folder): folder is string => typeof folder === "string" && folder !== "")
			: [],
		sizeRules: Array.isArray(data.sizeRules) ? data.sizeRules.map(readRule) : [],
		captions: data.captions === true,
	};
}

function readRule(stored: unknown, index: number): SizeRule {
	const rule = record(stored);
	const size = record(rule.size);
	const align = oneOf<Align | "">(size.align, ["left", "center", "right"], "");
	return {
		id: typeof rule.id === "string" && rule.id ? rule.id : `rule-${index}`,
		enabled: rule.enabled !== false,
		folder: typeof rule.folder === "string" ? rule.folder : "",
		recursive: rule.recursive !== false,
		reach: oneOf(rule.reach, ["stored", "shown"], "stored"),
		size: { width: sizeValue(size.width), height: sizeValue(size.height), ...(align ? { align } : {}) },
		fit: oneOf(rule.fit, ["limit", "exact"], "limit"),
	};
}
