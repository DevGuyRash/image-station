/** What people draw on a picture. Every mark can be picked up, changed and drawn again at any size. */
import {
	apply,
	around,
	boxBetween,
	cornersOf,
	grown,
	middleOf,
	pivot,
	spin,
	type Box,
	type Point,
	type Size,
	type Turn,
} from "./geometry";

export type ArrowEnds = "one" | "both" | "none";
export type ShapeKind = "box" | "rounded" | "ellipse";
export type ShapeFill = "outline" | "tint" | "solid" | "spotlight";
export type TextLook = "outline" | "label" | "plain";
export type CoverKind = "solid" | "blur" | "pixelate";

interface Common {
	id: string;
	color: string;
	/** Line width in source pixels. Letters and numbers are a multiple of it. */
	size: number;
}
export type PenMark = Common & { tool: "pen"; marker: boolean; points: readonly Point[] };
export type ArrowMark = Common & { tool: "arrow"; ends: ArrowEnds; from: Point; to: Point };
/** A box between two corners, turned around its own middle by `lean` degrees. */
interface Area {
	from: Point;
	to: Point;
	lean: number;
}
export type ShapeMark = Common & Area & { tool: "shape"; shape: ShapeKind; fill: ShapeFill };
export type CoverMark = Common & Area & { tool: "cover"; how: CoverKind };
export type TextMark = Common & { tool: "text"; look: TextLook; at: Point; text: string; upright: Turn };
export type StepMark = Common & { tool: "step"; at: Point; number: number; upright: Turn };
export type Mark = PenMark | ArrowMark | ShapeMark | CoverMark | TextMark | StepMark;
export type MarkTool = Mark["tool"];

const LETTERS = 6;
const LINE = 1.25;
const font = (size: number) => `600 ${size * LETTERS}px sans-serif`;

let ruler: CanvasRenderingContext2D | null = null;

/** Size of the words before they are turned, with the room a label leaves around them. */
export function textSize({ text, size, look }: Pick<TextMark, "text" | "size" | "look">): Size & { pad: number } {
	ruler ??= createEl("canvas").getContext("2d");
	const lines = text.split("\n");
	const pad = look === "label" ? size * 2 : 0;
	if (ruler) ruler.font = font(size);
	const widest = Math.max(...lines.map((line) => ruler?.measureText(line || " ").width ?? 0));
	return { width: widest + 2 * pad, height: lines.length * size * LETTERS * LINE + 2 * pad, pad };
}

const stepRadius = (size: number) => size * 4;

/** The box around a mark, level with the picture. */
export function boundsOfMark(mark: Mark): Box {
	switch (mark.tool) {
		case "pen":
			return grown(around(mark.points), mark.size / 2);
		case "arrow":
			return grown(boxBetween(mark.from, mark.to), mark.ends === "none" ? mark.size / 2 : mark.size * 1.6);
		case "shape":
			return grown(around(cornersOfArea(mark)), mark.size / 2);
		case "cover":
			return around(cornersOfArea(mark));
		case "step":
			return grown({ ...mark.at, width: 0, height: 0 }, stepRadius(mark.size));
		case "text": {
			const { width, height } = textSize(mark);
			return around(
				cornersOf({ x: 0, y: 0, width, height }).map((corner) => {
					const { x, y } = apply(mark.upright, corner);
					return { x: x + mark.at.x, y: y + mark.at.y };
				}),
			);
		}
	}
}

/** Clockwise from the corner that is top left before it leans. */
export function cornersOfArea({ from, to, lean }: Area): Point[] {
	const box = boxBetween(from, to);
	return cornersOf(box).map((corner) => spin(corner, middleOf(box), lean));
}

/** The same area with one corner pulled to `point` while the opposite one, `fixed`, stays where it is. */
export function stretched<Kind extends Area>(area: Kind, fixed: Point, point: Point, even: boolean): Kind {
	const { lean } = area;
	const level = spin(point, fixed, -lean);
	const far = even ? square(fixed, level) : level;
	const middle = middleOf(boxBetween(fixed, far));
	const placed = spin(middle, fixed, lean);
	const shift = ({ x, y }: Point) => ({ x: x + placed.x - middle.x, y: y + placed.y - middle.y });
	return { ...area, from: shift(fixed), to: shift(far) };
}

/** As wide as it is high. */
export function square(from: Point, to: Point): Point {
	const side = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
	return { x: from.x + (to.x < from.x ? -side : side), y: from.y + (to.y < from.y ? -side : side) };
}

export function moveMark(mark: Mark, by: Point): Mark {
	const shift = ({ x, y }: Point) => ({ x: x + by.x, y: y + by.y });
	if ("points" in mark) return { ...mark, points: mark.points.map(shift) };
	if ("at" in mark) return { ...mark, at: shift(mark.at) };
	return { ...mark, from: shift(mark.from), to: shift(mark.to) };
}

/**
 * Takes a mark along when the picture is straightened. Only words and numbers stay upright. Anything else keeps
 * lying on exactly what it was drawn on: a cover that stayed level would let the ends of a name show again.
 */
export function pivotMark(mark: Mark, degrees: number, size: Size): Mark {
	if ("points" in mark) return { ...mark, points: mark.points.map((point) => pivot(point, degrees, size)) };
	if (mark.tool === "arrow")
		return { ...mark, from: pivot(mark.from, degrees, size), to: pivot(mark.to, degrees, size) };
	const middle = middleOf(boundsOfMark(mark));
	const next = pivot(middle, degrees, size);
	const moved = moveMark(mark, { x: next.x - middle.x, y: next.y - middle.y });
	return "lean" in moved ? { ...moved, lean: moved.lean + degrees } : moved;
}

function toSegment(point: Point, a: Point, b: Point): number {
	const [dx, dy] = [b.x - a.x, b.y - a.y];
	const length = dx * dx + dy * dy;
	const part = length ? Math.min(1, Math.max(0, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length)) : 0;
	return Math.hypot(point.x - a.x - dx * part, point.y - a.y - dy * part);
}

/** Whether a click at `point` means this mark. `slack` is how far off a finger may be. */
export function touches(mark: Mark, point: Point, slack: number): boolean {
	const within = ({ x, y, width, height }: Box) =>
		point.x >= x && point.y >= y && point.x <= x + width && point.y <= y + height;
	if (mark.tool === "pen")
		return mark.points.some(
			(each, index) => toSegment(point, mark.points[index - 1] ?? each, each) <= mark.size / 2 + slack,
		);
	if (mark.tool === "arrow") return toSegment(point, mark.from, mark.to) <= mark.size + slack;
	if (!("lean" in mark)) return within(grown(boundsOfMark(mark), slack));
	const box = boxBetween(mark.from, mark.to);
	const { x, y } = spin(point, middleOf(box), -mark.lean);
	const inside = (by: number) =>
		x >= box.x - by && y >= box.y - by && x <= box.x + box.width + by && y <= box.y + box.height + by;
	const edge = mark.tool === "shape" ? mark.size / 2 : 0;
	// An empty frame is only its edge, so that what is inside it can still be reached.
	return inside(edge + slack) && (mark.tool === "cover" || mark.fill !== "outline" || !inside(-edge - slack));
}

/** Turns the canvas, so that an area can be drawn as if it were level. */
function lean(context: CanvasRenderingContext2D, { from, to, lean: degrees }: Area): void {
	const { x, y } = middleOf(boxBetween(from, to));
	context.translate(x, y);
	context.rotate((degrees * Math.PI) / 180);
	context.translate(-x, -y);
}

export function drawMark(context: CanvasRenderingContext2D, mark: Mark): void {
	context.save();
	context.strokeStyle = mark.color;
	context.fillStyle = mark.color;
	context.lineWidth = mark.size;
	context.lineCap = "round";
	context.lineJoin = "round";
	if (mark.tool === "pen") drawPen(context, mark);
	else if (mark.tool === "arrow") drawArrow(context, mark);
	else if (mark.tool === "shape") drawShape(context, mark);
	else if (mark.tool === "cover") {
		const { x, y, width, height } = boxBetween(mark.from, mark.to);
		lean(context, mark);
		context.fillRect(x, y, width, height);
	} else {
		const [a, b, c, d] = mark.upright;
		context.transform(a, b, c, d, mark.at.x, mark.at.y);
		if (mark.tool === "text") drawText(context, mark);
		else drawStep(context, mark);
	}
	context.restore();
}

function drawPen(context: CanvasRenderingContext2D, { points, marker }: PenMark): void {
	const [first, ...rest] = points;
	if (!first) return;
	if (marker) {
		// Ink that lets the words under it through.
		context.globalAlpha = 0.45;
		context.globalCompositeOperation = "multiply";
	}
	context.beginPath();
	context.moveTo(first.x, first.y);
	// Through the middles between points, which rounds off the corners a pointer leaves.
	rest.forEach((point, index) => {
		const next = rest[index + 1];
		if (next) context.quadraticCurveTo(point.x, point.y, (point.x + next.x) / 2, (point.y + next.y) / 2);
		else context.lineTo(point.x, point.y);
	});
	if (!rest.length) context.lineTo(first.x, first.y);
	context.stroke();
}

function drawArrow(context: CanvasRenderingContext2D, { from, to, size, ends }: ArrowMark): void {
	const angle = Math.atan2(to.y - from.y, to.x - from.x);
	const length = Math.hypot(to.x - from.x, to.y - from.y);
	const head = Math.min(size * 4.5, ends === "both" ? length / 2 : length);
	const neck = (tip: Point, way: number) => ({
		x: tip.x - Math.cos(angle) * way * head * 0.8,
		y: tip.y - Math.sin(angle) * way * head * 0.8,
	});
	const start = ends === "both" ? neck(from, -1) : from;
	const end = ends === "none" ? to : neck(to, 1);
	context.beginPath();
	context.moveTo(start.x, start.y);
	context.lineTo(end.x, end.y);
	context.stroke();
	const tips =
		ends === "none"
			? []
			: ends === "one"
				? [{ tip: to, way: 1 }]
				: [
						{ tip: to, way: 1 },
						{ tip: from, way: -1 },
					];
	for (const { tip, way } of tips) {
		context.beginPath();
		context.moveTo(tip.x, tip.y);
		for (const side of [-0.45, 0.45])
			context.lineTo(tip.x - Math.cos(angle + side) * way * head, tip.y - Math.sin(angle + side) * way * head);
		context.closePath();
		context.fill();
	}
}

function shapePath(context: CanvasRenderingContext2D, { from, to, shape, size }: ShapeMark): void {
	const { x, y, width, height } = boxBetween(from, to);
	if (shape === "ellipse") context.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
	else if (shape === "rounded") roundedPath(context, { x, y, width, height }, size * 4);
	else context.rect(x, y, width, height);
}

/** Darkens `area` except inside the spotlights. Where two of them overlap stays bright too. */
export function drawSpotlights(context: CanvasRenderingContext2D, marks: readonly Mark[], area: Box): void {
	const lit = marks.filter((mark) => mark.tool === "shape" && mark.fill === "spotlight") as ShapeMark[];
	if (!lit.length) return;
	context.save();
	for (const mark of lit) {
		context.beginPath();
		context.rect(area.x, area.y, area.width, area.height);
		// A circle would otherwise be joined to the corner of the area by a line.
		const { x, y, width, height } = boxBetween(mark.from, mark.to);
		const level = context.getTransform();
		lean(context, mark);
		context.moveTo(x + width, y + height / 2);
		shapePath(context, mark);
		context.clip("evenodd");
		context.setTransform(level);
	}
	// Clear parts of the picture stay clear.
	context.globalCompositeOperation = "source-atop";
	context.fillStyle = "rgba(0, 0, 0, 0.6)";
	context.fillRect(area.x, area.y, area.width, area.height);
	context.restore();
}

function drawShape(context: CanvasRenderingContext2D, mark: ShapeMark): void {
	const { shape, fill } = mark;
	if (fill === "spotlight") return;
	lean(context, mark);
	context.beginPath();
	if (shape === "box") context.lineJoin = "miter";
	shapePath(context, mark);
	if (fill !== "outline") {
		context.globalAlpha = fill === "tint" ? 0.25 : 1;
		context.fill();
		context.globalAlpha = 1;
	}
	if (fill !== "solid") context.stroke();
}

export function roundedPath(context: CanvasRenderingContext2D, { x, y, width, height }: Box, radius: number): void {
	const r = Math.min(radius, width / 2, height / 2);
	context.moveTo(x + r, y);
	context.arcTo(x + width, y, x + width, y + height, r);
	context.arcTo(x + width, y + height, x, y + height, r);
	context.arcTo(x, y + height, x, y, r);
	context.arcTo(x, y, x + width, y, r);
	context.closePath();
}

function drawText(context: CanvasRenderingContext2D, mark: TextMark): void {
	const { width, height, pad } = textSize(mark);
	const contrast = isLight(mark.color) ? "#000000" : "#ffffff";
	context.font = font(mark.size);
	context.textBaseline = "middle";
	if (mark.look === "label") {
		context.beginPath();
		roundedPath(context, { x: 0, y: 0, width, height }, mark.size * 2);
		context.fill();
		context.fillStyle = contrast;
	} else {
		// An outline in the opposite tone keeps words readable on any picture.
		context.strokeStyle = contrast;
		context.lineWidth = (mark.size * LETTERS) / 7;
	}
	const step = mark.size * LETTERS * LINE;
	mark.text.split("\n").forEach((line, index) => {
		const y = pad + step * (index + 0.5);
		if (mark.look === "outline") context.strokeText(line, pad, y);
		context.fillText(line, pad, y);
	});
}

function drawStep(context: CanvasRenderingContext2D, { size, color, number }: StepMark): void {
	const radius = stepRadius(size);
	const contrast = isLight(color) ? "#000000" : "#ffffff";
	context.beginPath();
	context.arc(0, 0, radius - size * 0.4, 0, Math.PI * 2);
	context.fill();
	context.strokeStyle = contrast;
	context.lineWidth = size * 0.8;
	context.stroke();
	context.fillStyle = contrast;
	const text = String(number);
	context.font = `700 ${radius * (text.length > 2 ? 0.8 : 1.15)}px sans-serif`;
	context.textAlign = "center";
	context.textBaseline = "middle";
	context.fillText(text, 0, radius * 0.06);
}

export function isLight(hex: string): boolean {
	const value = Number.parseInt(hex.slice(1), 16);
	return ((value >> 16) & 255) * 0.299 + ((value >> 8) & 255) * 0.587 + (value & 255) * 0.114 > 150;
}
