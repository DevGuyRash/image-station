import { ColorComponent } from "obsidian";
import type { Tone } from "../../contracts";
import { actionButton, icon, renderChoice, tip } from "../controls";
import type { Size } from "./geometry";
import type { CoverKind, Mark } from "./marks";
import {
	outputSize,
	PLAIN_TONE,
	sameTone,
	shapedCrop,
	tilted,
	turned,
	mirrored,
	viewSize,
	page,
	type EditState,
} from "./state";
import { COLORS, COVERS, CROPS, ENDS, FILLS, LOOKS, PENS, SHAPES, toolInfo, type Style, type Tool } from "./tools";

/** What the panel may ask of the editor. */
export interface Desk {
	readonly state: EditState;
	readonly size: Size;
	readonly tool: Tool;
	readonly style: Style;
	readonly selected: Mark | null;
	readonly cropShape: string;
	readonly cutTolerance: number;
	readonly cutConnected: boolean;
	/** Shows a change that is still being made. */
	show(next: EditState): void;
	/** Makes a change that can be undone. `from` is what undo goes back to. */
	commit(next: EditState, from?: EditState): void;
	restyle(change: Partial<Style>): void;
	choose(change: { cropShape?: string; cutTolerance?: number; cutConnected?: boolean }): void;
	remove(): void;
	/** Opens the selected words for typing. */
	rewrite(): void;
	duplicate(): void;
	toFront(): void;
	improve(): Promise<void>;
	trim(): Promise<void>;
	/** A small picture of what a look would do. */
	sample(tone: Tone, canvas: HTMLCanvasElement): void;
}

export const PRESETS: { name: string; detail: string; tone: Partial<Tone> }[] = [
	{ name: "Original", detail: "No changes to light and color.", tone: {} },
	{ name: "Vivid", detail: "Stronger colors and contrast.", tone: { contrast: 18, saturation: 32, sharpness: 12 } },
	{ name: "Soft", detail: "Lower contrast, lighter shadows.", tone: { contrast: -22, shadows: 28, saturation: -12 } },
	{ name: "Warm", detail: "Like late afternoon light.", tone: { warmth: 38, saturation: 8, highlights: -10 } },
	{ name: "Cool", detail: "Like an overcast morning.", tone: { warmth: -34, contrast: 8 } },
	{ name: "Black and white", detail: "No color.", tone: { saturation: -100, contrast: 10 } },
	{
		name: "Dramatic",
		detail: "Black and white with deep shadows.",
		tone: { saturation: -100, contrast: 46, shadows: -22 },
	},
	{ name: "Old photo", detail: "Brown and a little faded.", tone: { sepia: 80, contrast: -14, shadows: 14 } },
	{ name: "Inverted", detail: "Light and dark swapped, for diagrams in a dark note.", tone: { invert: true } },
];

const SLIDERS: { title: string; sliders: [Exclude<keyof Tone, "invert">, string, string][] }[] = [
	{
		title: "Light",
		sliders: [
			["brightness", "Brightness", "Left is darker, right is lighter."],
			["contrast", "Contrast", "How far light and dark are apart."],
			["highlights", "Bright parts", "Left brings back a pale sky, right makes it glow."],
			["shadows", "Dark parts", "Right shows what is hidden in the dark."],
		],
	},
	{
		title: "Color",
		sliders: [
			["saturation", "Strength", "Left fades to black and white, right is stronger."],
			["warmth", "Warmth", "Left is bluer, right is more orange."],
			["tint", "Tint", "Left is greener, right is more pink."],
			["sepia", "Old photo", "Adds the brown of an old photo."],
		],
	},
	{ title: "Detail", sliders: [["sharpness", "Sharpness", "Left is softer, right is sharper."]] },
];

export function renderPanel(panel: HTMLElement, desk: Desk): void {
	const { tool } = desk;
	const { name, icon: symbol, tone, hint } = toolInfo(desk.selected && tool === "move" ? desk.selected.tool : tool);
	const head = panel.createDiv({ cls: "ims-panel-head" });
	icon(head, symbol, tone);
	head.createSpan({ text: name });
	if (!desk.selected) panel.createDiv({ cls: "ims-panel-hint", text: hint });
	if (tool === "crop") renderCrop(panel, desk);
	else if (tool === "light") renderLight(panel, desk);
	else if (tool === "background") renderBackground(panel, desk);
	else if (tool === "border") renderBorder(panel, desk);
	else if (tool === "size") renderSize(panel, desk);
	else renderMarks(panel, desk);
}

function section(parent: HTMLElement, title: string): HTMLElement {
	const box = parent.createDiv({ cls: "ims-panel-section" });
	box.createDiv({ cls: "ims-panel-title", text: title });
	return box;
}

/**
 * A slider that shows its effect while it moves and becomes one step to undo when it is let go. `make` always starts
 * from how things were before the slider was touched.
 */
function slider(
	parent: HTMLElement,
	desk: Desk,
	options: {
		name: string;
		detail: string;
		value: number;
		limits: [number, number, number];
		/** What double-clicking goes back to. */
		rest?: number;
		unit?: string;
	},
	make: (before: EditState, value: number) => EditState,
): void {
	const { name, detail, value, limits, rest = 0, unit = "" } = options;
	const row = parent.createEl("label", { cls: "ims-slider" });
	const head = row.createDiv({ cls: "ims-slider-head" });
	head.createSpan({ text: name });
	const shown = head.createSpan({ cls: "ims-slider-value" });
	const tell = (amount: number) => {
		shown.setText(`${limits[0] < 0 && amount > 0 ? "+" : ""}${amount}${unit}`);
		row.toggleClass("is-changed", amount !== rest);
	};
	tell(value);
	let before: EditState | null = null;
	const bar = range(row, name, limits, value);
	bar.addEventListener("input", () => {
		before ??= desk.state;
		tell(Number(bar.value));
		desk.show(make(before, Number(bar.value)));
	});
	tip(row, `${detail} Double-click to go back to ${rest}${unit}.`, name);
	bar.addEventListener("change", () => {
		const from = before;
		before = null;
		if (from) desk.commit(make(from, Number(bar.value)), from);
	});
	row.addEventListener("dblclick", (event) => {
		event.preventDefault();
		const from = before ?? desk.state;
		before = null;
		desk.commit(make(from, rest), from);
	});
}

/** Obsidian's own slider writes its number next to it, in a second place and without a unit. */
function range(
	parent: HTMLElement,
	name: string,
	[min, max, step]: [number, number, number],
	value: number,
): HTMLInputElement {
	const bar = parent.createEl("input", {
		type: "range",
		cls: "slider",
		attr: { "aria-label": name, min, max, step },
	});
	bar.value = String(value);
	return bar;
}

function renderCrop(panel: HTMLElement, desk: Desk): void {
	const { state, size } = desk;
	const shape = section(panel, "Shape");
	renderChoice(shape, "Crop shape", CROPS, desk.cropShape, (value) => {
		desk.choose({ cropShape: value });
		const ratio = CROPS.find((each) => each.value === value)?.ratio;
		if (ratio === null || ratio === undefined) return;
		const whole = viewSize(state, size);
		const crop = shapedCrop(state, ratio || whole.width / whole.height, size);
		desk.commit({ ...state, crop, outputWidth: null });
	});
	const { width, height } = viewSize(state, state.crop);
	shape.createDiv({ cls: "ims-row-note", text: `${Math.round(width)} × ${Math.round(height)} pixels` });
	const note = shape.createDiv({ cls: "ims-panel-pairs" });
	actionButton(
		note,
		{ icon: "maximize", text: "Show all", detail: "Puts the frame around the whole picture again." },
		() => desk.commit({ ...state, crop: shapedCrop(state, aspect(state, size), size), outputWidth: null }),
	);
	actionButton(
		note,
		{
			icon: "fold-horizontal",
			text: "Trim edges",
			detail: "Finds an even border around the picture and leaves it out.",
		},
		() => void desk.trim(),
	);

	const straight = section(panel, "Straighten");
	// On a mirrored picture the other way round, so that right is always clockwise on screen.
	const way = state.flipped ? -1 : 1;
	slider(
		straight,
		desk,
		{
			name: "Tilt",
			detail: "Turns the picture a little, for a horizon that is not level. Empty corners are cut off.",
			value: state.tilt * way || 0,
			limits: [-45, 45, 0.5],
			unit: "°",
		},
		(before, value) => tilted(before, value * way || 0, size),
	);

	const turn = section(panel, "Turn and mirror").createDiv({ cls: "ims-panel-pairs" });
	for (const [symbol, text, detail, next] of [
		["rotate-ccw", "Left", "A quarter turn to the left.", () => turned(state, -1)],
		["rotate-cw", "Right", "A quarter turn to the right.", () => turned(state)],
		["flip-horizontal", "Mirror", "Swaps left and right.", () => mirrored(state, "horizontal")],
		["flip-vertical", "Flip", "Swaps top and bottom.", () => mirrored(state, "vertical")],
	] as const)
		actionButton(turn, { icon: symbol, text, detail }, () => desk.commit(next()));
}

const aspect = (state: EditState, size: Size) => {
	const { width, height } = viewSize(state, size);
	return width / height;
};

function renderLight(panel: HTMLElement, desk: Desk): void {
	const { state } = desk;
	const quick = panel.createDiv({ cls: "ims-panel-section ims-panel-row" });
	actionButton(
		quick,
		{
			icon: "wand-sparkles",
			text: "Improve it for me",
			detail: "Looks at the picture and sets light and color. You can change every slider afterwards.",
			cls: "mod-cta",
		},
		() => void desk.improve(),
	);
	const reset = actionButton(
		quick,
		{ icon: "rotate-ccw", text: "Reset", detail: "Puts every slider back to 0." },
		() => desk.commit({ ...state, tone: PLAIN_TONE }),
	);
	reset.disabled = sameTone(state.tone, PLAIN_TONE);

	const looks = section(panel, "Looks").createDiv({
		cls: "ims-looks",
		attr: { role: "group", "aria-label": "Looks" },
	});
	for (const { name, detail, tone } of PRESETS) {
		const full = { ...PLAIN_TONE, ...tone };
		const chosen = sameTone(full, state.tone);
		const button = looks.createEl("button", { cls: "ims-look", attr: { "aria-pressed": String(chosen) } });
		button.toggleClass("is-chosen", chosen);
		desk.sample(full, button.createDiv({ cls: "ims-look-picture" }).createEl("canvas"));
		button.createSpan({ text: name });
		tip(button, detail, name);
		button.addEventListener("click", () => desk.commit({ ...state, tone: full }));
	}
	for (const { title, sliders } of SLIDERS) {
		const box = section(panel, title);
		for (const [key, name, detail] of sliders)
			slider(
				box,
				desk,
				{ name, detail, value: state.tone[key], limits: [key === "sepia" ? 0 : -100, 100, 1] },
				(before, value) => ({ ...before, tone: { ...before.tone, [key]: value } }),
			);
	}
}

function renderBackground(panel: HTMLElement, desk: Desk): void {
	const { state } = desk;
	const clear = section(panel, "Make it clear");
	renderChoice(
		clear,
		"How far a click reaches",
		[
			{
				value: "touching",
				name: "Only touching",
				icon: "paint-bucket",
				detail: "Stops at edges. White inside a letter or a shirt stays.",
			},
			{
				value: "everywhere",
				name: "Everywhere",
				icon: "sparkles",
				detail: "Every place with that color, also inside letters.",
			},
		],
		desk.cutConnected ? "touching" : "everywhere",
		(value) => desk.choose({ cutConnected: value === "touching" }),
	);
	const last = state.cuts[state.cuts.length - 1];
	slider(
		clear,
		desk,
		{
			name: "Reach",
			detail: "How different a color may be and still go. Turn it up when some background is left, down when too much goes.",
			value: last?.tolerance ?? desk.cutTolerance,
			limits: [1, 100, 1],
			rest: 25,
		},
		(before, tolerance) => {
			desk.choose({ cutTolerance: tolerance });
			const cut = before.cuts[before.cuts.length - 1];
			return cut ? { ...before, cuts: [...before.cuts.slice(0, -1), { ...cut, tolerance }] } : before;
		},
	);
	if (state.cuts.length)
		actionButton(
			clear,
			{ icon: "rotate-ccw", text: "Bring it all back", detail: "Undoes every click made here." },
			() => desk.commit({ ...state, cuts: [] }),
		);
	renderBackdrop(section(panel, "Behind the picture"), desk);
}

/** The colour behind clear areas and in the border, or none. */
function renderBackdrop(parent: HTMLElement, desk: Desk): void {
	const { state } = desk;
	const row = parent.createDiv({
		cls: "ims-swatches",
		attr: { role: "group", "aria-label": "Color behind the picture" },
	});
	const none = row.createEl("button", {
		cls: "ims-swatch is-clear",
		attr: { "aria-pressed": String(!state.backdrop) },
	});
	none.toggleClass("is-chosen", !state.backdrop);
	tip(none, "Clear areas stay clear.", "Nothing");
	none.addEventListener("click", () => desk.commit({ ...state, backdrop: null }));
	swatches(row, state.backdrop, (color) => desk.commit({ ...state, backdrop: color }));
}

function swatches(row: HTMLElement, chosen: string | null, choose: (color: string) => void): void {
	for (const [color, name] of COLORS) {
		const swatch = row.createEl("button", {
			cls: "ims-swatch",
			attr: { "aria-label": name, "aria-pressed": String(chosen === color) },
		});
		swatch.setCssProps({ "--ims-swatch": color });
		swatch.toggleClass("is-chosen", chosen === color);
		swatch.addEventListener("click", () => choose(color));
	}
	const own = row.createDiv({ cls: "ims-swatch-own" });
	own.toggleClass("is-chosen", chosen !== null && !COLORS.some(([color]) => color === chosen));
	tip(own, "Pick any color.", "Your own color");
	const picker = new ColorComponent(own).setValue(chosen ?? "#888888");
	const input = own.querySelector("input");
	input?.setAttribute("aria-label", "Your own color");
	// The picker reports every step of a drag. Only the last one counts.
	input?.addEventListener("change", () => choose(picker.getValue()));
}

function renderBorder(panel: HTMLElement, desk: Desk): void {
	const { state } = desk;
	const box = section(panel, "Around the picture");
	const percent = (value: number) => Math.round(value * 100);
	slider(
		box,
		desk,
		{
			name: "Border",
			detail: "Space on every side.",
			value: percent(state.border),
			limits: [0, 30, 1],
			unit: "%",
		},
		(before, value) => ({ ...before, border: value / 100, outputWidth: null }),
	);
	slider(
		box,
		desk,
		{
			name: "Round corners",
			detail: "From sharp to fully round.",
			value: percent(state.corners),
			limits: [0, 50, 1],
			unit: "%",
		},
		(before, value) => ({ ...before, corners: value / 100 }),
	);
	const shadow = { value: "on", name: "Shadow", icon: "layers", detail: "Lifts the picture off its border." };
	renderChoice<string>(
		box,
		"Shadow",
		[
			{ value: "off", name: "Flat", icon: "square", detail: "No shadow." },
			state.border ? shadow : { ...shadow, blocked: "A shadow needs room. Give the picture a border first." },
		],
		state.shadow && state.border ? "on" : "off",
		(value) => desk.commit({ ...state, shadow: value === "on" }),
	);
	renderBackdrop(section(panel, "Border color"), desk);
}

function renderSize(panel: HTMLElement, desk: Desk): void {
	const { state } = desk;
	const full = viewSize(state, page(state));
	const size = outputSize(state);
	const box = section(panel, "Saved size");
	const row = box.createDiv({ cls: "ims-size-fields" });
	const set = (width: number) => {
		const whole = Math.round(width);
		if (!Number.isFinite(width) || whole < 1 || whole > 16_384) return;
		desk.commit({ ...state, outputWidth: whole === Math.round(full.width) ? null : whole });
	};
	for (const [name, value, toWidth] of [
		["Width", size.width, (value: number) => value],
		["Height", size.height, (value: number) => (value * full.width) / full.height],
	] as const) {
		const label = row.createEl("label");
		label.createSpan({ text: name });
		const input = label.createEl("input", { type: "number", attr: { min: "1", max: "16384" } });
		input.value = String(value);
		input.addEventListener("change", () => set(toWidth(Number(input.value))));
	}
	const current = Math.round((size.width / full.width) * 100);
	renderChoice(
		box,
		"Part of the size it has",
		[25, 50, 75, 100].map((part) => ({
			value: String(part),
			name: part === 100 ? "Full" : `${part}%`,
			detail: `${Math.round((full.width * part) / 100)} pixels wide.`,
		})),
		String(current),
		(part) => set((full.width * Number(part)) / 100),
	);
	if (size.width > full.width)
		box.createDiv({ cls: "ims-panel-hint", text: "Larger than it was. That adds pixels, but no detail." });
}

function renderMarks(panel: HTMLElement, desk: Desk): void {
	const { selected, style } = desk;
	const kind = selected?.tool ?? desk.tool;
	if (kind === "move") {
		if (!desk.state.marks.length)
			panel.createDiv({
				cls: "ims-panel-hint",
				text: "Nothing has been drawn yet. Start with an arrow, a shape or text.",
			});
		return;
	}
	const look: Style = { ...style, ...(selected ?? {}), thickness: style.thickness };
	const options = section(panel, selected ? "Change it" : "Looks like");
	if (kind === "pen")
		renderChoice(options, "Kind of pen", PENS, look.marker ? "marker" : "pen", (value) =>
			desk.restyle({ marker: value === "marker" }),
		);
	if (kind === "arrow") renderChoice(options, "Ends", ENDS, look.ends, (ends) => desk.restyle({ ends }));
	if (kind === "shape") {
		renderChoice(options, "Shape", SHAPES, look.shape, (shape) => desk.restyle({ shape }));
		renderChoice(options, "Inside", FILLS, look.fill, (fill) => desk.restyle({ fill }));
	}
	if (kind === "text") renderChoice(options, "Letters", LOOKS, look.look, (value) => desk.restyle({ look: value }));
	if (kind === "cover") {
		renderChoice<CoverKind>(options, "Cover", COVERS, look.how, (how) => desk.restyle({ how }));
		options.createDiv({
			cls: "ims-panel-hint",
			text: COVERS.find(({ value }) => value === look.how)?.detail ?? "",
		});
	}
	const lit = kind === "shape" && look.fill === "spotlight";
	if (!lit && (kind !== "cover" || look.how === "solid")) {
		const row = section(panel, "Color").createDiv({
			cls: "ims-swatches",
			attr: { role: "group", "aria-label": "Color" },
		});
		swatches(row, look.color, (color) => desk.restyle({ color }));
	}
	if (!lit && kind !== "cover") {
		const row = section(panel, kind === "text" || kind === "step" ? "Size" : "Thickness").createDiv({
			cls: "ims-slider",
		});
		const thickness = selected ? Math.round(thicknessOf(selected, desk.size)) : style.thickness;
		const bar = range(row, "Size", [1, 10, 1], thickness);
		bar.addEventListener("change", () => desk.restyle({ thickness: Number(bar.value) }));
	}
	if (!selected) return;
	const more = panel.createDiv({ cls: "ims-panel-section ims-panel-row" });
	if (selected.tool === "text")
		actionButton(
			more,
			{ icon: "text-cursor-input", text: "Change the words", detail: "Or tap the words twice." },
			() => desk.rewrite(),
		);
	actionButton(
		more,
		{ icon: "copy", text: "Duplicate", detail: "Makes another one just like it. Ctrl or Cmd and D." },
		() => desk.duplicate(),
	);
	actionButton(more, { icon: "bring-to-front", text: "To front", detail: "Draws it over everything else." }, () =>
		desk.toFront(),
	);
	actionButton(
		more,
		{ icon: "trash-2", text: "Remove", detail: "Takes it off the picture. Delete.", cls: "mod-warning" },
		() => desk.remove(),
	);
}

/** The same thickness looks equally strong on a phone photo and a small icon. */
export function markSize(thickness: number, { width, height }: Size): number {
	return Math.max(1, (Math.max(width, height) / 1000) * thickness * 2);
}

function thicknessOf(mark: Mark, size: Size): number {
	return Math.min(10, Math.max(1, mark.size / ((Math.max(size.width, size.height) / 1000) * 2)));
}
