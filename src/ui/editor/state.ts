/**
 * The editor never touches pixels until it saves. A picture is its source plus this description, so undo is just
 * going back to an earlier description.
 *
 * Crop and marks are in source pixels of the straightened picture: turned around its middle by `tilt`, where level
 * things are level. Quarter turns and mirroring come after and take everything along.
 */
import type { Cut, Tone } from "../../contracts";
import { clampBox, grown, largestBox, pivot, reach, type Box, type Size, type Turn } from "./geometry";
import { moveMark, pivotMark, type Mark } from "./marks";

export interface EditState {
	quarterTurns: 0 | 1 | 2 | 3;
	flipped: boolean;
	/** Degrees clockwise, -45 to 45. */
	tilt: number;
	crop: Box;
	tone: Tone;
	/** Places made clear, in pixels of the untouched source. */
	cuts: readonly Cut[];
	marks: readonly Mark[];
	/** Colour behind clear areas and in the border; null leaves them clear. */
	backdrop: string | null;
	/** Border on every side, as a part of the longest side of the crop. */
	border: number;
	/** Corner radius, as a part of the shortest side of the crop. */
	corners: number;
	shadow: boolean;
	/** Saved width in pixels, border included; null keeps the size it has. */
	outputWidth: number | null;
}

export const PLAIN_TONE: Tone = {
	brightness: 0,
	contrast: 0,
	highlights: 0,
	shadows: 0,
	saturation: 0,
	warmth: 0,
	tint: 0,
	sharpness: 0,
	sepia: 0,
	invert: false,
};

const TONE_KEYS = Object.keys(PLAIN_TONE) as (keyof Tone)[];

export function sameTone(a: Tone, b: Tone): boolean {
	return TONE_KEYS.every((key) => a[key] === b[key]);
}

export function initialState({ width, height }: Size): EditState {
	return {
		quarterTurns: 0,
		flipped: false,
		tilt: 0,
		crop: { x: 0, y: 0, width, height },
		tone: PLAIN_TONE,
		cuts: [],
		marks: [],
		backdrop: null,
		border: 0,
		corners: 0,
		shadow: false,
		outputWidth: null,
	};
}

// ---------------------------------------------------------------- turning

/** Straightened picture to view: mirror first, then turn clockwise. */
export function viewTurn({ quarterTurns, flipped }: Pick<EditState, "quarterTurns" | "flipped">): Turn {
	const mirror = flipped ? -1 : 1;
	const turns: Turn[] = [
		[mirror, 0, 0, 1],
		[0, mirror, -1, 0],
		[-mirror, 0, 0, -1],
		[0, -mirror, 1, 0],
	];
	return turns[quarterTurns]!;
}

export function viewSize(state: Pick<EditState, "quarterTurns">, box: Size): Size {
	return state.quarterTurns % 2 ? { width: box.height, height: box.width } : { width: box.width, height: box.height };
}

/** Turns the view by quarters clockwise, as seen on screen. */
export function turned(state: EditState, quarters = 1): EditState {
	return { ...state, quarterTurns: ((state.quarterTurns + quarters + 4) % 4) as 0 | 1 | 2 | 3, outputWidth: null };
}

/** Mirrors what is on screen. On a picture lying on its side that is a vertical flip of the source. */
export function mirrored(state: EditState, axis: "horizontal" | "vertical"): EditState {
	const turns = axis === "horizontal" ? -state.quarterTurns : 2 - state.quarterTurns;
	return { ...state, flipped: !state.flipped, quarterTurns: (((turns % 4) + 4) % 4) as 0 | 1 | 2 | 3 };
}

// ---------------------------------------------------------------- straightening

const near = (a: Box, b: Box) =>
	Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.width - b.width) + Math.abs(a.height - b.height) < 4;

/**
 * Straightens the picture. What was cropped stays in the middle and only shrinks where the picture ends; a crop
 * nobody touched stays as large as it can be. Marks follow what they point at and stay level.
 */
export function tilted(state: EditState, tilt: number, size: Size): EditState {
	const by = tilt - state.tilt;
	if (!by) return state;
	const { crop } = state;
	const untouched = largestBox(size, state.tilt, crop.width / crop.height);
	const middle = pivot({ x: crop.x + crop.width / 2, y: crop.y + crop.height / 2 }, by, size);
	const wanted = { ...crop, x: middle.x - crop.width / 2, y: middle.y - crop.height / 2 };
	return {
		...state,
		tilt,
		crop: near(crop, untouched)
			? largestBox(size, tilt, crop.width / crop.height)
			: reach({ ...middle, width: 1, height: 1 }, wanted, size, tilt),
		marks: state.marks.map((mark) => pivotMark(mark, by, size)),
		outputWidth: null,
	};
}

/** A crop of whole pixels. On a level picture its place is whole too, so that nothing is resampled without need. */
export function settled(state: EditState, size: Size): EditState {
	const { crop, tilt } = state;
	if (!tilt) return { ...state, crop: clampBox(crop, size) };
	const whole = (length: number) => Math.max(1, Math.floor(length + 1e-6));
	return { ...state, crop: { ...crop, width: whole(crop.width), height: whole(crop.height) } };
}

/** The largest centred crop of a given shape (width / height as seen on screen). */
export function shapedCrop(state: EditState, ratio: number, size: Size): Box {
	return largestBox(size, state.tilt, state.quarterTurns % 2 ? 1 / ratio : ratio);
}

// ---------------------------------------------------------------- what is saved

export function borderWidth({ crop, border }: EditState): number {
	return Math.round(Math.max(crop.width, crop.height) * border);
}

/** The crop with its border: everything that ends up in the file. */
export function page(state: EditState): Box {
	return grown(state.crop, borderWidth(state));
}

export function outputSize(state: EditState): Size {
	const size = viewSize(state, page(state));
	const factor = state.outputWidth === null ? 1 : state.outputWidth / size.width;
	return {
		width: Math.max(1, Math.round(size.width * factor)),
		height: Math.max(1, Math.round(size.height * factor)),
	};
}

// ---------------------------------------------------------------- marks

export function withMark(state: EditState, mark: Mark): EditState {
	const known = state.marks.some(({ id }) => id === mark.id);
	return {
		...state,
		marks: known ? state.marks.map((each) => (each.id === mark.id ? mark : each)) : [...state.marks, mark],
	};
}

export function withoutMark(state: EditState, id: string): EditState {
	return { ...state, marks: state.marks.filter((mark) => mark.id !== id) };
}

/** A copy of a mark, a little to the side so that both can be seen. */
export function duplicated(mark: Mark, id: string): Mark {
	const by = mark.size * 4;
	return { ...moveMark(mark, { x: by, y: by }), id };
}

/** The number the next step gets: one more than the highest so far. */
export function nextStep(state: EditState): number {
	return (
		state.marks.reduce((highest, mark) => (mark.tool === "step" ? Math.max(highest, mark.number) : highest), 0) + 1
	);
}
