import { Modal, Notice, setIcon, Setting, SliderComponent, type TFile } from "obsidian";
import type { OutputFormat } from "../contracts";
import type ImageStation from "../main";
import { wayBack } from "../words";
import { actionButton, renderChoice, tip } from "./controls";
import { confirm } from "./dialogs";
import {
	apply,
	boxBetween,
	clampBox,
	initialState,
	inverse,
	mirrored,
	outputSize,
	render,
	shapedCrop,
	turned,
	viewSize,
	viewTurn,
	type Box,
	type EditState,
	type Mark,
	type Point,
} from "./edit-state";
import { errorText } from "./format";

type Tool = "crop" | "adjust" | "arrow" | "box" | "pen" | "text" | "cover" | "resize";

const TOOLS: { tool: Tool; name: string; icon: string; detail: string }[] = [
	{ tool: "crop", name: "Crop", icon: "crop", detail: "Drag the frame around the part to keep." },
	{ tool: "adjust", name: "Light and color", icon: "sun", detail: "Brightness, contrast and color." },
	{ tool: "arrow", name: "Arrow", icon: "move-up-right", detail: "Drag from the start to the tip." },
	{ tool: "box", name: "Box", icon: "square", detail: "Drag a frame around something." },
	{ tool: "pen", name: "Pen", icon: "pencil", detail: "Draw by hand." },
	{ tool: "text", name: "Text", icon: "type", detail: "Click where the words should start." },
	{
		tool: "cover",
		name: "Cover up",
		icon: "eye-off",
		detail: "Hides something private. Nothing is left underneath.",
	},
	{ tool: "resize", name: "Picture size", icon: "scaling", detail: "Makes the whole picture bigger or smaller." },
];
const COLORS = ["#e5484d", "#ffb224", "#30a46c", "#0091ff", "#111111", "#ffffff"];
const COLOR_NAMES = ["Red", "Yellow", "Green", "Blue", "Black", "White"];
const SHAPES: { name: string; ratio: number | null; detail: string }[] = [
	{ name: "Any shape", ratio: null, detail: "Each side of the frame moves on its own." },
	{ name: "Square", ratio: 1, detail: "As tall as it is wide." },
	{ name: "4:3", ratio: 4 / 3, detail: "The shape of most camera photos." },
	{ name: "3:2", ratio: 3 / 2, detail: "The shape of a printed photo." },
	{ name: "16:9", ratio: 16 / 9, detail: "The shape of a screen." },
	{ name: "3:4", ratio: 3 / 4, detail: "A photo standing up." },
];
const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
const SAVABLE: Record<string, OutputFormat> = { png: "png", jpg: "jpeg", jpeg: "jpeg", webp: "webp", avif: "avif" };

/** Opens the editor, or says why this picture cannot be edited. */
export async function openEditor(plugin: ImageStation, file: TFile): Promise<void> {
	try {
		const bytes = await plugin.app.vault.readBinary(file);
		const info = await plugin.engine.inspect(bytes.slice(0), file.name);
		if (info.animated) {
			new Notice("This picture moves. Editing would freeze it on one frame, so it is left alone.");
			return;
		}
		const drawable = !["heic", "tiff"].includes(info.kind);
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

class EditorModal extends Modal {
	private readonly width: number;
	private readonly height: number;
	private state: EditState;
	private past: EditState[] = [];
	private future: EditState[] = [];
	private tool: Tool = "crop";
	private color = COLORS[0] ?? "#e5484d";
	private thickness = 3;
	private ratio: number | null = null;
	private canvas!: HTMLCanvasElement;
	private board!: HTMLElement;
	private frame!: HTMLElement;
	private cropBox!: HTMLElement;
	private toolbar!: HTMLElement;
	private options!: HTMLElement;
	private buttons!: HTMLElement;
	private observer: ResizeObserver | null = null;
	private scale = 1;
	private painting = 0;
	private saved = false;

	constructor(
		private readonly plugin: ImageStation,
		private readonly file: TFile,
		private readonly source: HTMLImageElement,
		private readonly vector: boolean,
		private readonly opened: ArrayBuffer,
	) {
		super(plugin.app);
		this.width = source.naturalWidth || 1200;
		this.height = source.naturalHeight || 800;
		this.state = initialState(this.width, this.height);
		this.modalEl.addClass("ims-wide-modal", "ims-editor");
		this.setTitle(`Edit ${file.name}`);
	}

	override onOpen(): void {
		const { contentEl } = this;
		this.toolbar = contentEl.createDiv({
			cls: "ims-editor-tools",
			attr: { role: "toolbar", "aria-label": "Editing tools" },
		});
		this.board = contentEl.createDiv({ cls: "ims-editor-board" });
		this.frame = this.board.createDiv({ cls: "ims-editor-frame" });
		this.canvas = this.frame.createEl("canvas");
		this.cropBox = this.frame.createDiv({ cls: "ims-crop" });
		for (const handle of HANDLES)
			this.cropBox.createDiv({ cls: `ims-crop-handle is-${handle}`, attr: { "data-handle": handle } });
		this.options = contentEl.createDiv({ cls: "ims-editor-options" });
		this.buttons = contentEl.createDiv({ cls: "ims-editor-buttons" });
		this.frame.addEventListener("pointerdown", (event) => this.onPointerDown(event));
		this.observer = new ResizeObserver(() => this.repaint());
		this.observer.observe(this.board);
		this.scope.register(["Mod"], "z", () => (this.undo(), false));
		this.scope.register(["Mod", "Shift"], "z", () => (this.redo(), false));
		this.scope.register(["Mod"], "y", () => (this.redo(), false));
		this.renderControls();
	}

	override close(): void {
		if (this.saved || !this.past.length) {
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
			this.saved = true;
			super.close();
		});
	}

	override onClose(): void {
		this.observer?.disconnect();
		window.cancelAnimationFrame(this.painting);
	}

	// ------------------------------------------------------------ changes

	private commit(next: EditState, from = this.state): void {
		this.past.push(from);
		this.future = [];
		this.state = next;
		this.renderControls();
		this.repaint();
	}

	private undo(): void {
		const state = this.past.pop();
		if (!state) return;
		this.future.push(this.state);
		this.state = state;
		this.renderControls();
		this.repaint();
	}

	private redo(): void {
		const state = this.future.pop();
		if (!state) return;
		this.past.push(this.state);
		this.state = state;
		this.renderControls();
		this.repaint();
	}

	private get whole(): Box {
		return { x: 0, y: 0, width: this.width, height: this.height };
	}

	/** While cropping, the whole picture is shown with the crop on top; otherwise only what will be saved. */
	private get region(): Box {
		return this.tool === "crop" ? this.whole : this.state.crop;
	}

	private repaint(): void {
		window.cancelAnimationFrame(this.painting);
		this.painting = window.requestAnimationFrame(() => {
			const size = viewSize(this.state, this.region);
			const room = { width: this.board.clientWidth - 24, height: this.board.clientHeight - 24 };
			if (room.width <= 0 || room.height <= 0) return;
			this.scale = Math.min(room.width / size.width, room.height / size.height, 1);
			const density = Math.min(window.devicePixelRatio || 1, 1 / this.scale);
			render(this.canvas, this.source, this.state, this.region, this.scale * density);
			this.frame.setCssProps({
				"--ims-width": `${size.width * this.scale}px`,
				"--ims-height": `${size.height * this.scale}px`,
			});
			this.paintCrop();
		});
	}

	private paintCrop(): void {
		this.cropBox.toggleClass("ims-hidden", this.tool !== "crop");
		const { crop } = this.state;
		const a = this.toView({ x: crop.x, y: crop.y });
		const b = this.toView({ x: crop.x + crop.width, y: crop.y + crop.height });
		const box = boxBetween(a, b);
		this.cropBox.setCssProps({
			"--ims-left": `${box.x}px`,
			"--ims-top": `${box.y}px`,
			"--ims-width": `${box.width}px`,
			"--ims-height": `${box.height}px`,
		});
	}

	private toView(point: Point): Point {
		const { region } = this;
		const size = viewSize(this.state, region);
		const centred = { x: point.x - region.x - region.width / 2, y: point.y - region.y - region.height / 2 };
		const view = apply(viewTurn(this.state), centred);
		return { x: (view.x + size.width / 2) * this.scale, y: (view.y + size.height / 2) * this.scale };
	}

	private toSource(event: PointerEvent): Point {
		const { region } = this;
		const size = viewSize(this.state, region);
		const bounds = this.frame.getBoundingClientRect();
		const view = {
			x: (event.clientX - bounds.left) / this.scale - size.width / 2,
			y: (event.clientY - bounds.top) / this.scale - size.height / 2,
		};
		const point = apply(inverse(viewTurn(this.state)), view);
		return { x: point.x + region.x + region.width / 2, y: point.y + region.y + region.height / 2 };
	}

	// ------------------------------------------------------------ pointer

	private onPointerDown(event: PointerEvent): void {
		if (event.button !== 0) return;
		if (this.tool === "adjust" || this.tool === "resize") return;
		event.preventDefault();
		const before = this.state;
		const start = this.toSource(event);
		let moved = false;
		let update: (point: Point) => EditState;
		if (this.tool === "crop") update = this.cropDrag(event, start);
		else if (this.tool === "text") {
			this.askText(start);
			return;
		} else {
			const { tool, color } = this;
			const size = this.markSize();
			const points = [start];
			update = (point) => {
				const mark: Mark =
					tool === "pen"
						? { tool, color, size, points: (points.push(point), [...points]) }
						: { tool, color, size, from: start, to: point };
				return { ...before, marks: [...before.marks, mark] };
			};
		}
		this.frame.setPointerCapture(event.pointerId);
		const move = (next: PointerEvent) => {
			moved = true;
			this.state = update(this.toSource(next));
			this.repaint();
		};
		const end = (last: PointerEvent) => {
			this.frame.removeEventListener("pointermove", move);
			this.frame.removeEventListener("pointerup", end);
			this.frame.removeEventListener("pointercancel", end);
			const next = this.state;
			this.state = before;
			if (last.type === "pointercancel" || !moved) this.repaint();
			else this.commit(next, before);
		};
		this.frame.addEventListener("pointermove", move);
		this.frame.addEventListener("pointerup", end);
		this.frame.addEventListener("pointercancel", end);
	}

	/** Dragging a handle resizes the crop, inside it moves the crop, and outside it starts a new one. */
	private cropDrag(event: PointerEvent, start: Point): (point: Point) => EditState {
		const before = this.state;
		const { crop } = before;
		const handle = (event.target as HTMLElement).getAttribute("data-handle");
		const box = (next: Box): EditState => ({
			...before,
			crop: clampBox(next, this.width, this.height),
			outputWidth: null,
		});
		if (!handle && this.cropBox.contains(event.target as Node)) {
			return (point) =>
				box({
					...crop,
					x: Math.min(Math.max(0, crop.x + point.x - start.x), this.width - crop.width),
					y: Math.min(Math.max(0, crop.y + point.y - start.y), this.height - crop.height),
				});
		}
		const turn = inverse(viewTurn(before));
		const toward = handle
			? apply(turn, {
					x: handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0,
					y: handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0,
				})
			: null;
		const anchor = toward
			? { x: toward.x > 0 ? crop.x : crop.x + crop.width, y: toward.y > 0 ? crop.y : crop.y + crop.height }
			: start;
		const shape = this.ratio === null ? null : before.quarterTurns % 2 ? 1 / this.ratio : this.ratio;
		return (point) => {
			const inside = {
				x: Math.min(Math.max(0, point.x), this.width),
				y: Math.min(Math.max(0, point.y), this.height),
			};
			const far = {
				x: toward && !toward.x ? crop.x : inside.x,
				y: toward && !toward.y ? crop.y : inside.y,
			};
			if (toward && !toward.x) anchor.x = crop.x + crop.width;
			if (toward && !toward.y) anchor.y = crop.y + crop.height;
			if (!shape) return box(boxBetween(anchor, far));
			// Keep the shape, and shrink rather than leave the picture.
			const direction = { x: far.x >= anchor.x ? 1 : -1, y: far.y >= anchor.y ? 1 : -1 };
			const wanted =
				toward && !toward.x
					? Math.abs(far.y - anchor.y) * shape
					: toward && !toward.y
						? Math.abs(far.x - anchor.x)
						: Math.max(Math.abs(far.x - anchor.x), Math.abs(far.y - anchor.y) * shape);
			const room = {
				x: direction.x > 0 ? this.width - anchor.x : anchor.x,
				y: direction.y > 0 ? this.height - anchor.y : anchor.y,
			};
			const width = Math.min(wanted, room.x, room.y * shape);
			return box(
				boxBetween(anchor, { x: anchor.x + width * direction.x, y: anchor.y + (width / shape) * direction.y }),
			);
		};
	}

	/** The same stroke looks equally thick on a phone photo and a small icon. */
	private markSize(): number {
		return Math.max(1, (Math.max(this.width, this.height) / 1000) * this.thickness * 2);
	}

	private askText(at: Point): void {
		const modal = new Modal(this.app);
		modal.setTitle("Add text");
		const area = modal.contentEl.createEl("textarea", {
			cls: "ims-text-input",
			attr: { rows: "3", "aria-label": "Text" },
		});
		const add = () => {
			const text = area.value.trim();
			modal.close();
			if (!text) return;
			const mark: Mark = {
				tool: "text",
				color: this.color,
				size: this.markSize(),
				at,
				text,
				upright: inverse(viewTurn(this.state)),
			};
			this.commit({ ...this.state, marks: [...this.state.marks, mark] });
		};
		new Setting(modal.contentEl)
			.setClass("ims-dialog-buttons")
			.addButton((button) => button.setButtonText("Add").setCta().onClick(add));
		area.addEventListener("keydown", (event) => (event.ctrlKey || event.metaKey) && event.key === "Enter" && add());
		modal.open();
		area.focus();
	}

	// ------------------------------------------------------------ controls

	private renderControls(): void {
		this.renderToolbar();
		this.renderOptions();
		this.renderButtons();
	}

	private iconButton(
		parent: HTMLElement,
		icon: string,
		label: string,
		action: () => void,
		disabled = false,
		detail = "",
	): HTMLButtonElement {
		const button = parent.createEl("button", { cls: "clickable-icon" });
		if (detail) tip(button, detail, label);
		else tip(button, label, "");
		setIcon(button, icon);
		button.disabled = disabled;
		button.addEventListener("click", action);
		return button;
	}

	private renderToolbar(): void {
		const bar = this.toolbar;
		bar.empty();
		for (const { tool, name, icon, detail } of TOOLS) {
			const choose = () => {
				this.tool = tool;
				this.renderControls();
				this.repaint();
			};
			const button = this.iconButton(bar, icon, name, choose, false, detail);
			button.toggleClass("is-active", this.tool === tool);
			button.setAttribute("aria-pressed", String(this.tool === tool));
		}
		bar.createDiv({ cls: "ims-editor-gap" });
		this.iconButton(bar, "rotate-cw", "Turn right", () => this.commit(turned(this.state)));
		this.iconButton(bar, "flip-horizontal", "Mirror left to right", () =>
			this.commit(mirrored(this.state, "horizontal")),
		);
		this.iconButton(bar, "flip-vertical", "Mirror top to bottom", () =>
			this.commit(mirrored(this.state, "vertical")),
		);
		bar.createDiv({ cls: "ims-editor-gap" });
		this.iconButton(bar, "undo-2", "Undo", () => this.undo(), !this.past.length);
		this.iconButton(bar, "redo-2", "Redo", () => this.redo(), !this.future.length);
	}

	private renderOptions(): void {
		const box = this.options;
		box.empty();
		const { tool, state } = this;
		if (tool === "crop") {
			const chosen = SHAPES.find(({ ratio }) => ratio === this.ratio)?.name ?? null;
			renderChoice(
				box,
				"Crop shape",
				SHAPES.map(({ name, detail }) => ({ value: name, name, detail })),
				chosen,
				(name) => {
					const ratio = SHAPES.find((shape) => shape.name === name)?.ratio ?? null;
					this.ratio = ratio;
					if (ratio === null) this.renderOptions();
					else
						this.commit({
							...this.state,
							crop: shapedCrop(this.state, ratio, this.width, this.height),
							outputWidth: null,
						});
				},
			);
			const { width, height } = viewSize(state, state.crop);
			box.createSpan({ cls: "ims-row-note", text: `${width} × ${height} pixels` });
			if (width * height < this.width * this.height) {
				actionButton(
					box,
					{
						icon: "maximize",
						text: "Show everything",
						detail: "Puts the frame around the whole picture again.",
					},
					() => this.commit({ ...this.state, crop: this.whole, outputWidth: null }),
				);
			}
		} else if (tool === "adjust") {
			for (const [key, name] of [
				["brightness", "Brightness"],
				["contrast", "Contrast"],
				["saturation", "Color"],
			] as const)
				this.renderAdjust(box, key, name);
		} else if (tool === "resize") this.renderResize(box);
		else {
			const row = box.createDiv({ cls: "ims-swatches", attr: { role: "group", "aria-label": "Color" } });
			COLORS.forEach((color, index) => {
				const swatch = row.createEl("button", {
					cls: "ims-swatch",
					attr: { "aria-label": COLOR_NAMES[index] ?? color, "aria-pressed": String(this.color === color) },
				});
				swatch.setCssProps({ "--ims-swatch": color });
				swatch.toggleClass("is-chosen", this.color === color);
				swatch.addEventListener("click", () => {
					this.color = color;
					this.renderOptions();
				});
			});
			if (tool !== "cover") {
				const label = box.createEl("label", { cls: "ims-editor-slider" });
				label.createSpan({ text: tool === "text" ? "Text size" : "Thickness" });
				new SliderComponent(label)
					.setLimits(1, 10, 1)
					.setValue(this.thickness)
					.onChange((thickness) => (this.thickness = thickness));
			}
			const hints: Partial<Record<Tool, string>> = {
				text: "Click where the text should start.",
				cover: "Drag over anything private. The saved picture has nothing left underneath.",
			};
			if (hints[tool]) box.createSpan({ cls: "ims-row-note", text: hints[tool] });
		}
	}

	private renderAdjust(parent: HTMLElement, key: "brightness" | "contrast" | "saturation", name: string): void {
		const label = parent.createEl("label", { cls: "ims-editor-slider" });
		label.createSpan({ text: name });
		let before: EditState | null = null;
		const slider = new SliderComponent(label)
			.setLimits(-100, 100, 1)
			.setInstant(true)
			.setValue(this.state[key])
			.onChange((value) => {
				before ??= this.state;
				this.state = { ...this.state, [key]: value };
				this.repaint();
			});
		slider.sliderEl.addEventListener("change", () => {
			const from = before;
			before = null;
			if (from && from[key] !== this.state[key]) this.commit(this.state, from);
		});
	}

	private renderResize(parent: HTMLElement): void {
		const full = viewSize(this.state, this.state.crop);
		const size = outputSize(this.state);
		const label = parent.createEl("label", { cls: "ims-editor-slider" });
		label.createSpan({ text: "Width" });
		const input = label.createEl("input", { type: "number", attr: { min: "1", max: "16384" } });
		input.value = String(size.width);
		const set = (width: number) => {
			if (!Number.isFinite(width) || width < 1 || width > 16_384) return;
			this.commit({ ...this.state, outputWidth: Math.round(width) === full.width ? null : Math.round(width) });
		};
		input.addEventListener("change", () => set(Number(input.value)));
		parent.createSpan({
			cls: "ims-row-note",
			text: `${size.width} × ${size.height} pixels. The picture is ${full.width} × ${full.height} now.`,
		});
		for (const [name, part] of [
			["Half", 0.5],
			["Three quarters", 0.75],
			["Full", 1],
		] as const) {
			const button = parent.createEl("button", { text: name });
			tip(button, `${Math.round(full.width * part)} pixels wide.`);
			button.addEventListener("click", () => set(full.width * part));
		}
	}

	private renderButtons(): void {
		this.buttons.empty();
		const format = SAVABLE[this.file.extension.toLowerCase()];
		if (this.vector)
			this.buttons.createSpan({
				cls: "ims-row-note",
				text: "An SVG is a drawing, so the edited version is saved as a separate PNG.",
			});
		else if (!format)
			this.buttons.createSpan({
				cls: "ims-row-note",
				text: "This file type cannot be edited in place, so it becomes a WebP.",
			});
		const unchanged = !this.past.length;
		const copy = actionButton(
			this.buttons,
			{
				icon: "copy-plus",
				text: "Save a copy",
				detail: "Keeps the picture as it was and saves this next to it.",
				cls: this.vector ? "mod-cta" : "",
			},
			() => void this.save(true),
		);
		copy.disabled = unchanged;
		if (this.vector) return;
		const save = actionButton(
			this.buttons,
			{
				icon: "check",
				text: "Save",
				detail: `Every note shows the edited picture. ${wayBack(this.plugin.settings)}`,
				cls: "mod-cta",
			},
			() => void this.save(false),
		);
		save.disabled = unchanged;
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

	private async save(asCopy: boolean): Promise<void> {
		const { plugin, file } = this;
		for (const button of Array.from(this.buttons.querySelectorAll("button"))) button.disabled = true;
		try {
			const format = this.vector ? "png" : (SAVABLE[file.extension.toLowerCase()] ?? "webp");
			const canvas = createEl("canvas");
			const size = outputSize(this.state);
			render(
				canvas,
				this.source,
				this.state,
				this.state.crop,
				size.width / viewSize(this.state, this.state.crop).width,
			);
			const pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height);
			if (!pixels) throw new Error("This picture is too large to edit on this device.");
			const bytes = await plugin.engine.encode(pixels, format, 92);
			const extension = SAVABLE[file.extension.toLowerCase()] && !this.vector ? file.extension : format;
			const result = await plugin.actions.saveEdit(file, bytes.buffer, extension, asCopy, this.opened);
			this.saved = true;
			this.close();
			const { keep } = plugin.settings.originals;
			const undoable = !asCopy && keep !== "never";
			new Notice(
				asCopy
					? `Saved a copy as ${result.name}.`
					: `Saved ${result.name}.${undoable ? " You can undo this from History." : ""}`,
			);
			if (asCopy || !this.state.marks.some(({ tool }) => tool === "cover")) return;
			if (undoable) await this.offerToForget(result);
			else
				new Notice(
					"Obsidian deleted the uncovered picture the way it deletes any file. Empty your trash if nobody may see it.",
					0,
				);
		} catch (error) {
			new Notice(errorText(error), 10_000);
			this.renderButtons();
		}
	}
}
