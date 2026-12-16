import { Menu, Notice, setIcon, setTooltip, type Setting, type TooltipPlacement } from "obsidian";
import { describeChange, formatBytes } from "./format";

/** One of Obsidian's palette colours, so a theme decides what each looks like. */
export type Tone = "red" | "orange" | "yellow" | "green" | "cyan" | "blue" | "purple" | "pink" | "faint";

/**
 * Says what something does when the pointer rests on it. The name comes first because the same text is what a screen
 * reader announces.
 */
export function tip(
	element: HTMLElement,
	detail: string,
	name = element.getText(),
	placement: TooltipPlacement = "top",
): void {
	setTooltip(element, name ? `${name}\n${detail}` : detail, {
		placement,
		classes: name ? ["ims-tip", "has-name"] : ["ims-tip"],
	});
}

export function icon(parent: HTMLElement, name: string, tone?: Tone): HTMLElement {
	const element = parent.createSpan({ cls: "ims-icon", attr: { "aria-hidden": "true" } });
	if (tone) element.setAttribute("data-tone", tone);
	setIcon(element, name);
	return element;
}

/** Puts a coloured icon in front of a setting's name, the same one everywhere that setting appears. */
export function mark(setting: Setting, symbol: string, tone: Tone): void {
	setting.nameEl.prepend(icon(setting.nameEl, symbol, tone));
}

/** A switch that says what each of its positions means. */
export function renderToggle(setting: Setting, on: boolean, detail: string, change: (on: boolean) => void): void {
	setting.addToggle((toggle) => {
		toggle.setValue(on).onChange(change);
		tip(toggle.toggleEl, detail, setting.nameEl.getText());
	});
}

/** A button that does something, as opposed to a choice that stays chosen. */
export function actionButton(
	parent: HTMLElement,
	options: { icon: string; text: string; detail: string; cls?: string },
	action: (event: MouseEvent) => void,
): HTMLButtonElement {
	const button = parent.createEl("button", { cls: `ims-action ${options.cls ?? ""}`.trim() });
	icon(button, options.icon);
	button.createSpan({ text: options.text });
	tip(button, options.detail, options.text);
	button.addEventListener("click", action);
	return button;
}

export interface Choice<T extends string> {
	value: T;
	name: string;
	/** What choosing it does, for the tooltip or the menu. */
	detail: string;
	icon?: string;
	tone?: Tone;
	/** How many things it stands for. */
	count?: number;
	/** Why it cannot be chosen now. */
	blocked?: string;
}

/**
 * Separate buttons of which one is on. `preview` gets the choice under the pointer, then null once it has left, so the
 * effect can be seen before clicking.
 */
export function renderChoice<T extends string>(
	parent: HTMLElement,
	title: string,
	options: Choice<T>[],
	chosen: T | null,
	choose: (value: T) => void,
	preview?: (value: T | null) => void,
): HTMLElement {
	const row = parent.createDiv({ cls: "ims-choices", attr: { role: "group", "aria-label": title } });
	for (const { value, name, detail, icon: symbol, tone, count, blocked } of options) {
		const on = value === chosen;
		const button = row.createEl("button", {
			cls: "ims-choice",
			attr: { "aria-pressed": String(on), "data-value": value },
		});
		button.toggleClass("is-chosen", on);
		if (tone) button.setAttribute("data-tone", tone);
		if (on || symbol) icon(button, on ? "check" : (symbol ?? ""));
		button.createSpan({ text: name });
		if (count !== undefined) button.createSpan({ cls: "ims-count", text: count.toLocaleString() });
		tip(button, blocked ?? detail, name);
		if (blocked) {
			button.setAttribute("aria-disabled", "true");
			button.addEventListener("click", () => new Notice(blocked));
			continue;
		}
		button.addEventListener("click", () => choose(value));
		if (!preview) continue;
		button.addEventListener("pointerenter", (event) => event.pointerType === "mouse" && preview(value));
		button.addEventListener("pointerleave", (event) => event.pointerType === "mouse" && preview(null));
	}
	return row;
}

/** A button showing the current choice. Its menu explains every option, not just names it. */
export function renderPicker<T extends string>(
	parent: HTMLElement,
	title: string,
	options: Choice<T>[],
	chosen: T,
	choose: (value: T) => void,
): HTMLButtonElement {
	const button = parent.createEl("button", {
		cls: "ims-picker",
		attr: { "aria-haspopup": "menu", "aria-expanded": "false" },
	});
	const label = button.createSpan({ cls: "ims-picker-label" });
	icon(button, "chevrons-up-down");
	const show = (value: T) => {
		const option = options.find((each) => each.value === value);
		label.setText(option?.name ?? value);
		button.setAttribute("data-value", value);
		tip(button, option?.detail ?? title, option?.name ?? value);
	};
	show(chosen);
	button.addEventListener("click", () => {
		const menu = new Menu().setUseNativeMenu(false);
		for (const { value, name, detail } of options)
			menu.addItem((item) =>
				item
					.setTitle(
						createFragment((text) => {
							text.createDiv({ cls: "ims-menu-name", text: name });
							text.createDiv({ cls: "ims-menu-detail", text: detail });
						}),
					)
					.setChecked(value === button.getAttribute("data-value"))
					.onClick(() => {
						show(value);
						choose(value);
					}),
			);
		// Says that the next press or Escape belongs to the menu, which lives outside the panel its button is in.
		button.setAttribute("aria-expanded", "true");
		menu.onHide(() => button.setAttribute("aria-expanded", "false"));
		const { left, bottom, width } = button.getBoundingClientRect();
		menu.showAtPosition({ x: left, y: bottom + 4, width, overlap: true }, button.doc);
	});
	return button;
}

export type Change = "smaller" | "bigger" | "same";

/** Too small a difference to call one. The same rounding decides the colour and the words. */
export function changeOf(before: number, after: number): Change {
	const percent = before > 0 ? Math.round((1 - after / before) * 100) : 0;
	return percent > 0 ? "smaller" : percent < 0 ? "bigger" : "same";
}

const ARROWS: Record<Change, string> = { smaller: "arrow-down", bigger: "arrow-up", same: "equal" };

/** "87% smaller" in green or "12% bigger" in red. The arrow and the words say it without the colour. */
export function renderChange(parent: HTMLElement, before: number, after: number): HTMLElement {
	const change = changeOf(before, after);
	const chip = parent.createSpan({ cls: "ims-change", attr: { "data-change": change } });
	icon(chip, ARROWS[change]);
	chip.createSpan({ text: describeChange(before, after) });
	tip(chip, `From ${formatBytes(before)} to ${formatBytes(after)}.`);
	return chip;
}

/** The weight of a file against `widest`: what stays, then what goes in green or what is added in red. */
export function paintBar(bar: HTMLElement, before: number, after: number, widest: number): void {
	if (!bar.hasChildNodes()) {
		bar.createDiv({ cls: "ims-bar-stays" });
		bar.createDiv({ cls: "ims-bar-differs" });
	}
	bar.setAttribute("data-change", changeOf(before, after));
	bar.setCssProps({
		"--ims-stays": `${(Math.min(before, after) / widest) * 100}%`,
		"--ims-differs": `${(Math.abs(before - after) / widest) * 100}%`,
	});
}

const KINDS: Record<string, { name: string; tone: Tone }> = {
	png: { name: "PNG", tone: "blue" },
	jpg: { name: "JPEG", tone: "yellow" },
	jpeg: { name: "JPEG", tone: "yellow" },
	webp: { name: "WebP", tone: "cyan" },
	avif: { name: "AVIF", tone: "purple" },
	gif: { name: "GIF", tone: "pink" },
	svg: { name: "SVG", tone: "orange" },
	jxl: { name: "JPEG XL", tone: "green" },
	psd: { name: "Photoshop", tone: "blue" },
	tif: { name: "TIFF", tone: "faint" },
	jfif: { name: "JPEG", tone: "yellow" },
};

/** The file type, always in the same colour. */
export function renderKind(parent: HTMLElement, extension: string): HTMLElement {
	const { name, tone } = KINDS[extension.toLowerCase()] ?? { name: extension.toUpperCase(), tone: "faint" };
	return parent.createSpan({ cls: "ims-kind", text: name, attr: { "data-tone": tone } });
}

/** Draws again without losing the place of someone using the keyboard. */
export function redraw(container: HTMLElement, draw: () => void): void {
	const focusable = () => Array.from(container.querySelectorAll<HTMLElement>("button, input, [tabindex]"));
	const index = focusable().indexOf(container.doc.activeElement as HTMLElement);
	container.empty();
	draw();
	if (index >= 0) focusable()[index]?.focus({ preventScroll: true });
}
