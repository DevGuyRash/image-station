import { apply, boundsOf, boxBetween, inverse, reach, type Box, type Point, type Size } from "./geometry";
import { viewSize, viewTurn, type EditState } from "./state";

function cropped(state: EditState, from: Box, wanted: Box, size: Size): EditState {
	return { ...state, crop: reach(from, wanted, size, state.tilt), outputWidth: null };
}

export function movedCrop(state: EditState, size: Size, by: Point): EditState {
	const { crop, tilt } = state;
	const { x, y, width, height } = boundsOf(size, tilt);
	const to = {
		...crop,
		x: Math.min(Math.max(x, crop.x + by.x), x + width - crop.width),
		y: Math.min(Math.max(y, crop.y + by.y), y + height - crop.height),
	};
	return cropped(state, crop, to, size);
}

/**
 * The crop while `point` is under the pointer. A handle is named by where it lies on screen; without one, a new crop
 * starts at `start`. `ratio` is the shape as seen on screen, 0 for that of the whole picture, or null for any.
 */
export function draggedCrop(
	state: EditState,
	size: Size,
	{ start, handle, ratio }: { start: Point; handle: string | null; ratio: number | null },
	point: Point,
): EditState {
	const { crop, tilt, quarterTurns } = state;
	const bounds = boundsOf(size, tilt);
	const right = bounds.x + bounds.width;
	const bottom = bounds.y + bounds.height;
	const inside = {
		x: Math.min(Math.max(bounds.x, point.x), right),
		y: Math.min(Math.max(bounds.y, point.y), bottom),
	};
	const toward = handle
		? apply(inverse(viewTurn(state)), {
				x: handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0,
				y: handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0,
			})
		: null;
	const anchor = toward
		? { x: toward.x > 0 ? crop.x : crop.x + crop.width, y: toward.y > 0 ? crop.y : crop.y + crop.height }
		: start;
	const from = handle ? crop : { ...start, width: 1, height: 1 };
	// A side handle leaves the other direction alone, or grows it evenly when the shape is fixed.
	const still = { x: toward !== null && !toward.x, y: toward !== null && !toward.y };
	if (ratio === null) {
		const far = { x: still.x ? crop.x : inside.x, y: still.y ? crop.y : inside.y };
		const near = { x: still.x ? crop.x + crop.width : anchor.x, y: still.y ? crop.y + crop.height : anchor.y };
		return cropped(state, from, boxBetween(near, far), size);
	}

	const whole = viewSize(state, size);
	const seen = ratio || whole.width / whole.height;
	const shape = quarterTurns % 2 ? 1 / seen : seen;
	const wide = Math.abs(inside.x - anchor.x);
	const tall = Math.abs(inside.y - anchor.y) * shape;
	const wanted = still.x ? tall : still.y ? wide : Math.max(wide, tall);
	const centre = { x: crop.x + crop.width / 2, y: crop.y + crop.height / 2 };
	const onward = { x: inside.x >= anchor.x, y: inside.y >= anchor.y };
	// Shrink rather than leave the picture.
	const room = {
		x: still.x
			? 2 * Math.min(centre.x - bounds.x, right - centre.x)
			: onward.x
				? right - anchor.x
				: anchor.x - bounds.x,
		y: still.y
			? 2 * Math.min(centre.y - bounds.y, bottom - centre.y)
			: onward.y
				? bottom - anchor.y
				: anchor.y - bounds.y,
	};
	const width = Math.max(1, Math.min(wanted, room.x, room.y * shape));
	const height = width / shape;
	const box = {
		x: still.x ? centre.x - width / 2 : onward.x ? anchor.x : anchor.x - width,
		y: still.y ? centre.y - height / 2 : onward.y ? anchor.y : anchor.y - height,
		width,
		height,
	};
	return cropped(state, from, box, size);
}
