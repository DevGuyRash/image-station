/**
 * The editor never touches pixels until it saves. A picture is its source plus this description, so undo is just
 * going back to an earlier description. Crop and marks are in source pixels and turn along with the picture.
 */
export interface Point {
	x: number;
	y: number;
}

export interface Box extends Point {
	width: number;
	height: number;
}

/** Linear part of a canvas transform: [a, b, c, d]. */
export type Turn = readonly [number, number, number, number];

export type Mark =
	| { tool: "pen"; color: string; size: number; points: Point[] }
	| { tool: "arrow" | "box" | "cover"; color: string; size: number; from: Point; to: Point }
	| { tool: "text"; color: string; size: number; at: Point; text: string; upright: Turn };

export interface EditState {
	quarterTurns: 0 | 1 | 2 | 3;
	flipped: boolean;
	crop: Box;
	/** Each -100 to 100; 0 leaves the picture alone. */
	brightness: number;
	contrast: number;
	saturation: number;
	marks: readonly Mark[];
	/** Saved width in pixels; null keeps the cropped size. */
	outputWidth: number | null;
}

export const IDENTITY: Turn = [1, 0, 0, 1];

export function initialState(width: number, height: number): EditState {
	return {
		quarterTurns: 0,
		flipped: false,
		crop: { x: 0, y: 0, width, height },
		brightness: 0,
		contrast: 0,
		saturation: 0,
		marks: [],
		outputWidth: null,
	};
}

/** Source to view: mirror first, then turn clockwise. */
export function viewTurn({ quarterTurns, flipped }: Pick<EditState, "quarterTurns" | "flipped">): Turn {
	const mirror = flipped ? -1 : 1;
	const turns: Turn[] = [
		[mirror, 0, 0, 1],
		[0, mirror, -1, 0],
		[-mirror, 0, 0, -1],
		[0, -mirror, 1, 0],
	];
	return turns[quarterTurns] ?? IDENTITY;
}

/** Turns here only rotate and mirror, so the inverse is the transpose. */
export function inverse([a, b, c, d]: Turn): Turn {
	return [a, c, b, d];
}

export function apply([a, b, c, d]: Turn, { x, y }: Point): Point {
	return { x: a * x + c * y, y: b * x + d * y };
}

export function viewSize(state: EditState, box: Box): { width: number; height: number } {
	return state.quarterTurns % 2 ? { width: box.height, height: box.width } : { width: box.width, height: box.height };
}

export function outputSize(state: EditState): { width: number; height: number } {
	const size = viewSize(state, state.crop);
	const factor = state.outputWidth === null ? 1 : state.outputWidth / size.width;
	return {
		width: Math.max(1, Math.round(size.width * factor)),
		height: Math.max(1, Math.round(size.height * factor)),
	};
}

/** Turns the view by a quarter clockwise, as seen on screen. */
export function turned(state: EditState): EditState {
	return { ...state, quarterTurns: ((state.quarterTurns + 1) % 4) as EditState["quarterTurns"], outputWidth: null };
}

/** Mirrors what is on screen. On a picture lying on its side that is a vertical flip of the source. */
export function mirrored(state: EditState, axis: "horizontal" | "vertical"): EditState {
	const turns = axis === "horizontal" ? -state.quarterTurns : 2 - state.quarterTurns;
	return { ...state, flipped: !state.flipped, quarterTurns: (((turns % 4) + 4) % 4) as EditState["quarterTurns"] };
}

export function boxBetween(a: Point, b: Point): Box {
	return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

/** Whole pixels, inside the picture, at least one pixel each way. */
export function clampBox(box: Box, width: number, height: number): Box {
	const x = Math.min(Math.max(0, Math.round(box.x)), width - 1);
	const y = Math.min(Math.max(0, Math.round(box.y)), height - 1);
	return {
		x,
		y,
		width: Math.max(1, Math.min(Math.round(box.x + box.width), width) - x),
		height: Math.max(1, Math.min(Math.round(box.y + box.height), height) - y),
	};
}

/** The largest centred box of a given shape (width / height as seen on screen). */
export function shapedCrop(state: EditState, ratio: number, width: number, height: number): Box {
	const shape = state.quarterTurns % 2 ? 1 / ratio : ratio;
	const box = width / height > shape ? { width: height * shape, height } : { width, height: width / shape };
	return clampBox({ x: (width - box.width) / 2, y: (height - box.height) / 2, ...box }, width, height);
}

export function drawMark(context: CanvasRenderingContext2D, mark: Mark): void {
	context.save();
	context.strokeStyle = mark.color;
	context.fillStyle = mark.color;
	context.lineWidth = mark.size;
	context.lineCap = "round";
	context.lineJoin = "round";
	if (mark.tool === "pen") {
		const [first, ...rest] = mark.points;
		if (first) {
			context.beginPath();
			context.moveTo(first.x, first.y);
			for (const point of rest.length ? rest : [first]) context.lineTo(point.x, point.y);
			context.stroke();
		}
	} else if (mark.tool === "text") {
		const [a, b, c, d] = mark.upright;
		context.transform(a, b, c, d, mark.at.x, mark.at.y);
		const size = mark.size * 6;
		context.font = `600 ${size}px sans-serif`;
		context.textBaseline = "top";
		// An outline in the opposite tone keeps words readable on any picture.
		context.strokeStyle = isLight(mark.color) ? "#000000" : "#ffffff";
		context.lineWidth = size / 7;
		mark.text.split("\n").forEach((line, index) => {
			context.strokeText(line, 0, index * size * 1.2);
			context.fillText(line, 0, index * size * 1.2);
		});
	} else {
		const box = boxBetween(mark.from, mark.to);
		if (mark.tool === "cover") context.fillRect(box.x, box.y, box.width, box.height);
		else if (mark.tool === "box") context.strokeRect(box.x, box.y, box.width, box.height);
		else {
			const angle = Math.atan2(mark.to.y - mark.from.y, mark.to.x - mark.from.x);
			const length = Math.hypot(mark.to.x - mark.from.x, mark.to.y - mark.from.y);
			const head = Math.min(mark.size * 4.5, length);
			const neck = { x: mark.to.x - Math.cos(angle) * head * 0.8, y: mark.to.y - Math.sin(angle) * head * 0.8 };
			context.beginPath();
			context.moveTo(mark.from.x, mark.from.y);
			context.lineTo(neck.x, neck.y);
			context.stroke();
			context.beginPath();
			context.moveTo(mark.to.x, mark.to.y);
			for (const side of [-1, 1]) {
				context.lineTo(
					mark.to.x - Math.cos(angle + side * 0.45) * head,
					mark.to.y - Math.sin(angle + side * 0.45) * head,
				);
			}
			context.closePath();
			context.fill();
		}
	}
	context.restore();
}

function isLight(hex: string): boolean {
	const value = Number.parseInt(hex.slice(1), 16);
	return ((value >> 16) & 255) * 0.299 + ((value >> 8) & 255) * 0.587 + (value & 255) * 0.114 > 150;
}

/** Brightness, contrast and saturation in place. Canvas filters are not available on iOS. */
export function adjustPixels(
	pixels: ImageData,
	state: Pick<EditState, "brightness" | "contrast" | "saturation">,
): void {
	if (!state.brightness && !state.contrast && !state.saturation) return;
	const contrast = state.contrast >= 0 ? 1 + state.contrast / 60 : 1 + state.contrast / 125;
	const lift = state.brightness * 1.1;
	const tone = new Uint8ClampedArray(256);
	for (let value = 0; value < 256; value++) tone[value] = (value - 128) * contrast + 128 + lift;
	const saturation = 1 + state.saturation / 100;
	const { data } = pixels;
	for (let i = 0; i < data.length; i += 4) {
		const red = tone[data[i] ?? 0] ?? 0;
		const green = tone[data[i + 1] ?? 0] ?? 0;
		const blue = tone[data[i + 2] ?? 0] ?? 0;
		const grey = red * 0.299 + green * 0.587 + blue * 0.114;
		data[i] = grey + (red - grey) * saturation;
		data[i + 1] = grey + (green - grey) * saturation;
		data[i + 2] = grey + (blue - grey) * saturation;
	}
}

/**
 * Draws one region of the source at `scale`, with every change applied. The editor uses it with the whole picture,
 * saving uses it with the crop, so what is saved is what was shown.
 */
export function render(
	canvas: HTMLCanvasElement,
	source: CanvasImageSource,
	state: EditState,
	region: Box,
	scale: number,
): void {
	const size = viewSize(state, region);
	canvas.width = Math.max(1, Math.round(size.width * scale));
	canvas.height = Math.max(1, Math.round(size.height * scale));
	const context = canvas.getContext("2d", { willReadFrequently: true });
	if (!context) throw new Error("This picture is too large to edit on this device.");
	context.imageSmoothingQuality = "high";
	const [a, b, c, d] = viewTurn(state);
	const place = () => {
		context.setTransform(1, 0, 0, 1, canvas.width / 2, canvas.height / 2);
		context.transform(a, b, c, d, 0, 0);
		context.scale(scale, scale);
		context.translate(-region.x - region.width / 2, -region.y - region.height / 2);
	};
	place();
	context.drawImage(source, 0, 0);
	if (state.brightness || state.contrast || state.saturation) {
		context.setTransform(1, 0, 0, 1, 0, 0);
		const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
		adjustPixels(pixels, state);
		context.putImageData(pixels, 0, 0);
		place();
	}
	for (const mark of state.marks) drawMark(context, mark);
	context.setTransform(1, 0, 0, 1, 0, 0);
}
