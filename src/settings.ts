import type { ImageStationSettings, Recipe } from "./contracts";

export const DEFAULT_RECIPE: Recipe = {
	method: "smart",
	format: "webp",
	quality: 82,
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
