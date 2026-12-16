import { canvasHolds, release } from "../../canvas";
import type { Cut, PictureEngine } from "../../contracts";
import { apply, around, type Box, type Point, type Size } from "./geometry";
import { cornersOfArea, drawMark, drawSpotlights, roundedPath } from "./marks";
import { borderWidth, outputSize, page, PLAIN_TONE, sameTone, viewSize, viewTurn, type EditState } from "./state";

/** Part of the straightened picture, and how many canvas pixels one of its pixels gets. */
export interface Frame {
	region: Box;
	scale: number;
}

/** The photo without marks and border, as the engine returned it. */
interface Layer extends Frame {
	canvas: HTMLCanvasElement;
	look: string;
}

const sameCuts = (a: readonly Cut[], b: readonly Cut[]) => a === b || (!a.length && !b.length);

const TOO_LARGE = "This picture is too large to edit on this device.";

function contextOf(canvas: HTMLCanvasElement, reading = false): CanvasRenderingContext2D {
	const context = canvas.getContext("2d", { willReadFrequently: reading });
	if (!context) throw new Error(TOO_LARGE);
	context.imageSmoothingQuality = "high";
	return context;
}

/** A border or a larger saved size can need more room than the picture did when the editor opened. */
function sized(
	canvas: HTMLCanvasElement,
	state: EditState,
	{ region, scale }: Frame,
	reading = false,
): CanvasRenderingContext2D {
	const size = viewSize(state, region);
	canvas.width = Math.max(1, Math.round(size.width * scale));
	canvas.height = Math.max(1, Math.round(size.height * scale));
	const context = contextOf(canvas, reading);
	if (!canvasHolds(context))
		throw new Error("This is too large for this device. Choose a smaller one under Picture size.");
	return context;
}

/**
 * From pixels of the straightened picture to pixels of a canvas showing `frame`. Stretches by the part of a pixel the
 * canvas was rounded by, or a line along the edge would be half empty.
 */
function place(context: CanvasRenderingContext2D, state: EditState, { region }: Frame): void {
	const [a, b, c, d] = viewTurn(state);
	const { width, height } = context.canvas;
	const size = viewSize(state, region);
	context.setTransform(width / size.width, 0, 0, height / size.height, width / 2, height / 2);
	context.transform(a, b, c, d, 0, 0);
	context.translate(-region.x - region.width / 2, -region.y - region.height / 2);
}

const hiding = ({ marks }: EditState) =>
	marks.flatMap((mark) =>
		mark.tool === "cover" && mark.how !== "solid" ? [{ how: mark.how, corners: cornersOfArea(mark) }] : [],
	);

/** Everything that decides how the photo itself looks, as opposed to which part of it is seen. */
function lookOf(state: EditState): string {
	const { quarterTurns, flipped, tilt, tone, cuts } = state;
	return JSON.stringify([quarterTurns, flipped, tilt, tone, cuts, hiding(state)]);
}

/**
 * Draws a picture with its changes. Light, color and hidden areas are the engine's work and come back a moment later,
 * so the photo is kept as a layer of its own and everything else is drawn over it at once.
 */
export class Painter {
	private layer: Layer | null = null;
	private cutting: { cuts: readonly Cut[]; canvas: Promise<HTMLCanvasElement> } | null = null;
	private source: CanvasImageSource;
	private sourceCuts: readonly Cut[] = [];
	private readonly stopper = new AbortController();
	private working = false;

	constructor(
		private readonly engine: PictureEngine,
		private readonly original: CanvasImageSource,
		readonly size: Size,
	) {
		this.source = original;
	}

	dispose(): void {
		this.stopper.abort();
		this.layer = null;
	}

	/** The untouched picture as pixels, for the engine to look at. */
	pixels(edge = Infinity): { pixels: ImageData; scale: number } {
		const { width, height } = this.size;
		const scale = Math.min(1, edge / Math.max(width, height));
		const canvas = createEl("canvas");
		canvas.width = Math.max(1, Math.round(width * scale));
		canvas.height = Math.max(1, Math.round(height * scale));
		const context = contextOf(canvas, true);
		context.drawImage(this.original, 0, 0, canvas.width, canvas.height);
		return { pixels: context.getImageData(0, 0, canvas.width, canvas.height), scale };
	}

	/**
	 * Draws `frame`, at once or as soon as the photo is ready. Returns false when nothing could be drawn yet. `later`
	 * is called when there is something better to draw, and never more often than the engine can keep up.
	 */
	paint(canvas: HTMLCanvasElement, state: EditState, frame: Frame, cropping: boolean, later: () => void): boolean {
		const look = lookOf(state);
		const fresh = () =>
			this.layer?.look === look &&
			this.layer.scale === frame.scale &&
			JSON.stringify(this.layer.region) === JSON.stringify(frame.region);
		if (!fresh() && this.isPlain(state)) this.layer = { ...this.raw(state, frame), look };
		if (!fresh() && !this.working) {
			this.working = true;
			void this.photo(state, frame)
				.then((layer) => (this.layer = { ...layer, look }))
				.finally(() => (this.working = false))
				.then(later, (error: unknown) => {
					if (!this.stopper.signal.aborted) console.error(error);
				});
		}
		// A layer of the same look from before a zoom is close enough until the sharp one is there.
		if (this.layer?.look !== look) return false;
		this.compose(canvas, state, frame, cropping, this.layer);
		return true;
	}

	/** The finished picture at the size it is saved in. */
	async finished(state: EditState): Promise<HTMLCanvasElement> {
		const whole = page(state);
		const scale = outputSize(state).width / viewSize(state, whole).width;
		const layer = await this.photo(state, { region: state.crop, scale });
		const canvas = createEl("canvas");
		this.compose(canvas, state, { region: whole, scale }, false, layer);
		release(layer.canvas);
		return canvas;
	}

	private isPlain(state: EditState): boolean {
		return sameCuts(state.cuts, this.sourceCuts) && sameTone(state.tone, PLAIN_TONE) && !hiding(state).length;
	}

	private raw(state: EditState, frame: Frame, reading = false): Frame & { canvas: HTMLCanvasElement } {
		const canvas = createEl("canvas");
		const context = sized(canvas, state, frame, reading);
		place(context, state, frame);
		const { width, height } = this.size;
		context.translate(width / 2, height / 2);
		context.rotate((state.tilt * Math.PI) / 180);
		if (state.tilt) {
			// A slanted edge fades out over a pixel, and a crop reaches right up to it. A rim a little wider than the picture
			// keeps that pixel solid.
			const rim = 1.5 / frame.scale;
			context.save();
			context.beginPath();
			context.rect(-width / 2 - rim, -height / 2 - rim, width + 2 * rim, height + 2 * rim);
			context.rect(-width / 2 + rim, -height / 2 + rim, width - 2 * rim, height - 2 * rim);
			context.clip("evenodd");
			context.drawImage(this.source, -width / 2 - rim, -height / 2 - rim, width + 2 * rim, height + 2 * rim);
			context.restore();
		}
		context.drawImage(this.source, -width / 2, -height / 2, width, height);
		return { canvas, ...frame };
	}

	private async photo(state: EditState, frame: Frame): Promise<Frame & { canvas: HTMLCanvasElement }> {
		await this.cut(state.cuts);
		const layer = this.raw(state, frame, true);
		const hidden = hiding(state);
		if (sameTone(state.tone, PLAIN_TONE) && !hidden.length) return layer;
		const { canvas } = layer;
		const context = contextOf(canvas, true);
		const toCanvas = (point: Point): Point => {
			const { region, scale } = frame;
			const { x, y } = apply(viewTurn(state), {
				x: (point.x - region.x - region.width / 2) * scale,
				y: (point.y - region.y - region.height / 2) * scale,
			});
			return { x: x + canvas.width / 2, y: y + canvas.height / 2 };
		};
		const developed = await this.engine.develop(
			context.getImageData(0, 0, canvas.width, canvas.height),
			{
				tone: state.tone,
				hidden: hidden.map(({ how, corners }) => ({ how, ...around(corners.map(toCanvas)) })),
				scale: frame.scale,
			},
			{ signal: this.stopper.signal },
		);
		context.putImageData(developed, 0, 0);
		return layer;
	}

	/** Cuts always start from the untouched picture, at full size, so that edges are as fine as they can be. */
	private async cut(cuts: readonly Cut[]): Promise<void> {
		if (sameCuts(this.sourceCuts, cuts)) return;
		if (cuts.length && this.cutting?.cuts !== cuts) {
			const { signal } = this.stopper;
			this.cutting = {
				cuts,
				canvas: this.engine.cutOut(this.pixels().pixels, [...cuts], { signal }).then((pixels) => {
					const canvas = createEl("canvas");
					canvas.width = pixels.width;
					canvas.height = pixels.height;
					contextOf(canvas).putImageData(pixels, 0, 0);
					return canvas;
				}),
			};
		}
		this.source = cuts.length && this.cutting ? await this.cutting.canvas : this.original;
		this.sourceCuts = cuts;
	}

	private compose(
		canvas: HTMLCanvasElement,
		state: EditState,
		frame: Frame,
		cropping: boolean,
		layer: Frame & { canvas: HTMLCanvasElement },
	): void {
		const context = sized(canvas, state, frame);
		const { crop, backdrop, corners, shadow } = state;
		place(context, state, frame);
		const outline = () => {
			context.beginPath();
			roundedPath(context, crop, corners * Math.min(crop.width, crop.height));
		};
		if (!cropping) {
			if (backdrop) {
				context.fillStyle = backdrop;
				const { x, y, width, height } = frame.region;
				context.fillRect(x, y, width, height);
			}
			const edge = borderWidth(state);
			if (shadow && edge) {
				context.save();
				// Only outside the picture, so that clear parts of it do not turn dark.
				context.beginPath();
				context.rect(crop.x - edge, crop.y - edge, crop.width + 2 * edge, crop.height + 2 * edge);
				roundedPath(context, crop, corners * Math.min(crop.width, crop.height));
				context.clip("evenodd");
				context.shadowColor = "rgba(0, 0, 0, 0.45)";
				context.shadowBlur = edge * 0.6 * frame.scale;
				context.shadowOffsetY = edge * 0.15 * frame.scale;
				context.fillStyle = "#000000";
				outline();
				context.fill();
				context.restore();
			}
			context.save();
			outline();
			context.clip();
		}
		// The layer is already turned, so it goes in between where its corners belong and the way the canvas lies.
		const shown = viewSize(state, layer.region);
		const [a, b, c, d] = viewTurn(state);
		context.translate(layer.region.x + layer.region.width / 2, layer.region.y + layer.region.height / 2);
		context.transform(a, c, b, d, 0, 0);
		context.drawImage(layer.canvas, -shown.width / 2, -shown.height / 2, shown.width, shown.height);
		place(context, state, frame);
		drawSpotlights(context, state.marks, cropping ? frame.region : crop);
		if (!cropping) context.restore();
		place(context, state, frame);
		for (const mark of state.marks) if (mark.tool !== "cover" || mark.how === "solid") drawMark(context, mark);
		context.setTransform(1, 0, 0, 1, 0, 0);
	}
}
