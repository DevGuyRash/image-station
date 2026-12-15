import { Component, debounce, setIcon, SliderComponent, type TFile } from "obsidian";
import type { Align, SizeRule, SizeUnit, SizeValue } from "../contracts";
import type ImageStation from "../main";
import { chooseFolder, folderLabel } from "./dialogs";
import { countPictures } from "./format";
import { renderChoice } from "./recipe-panel";
import { createThumb, isDrawable } from "./thumb";

/** The limits offered for each unit; a slider covers them and the number field accepts anything. */
export const HEIGHT_UNITS: { unit: SizeUnit; name: string; max: number; start: number }[] = [
	{ unit: "vh", name: "% of the window height", max: 100, start: 70 },
	{ unit: "px", name: "pixels", max: 2000, start: 500 },
	{ unit: "em", name: "lines of text", max: 80, start: 25 },
];
export const WIDTH_UNITS: { unit: SizeUnit; name: string; max: number; start: number }[] = [
	{ unit: "%", name: "% of the note width", max: 100, start: 60 },
	{ unit: "vw", name: "% of the window width", max: 100, start: 50 },
	{ unit: "px", name: "pixels", max: 2400, start: 600 },
	{ unit: "em", name: "letters wide", max: 120, start: 40 },
];
export const ALIGNMENTS: { value: Align; name: string }[] = [
	{ value: "left", name: "Left" },
	{ value: "center", name: "Centered" },
	{ value: "right", name: "Right" },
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
		this.cards = this.addChild(new Component());
		this.root.empty();
		const intro = this.root.createDiv({ cls: "ims-sizes-intro" });
		intro.createDiv({ text: "Decide how big pictures look in your notes. The files are not changed." });
		intro.createDiv({
			cls: "ims-row-note",
			text: "A size set on one picture wins over these. When two folders fit, the deeper one wins.",
		});
		for (const rule of this.rules) this.renderRule(rule, this.cards);
		const buttons = this.root.createDiv({ cls: "ims-sizes-add" });
		if (!this.rules.some(({ folder }) => folder === "")) {
			buttons
				.createEl("button", { text: "Set a size for the whole vault", cls: this.rules.length ? "" : "mod-cta" })
				.addEventListener("click", () => this.add(""));
		}
		buttons
			.createEl("button", { text: "Set a size for a folder" })
			.addEventListener("click", () => chooseFolder(this.plugin.app, (folder) => this.add(folder)));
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
		const changed = (redraw = false) => {
			picture.draw(rule);
			this.save();
			reach();
			if (redraw) {
				this.save.run();
				this.render();
			}
		};

		// The rule reads as a sentence whose words can be changed.
		const sentence = main.createDiv({ cls: "ims-sentence" });
		sentence.createSpan({ text: "Pictures" });
		this.select(
			sentence,
			"Which pictures",
			[
				["stored", "kept in"],
				["shown", "shown by notes in"],
			],
			rule.reach,
			(value) => {
				rule.reach = value as SizeRule["reach"];
				changed();
			},
		);
		sentence
			.createEl("button", { cls: "ims-folder-button", text: folderLabel(rule.folder) })
			.addEventListener("click", () =>
				chooseFolder(this.plugin.app, (folder) => {
					rule.folder = folder;
					changed(true);
				}),
			);
		if (rule.folder !== "") {
			this.select(
				sentence,
				"Subfolders",
				[
					["yes", "and the folders inside it"],
					["no", "but not the folders inside it"],
				],
				rule.recursive ? "yes" : "no",
				(value) => {
					rule.recursive = value === "yes";
					changed();
				},
			);
		}
		sentence.createSpan({ text: "are" });
		this.select(
			sentence,
			"How strictly",
			[
				["limit", "at most"],
				["exact", "always"],
			],
			rule.fit,
			(value) => {
				rule.fit = value as SizeRule["fit"];
				changed();
			},
		);

		const controls = main.createDiv({ cls: "ims-rule-controls" });
		renderSizeControl(controls, "Height", HEIGHT_UNITS, rule.size.height, (height, redraw) => {
			rule.size = { ...rule.size, height };
			changed(redraw);
		});
		renderSizeControl(controls, "Width", WIDTH_UNITS, rule.size.width, (width, redraw) => {
			rule.size = { ...rule.size, width };
			changed(redraw);
		});
		const place = controls.createDiv({ cls: "ims-size-control" });
		place.createSpan({ cls: "ims-size-name", text: "Place" });
		renderChoice(place, "Place", ALIGNMENTS, rule.size.align ?? null, (align) => {
			rule.size = { ...rule.size, align: rule.size.align === align ? undefined : align };
			changed(true);
		});

		const footer = main.createDiv({ cls: "ims-rule-footer" });
		footer.createEl("details", { cls: "ims-reach" }).createEl("summary", { text: "Counting pictures" });
		const tools = footer.createDiv({ cls: "ims-rule-tools" });
		tools.createEl("button", { text: rule.enabled ? "Turn off" : "Turn on" }).addEventListener("click", () => {
			rule.enabled = !rule.enabled;
			changed(true);
		});
		tools.createEl("button", { text: "Remove" }).addEventListener("click", () => {
			this.plugin.settings.sizeRules = this.rules.filter((other) => other !== rule);
			changed(true);
		});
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
		details.createEl("summary", { text: reachText(rule, files.length, kept.length) });
		const strip = details.createDiv({ cls: "ims-reach-strip" });
		const fill = () => {
			if (!details.open || strip.hasChildNodes()) return;
			for (const file of files.slice(0, 60))
				createThumb(strip, app, engine, file).setAttribute("title", file.path);
			if (files.length > 60) strip.createDiv({ cls: "ims-row-note", text: `and ${files.length - 60} more` });
		};
		details.addEventListener("toggle", fill);
		details.open = wasOpen;
		fill();
	}

	private select(
		parent: HTMLElement,
		label: string,
		options: [string, string][],
		value: string,
		choose: (value: string) => void,
	): void {
		const select = parent.createEl("select", { cls: "dropdown", attr: { "aria-label": label } });
		for (const [option, text] of options) select.createEl("option", { value: option, text });
		select.value = value;
		select.addEventListener("change", () => choose(select.value));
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

/** Slider, number and unit for one side. An empty number means no limit on that side. */
export function renderSizeControl(
	parent: HTMLElement,
	name: string,
	units: { unit: SizeUnit; name: string; max: number; start: number }[],
	value: SizeValue | undefined,
	change: (value: SizeValue | undefined, redraw: boolean) => void,
): void {
	const row = parent.createDiv({ cls: "ims-size-control" });
	row.createSpan({ cls: "ims-size-name", text: name });
	if (!value) {
		const first = units[0];
		row.createEl("button", { text: `Set a ${name.toLowerCase()}` }).addEventListener(
			"click",
			() => first && change({ value: first.start, unit: first.unit }, true),
		);
		return;
	}
	// A bare % height means the window height, the same thing vh says.
	const unit = units.find((option) => option.unit === value.unit) ?? (value.unit === "%" ? units[0] : undefined);
	const slider = new SliderComponent(row)
		.setLimits(1, unit?.max ?? 100, 1)
		.setDisplayFormat(() => "")
		.setInstant(true)
		.setValue(Math.min(value.value, unit?.max ?? 100));
	slider.sliderEl.setAttribute("aria-label", name);
	const number = row.createEl("input", {
		type: "number",
		cls: "ims-size-number",
		attr: { min: "1", "aria-label": `${name} as a number` },
	});
	number.value = String(value.value);
	const select = row.createEl("select", { cls: "dropdown", attr: { "aria-label": `${name} unit` } });
	for (const option of units) select.createEl("option", { value: option.unit, text: option.name });
	if (!unit) select.createEl("option", { value: value.unit, text: value.unit });
	select.value = unit?.unit ?? value.unit;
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
	select.addEventListener("change", () => {
		const next = units.find((option) => option.unit === select.value);
		if (next) change({ value: next.start, unit: next.unit }, true);
	});
	const clear = row.createEl("button", {
		cls: "clickable-icon",
		attr: { "aria-label": `No ${name.toLowerCase()} limit` },
	});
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
		this.image = note.createEl("img", { attr: { alt: "" } });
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
