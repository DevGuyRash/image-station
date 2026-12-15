import type { OptimizeOutcome, PictureInfo, Recipe, UnchangedReason } from "./contracts";

const UNCHANGED: Record<UnchangedReason, string> = {
	"already-small": "Already as small as it gets with these choices.",
	animation: "This one moves. Only Smart can shrink animations, and it left this one alone.",
	drawing: 'Drawings (SVG) are left as they are. Turn on "Convert drawings too" to change them.',
	editable:
		"This drawing can still be opened in the app that made it, so it was left alone. " +
		'Convert with "Convert drawings too" makes it a plain picture.',
	"unsupported-for-method": "This picture cannot be shrunk this way. Try Smart or Convert.",
};

/** Why the engine left a picture alone. */
export function whyUnchanged(
	{ reason, before }: Extract<OptimizeOutcome, { status: "unchanged" }>,
	recipe: Recipe,
): string {
	return [UNCHANGED[reason], detailsLeft(before, recipe)].filter(Boolean).join(" ");
}

/** Someone who wants camera details gone has to hear when they are not. */
export function detailsLeft({ hasMetadata }: PictureInfo, { keepMetadata }: Recipe): string {
	return hasMetadata && !keepMetadata ? "It still has its camera details." : "";
}
