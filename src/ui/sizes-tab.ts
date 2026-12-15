import { Component, debounce, setIcon, SliderComponent, type TFile } from "obsidian";
import type { Align, SizeRule, SizeUnit, SizeValue } from "../contracts";
import type ImageStation from "../main";
import { chooseFolder, folderLabel } from "./dialogs";
import { countPictures } from "./format";
import { actionButton, icon, redraw, renderChoice, renderPicker, tip, type Choice, type Tone } from "./controls";
import { createThumb, isDrawable } from "./thumb";

export interface Unit extends Choice<SizeUnit> {
	max: number;
	start: number;
}

/** The limits offered for each unit; a slider covers them and the number field accepts anything. */
export const HEIGHT_UNITS: Unit[] = [
	{
		value: "vh",
		name: "% of the window height",
		detail: "Grows and shrinks with the Obsidian window. 100 is as tall as the window.",
		max: 100,
		start: 70,
	},
	{ value: "px", name: "pixels", detail: "The same height in every window.", max: 2000, start: 500 },
	{ value: "em", name: "lines of text", detail: "Grows with your text size.", max: 80, start: 25 },
];
export const WIDTH_UNITS: Unit[] = [
	{
		value: "%",
		name: "% of the note width",
		detail: "Follows the column your text is in. 100 is as wide as the text.",
		max: 100,
		start: 60,
	},
	{
		value: "vw",
		name: "% of the window width",
		detail: "Grows and shrinks with the whole Obsidian window, sidebars included.",
		max: 100,
		start: 50,
	},
	{ value: "px", name: "pixels", detail: "The same width in every window.", max: 2400, start: 600 },
	{ value: "em", name: "letters wide", detail: "Grows with your text size.", max: 120, start: 40 },
];
export const ALIGNMENTS: Choice<Align>[] = [
	{
		value: "left",
		name: "Left",
		icon: "align-start-vertical",
		detail: "Pictures start at the left edge of the text. Click again to leave the place alone.",
	},
	{
		value: "center",
		name: "Centered",
		icon: "align-center-vertical",
		detail: "Pictures sit in the middle of the text. Click again to leave the place alone.",
	},
	{
		value: "right",
		name: "Right",
		icon: "align-end-vertical",
		detail: "Pictures end at the right edge of the text. Click again to leave the place alone.",
	},
];

const REACHES: Choice<SizeRule["reach"]>[] = [
	{
		value: "stored",
		name: "kept in",
		detail: "Goes by where the picture file is. It gets this size in every note that shows it.",
	},
	{
		value: "shown",
		name: "shown by notes in",
		detail: "Goes by where the note is. Every picture in those notes gets this size, wherever its file is.",
	},
];
const FITS: Choice<SizeRule["fit"]>[] = [
	{ value: "limit", name: "at most", detail: "Shrinks bigger pictures to this size. Smaller ones stay as they are." },
	{ value: "exact", name: "always", detail: "Shrinks bigger pictures and stretches smaller ones to this size." },
];
const depths = (folder: string): Choice<"yes" | "no">[] => [
	{ value: "yes", name: "and the folders inside it", detail: `Reaches ${folder} and every folder in it.` },
	{ value: "no", name: "but not the folders inside it", detail: `Reaches only what is directly in ${folder}.` },
];

/** How big pictures look in notes, set for the whole vault or folder by folder. */
export class SizesTab extends Component {
	private root!: HTMLElement;
	private cards: Component | null = null;
	private readonly save = debounce(() => void this.plugin.saveSettings(), 250, true);

	constructor(
		private readonly plugin: ImageStation,
		private readonly parent: HTMLElement,
	) {
		super();
	}

	override onload(): void {
		this.root = this.parent.createDiv({ cls: "ims-sizes" });
		this.registerEvent(this.plugin.station.on("rules", () => this.render()));
		this.render();
	}

	override onunload(): void {
		this.save.run();
	}

	private get rules(): SizeRule[] {
		return this.plugin.settings.sizeRules;
	}

	private render(): void {
		if (this.cards) this.removeChild(this.cards);
		const cards = (this.cards = this.addChild(new Component()));
		redraw(this.root, () => this.renderRules(cards));
	}

	private renderRules(cards: Component): void {
		const intro = this.root.createDiv({ cls: "ims-sizes-intro" });
		intro.createDiv({ text: "Decide how big pictures look in your notes. The files are not changed." });
		intro.createDiv({
			cls: "ims-row-note",
			text: "A size set on one picture wins over these. When two folders fit, the deeper one wins.",
		});
		for (const rule of this.rules) this.renderRule(rule, cards);
		const buttons = this.root.createDiv({ cls: "ims-sizes-add" });
		if (!this.rules.some(({ folder }) => folder === ""))
			actionButton(
				buttons,
				{
					icon: "vault",
					text: "Set a size for the whole vault",
					detail: "For every picture, except where a folder or the picture itself has its own size.",
					cls: this.rules.length ? "" : "mod-cta",
				},
				() => this.add(""),
			);
		actionButton(
			buttons,
			{ icon: "folder-plus", text: "Set a size for a folder", detail: "Pick a folder, then its size." },
			() => chooseFolder(this.plugin.app, (folder) => this.add(folder)),
		);
	}

	private add(folder: string): void {
		this.plugin.addSizeRule(folder);
	}

	private renderRule(rule: SizeRule, owner: Component): void {
		const card = this.root.createDiv({ cls: "ims-rule" });
		card.toggleClass("is-off", !rule.enabled);
		const main = card.createDiv({ cls: "ims-rule-main" });
		const picture = new WindowSketch(card.createDiv({ cls: "ims-rule-sketch" }), this.plugin);
		const reach = debounce(() => void this.showReach(rule, footer, picture), 300, true);
		owner.register(() => reach.cancel());
		const changed = (again = false) => {
			picture.draw(rule);
			this.save();
			reach();
			if (again) {
				this.save.run();
				this.render();
			}
		};

		// The rule reads as a sentence whose words can be changed.
		const sentence = main.createDiv({ cls: "ims-sentence" });
		sentence.createSpan({ text: "Pictures" });
		renderPicker(sentence, "Which pictures", REACHES, rule.reach, (reach) => {
			rule.reach = reach;
			changed();
		});
		actionButton(
			sentence,
			{
				icon: rule.folder ? "folder" : "vault",
				text: folderLabel(rule.folder),
				detail: "Click to pick another folder.",
				cls: "ims-folder-button",
			},
			() =>
				chooseFolder(this.plugin.app, (folder) => {
					rule.folder = folder;
					changed(true);
				}),
		);
		if (rule.folder !== "")
			renderPicker(sentence, "Subfolders", depths(rule.folder), rule.recursive ? "yes" : "no", (value) => {
				rule.recursive = value === "yes";
				changed();
			});
		sentence.createSpan({ text: "are" });
		renderPicker(sentence, "How strictly", FITS, rule.fit, (fit) => {
			rule.fit = fit;
			changed();
		});

		const controls = main.createDiv({ cls: "ims-rule-controls" });
		renderSizeControl(controls, "Height", HEIGHT_UNITS, rule.size.height, (height, redraw) => {
			rule.size = { ...rule.size, height };
			changed(redraw);
		});
		renderSizeControl(controls, "Width", WIDTH_UNITS, rule.size.width, (width, redraw) => {
			rule.size = { ...rule.size, width };
			changed(redraw);
		});
		renderPlace(
			controls,
			rule.size.align,
			(align) => {
				rule.size = { ...rule.size, align };
				changed(true);
			},
			(align) => picture.draw(align ? { ...rule, size: { ...rule.size, align } } : rule),
		);

		const footer = main.createDiv({ cls: "ims-rule-footer" });
		footer.createEl("details", { cls: "ims-reach" }).createEl("summary", { text: "Counting pictures" });
		const tools = footer.createDiv({ cls: "ims-rule-tools" });
		actionButton(
			tools,
			rule.enabled
				? { icon: "eye-off", text: "Turn off", detail: "Keeps this setting but stops using it." }
				: { icon: "eye", text: "Turn on", detail: "Starts using this setting again." },
			() => {
				rule.enabled = !rule.enabled;
				changed(true);
			},
		);
		actionButton(
			tools,
			{ icon: "trash-2", text: "Remove", detail: "Deletes this setting. Your pictures stay.", cls: "is-danger" },
			() => {
				this.plugin.settings.sizeRules = this.rules.filter((other) => other !== rule);
				changed(true);
			},
		);
		picture.draw(rule);
		void this.showReach(rule, footer, picture);
	}

	/** Says, and shows, exactly which pictures a rule touches. */
	private async showReach(rule: SizeRule, footer: HTMLElement, sketch: WindowSketch): Promise<void> {
		const { app, engine, display } = this.plugin;
		const { changed: files, kept } = await display.reachOf(rule);
		const details = footer.querySelector<HTMLDetailsElement>(".ims-reach");
		if (!details?.isConnected) return;
		sketch.use(files.find((file) => isDrawable(file.extension)) ?? null);
		const wasOpen = details.open;
		details.empty();
		const summary = details.createEl("summary", { text: reachText(rule, files.length, kept.length) });
		tip(summary, "Click to see them.");
		const strip = details.createDiv({ cls: "ims-reach-strip" });
		const fill = () => {
			if (!details.open || strip.hasChildNodes()) return;
			for (const file of files.slice(0, 60)) tip(createThumb(strip, app, engine, file), file.path, "");
			if (files.length > 60) strip.createDiv({ cls: "ims-row-note", text: `and ${files.length - 60} more` });
		};
		details.addEventListener("toggle", fill);
		details.open = wasOpen;
		fill();
	}
}

function reachText(rule: SizeRule, changed: number, kept: number): string {
	if (!changed && !kept) return "No pictures here yet";
	const { width, height, align } = rule.size;
	if (!width && !height && !align) return `Set a height or width to change ${countPictures(changed + kept)}`;
	const others = `${kept} ${changed ? "more " : ""}${kept === 1 ? "has" : "have"} a closer size`;
	const count = changed ? countPictures(changed) : "no pictures";
	return `${rule.enabled ? "Changes" : "Off. Would change"} ${count}${kept ? `, ${others}` : ""}`;
}

/** A side's name in the same colour as its line in the sketch. */
function sideName(parent: HTMLElement, name: string, symbol: string, tone: Tone, detail: string): void {
	const label = parent.createSpan({ cls: "ims-size-name" });
	icon(label, symbol, tone);
	label.createSpan({ text: name });
	tip(label, detail, name);
}

export function renderPlace(
	parent: HTMLElement,
	chosen: Align | undefined,
	choose: (align: Align | undefined) => void,
	preview: (align: Align | null) => void,
): void {
	const row = parent.createDiv({ cls: "ims-size-control" });
	sideName(row, "Place", "align-horizontal-justify-center", "orange", "Where pictures sit across the note.");
	renderChoice(
		row,
		"Place",
		ALIGNMENTS,
		chosen ?? null,
		(align) => choose(align === chosen ? undefined : align),
		preview,
	);
}

/** Slider, number and unit for one side. An empty number means no limit on that side. */
export function renderSizeControl(
	parent: HTMLElement,
	name: "Height" | "Width",
	units: Unit[],
	value: SizeValue | undefined,
	change: (value: SizeValue | undefined, redraw: boolean) => void,
): void {
	const row = parent.createDiv({ cls: "ims-size-control" });
	if (name === "Height") sideName(row, name, "move-vertical", "purple", "How tall pictures are.");
	else sideName(row, name, "move-horizontal", "cyan", "How wide pictures are.");
	const side = name.toLowerCase();
	if (!value) {
		const first = units[0];
		actionButton(
			row,
			{ icon: "plus", text: `Set a ${side}`, detail: `There is no limit on the ${side} now.` },
			() => first && change({ value: first.start, unit: first.value }, true),
		);
		return;
	}
	// A bare % height means the window height, the same thing vh says.
	const unit = units.find((option) => option.value === value.unit) ?? (value.unit === "%" ? units[0] : undefined);
	const slider = new SliderComponent(row)
		.setLimits(1, unit?.max ?? 100, 1)
		.setDisplayFormat(() => "")
		.setInstant(true)
		.setValue(Math.min(value.value, unit?.max ?? 100));
	tip(slider.sliderEl, `Drag to change the ${side}. The other side follows, so nothing gets squashed.`, name);
	const number = row.createEl("input", {
		type: "number",
		cls: "ims-size-number",
		attr: { min: "1" },
	});
	tip(number, "Type any number, even one past the end of the slider.", `${name} as a number`);
	number.value = String(value.value);
	const written = { value: value.unit, name: value.unit, detail: "Written in the settings by hand." };
	renderPicker(row, `${name} unit`, unit ? units : [...units, written], unit?.value ?? value.unit, (chosen) => {
		const next = units.find((option) => option.value === chosen);
		if (next) change({ value: next.start, unit: next.value }, true);
	});
	let current = value;
	const update = (next: number) => {
		if (!Number.isFinite(next) || next <= 0) return;
		current = { ...current, value: next };
		if (Number(number.value) !== next) number.value = String(next);
		change(current, false);
	};
	slider.onChange(update);
	number.addEventListener("input", () => {
		const next = Number(number.value);
		update(next);
		if (next > 0) slider.setValue(next);
	});
	const clear = row.createEl("button", { cls: "clickable-icon" });
	tip(clear, `Pictures keep their own ${side}, up to the width of the note.`, `No ${side} limit`);
	setIcon(clear, "x");
	clear.addEventListener("click", () => change(undefined, true));
}

/** A small drawing of the Obsidian window with one of the rule's own pictures at the size it would have. */
class WindowSketch {
	private readonly frame: HTMLElement;
	private readonly image: HTMLImageElement;
	private readonly caption: HTMLElement;
	private rule: SizeRule | null = null;
	private file: TFile | null = null;

	constructor(
		parent: HTMLElement,
		private readonly plugin: ImageStation,
	) {
		this.frame = parent.createDiv({ cls: "ims-sketch", attr: { "aria-hidden": "true" } });
		const note = this.frame.createDiv({ cls: "ims-sketch-note" });
		for (let line = 0; line < 2; line++) note.createDiv({ cls: "ims-sketch-line" });
		const box = note.createDiv({ cls: "ims-sketch-picture" });
		this.image = box.createEl("img", { attr: { alt: "" } });
		box.createDiv({ cls: "ims-sketch-height" });
		box.createDiv({ cls: "ims-sketch-width" });
		for (let line = 0; line < 8; line++) note.createDiv({ cls: "ims-sketch-line" });
		this.caption = parent.createDiv({ cls: "ims-row-note" });
		this.image.addEventListener("load", () => this.rule && this.draw(this.rule));
	}

	use(file: TFile | null): void {
		if (file?.path === this.file?.path) return;
		this.file = file;
		if (file) this.image.src = this.plugin.app.vault.getResourcePath(file);
		else this.image.removeAttribute("src");
		if (this.rule) this.draw(this.rule);
	}

	draw(rule: SizeRule): void {
		this.rule = rule;
		const win = this.frame.win;
		const scale = (this.frame.clientWidth || 280) / win.innerWidth;
		const column = this.noteWidth(win);
		const natural = { width: this.image.naturalWidth || 1600, height: this.image.naturalHeight || 1000 };
		const width = rule.size.width ? toPixels(rule.size.width, "width", win, column) : Infinity;
		const height = rule.size.height ? toPixels(rule.size.height, "height", win, column) : Infinity;
		let factor = Math.min(width / natural.width, height / natural.height);
		if (rule.fit === "limit" || !Number.isFinite(factor)) factor = Math.min(factor, 1);
		factor = Math.min(factor, column / natural.width);
		const shown = { width: natural.width * factor, height: natural.height * factor };
		this.frame.setCssProps({
			"--ims-window-ratio": `${win.innerWidth} / ${win.innerHeight}`,
			"--ims-note-width": `${column * scale}px`,
			"--ims-picture-width": `${shown.width * scale}px`,
			"--ims-picture-height": `${shown.height * scale}px`,
		});
		this.frame.setAttribute("data-align", rule.size.align ?? "left");
		this.frame.toggleClass("has-height", rule.size.height !== undefined);
		this.frame.toggleClass("has-width", rule.size.width !== undefined);
		this.caption.setText(
			this.file
				? `${this.file.name} would be ${Math.round(shown.width)} × ${Math.round(shown.height)} pixels in this window`
				: "A sample picture in a window the size of yours",
		);
	}

	/** Width of the text in an open note, or a fair guess when none is open. */
	private noteWidth(win: Window): number {
		const texts = Array.from(win.document.querySelectorAll<HTMLElement>(".markdown-preview-sizer, .cm-sizer"));
		const widest = Math.max(0, ...texts.map((text) => text.clientWidth));
		return widest || Math.min(win.innerWidth * 0.7, 1000);
	}
}

function toPixels({ value, unit }: SizeValue, side: "width" | "height", win: Window, column: number): number {
	const text = parseFloat(win.getComputedStyle(win.document.body).fontSize) || 16;
	const bases: Record<SizeUnit, number> = {
		px: 1,
		"%": side === "height" ? win.innerHeight / 100 : column / 100,
		vh: win.innerHeight / 100,
		vw: win.innerWidth / 100,
		vmin: Math.min(win.innerWidth, win.innerHeight) / 100,
		vmax: Math.max(win.innerWidth, win.innerHeight) / 100,
		em: text,
		rem: text,
	};
	return value * bases[unit];
}
