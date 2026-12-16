import type { OptimizeOutcome, PictureInfo, Recipe, ImageStationSettings, UnchangedReason } from "./contracts";

const UNCHANGED: Record<Exclude<UnchangedReason, "unsupported">, string> = {
	"already-small": "Already as small as it gets with these choices.",
	animation: "This one moves, and with these choices it could not get smaller and keep moving.",
	drawing: 'Drawings (SVG) are left as they are. Turn on "Convert drawings too" to change them.',
	editable:
		"This drawing can still be opened in the app that made it, so it was left alone. " +
		'Picking a file type with "Convert drawings too" makes it a plain picture.',
};

function explain(reason: UnchangedReason, { type, detail }: Recipe): string {
	if (reason !== "unsupported") return UNCHANGED[reason];
	if (type === "svg") return "This one has too much going on for a drawing. Logos, icons and diagrams work best.";
	if (detail === "size") return "It cannot get that small and still be worth looking at. Allow a bigger file.";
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

/** Someone who wants camera details gone has to hear when they are not, and the other way around. */
export function detailsLeft(now: PictureInfo, { keepMetadata }: Recipe, before = now): string {
	if (now.hasMetadata && !keepMetadata) return "It still has its camera details.";
	return before.hasMetadata && !now.hasMetadata && keepMetadata ? "Its camera details could not be kept." : "";
}

/** Whether a change made now can be taken back, for anyone about to make one. */
export function wayBack({ originals }: ImageStationSettings): string {
	return originals.keep === "never"
		? "Originals are not kept, so this cannot be undone from History."
		: "You can undo it from History.";
}
