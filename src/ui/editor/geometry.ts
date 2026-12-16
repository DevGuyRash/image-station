/** Points, boxes and turns. Knows nothing about what is edited. */
import type { PixelBox } from "../../contracts";

export interface Point {
	x: number;
	y: number;
}

export type Box = PixelBox;

export interface Size {
	width: number;
	height: number;
}

/** Linear part of a canvas transform: [a, b, c, d]. */
export type Turn = readonly [number, number, number, number];

export const IDENTITY: Turn = [1, 0, 0, 1];

/** Turns here only rotate and mirror, so the inverse is the transpose. */
export function inverse([a, b, c, d]: Turn): Turn {
	return [a, c, b, d];
}

export function apply([a, b, c, d]: Turn, { x, y }: Point): Point {
	return { x: a * x + c * y, y: b * x + d * y };
}

export function rotation(degrees: number): Turn {
	const angle = (degrees * Math.PI) / 180;
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	return [cos, sin, -sin, cos];
}

export function spin(point: Point, middle: Point, degrees: number): Point {
	if (!degrees) return point;
	const turned = apply(rotation(degrees), { x: point.x - middle.x, y: point.y - middle.y });
	return { x: turned.x + middle.x, y: turned.y + middle.y };
}

/** Turns a point around the middle of the picture. */
export function pivot(point: Point, degrees: number, { width, height }: Size): Point {
	return spin(point, { x: width / 2, y: height / 2 }, degrees);
}

export function middleOf({ x, y, width, height }: Box): Point {
	return { x: x + width / 2, y: y + height / 2 };
}

export function boxBetween(a: Point, b: Point): Box {
	return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function cornersOf({ x, y, width, height }: Box): Point[] {
	return [
		{ x, y },
		{ x: x + width, y },
		{ x: x + width, y: y + height },
		{ x, y: y + height },
	];
}

/** The smallest level box around some points. */
export function around(points: readonly Point[]): Box {
	const xs = points.map(({ x }) => x);
	const ys = points.map(({ y }) => y);
	return boxBetween({ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) });
}

export function grown({ x, y, width, height }: Box, by: number): Box {
	return { x: x - by, y: y - by, width: width + 2 * by, height: height + 2 * by };
}

/** Whole pixels, inside the picture, at least one pixel each way. */
export function clampBox(box: Box, { width, height }: Size): Box {
	const x = Math.min(Math.max(0, Math.round(box.x)), width - 1);
	const y = Math.min(Math.max(0, Math.round(box.y)), height - 1);
	return {
		x,
		y,
		width: Math.max(1, Math.min(Math.round(box.x + box.width), width) - x),
		height: Math.max(1, Math.min(Math.round(box.y + box.height), height) - y),
	};
}

/** Everything there is to see of the straightened picture, empty corners included. */
export function boundsOf(size: Size, tilt: number): Box {
	const whole = { x: 0, y: 0, ...size };
	return tilt ? around(cornersOf(whole).map((corner) => pivot(corner, tilt, size))) : whole;
}

/** Whether a box has picture under all of it. Its corners decide, because the picture has straight sides. */
function covered(box: Box, size: Size, tilt: number): boolean {
	return cornersOf(box).every((corner) => {
		const { x, y } = pivot(corner, -tilt, size);
		return x > -0.01 && y > -0.01 && x < size.width + 0.01 && y < size.height + 0.01;
	});
}

/** As far from `start`, a box with picture under it, toward `wanted` as the edge of the picture allows. */
export function reach(start: Box, wanted: Box, size: Size, tilt: number): Box {
	if (!tilt) return clampBox(wanted, size);
	const between = (part: number): Box => ({
		x: start.x + (wanted.x - start.x) * part,
		y: start.y + (wanted.y - start.y) * part,
		width: Math.max(1, start.width + (wanted.width - start.width) * part),
		height: Math.max(1, start.height + (wanted.height - start.height) * part),
	});
	if (covered(between(1), size, tilt)) return between(1);
	let low = 0;
	let high = 1;
	for (let step = 0; step < 20; step++) {
		const middle = (low + high) / 2;
		if (covered(between(middle), size, tilt)) low = middle;
		else high = middle;
	}
	return between(low);
}

/** The largest centred box of a given shape (width / height, before quarter turns) with picture under all of it. */
export function largestBox(size: Size, tilt: number, shape: number): Box {
	const angle = (Math.abs(tilt) * Math.PI) / 180;
	const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
	const width = Math.min(size.width / (cos + sin / shape), size.height / (sin + cos / shape));
	const height = width / shape;
	const box = { x: (size.width - width) / 2, y: (size.height - height) / 2, width, height };
	return tilt ? box : clampBox(box, size);
}
