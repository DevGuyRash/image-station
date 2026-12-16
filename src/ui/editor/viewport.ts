import { apply, around, cornersOf, inverse, type Box, type Point, type Size } from "./geometry";
import type { Frame } from "./painter";
import { viewSize, viewTurn, type EditState } from "./state";

const ROOM = 20;

/** Where the picture lies on the board: how large it is shown, and how far it was moved from the middle. */
export class Viewport {
	/** Board pixels for every picture pixel. */
	scale = 1;
	fitted = true;
	private offset: Point = { x: 0, y: 0 };

	constructor(
		private readonly board: HTMLElement,
		/** What is shown now. */
		private readonly shown: () => { state: EditState; region: Box },
	) {}

	get usable(): boolean {
		return this.board.clientWidth > 2 * ROOM && this.board.clientHeight > 2 * ROOM;
	}

	fit(): void {
		const { width, height } = this.size;
		const room = { width: this.board.clientWidth - 2 * ROOM, height: this.board.clientHeight - 2 * ROOM };
		// An icon would be too small to work on at its real size.
		const enough = Math.max(1, 400 / Math.max(width, height));
		this.fitted = true;
		this.offset = { x: 0, y: 0 };
		this.scale = Math.max(0.001, Math.min(room.width / width, room.height / height, enough));
	}

	/** Keeps whatever is under `at` in place while the scale changes. */
	zoomTo(scale: number, at: Point = this.middle): void {
		const next = Math.min(Math.max(scale, 0.02), 16);
		const ratio = next / this.scale;
		const { middle, offset } = this;
		const from = { x: at.x - middle.x, y: at.y - middle.y };
		this.scale = next;
		this.moveTo({ x: from.x - (from.x - offset.x) * ratio, y: from.y - (from.y - offset.y) * ratio });
	}

	moveBy({ x, y }: Point): void {
		this.moveTo({ x: this.offset.x + x, y: this.offset.y + y });
	}

	toView(point: Point): Point {
		const { state, region } = this.shown();
		const { middle, offset, scale } = this;
		const { x, y } = apply(viewTurn(state), {
			x: point.x - region.x - region.width / 2,
			y: point.y - region.y - region.height / 2,
		});
		return { x: x * scale + middle.x + offset.x, y: y * scale + middle.y + offset.y };
	}

	toPicture(point: Point): Point {
		const { state, region } = this.shown();
		const { middle, offset, scale } = this;
		const { x, y } = apply(inverse(viewTurn(state)), {
			x: (point.x - middle.x - offset.x) / scale,
			y: (point.y - middle.y - offset.y) / scale,
		});
		return { x: x + region.x + region.width / 2, y: y + region.y + region.height / 2 };
	}

	/** Where part of the picture is on the board. */
	place(region: Box): Box {
		return around(cornersOf(region).map((corner) => this.toView(corner)));
	}

	/** The part of the picture on screen, so that a large photo stays sharp and quick when zoomed in. */
	get frame(): Frame | null {
		const { clientWidth: width, clientHeight: height } = this.board;
		const seen = around(cornersOf({ x: 0, y: 0, width, height }).map((corner) => this.toPicture(corner)));
		const { region } = this.shown();
		const left = Math.max(region.x, Math.floor(seen.x));
		const top = Math.max(region.y, Math.floor(seen.y));
		const right = Math.min(region.x + region.width, Math.ceil(seen.x + seen.width));
		const bottom = Math.min(region.y + region.height, Math.ceil(seen.y + seen.height));
		if (right <= left || bottom <= top) return null;
		return {
			region: { x: left, y: top, width: right - left, height: bottom - top },
			scale: Math.min(1, this.scale * (window.devicePixelRatio || 1)),
		};
	}

	private get size(): Size {
		const { state, region } = this.shown();
		return viewSize(state, region);
	}

	private get middle(): Point {
		return { x: this.board.clientWidth / 2, y: this.board.clientHeight / 2 };
	}

	/** Some of the picture always stays in the middle of the board, so it cannot get lost. */
	private moveTo({ x, y }: Point): void {
		const { width, height } = this.size;
		const [right, down] = [(width * this.scale) / 2, (height * this.scale) / 2];
		this.offset = { x: Math.min(Math.max(x, -right), right), y: Math.min(Math.max(y, -down), down) };
		this.fitted = false;
	}
}
