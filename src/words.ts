import type { OptimizeOutcome, Recipe, UnchangedReason } from "./contracts";

const UNCHANGED: Record<UnchangedReason, string> = {
	"already-small": "Already as small as it gets with these choices.",
	animation: "This one moves. Only Smart can shrink animations, and it left this one alone.",
	drawing: 'Drawings (SVG) are left as they are. Turn on "Convert drawings too" to change them.',
	"unsupported-for-method": "This picture cannot be shrunk this way. Try Smart or Convert.",
};

/** Why the engine left a picture alone, and whether it still says where it was taken. */
export function whyUnchanged(
	{ reason, before }: Extract<OptimizeOutcome, { status: "unchanged" }>,
	{ keepMetadata }: Recipe,
): string {
	return UNCHANGED[reason] + (before.hasMetadata && !keepMetadata ? " It still has its camera details." : "");
}
