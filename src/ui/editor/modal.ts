import { Modal, Notice, setIcon, type TFile } from "obsidian";
import type { Tone } from "../../contracts";
import type ImageStation from "../../main";
import { icon, redraw, tip } from "../controls";
import { confirm } from "../dialogs";
import { errorText } from "../format";
import {
	apply,
	around,
	boundsOf,
	boxBetween,
	cornersOf,
	inverse,
	pivot,
	reach,
	type Box,
	type Point,
	type Size,
} from "./geometry";
import { draggedCrop, movedCrop } from "./crop";
import { boundsOfMark, moveMark, textSize, touches, type Mark, type TextMark } from "./marks";
import { Painter, type Frame } from "./painter";
import { markSize, renderPanel, type Desk } from "./panel";
import { SaveBar } from "./save-bar";
import {
	duplicated,
	initialState,
	nextStep,
	page,
	settled,
	viewSize,
	viewTurn,
	withMark,
	withoutMark,
	type EditState,
} from "./state";
import { COLORS, CROPS, isDrawing, TOOLS, type Style, type Tool } from "./tools";

const CROP_HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
const CORNER_HANDLES = ["nw", "ne", "se", "sw"] as const;
type Corner = (typeof CORNER_HANDLES)[number];
const ROOM = 20;

/** Kept while Obsidian runs, so that a series of pictures is marked the same way. */
let lastStyle: Style = {
	color: COLORS[0]![0],
	thickness: 3,
	marker: false,
	ends: "one",
	shape: "box",
	fill: "outline",
	look: "outline",
	how: "solid",
};

/** Opens the editor, or says why this picture cannot be edited. */
export async function openEditor(plugin: ImageStation, file: TFile): Promise<void> {
	try {
		const bytes = await plugin.app.vault.readBinary(file);
		const info = await plugin.engine.inspect(bytes.slice(0), file.name);
		if (info.animated) {
			new Notice("This picture moves. Editing would freeze it on one frame, so it is left alone.");
			return;
		}
		const drawable = ["png", "jpeg", "webp", "avif", "gif", "bmp", "ico", "svg"].includes(info.kind);
		const blob = drawable
			? new Blob([bytes], { type: info.kind === "svg" ? "image/svg+xml" : "" })
			: await plugin.engine.preview(bytes.slice(0), file.name, 16_384);
		const url = URL.createObjectURL(blob);
		const image = createEl("img");
		image.src = url;
		try {
			await image.decode();
		} finally {
			URL.revokeObjectURL(url);
		}
		new EditorModal(plugin, file, image, info.kind === "svg", bytes).open();
	} catch (error) {
		new Notice(errorText(error), 10_000);
	}
}

/** What a drag does: shows the result so far, then says what it comes to. Null when it comes to nothing. */
interface Drag {
	move(event: PointerEvent): void;
	end(event: PointerEvent, moved: boolean): void;
	cancel(): void;
}

class EditorModal extends Modal {
	private readonly size: Size;
	private readonly painter: Painter;
	private state: EditState;
	private past: EditState[] = [];
	private future: EditState[] = [];
	private tool: Tool = "crop";
	private style: Style = lastStyle;
	private selectedId: string | null = null;
	private cropShape = "any";
	private cutTolerance = 25;
	private cutConnected = true;
	private comparing = false;

	private rail!: HTMLElement;
	private board!: HTMLElement;
	private paper!: HTMLElement;
	private canvas!: HTMLCanvasElement;
	private cropBox!: HTMLElement;
	private markBox!: HTMLElement;
	private message!: HTMLElement;
	private zoomLabel!: HTMLButtonElement;
	private undoButton!: HTMLButtonElement;
	private redoButton!: HTMLButtonElement;
	private panel!: HTMLElement;
	private saveBar!: SaveBar;
	private observer: ResizeObserver | null = null;

	/** View: board pixels per picture pixel, and how far the middle has been moved. */
	private scale = 1;
	private offset: Point = { x: 0, y: 0 };
	private fitted = true;
	private painting = 0;
	private pointers = new Map<number, Point>();
	private drag: Drag | null = null;
	private spaceHeld = false;
	private typing: { finish(keep: boolean): void } | null = null;

	private nextId = 1;
	private leaving = false;

	constructor(
		private readonly plugin: ImageStation,
		private readonly file: TFile,
		source: HTMLImageElement,
		private readonly vector: boolean,
		private readonly opened: ArrayBuffer,
	) {
		super(plugin.app);
		this.size = { width: source.naturalWidth || 1200, height: source.naturalHeight || 800 };
		this.state = initialState(this.size);
		this.painter = new Painter(plugin.engine, source, this.size);
		this.modalEl.addClass("ims-wide-modal", "ims-editor");
		this.setTitle(`Edit ${file.name}`);
	}

	override onOpen(): void {
		const { contentEl } = this;
		this.renderBar(contentEl.createDiv({ cls: "ims-editor-bar" }));
		const desk = contentEl.createDiv({ cls: "ims-editor-desk" });
		this.rail = desk.createDiv({
			cls: "ims-editor-rail",
			attr: { role: "toolbar", "aria-label": "Editing tools", "aria-orientation": "vertical" },
		});
		this.board = desk.createDiv({ cls: "ims-editor-board", attr: { tabindex: "-1" } });
		this.paper = this.board.createDiv({ cls: "ims-editor-paper" });
		this.canvas = this.board.createEl("canvas", { cls: "ims-editor-canvas" });
		this.cropBox = this.board.createDiv({ cls: "ims-crop" });
		for (const handle of CROP_HANDLES)
			this.cropBox.createDiv({ cls: `ims-crop-handle is-${handle}`, attr: { "data-handle": handle } });
		this.markBox = this.board.createDiv({ cls: "ims-mark-box ims-hidden" });
		this.message = this.board.createDiv({ cls: "ims-editor-message ims-hidden", attr: { role: "status" } });
		this.panel = desk.createDiv({ cls: "ims-editor-panel" });
		const { plugin, painter, file, vector, opened } = this;
		const source = { file, vector, bytes: opened.byteLength };
		this.saveBar = new SaveBar(
			contentEl.createDiv({ cls: "ims-editor-footer" }),
			plugin,
			painter,
			source,
			(asCopy) => void this.save(asCopy),
		);

		this.board.addEventListener("pointerdown", (event) => this.onPointerDown(event));
		this.board.addEventListener("dblclick", (event) => this.onDoubleClick(event));
		this.board.addEventListener(
			"wheel",
			(event) => {
				event.preventDefault();
				this.zoomTo(this.scale * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)), this.onBoard(event));
			},
			{ passive: false },
		);
		this.observer = new ResizeObserver(() => {
			if (this.fitted) this.fit();
			else this.repaint();
		});
		this.observer.observe(this.board);
		this.registerKeys();
		this.renderRail();
		this.refresh();
		this.board.focus();
	}

	override close(): void {
		if (this.typing) {
			this.typing.finish(false);
			return;
		}
		if (this.leaving || !this.past.length) {
			super.close();
			return;
		}
		void confirm(this.app, {
			title: "Leave without saving?",
			detail: "Your changes to this picture will be lost.",
			action: "Leave",
			destructive: true,
		}).then((leave) => {
			if (!leave) return;
			this.leaving = true;
			super.close();
		});
	}

	override onClose(): void {
		this.observer?.disconnect();
		window.cancelAnimationFrame(this.painting);
		this.saveBar.dispose();
		this.painter.dispose();
	}

	// ------------------------------------------------------------ changes

	private commit(next: EditState, from = this.state): void {
		this.state = settled(next, this.size);
		this.past.push(from);
		this.future = [];
		this.refresh();
	}

	private show(next: EditState): void {
		this.state = next;
		this.repaint();
	}

	private step(from: EditState[], to: EditState[]): void {
		const state = from.pop();
		if (!state) return;
		to.push(this.state);
		this.state = state;
		this.refresh();
	}

	/** Everything that depends on the picture's state, after a finished change. */
	private refresh(): void {
		if (!this.selected) this.selectedId = null;
		this.undoButton.disabled = !this.past.length;
		this.redoButton.disabled = !this.future.length;
		this.renderPanel();
		if (this.fitted) this.fit();
		else this.repaint();
		this.saveBar.update(this.state, this.past.length > 0);
	}

	private get selected(): Mark | null {
		return this.state.marks.find(({ id }) => id === this.selectedId) ?? null;
	}

	private select(id: string | null): void {
		if (this.selectedId === id) return;
		this.selectedId = id;
		this.renderPanel();
		this.repaint();
	}

	private choose(tool: Tool): void {
		this.typing?.finish(true);
		this.tool = tool;
		this.selectedId = null;
		this.showTool();
		this.renderPanel();
		if (this.fitted) this.fit();
		else this.repaint();
	}

	private restyle(change: Partial<Style>): void {
		this.style = lastStyle = { ...this.style, ...change };
		const { selected } = this;
		if (!selected) {
			this.renderPanel();
			return;
		}
		const { thickness, ...look } = change;
		const known = Object.fromEntries(Object.entries(look).filter(([key]) => key in selected));
		const size = thickness === undefined ? selected.size : markSize(thickness, this.size);
		this.commit(withMark(this.state, { ...selected, ...known, size } as Mark));
	}

	private remove(): void {
		if (this.selectedId) this.commit(withoutMark(this.state, this.selectedId));
	}

	private duplicate(): void {
		const { selected } = this;
		if (!selected) return;
		const copy = duplicated(selected, this.newId());
		this.selectedId = copy.id;
		this.commit(withMark(this.state, copy));
	}

	private toFront(): void {
		const { selected } = this;
		if (selected) this.commit(withMark(withoutMark(this.state, selected.id), selected));
	}

	private newId(): string {
		return `mark-${this.nextId++}`;
	}

	/** Runs something that needs the engine, with a word on the picture meanwhile. */
	private async wait(text: string, work: () => Promise<void>): Promise<void> {
		this.say(text);
		try {
			await work();
		} catch (error) {
			if (!this.leaving) new Notice(errorText(error), 10_000);
		} finally {
			this.say("");
		}
	}

	private say(text: string): void {
		this.message.setText(text);
		this.message.toggleClass("ims-hidden", !text);
	}

	private improve(): Promise<void> {
		return this.wait("Looking at the picture", async () => {
			const tone = await this.plugin.engine.suggestTone(this.painter.pixels(1200).pixels);
			this.commit({ ...this.state, tone });
		});
	}

	private trim(): Promise<void> {
		return this.wait("Looking for the edges", async () => {
			const { pixels, scale } = this.painter.pixels();
			const found = await this.plugin.engine.contentBox(pixels);
			if (found.width === pixels.width && found.height === pixels.height) {
				new Notice("There is no even border around this picture.");
				return;
			}
			const box = around(cornersOf(found).map(({ x, y }) => ({ x: x / scale, y: y / scale })));
			this.cropShape = "any";
			this.commit({
				...this.state,
				crop: reach(middleOf(box), box, this.size, this.state.tilt),
				outputWidth: null,
			});
		});
	}

	// ------------------------------------------------------------ view

	/** While cropping, the whole picture is shown with the crop on top; otherwise only what will be saved. */
	private get region(): Box {
		return this.tool === "crop" && !this.comparing ? boundsOf(this.size, this.state.tilt) : page(this.state);
	}

	private fit(): void {
		const { width, height } = viewSize(this.state, this.region);
		const room = { width: this.board.clientWidth - 2 * ROOM, height: this.board.clientHeight - 2 * ROOM };
		this.fitted = true;
		this.offset = { x: 0, y: 0 };
		// An icon would be too small to work on at its real size.
		const enough = Math.max(1, 400 / Math.max(width, height));
		this.scale = Math.max(0.001, Math.min(room.width / width, room.height / height, enough));
		this.repaint();
	}

	/** Keeps whatever is under `at` in place while the scale changes. */
	private zoomTo(scale: number, at: Point = this.middle): void {
		const next = Math.min(Math.max(scale, 0.02), 16);
		const ratio = next / this.scale;
		const from = { x: at.x - this.middle.x, y: at.y - this.middle.y };
		this.offset = { x: from.x - (from.x - this.offset.x) * ratio, y: from.y - (from.y - this.offset.y) * ratio };
		this.scale = next;
		this.fitted = false;
		this.repaint();
	}

	private get middle(): Point {
		return { x: this.board.clientWidth / 2, y: this.board.clientHeight / 2 };
	}

	private toView(point: Point): Point {
		const { region, middle, offset, scale } = this;
		const { x, y } = apply(viewTurn(this.state), {
			x: point.x - region.x - region.width / 2,
			y: point.y - region.y - region.height / 2,
		});
		return { x: x * scale + middle.x + offset.x, y: y * scale + middle.y + offset.y };
	}

	private toPicture(point: Point): Point {
		const { region, middle, offset, scale } = this;
		const { x, y } = apply(inverse(viewTurn(this.state)), {
			x: (point.x - middle.x - offset.x) / scale,
			y: (point.y - middle.y - offset.y) / scale,
		});
		return { x: x + region.x + region.width / 2, y: y + region.y + region.height / 2 };
	}

	private onBoard(event: MouseEvent): Point {
		const bounds = this.board.getBoundingClientRect();
		return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
	}

	/** The part of the picture on screen, so that a large photo stays sharp and quick when zoomed in. */
	private get frame(): Frame | null {
		const { clientWidth: width, clientHeight: height } = this.board;
		const seen = around(cornersOf({ x: 0, y: 0, width, height }).map((corner) => this.toPicture(corner)));
		const { region } = this;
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

	private repaint(): void {
		window.cancelAnimationFrame(this.painting);
		this.painting = window.requestAnimationFrame(() => {
			if (this.board.clientWidth < 2 * ROOM || this.board.clientHeight < 2 * ROOM) return;
			const { frame } = this;
			const state = this.comparing ? this.untouched : this.state;
			this.canvas.toggleClass("ims-hidden", !frame);
			const cropping = this.tool === "crop" && !this.comparing;
			if (frame && this.painter.paint(this.canvas, state, frame, cropping, () => this.repaint()))
				this.put(this.canvas, frame.region);
			this.put(this.paper, this.region);
			this.canvas.toggleClass("is-magnified", this.scale >= 3);
			this.cropBox.toggleClass("ims-hidden", !cropping);
			if (cropping) this.put(this.cropBox, this.state.crop);
			this.paintSelection();
			this.zoomLabel.setText(`${Math.round(this.scale * 100)}%`);
		});
	}

	/** Same crop, nothing else: what the picture looked like before. */
	private get untouched(): EditState {
		const { quarterTurns, flipped, tilt, crop, border, outputWidth } = this.state;
		return { ...initialState(this.size), quarterTurns, flipped, tilt, crop, border, outputWidth };
	}

	private put(element: HTMLElement, region: Box): void {
		const box = around(cornersOf(region).map((corner) => this.toView(corner)));
		element.setCssProps({
			"--ims-left": `${box.x}px`,
			"--ims-top": `${box.y}px`,
			"--ims-width": `${box.width}px`,
			"--ims-height": `${box.height}px`,
		});
	}

	/** Handles are named by where they are in the picture, whatever way it lies, so a drag can be read in its terms. */
	private paintSelection(): void {
		const { selected } = this;
		this.markBox.toggleClass("ims-hidden", !selected || this.comparing);
		if (!selected) return;
		const bounds = boundsOfMark(selected);
		this.put(this.markBox, bounds);
		const origin = around(cornersOf(bounds).map((corner) => this.toView(corner)));
		const handles: [string, Point][] =
			selected.tool === "arrow"
				? [
						["from", selected.from],
						["to", selected.to],
					]
				: selected.tool === "shape" || selected.tool === "cover"
					? CORNER_HANDLES.map((name) => [name, cornerOf(boxBetween(selected.from, selected.to), name)])
					: [];
		while (this.markBox.childElementCount > handles.length) this.markBox.lastElementChild?.remove();
		handles.forEach(([name, at], index) => {
			const element =
				(this.markBox.children[index] as HTMLElement | undefined) ?? this.markBox.createDiv("ims-mark-handle");
			const { x, y } = this.toView(at);
			element.setAttribute("data-handle", name);
			element.setCssProps({ "--ims-left": `${x - origin.x}px`, "--ims-top": `${y - origin.y}px` });
		});
	}

	// ------------------------------------------------------------ pointer

	private onPointerDown(event: PointerEvent): void {
		if (event.target instanceof HTMLTextAreaElement) return;
		const at = this.onBoard(event);
		this.pointers.set(event.pointerId, at);
		const middleButton = event.button === 1;
		if (event.button !== 0 && !middleButton) return;
		event.preventDefault();
		// So that keys mean tools and marks again after a number was typed.
		this.board.focus({ preventScroll: true });
		this.typing?.finish(true);
		if (this.pointers.size === 2) {
			// A second finger means zooming, not a line across the picture.
			this.drag?.cancel();
			this.drag = this.pinch();
		} else if (this.pointers.size === 1)
			this.drag = middleButton || this.spaceHeld ? this.pan(at) : this.startDrag(event, at);
		else return;
		if (this.pointers.size > 1) return;

		const start = { x: event.clientX, y: event.clientY };
		let moved = false;
		const move = (next: PointerEvent) => {
			this.pointers.set(next.pointerId, this.onBoard(next));
			moved ||= Math.hypot(next.clientX - start.x, next.clientY - start.y) > 3;
			if (moved) this.drag?.move(next);
		};
		const end = (last: PointerEvent) => {
			this.pointers.delete(last.pointerId);
			if (this.pointers.size) return;
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", end);
			window.removeEventListener("pointercancel", end);
			const { drag } = this;
			this.drag = null;
			if (last.type === "pointercancel") drag?.cancel();
			else drag?.end(last, moved);
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", end);
		window.addEventListener("pointercancel", end);
	}

	private startDrag(event: PointerEvent, at: Point): Drag | null {
		const point = this.toPicture(at);
		const handle = (event.target as HTMLElement).getAttribute("data-handle");
		const { selected, tool } = this;
		if (tool === "crop") return this.dragCrop(event, point, handle);
		if (selected && handle) return this.dragHandle(selected, handle);
		const slack = (event.pointerType === "touch" ? 14 : 5) / this.scale;
		if (selected && touches(selected, point, slack)) return this.dragMark(selected, point);
		if (tool === "move") {
			const found = [...this.state.marks].reverse().find((mark) => touches(mark, point, slack));
			this.select(found?.id ?? null);
			return found ? this.dragMark(found, point) : this.pan(at);
		}
		if (tool === "background") return click(() => this.cutAt(point));
		if (!isDrawing(tool)) return this.pan(at);
		this.select(null);
		const common = { id: this.newId(), color: this.style.color, size: markSize(this.style.thickness, this.size) };
		const upright = inverse(viewTurn(this.state));
		if (tool === "text")
			return click(() => this.write({ ...common, tool, look: this.style.look, at: point, text: "", upright }));
		if (tool === "step")
			return click(() => {
				this.commit(
					withMark(this.state, { ...common, tool, at: point, number: nextStep(this.state), upright }),
				);
			});
		return this.draw(point, (to, points, straight): Mark => {
			const { marker, ends, shape, fill, how } = this.style;
			switch (tool) {
				case "pen":
					return {
						...common,
						size: common.size * (marker ? 4 : 1),
						tool,
						marker,
						points: straight ? [point, level(point, to)] : points,
					};
				case "arrow":
					return { ...common, tool, ends, from: point, to: straight ? level(point, to) : to };
				case "shape":
					return { ...common, tool, shape, fill, from: point, to: straight ? square(point, to) : to };
				case "cover":
					return { ...common, tool, how, from: point, to };
			}
		});
	}

	/** Draws something new between where the drag began and where it is. */
	private draw(start: Point, make: (to: Point, points: Point[], straight: boolean) => Mark): Drag {
		const before = this.state;
		const points = [start];
		const next = (event: PointerEvent) => {
			const to = this.toPicture(this.onBoard(event));
			points.push(to);
			return withMark(before, make(to, [...points], event.shiftKey));
		};
		return {
			move: (event) => this.show(next(event)),
			end: (event, moved) => {
				if (!moved) return;
				const state = next(event);
				const mark = state.marks[state.marks.length - 1];
				// A pen goes on drawing. Anything else is likely to need a nudge.
				if (mark && mark.tool !== "pen") this.selectedId = mark.id;
				this.commit(state, before);
			},
			cancel: () => this.show(before),
		};
	}

	private change(make: (point: Point, event: PointerEvent) => EditState): Drag {
		const before = this.state;
		const next = (event: PointerEvent) => make(this.toPicture(this.onBoard(event)), event);
		return {
			move: (event) => this.show(next(event)),
			end: (event, moved) => moved && this.commit(next(event), before),
			cancel: () => this.show(before),
		};
	}

	private dragMark(mark: Mark, start: Point): Drag {
		const before = this.state;
		return this.change(({ x, y }) => withMark(before, moveMark(mark, { x: x - start.x, y: y - start.y })));
	}

	private dragHandle(mark: Mark, handle: string): Drag | null {
		const before = this.state;
		if (mark.tool === "arrow")
			return this.change((point, { shiftKey }) => {
				const other = handle === "from" ? mark.to : mark.from;
				return withMark(before, { ...mark, [handle]: shiftKey ? level(other, point) : point });
			});
		if (mark.tool !== "shape" && mark.tool !== "cover") return null;
		const opposite = ({ nw: "se", ne: "sw", se: "nw", sw: "ne" } as const)[handle as Corner];
		const from = cornerOf(boxBetween(mark.from, mark.to), opposite);
		return this.change((point, { shiftKey }) =>
			withMark(before, { ...mark, from, to: shiftKey && mark.tool === "shape" ? square(from, point) : point }),
		);
	}

	private pan(at: Point): Drag {
		const start = { x: at.x - this.offset.x, y: at.y - this.offset.y };
		return {
			move: (event) => {
				const { x, y } = this.onBoard(event);
				this.offset = { x: x - start.x, y: y - start.y };
				this.fitted = false;
				this.repaint();
			},
			end: () => undefined,
			cancel: () => undefined,
		};
	}

	private pinch(): Drag {
		const read = () => {
			const [a, b] = [...this.pointers.values()] as [Point, Point];
			return { at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, apart: Math.hypot(a.x - b.x, a.y - b.y) };
		};
		let last = read();
		return {
			move: () => {
				if (this.pointers.size !== 2) return;
				const next = read();
				this.offset = {
					x: this.offset.x + next.at.x - last.at.x,
					y: this.offset.y + next.at.y - last.at.y,
				};
				this.zoomTo((this.scale * next.apart) / Math.max(1, last.apart), next.at);
				last = next;
			},
			end: () => undefined,
			cancel: () => undefined,
		};
	}

	/** Dragging a handle resizes the crop, inside it moves the crop, and outside it starts a new one. */
	private dragCrop(event: PointerEvent, start: Point, handle: string | null): Drag {
		const before = this.state;
		if (!handle && this.cropBox.contains(event.target as Node))
			return this.change(({ x, y }) => movedCrop(before, this.size, { x: x - start.x, y: y - start.y }));
		const { ratio } = CROPS.find(({ value }) => value === this.cropShape)!;
		return this.change((point) => draggedCrop(before, this.size, { start, handle, ratio }, point));
	}

	private cutAt(point: Point): void {
		const { x, y } = pivot(point, -this.state.tilt, this.size);
		if (x < 0 || y < 0 || x >= this.size.width || y >= this.size.height) return;
		const cut = { x: Math.floor(x), y: Math.floor(y), tolerance: this.cutTolerance, connected: this.cutConnected };
		this.commit({ ...this.state, cuts: [...this.state.cuts, cut] });
	}

	// ------------------------------------------------------------ text

	private onDoubleClick(event: MouseEvent): void {
		const point = this.toPicture(this.onBoard(event));
		const found = [...this.state.marks]
			.reverse()
			.find((mark) => mark.tool === "text" && touches(mark, point, 4 / this.scale));
		if (found?.tool === "text") this.write(found);
	}

	/** Typing happens right on the picture, in the place and size the words will have. */
	private write(mark: TextMark): void {
		this.typing?.finish(true);
		const before = this.state;
		this.selectedId = null;
		this.show(withoutMark(before, mark.id));
		const area = this.board.createEl("textarea", {
			cls: "ims-editor-text",
			attr: { "aria-label": "Text on the picture", rows: "1", spellcheck: "false", placeholder: "Type here" },
		});
		area.value = mark.text;
		const place = () => {
			const at = this.toView(mark.at);
			const { width, height } = textSize({ ...mark, text: area.value || "Type here" });
			const pad = textSize({ ...mark, text: "" }).pad;
			area.setCssProps({
				"--ims-left": `${at.x}px`,
				"--ims-top": `${at.y}px`,
				"--ims-width": `${(width + mark.size * 4) * this.scale}px`,
				"--ims-height": `${height * this.scale}px`,
				"--ims-pad": `${pad * this.scale}px`,
				"--ims-letters": `${Math.max(mark.size * 6 * this.scale, 1)}px`,
				"--ims-swatch": mark.color,
			});
		};
		area.setAttribute("data-look", mark.look);
		const finish = (keep: boolean) => {
			if (this.typing !== typing) return;
			this.typing = null;
			const text = area.value.trimEnd();
			area.remove();
			if (!keep || text === mark.text) {
				this.show(before);
				return;
			}
			if (text.trim()) this.selectedId = mark.id;
			this.commit(text.trim() ? withMark(before, { ...mark, text }) : withoutMark(before, mark.id), before);
		};
		const typing = { finish };
		this.typing = typing;
		area.addEventListener("input", place);
		area.addEventListener("blur", () => finish(true));
		area.addEventListener("keydown", (event) => {
			if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) finish(true);
			event.stopPropagation();
		});
		place();
		window.setTimeout(() => area.focus());
	}

	// ------------------------------------------------------------ keys

	private registerKeys(): void {
		const unlessTyping = (action: () => void) => (event: KeyboardEvent) => {
			const { activeElement } = this.board.doc;
			if (activeElement?.matches("input, textarea, select")) return undefined;
			event.preventDefault();
			action();
			return false;
		};
		this.scope.register(
			["Mod"],
			"z",
			unlessTyping(() => this.step(this.past, this.future)),
		);
		this.scope.register(
			["Mod", "Shift"],
			"z",
			unlessTyping(() => this.step(this.future, this.past)),
		);
		this.scope.register(
			["Mod"],
			"y",
			unlessTyping(() => this.step(this.future, this.past)),
		);
		this.scope.register(
			["Mod"],
			"d",
			unlessTyping(() => this.duplicate()),
		);
		this.scope.register(
			["Mod"],
			"0",
			unlessTyping(() => this.fit()),
		);
		for (const key of ["Delete", "Backspace"])
			this.scope.register(
				[],
				key,
				unlessTyping(() => this.remove()),
			);
		for (const { tool, key } of TOOLS.flat())
			this.scope.register(
				[],
				key,
				unlessTyping(() => this.choose(tool)),
			);
		for (const [key, x, y] of [
			["ArrowLeft", -1, 0],
			["ArrowRight", 1, 0],
			["ArrowUp", 0, -1],
			["ArrowDown", 0, 1],
		] as const)
			for (const [modifiers, by] of [
				[[], 1],
				[["Shift"], 10],
			] as [("Shift" | "Mod")[], number][])
				this.scope.register(modifiers, key, (event) => {
					const { selected } = this;
					if (!selected || this.board.doc.activeElement?.matches("input, textarea, select")) return undefined;
					event.preventDefault();
					const way = apply(inverse(viewTurn(this.state)), { x: x * by, y: y * by });
					this.commit(withMark(this.state, moveMark(selected, way)));
					return false;
				});
		// Holding the space bar moves the picture, whatever tool is in use.
		const hold = (event: KeyboardEvent) => {
			if (event.key !== " " || (event.target as HTMLElement).matches("input, textarea, select, button")) return;
			this.spaceHeld = event.type === "keydown";
			this.board.toggleClass("is-panning", this.spaceHeld);
			event.preventDefault();
		};
		this.modalEl.addEventListener("keydown", hold);
		this.modalEl.addEventListener("keyup", hold);
	}

	// ------------------------------------------------------------ controls

	private renderBar(bar: HTMLElement): void {
		const button = (symbol: string, name: string, detail: string, action: () => void) => {
			const element = bar.createEl("button", { cls: "clickable-icon" });
			setIcon(element, symbol);
			tip(element, detail, name);
			element.addEventListener("click", action);
			return element;
		};
		this.undoButton = button("undo-2", "Undo", "Goes one step back. Ctrl or Cmd and Z.", () =>
			this.step(this.past, this.future),
		);
		this.redoButton = button("redo-2", "Redo", "Goes one step forward again.", () =>
			this.step(this.future, this.past),
		);
		const compare = button(
			"eye",
			"See the original",
			"Hold it down to see the picture without your changes.",
			() => undefined,
		);
		const original = (on: boolean) => {
			if (this.comparing === on) return;
			this.comparing = on;
			this.say(on ? "Original" : "");
			this.repaint();
		};
		compare.addEventListener("pointerdown", (event) => {
			compare.setPointerCapture(event.pointerId);
			original(true);
		});
		for (const name of ["pointerup", "pointercancel", "blur", "keyup"] as const)
			compare.addEventListener(name, () => original(false));
		compare.addEventListener("keydown", (event) => ["Enter", " "].includes(event.key) && original(true));
		bar.createDiv({ cls: "ims-editor-gap" });
		button("minus", "Zoom out", "Shows more of the picture.", () => this.zoomTo(this.scale / 1.5));
		this.zoomLabel = button("maximize", "Zoom", "Switches between the whole picture and its real size.", () =>
			this.fitted ? this.zoomTo(1) : this.fit(),
		);
		this.zoomLabel.addClass("ims-editor-zoom");
		button("plus", "Zoom in", "Shows it larger. Scrolling does the same.", () => this.zoomTo(this.scale * 1.5));
	}

	private renderRail(): void {
		for (const group of TOOLS) {
			const box = this.rail.createDiv({ cls: "ims-rail-group" });
			for (const { tool, name, icon: symbol, key, tone, detail } of group) {
				const button = box.createEl("button", { cls: "ims-rail-tool", attr: { "data-tool": tool } });
				icon(button, symbol, tone);
				button.createSpan({ text: name });
				tip(button, `${detail} Key: ${key}.`, name, "right");
				button.addEventListener("click", () => this.choose(tool));
			}
		}
		this.showTool();
	}

	private showTool(): void {
		for (const button of this.rail.findAll(".ims-rail-tool")) {
			const on = button.getAttribute("data-tool") === this.tool;
			button.toggleClass("is-chosen", on);
			button.setAttribute("aria-pressed", String(on));
			if (on) button.scrollIntoView({ block: "nearest", inline: "nearest" });
		}
		this.board.setAttribute("data-tool", this.tool);
	}

	private renderPanel(): void {
		const { tool } = this;
		const place = this.panel.scrollTop;
		const same = this.panel.getAttribute("data-tool") === tool;
		const desk: Desk = {
			state: this.state,
			size: this.size,
			tool,
			style: this.style,
			selected: this.selected,
			cropShape: this.cropShape,
			cutTolerance: this.cutTolerance,
			cutConnected: this.cutConnected,
			show: (next) => this.show(next),
			commit: (next, from) => this.commit(next, from),
			restyle: (change) => this.restyle(change),
			choose: ({ cropShape, cutTolerance, cutConnected }) => {
				if (cropShape !== undefined) this.cropShape = cropShape;
				if (cutTolerance !== undefined) this.cutTolerance = cutTolerance;
				if (cutConnected !== undefined) this.cutConnected = cutConnected;
				if (cutTolerance === undefined) this.renderPanel();
			},
			remove: () => this.remove(),
			duplicate: () => this.duplicate(),
			toFront: () => this.toFront(),
			improve: () => this.improve(),
			trim: () => this.trim(),
			sample: (tone, canvas) => this.sample(tone, canvas),
		};
		redraw(this.panel, () => renderPanel(this.panel, desk));
		this.panel.setAttribute("data-tool", tool);
		this.panel.scrollTop = same ? place : 0;
	}

	private thumbnail: ImageData | null = null;
	private readonly samples = new Map<string, Promise<ImageData>>();

	/** Each look is made once from a small copy of the picture. */
	private sample(tone: Tone, canvas: HTMLCanvasElement): void {
		const small = (this.thumbnail ??= this.painter.pixels(160).pixels);
		canvas.width = small.width;
		canvas.height = small.height;
		const key = JSON.stringify(tone);
		const { width, height, data } = small;
		const scale = Math.max(width, height) / Math.max(this.size.width, this.size.height);
		const made =
			this.samples.get(key) ??
			this.plugin.engine.develop(new ImageData(data.slice(), width, height), { tone, hidden: [], scale });
		this.samples.set(key, made);
		made.then(
			(pixels) => canvas.getContext("2d")?.putImageData(pixels, 0, 0),
			() => this.samples.delete(key),
		);
	}

	// ------------------------------------------------------------ saving

	private async save(asCopy: boolean): Promise<void> {
		this.typing?.finish(true);
		const { plugin, file, state, saveBar } = this;
		saveBar.setBusy(true);
		this.say("Saving");
		try {
			const bytes = await saveBar.encoded(state);
			const result = await plugin.actions.saveEdit(
				file,
				bytes.slice().buffer,
				saveBar.extension,
				asCopy,
				this.opened,
			);
			this.leaving = true;
			this.close();
			const undoable = !asCopy && plugin.settings.originals.keep !== "never";
			new Notice(
				asCopy
					? `Saved a copy as ${result.name}.`
					: `Saved ${result.name}.${undoable ? " You can undo this from History." : ""}`,
			);
			if (asCopy || !state.marks.some(({ tool }) => tool === "cover")) return;
			if (undoable) await this.offerToForget(result);
			else
				new Notice(
					"Obsidian deleted the uncovered picture the way it deletes any file. Empty your trash if nobody may see it.",
					0,
				);
		} catch (error) {
			new Notice(errorText(error), 10_000);
			this.say("");
			saveBar.setBusy(false);
		}
	}

	/** Someone who covers a name or a face expects it to be gone, and undo would keep it. */
	private async offerToForget(file: TFile): Promise<void> {
		const sure = await confirm(this.app, {
			title: "Delete the uncovered picture too?",
			detail: "Image Station still has it in this vault, so that you can undo. Once deleted, the cover cannot be taken off.",
			action: "Delete it",
			destructive: true,
		});
		if (!sure) return;
		await this.plugin.history.forget(file.path);
		new Notice("The uncovered picture was deleted.");
	}
}

/** Something that happens on a click, and not when the pointer moved on. */
function click(action: () => void): Drag {
	return { move: () => undefined, end: (_event, moved) => !moved && action(), cancel: () => undefined };
}

function cornerOf({ x, y, width, height }: Box, name: Corner): Point {
	return { x: name.includes("e") ? x + width : x, y: name.includes("s") ? y + height : y };
}

function middleOf({ x, y, width, height }: Box): Box {
	return { x: x + width / 2, y: y + height / 2, width: 1, height: 1 };
}

/** The same length, level, upright or halfway between. */
function level(from: Point, to: Point): Point {
	const step = Math.PI / 4;
	const angle = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / step) * step;
	const length = Math.hypot(to.x - from.x, to.y - from.y);
	return { x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length };
}

function square(from: Point, to: Point): Point {
	const side = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
	return { x: from.x + (to.x < from.x ? -side : side), y: from.y + (to.y < from.y ? -side : side) };
}
