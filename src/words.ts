import type { OptimizeOutcome, PictureInfo, Recipe, UnchangedReason } from "./contracts";

const UNCHANGED: Record<Exclude<UnchangedReason, "unsupported">, string> = {
	"already-small": "Already as small as it gets with these choices.",
	animation: "This one moves. Only a moving GIF can get smaller, by becoming a WebP, so it was left alone.",
	drawing: 'Drawings (SVG) are left as they are. Turn on "Convert drawings too" to change them.',
	editable:
		"This drawing can still be opened in the app that made it, so it was left alone. " +
		'Picking a file type with "Convert drawings too" makes it a plain picture.',
};

function explain(reason: UnchangedReason, { type }: Recipe): string {
	if (reason !== "unsupported") return UNCHANGED[reason];
	return type === "keep"
		? "This one cannot get smaller without becoming another file type. Pick a different file type."
		: "Not every pixel of this one can be kept. Pick a different detail.";
}

/** Why the engine left a picture alone. */
export function whyUnchanged(
	{ reason, before }: Extract<OptimizeOutcome, { status: "unchanged" }>,
	recipe: Recipe,
): string {
	return [explain(reason, recipe), detailsLeft(before, recipe)].filter(Boolean).join(" ");
}

/** Someone who wants camera details gone has to hear when they are not. */
export function detailsLeft({ hasMetadata }: PictureInfo, { keepMetadata }: Recipe): string {
	return hasMetadata && !keepMetadata ? "It still has its camera details." : "";
}
