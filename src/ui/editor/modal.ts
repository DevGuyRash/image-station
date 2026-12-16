import { Menu, Modal, Notice, setIcon, type TFile } from "obsidian";
import { canvasHolds, release } from "../../canvas";
import type { PictureKind, Tone } from "../../contracts";
import type ImageStation from "../../main";
import { icon, redraw, tip } from "../controls";
import { confirm } from "../dialogs";
import { errorText } from "../format";
import {
	apply,
	around,
	boundsOf,
	middleOf,
	cornersOf,
	inverse,
	pivot,
	reach,
	type Box,
	type Point,
	type Size,
} from "./geometry";
import { draggedCrop, movedCrop } from "./crop";
import {
	boundsOfMark,
	cornersOfArea,
	moveMark,
	square,
	stretched,
	textSize,
	touches,
	type Mark,
	type MarkTool,
	type TextMark,
} from "./marks";
import { Painter } from "./painter";
import { markSize, renderPanel, type Desk } from "./panel";
import { SaveBar } from "./save-bar";
import {
	duplicated,
	initialState,
	nextStep,
	page,
	settled,
	viewTurn,
	withMark,
	withoutMark,
	type EditState,
} from "./state";
import { COLORS, CROPS, isDrawing, toolInfo, TOOLS, type Style, type Tool } from "./tools";
import { Viewport } from "./viewport";

const CROP_HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
/** What a key returns when it has nothing to do here, so that Obsidian or the browser may use it. */
const KEY_UNUSED = Symbol();
const KEYS =
	"The picture. Arrow keys move the place to draw at, the crop, or what is selected. " +
	"With Alt they change its size, and with Shift they go further. Enter draws, and with the Move tool it picks up " +
	"one drawn thing after another.";

const CORNER_HANDLES = ["nw", "ne", "se", "sw"] as const;
type Corner = (typeof CORNER_HANDLES)[number];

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

/** Files that hold more than one flat picture can show. They stay, and the edited picture goes next to them. */
const APART: Partial<Record<PictureKind, string>> = {
	svg: "An SVG is a drawing, so the edited version is saved as a separate picture.",
	psd: "A PSD can hold layers, so the edited version is saved as a separate picture.",
	hdr: "An HDR holds more light than a screen shows, so the edited version is saved as a separate picture.",
	exr: "An EXR holds more light than a screen shows, so the edited version is saved as a separate picture.",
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
		const probe = createEl("canvas", { attr: { width: image.naturalWidth, height: image.naturalHeight } });
		const context = probe.getContext("2d");
		const holds = !!context && canvasHolds(context);
		release(probe);
		if (!holds) {
			new Notice(
				"This picture is too large to edit on this device. Optimize it with a smaller longest side first.",
				10_000,
			);
			return;
		}
		new EditorModal(plugin, file, image, APART[info.kind] ?? null, bytes).open();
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
	private crossHair!: HTMLElement;
	private message!: HTMLElement;
	private spoken!: HTMLElement;
	private zoomLabel!: HTMLButtonElement;
	private undoButton!: HTMLButtonElement;
	private redoButton!: HTMLButtonElement;
	private panel!: HTMLElement;
	private saveBar!: SaveBar;
	private observer: ResizeObserver | null = null;

	private view!: Viewport;
	private painting = 0;
	private pointers = new Map<number, Point>();
	private drag: Drag | null = null;
	private lastTap: { at: Point; time: number } | null = null;
	private spaceHeld = false;
	/** Where the keyboard draws next. Null while the pointer does the work. */
	private cursor: Point | null = null;
	private typing: { finish(keep: boolean): void; place(): void } | null = null;

	private nextId = 1;
	private leaving = false;

	constructor(
		private readonly plugin: ImageStation,
		private readonly file: TFile,
		source: HTMLImageElement,
		private readonly apart: string | null,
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
		this.board = desk.createDiv({
			cls: "ims-editor-board",
			attr: { tabindex: "0", role: "application", "aria-label": KEYS },
		});
		this.view = new Viewport(this.board, () => ({ state: this.state, region: this.region }));
		this.paper = this.board.createDiv({ cls: "ims-editor-paper" });
		this.canvas = this.board.createEl("canvas", { cls: "ims-editor-canvas" });
		this.cropBox = this.board.createDiv({ cls: "ims-crop" });
		for (const handle of CROP_HANDLES)
			this.cropBox.createDiv({ cls: `ims-crop-handle is-${handle}`, attr: { "data-handle": handle } });
		this.markBox = this.board.createDiv({ cls: "ims-mark-box ims-hidden" });
		this.crossHair = this.board.createDiv({ cls: "ims-editor-cross ims-hidden" });
		this.message = this.board.createDiv({ cls: "ims-editor-message ims-hidden", attr: { role: "status" } });
		this.spoken = contentEl.createDiv({ cls: "ims-editor-spoken", attr: { role: "status" } });
		this.panel = desk.createDiv({ cls: "ims-editor-panel" });
		const { plugin, painter, file, apart, opened } = this;
		const source = { file, apart, bytes: opened.byteLength };
		this.saveBar = new SaveBar(
			contentEl.createDiv({ cls: "ims-editor-footer" }),
			plugin,
			painter,
			source,
			(asCopy) => void this.save(asCopy),
		);

		this.board.addEventListener("pointerdown", (event) => this.onPointerDown(event));
		this.board.addEventListener(
			"wheel",
			(event) => {
				event.preventDefault();
				this.zoomTo(
					this.view.scale * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)),
					this.onBoard(event),
				);
			},
			{ passive: false },
		);
		this.board.addEventListener("contextmenu", (event) => {
			// Holding a finger or pen still also asks for a menu, and here that can be the start of a drawing. On an iPhone
			// or iPad, Obsidian makes that event itself and does not say what caused it.
			if (event.pointerType !== "mouse" || event.target instanceof HTMLTextAreaElement) return;
			event.preventDefault();
			new Menu()
				.addItem((item) =>
					item
						.setTitle("Copy picture")
						.setIcon("clipboard-copy")
						.onClick(() => this.saveBar.copy()),
				)
				.showAtMouseEvent(event);
		});
		this.observer = new ResizeObserver(() => {
			if (this.view.fitted) this.fit();
			else this.repaint();
		});
		this.observer.observe(this.board);
		this.registerKeys();
		this.renderRail();
		this.refresh();
	}

	/** Obsidian gives the keyboard to the first button. Here it belongs to the picture. */
	override open(): void {
		super.open();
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
		if (this.view.fitted) this.fit();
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
		this.cursor = null;
		this.showTool();
		this.renderPanel();
		if (this.view.fitted) this.fit();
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
		this.commit(withMark(this.state, { ...selected, ...known, size }));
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
				crop: reach({ ...middleOf(box), width: 1, height: 1 }, box, this.size, this.state.tilt),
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
		this.view.fit();
		this.repaint();
	}

	private zoomTo(scale: number, at?: Point): void {
		this.view.zoomTo(scale, at);
		this.repaint();
	}

	private onBoard(event: MouseEvent): Point {
		const bounds = this.board.getBoundingClientRect();
		return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
	}

	private repaint(): void {
		window.cancelAnimationFrame(this.painting);
		this.painting = window.requestAnimationFrame(() => {
			if (!this.view.usable) return;
			const { frame, scale } = this.view;
			const state = this.comparing ? this.untouched : this.state;
			this.canvas.toggleClass("ims-hidden", !frame);
			const cropping = this.tool === "crop" && !this.comparing;
			if (frame && this.painter.paint(this.canvas, state, frame, cropping, () => this.repaint()))
				this.put(this.canvas, frame.region);
			this.put(this.paper, this.region);
			this.canvas.toggleClass("is-magnified", scale >= 3);
			this.cropBox.toggleClass("ims-hidden", !cropping);
			if (cropping) this.put(this.cropBox, this.state.crop);
			this.paintSelection();
			const { cursor } = this;
			this.crossHair.toggleClass("ims-hidden", !cursor || this.selected !== null);
			if (cursor) this.put(this.crossHair, { ...cursor, width: 0, height: 0 });
			this.zoomLabel.setText(`${Math.round(scale * 100)}%`);
			this.typing?.place();
		});
	}

	/** Same crop, nothing else: what the picture looked like before. */
	private get untouched(): EditState {
		const { quarterTurns, flipped, tilt, crop, border, outputWidth } = this.state;
		return { ...initialState(this.size), quarterTurns, flipped, tilt, crop, border, outputWidth };
	}

	private put(element: HTMLElement, region: Box): void {
		const box = this.view.place(region);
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
		const origin = this.view.place(bounds);
		const handles: [string, Point][] =
			selected.tool === "arrow"
				? [
						["from", selected.from],
						["to", selected.to],
					]
				: selected.tool === "shape" || selected.tool === "cover"
					? cornersOfArea(selected).map((corner, index) => [CORNER_HANDLES[index]!, corner])
					: [];
		while (this.markBox.childElementCount > handles.length) this.markBox.lastElementChild?.remove();
		handles.forEach(([name, at], index) => {
			const element =
				(this.markBox.children[index] as HTMLElement | undefined) ?? this.markBox.createDiv("ims-mark-handle");
			const { x, y } = this.view.toView(at);
			element.setAttribute("data-handle", name);
			element.setCssProps({ "--ims-left": `${x - origin.x}px`, "--ims-top": `${y - origin.y}px` });
		});
	}

	// ------------------------------------------------------------ pointer

	private onPointerDown(event: PointerEvent): void {
		if (event.target instanceof HTMLTextAreaElement) return;
		const at = this.onBoard(event);
		this.pointers.set(event.pointerId, at);
		this.cursor = null;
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
			else {
				drag?.end(last, moved);
				if (moved) this.lastTap = null;
				else this.onTap(last);
			}
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", end);
		window.addEventListener("pointercancel", end);
	}

	private startDrag(event: PointerEvent, at: Point): Drag | null {
		const point = this.view.toPicture(at);
		const handle = (event.target as HTMLElement).getAttribute("data-handle");
		const { selected, tool } = this;
		if (tool === "crop") return this.dragCrop(event, point, handle);
		if (selected && handle) return this.dragHandle(selected, handle);
		const slack = (event.pointerType === "touch" ? 14 : 5) / this.view.scale;
		if (selected && touches(selected, point, slack)) return this.dragMark(selected, point);
		if (tool === "move") {
			const found = [...this.state.marks].reverse().find((mark) => touches(mark, point, slack));
			this.select(found?.id ?? null);
			return found ? this.dragMark(found, point) : this.pan(at);
		}
		if (tool === "background") return click(() => this.cutAt(point));
		if (!isDrawing(tool)) return this.pan(at);
		this.select(null);
		if (tool === "text" || tool === "step") return click(() => this.stamp(tool, point));
		return this.draw(point, this.drawn(tool, point));
	}

	private get common(): { id: string; color: string; size: number } {
		return { id: this.newId(), color: this.style.color, size: markSize(this.style.thickness, this.size) };
	}

	/** Words and numbers need only a place. */
	private stamp(tool: "text" | "step", at: Point): void {
		const { common, state } = this;
		const upright = inverse(viewTurn(state));
		if (tool === "step") this.commit(withMark(state, { ...common, tool, at, number: nextStep(state), upright }));
		else this.write(this.wordsAt(at) ?? { ...common, tool, look: this.style.look, at, text: "", upright });
	}

	/** Anything else goes from one point to another. */
	private drawn(
		tool: Exclude<MarkTool, "text" | "step">,
		point: Point,
	): (to: Point, points: Point[], straight: boolean) => Mark {
		const { common } = this;
		return (to, points, straight) => {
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
					return {
						...common,
						tool,
						shape,
						fill,
						lean: 0,
						from: point,
						to: straight ? square(point, to) : to,
					};
				case "cover":
					return { ...common, tool, how, lean: 0, from: point, to };
			}
		};
	}

	/** Draws something new between where the drag began and where it is. */
	private draw(start: Point, make: (to: Point, points: Point[], straight: boolean) => Mark): Drag {
		const before = this.state;
		const points = [start];
		const next = (event: PointerEvent) => {
			const to = this.view.toPicture(this.onBoard(event));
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
		const next = (event: PointerEvent) => make(this.view.toPicture(this.onBoard(event)), event);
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
		const opposite = (CORNER_HANDLES.indexOf(handle as Corner) + 2) % 4;
		const fixed = cornersOfArea(mark)[opposite]!;
		return this.change((point, { shiftKey }) =>
			withMark(before, stretched(mark, fixed, point, shiftKey && mark.tool === "shape")),
		);
	}

	private pan(at: Point): Drag {
		let last = at;
		return {
			move: (event) => {
				const next = this.onBoard(event);
				this.view.moveBy({ x: next.x - last.x, y: next.y - last.y });
				last = next;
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
				this.view.moveBy({ x: next.at.x - last.at.x, y: next.at.y - last.at.y });
				this.zoomTo((this.view.scale * next.apart) / Math.max(1, last.apart), next.at);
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

	/** Two quick taps on words open them. Phones send no reliable double click. */
	private onTap(event: PointerEvent): void {
		const at = this.onBoard(event);
		const { lastTap } = this;
		this.lastTap = { at, time: event.timeStamp };
		if (!lastTap || event.timeStamp - lastTap.time > 500) return;
		if (Math.hypot(at.x - lastTap.at.x, at.y - lastTap.at.y) > 20) return;
		this.lastTap = null;
		const words = this.wordsAt(this.view.toPicture(at));
		if (words) this.write(words);
	}

	private wordsAt(point: Point): TextMark | undefined {
		return [...this.state.marks]
			.reverse()
			.find((mark): mark is TextMark => mark.tool === "text" && touches(mark, point, 4 / this.view.scale));
	}

	private rewrite(): void {
		const { selected } = this;
		if (selected?.tool === "text") this.write(selected);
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
			const at = this.view.toView(mark.at);
			const { width, height } = textSize({ ...mark, text: area.value || "Type here" });
			const pad = textSize({ ...mark, text: "" }).pad;
			area.setCssProps({
				"--ims-left": `${at.x}px`,
				"--ims-top": `${at.y}px`,
				"--ims-width": `${(width + mark.size * 4) * this.view.scale}px`,
				"--ims-height": `${height * this.view.scale}px`,
				"--ims-pad": `${pad * this.view.scale}px`,
				"--ims-letters": `${Math.max(mark.size * 6 * this.view.scale, 1)}px`,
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
		const typing = { finish, place };
		this.typing = typing;
		area.addEventListener("input", place);
		area.addEventListener("blur", () => finish(true));
		area.addEventListener("keydown", (event) => {
			if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
				finish(true);
				this.board.focus({ preventScroll: true });
			}
			event.stopPropagation();
		});
		place();
		window.setTimeout(() => area.focus());
	}

	// ------------------------------------------------------------ keys

	private registerKeys(): void {
		const unlessTyping = (action: () => unknown) => (event: KeyboardEvent) => {
			if (this.contentEl.inert || this.board.doc.activeElement?.matches("input, textarea, select")) return;
			if (action() === KEY_UNUSED) return;
			event.preventDefault();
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
				unlessTyping(() => {
					this.choose(tool);
					this.board.focus({ preventScroll: true });
				}),
			);
		for (const [key, x, y] of [
			["ArrowLeft", -1, 0],
			["ArrowRight", 1, 0],
			["ArrowUp", 0, -1],
			["ArrowDown", 0, 1],
		] as const)
			for (const [modifiers, by, act] of [
				[[], 1, "nudge"],
				[["Shift"], 10, "nudge"],
				[["Alt"], 1, "stretch"],
				[["Alt", "Shift"], 10, "stretch"],
			] as [("Shift" | "Alt")[], number, "nudge" | "stretch"][])
				this.scope.register(
					modifiers,
					key,
					unlessTyping(() => this[act]({ x: x * by, y: y * by })),
				);
		// On a button, Enter presses that button.
		this.scope.register(
			[],
			"Enter",
			unlessTyping(() => (this.board.doc.activeElement === this.board ? this.enter() : KEY_UNUSED)),
		);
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

	/** Moves what is selected, the crop, or the place to draw at. `by` is as seen on screen. */
	private nudge(by: Point): unknown {
		const { selected, tool, state } = this;
		const way = apply(inverse(viewTurn(state)), by);
		if (tool === "crop") this.commit(movedCrop(state, this.size, way));
		else if (selected) this.commit(withMark(state, moveMark(selected, way)));
		else if (tool === "background" || isDrawing(tool)) {
			const { x, y, width, height } = this.region;
			const step = 8 / this.view.scale;
			const from = this.cursor ?? middleOf(this.view.frame?.region ?? this.region);
			this.cursor = {
				x: Math.min(Math.max(x, from.x + way.x * step), x + width),
				y: Math.min(Math.max(y, from.y + way.y * step), y + height),
			};
			this.repaint();
		} else return KEY_UNUSED;
		this.describe();
	}

	/** Moves the right or the lower edge of what is selected or of the crop, as seen on screen. */
	private stretch(by: Point): unknown {
		const { selected, tool, state } = this;
		const turn = inverse(viewTurn(state));
		const way = apply(turn, by);
		const onward = apply(turn, { x: 1, y: 1 });
		const corner = onward.x > 0 ? (onward.y > 0 ? 2 : 1) : onward.y > 0 ? 3 : 0;
		const pulled = (corners: Point[]) => ({ x: corners[corner]!.x + way.x, y: corners[corner]!.y + way.y });
		if (tool === "crop") {
			const { ratio } = CROPS.find(({ value }) => value === this.cropShape)!;
			const corners = cornersOf(state.crop);
			const drag = { start: corners[corner]!, handle: by.x ? "e" : "s", ratio };
			this.commit(draggedCrop(state, this.size, drag, pulled(corners)));
		} else if (selected?.tool === "arrow") {
			const to = { x: selected.to.x + way.x, y: selected.to.y + way.y };
			this.commit(withMark(state, { ...selected, to }));
		} else if (selected?.tool === "shape" || selected?.tool === "cover") {
			const corners = cornersOfArea(selected);
			this.commit(withMark(state, stretched(selected, corners[(corner + 2) % 4]!, pulled(corners), false)));
		} else return KEY_UNUSED;
		this.describe();
	}

	/** Draws, finishes with what was drawn, or with the Move tool goes from one drawn thing to the next. */
	private enter(): unknown {
		const { selected, tool, state } = this;
		const at = this.cursor ?? middleOf(this.view.frame?.region ?? this.region);
		if (tool === "move") {
			const { marks } = state;
			if (!marks.length) return KEY_UNUSED;
			this.select(marks[(marks.findIndex((mark) => mark === selected) + 1) % marks.length]!.id);
		} else if (selected) {
			this.cursor = middleOf(boundsOfMark(selected));
			this.select(null);
		} else if (tool === "background") this.cutAt(at);
		else if (tool === "text" || tool === "step") this.stamp(tool, at);
		else if (isDrawing(tool)) {
			const reach = 100 / this.view.scale;
			const way = apply(inverse(viewTurn(state)), { x: reach, y: reach / 2 });
			const to = { x: at.x + way.x, y: at.y + way.y };
			const mark = this.drawn(tool, at)(to, [at, to], false);
			this.selectedId = mark.id;
			this.commit(withMark(state, mark));
		} else return KEY_UNUSED;
		this.describe();
	}

	/** Says where the keyboard is, for someone who cannot see it. */
	private describe(): void {
		const { selected, tool, cursor } = this;
		const box = selected ? boundsOfMark(selected) : tool === "crop" ? this.state.crop : null;
		if (!box && !cursor) return;
		const own = this.view.place(box ?? { ...cursor!, width: 0, height: 0 });
		const all = this.view.place(this.region);
		const pixels = (length: number) => Math.round(length / this.view.scale);
		const what = box
			? `${toolInfo(selected?.tool ?? tool).name}, ${pixels(own.width)} by ${pixels(own.height)}, `
			: "";
		this.spoken.setText(`${what}${pixels(own.x - all.x)} from the left, ${pixels(own.y - all.y)} from the top`);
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
		button("minus", "Zoom out", "Shows more of the picture.", () => this.zoomTo(this.view.scale / 1.5));
		this.zoomLabel = button("maximize", "Zoom", "Switches between the whole picture and its real size.", () =>
			this.view.fitted ? this.zoomTo(1) : this.fit(),
		);
		this.zoomLabel.addClass("ims-editor-zoom");
		button("plus", "Zoom in", "Shows it larger. Scrolling does the same.", () =>
			this.zoomTo(this.view.scale * 1.5),
		);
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
			rewrite: () => this.rewrite(),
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
		const { extension } = saveBar;
		this.hold(true);
		this.say("Saving");
		try {
			const bytes = await saveBar.encoded(state);
			if (this.leaving) return;
			const result = await plugin.actions.saveEdit(file, bytes.slice().buffer, extension, asCopy, this.opened);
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
			this.hold(false);
		}
	}

	/** What is being saved must not change under the save. */
	private hold(still: boolean): void {
		this.contentEl.inert = still;
		this.saveBar.setBusy(still);
		if (!still) this.board.focus();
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

/** The same length, level, upright or halfway between. */
function level(from: Point, to: Point): Point {
	const step = Math.PI / 4;
	const angle = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / step) * step;
	const length = Math.hypot(to.x - from.x, to.y - from.y);
	return { x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length };
}
