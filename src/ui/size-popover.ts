import { Component, Notice, setIcon } from "obsidian";
import type { PictureLink, PictureSize } from "../contracts";
import { PRESETS } from "../display/size";
import type ImageStation from "../main";
import { folderLabel } from "./dialogs";
import { errorText } from "./format";
import { actionButton, icon, renderChoice, tip, type Choice } from "./controls";
import { HEIGHT_UNITS, renderPlace, renderSizeControl, WIDTH_UNITS } from "./sizes-tab";

const NAMES = { small: "Small", medium: "Medium", large: "Large", full: "Full width" };
const READY_MADE = (Object.keys(PRESETS) as (keyof typeof PRESETS)[]).map((value) => ({
	value,
	name: NAMES[value],
	detail: `${PRESETS[value]}% of the note's width.`,
	size: { width: { value: PRESETS[value], unit: "%" } } satisfies PictureSize,
})) satisfies Choice<string>[];

/** Sizes one picture right where it sits in the note. The picture follows along until it is saved or dropped. */
export class SizePopover extends Component {
	private panel!: HTMLElement;
	private size: PictureSize;
	/** Which parts are already written on the link. */
	private readonly onLink: { size: boolean; place: boolean };
	private sizeTouched = false;
	private placeTouched = false;
	private settled = false;
	private top = 0;

	constructor(
		private readonly plugin: ImageStation,
		private readonly link: PictureLink,
	) {
		super();
		const { size, source, alignSource } = plugin.display.explain(link.element);
		this.size = { ...size };
		this.onLink = { size: source === "link", place: alignSource === "link" };
	}

	override onload(): void {
		const { doc, win } = this.link.element;
		this.panel = doc.body.createDiv({
			cls: "ims-popover",
			attr: { role: "dialog", "aria-label": "Picture size", tabindex: "-1" },
		});
		this.render();
		this.place();
		this.panel.focus({ preventScroll: true });
		this.registerDomEvent(
			doc,
			"pointerdown",
			(event) => {
				if (!this.menuOpen && !this.panel.contains(event.target as Node)) this.close();
			},
			{ capture: true },
		);
		this.registerDomEvent(
			doc,
			"keydown",
			(event) => {
				if (event.key !== "Escape" || this.menuOpen) return;
				event.stopPropagation();
				this.close();
			},
			{ capture: true },
		);
		this.registerDomEvent(win, "resize", () => this.place());
		this.registerEvent(
			this.plugin.app.workspace.on("layout-change", () => !this.link.element.isConnected && this.close()),
		);
	}

	override onunload(): void {
		if (!this.settled) this.plugin.display.preview(this.link.element, null);
		this.panel.remove();
	}

	private get menuOpen(): boolean {
		return this.panel.querySelector('[aria-expanded="true"]') !== null;
	}

	private close(): void {
		this.plugin.removeChild(this);
	}

	/** Beside the picture where there is room, and always fully inside the window. */
	private place(): void {
		const win = this.link.element.win;
		const picture = this.link.element.getBoundingClientRect();
		const { offsetWidth: width, offsetHeight: height } = this.panel;
		const gap = 12;
		const beside = picture.right + gap + width < win.innerWidth ? picture.right + gap : picture.left - gap - width;
		const left = beside >= gap ? beside : win.innerWidth - width - gap;
		this.panel.setCssProps({ "--ims-left": `${Math.max(gap, left)}px` });
		this.placeTop(Math.max(picture.top, gap), height, win);
	}

	private placeTop(wanted: number, height: number, win: Window, gap = 12): void {
		this.top = Math.max(gap, Math.min(wanted, win.innerHeight - height - gap));
		this.panel.setCssProps({ "--ims-top": `${this.top}px` });
	}

	private change(size: PictureSize, redraw: boolean): void {
		this.size = size;
		this.plugin.display.preview(this.link.element, this.chosen());
		if (!redraw) return;
		this.render();
		// It may have grown past the bottom edge. It stays put otherwise, even when the picture moves.
		this.placeTop(this.top, this.panel.offsetHeight, this.link.element.win);
	}

	private render(): void {
		const { panel, size } = this;
		panel.empty();
		const preview = (size: PictureSize | null) =>
			this.plugin.display.preview(this.link.element, { ...this.chosen(), ...size });
		const head = panel.createDiv({ cls: "ims-popover-head" });
		icon(head, "scaling", "cyan");
		head.createSpan({ text: "Picture size" });
		const close = head.createEl("button", { cls: "clickable-icon" });
		setIcon(close, "x");
		tip(close, "The picture goes back to the size it had.", "Close without saving");
		close.addEventListener("click", () => this.close());

		const same = (a: PictureSize, b: PictureSize) =>
			a.height?.value === b.height?.value &&
			a.height?.unit === b.height?.unit &&
			a.width?.value === b.width?.value &&
			a.width?.unit === b.width?.unit;
		renderChoice(
			panel,
			"Ready-made sizes",
			READY_MADE,
			READY_MADE.find((preset) => same(preset.size, size))?.value ?? null,
			(value) => {
				const preset = READY_MADE.find((option) => option.value === value);
				this.sizeTouched = true;
				this.change({ ...preset?.size, align: size.align }, true);
			},
			(value) => {
				const preset = READY_MADE.find((option) => option.value === value);
				preview(preset ? { height: undefined, ...preset.size } : null);
			},
		);
		renderSizeControl(panel, "Height", HEIGHT_UNITS, size.height, (height, redraw) => {
			this.sizeTouched = true;
			this.change({ ...this.size, height }, redraw);
		});
		renderSizeControl(panel, "Width", WIDTH_UNITS, size.width, (width, redraw) => {
			this.sizeTouched = true;
			this.change({ ...this.size, width }, redraw);
		});
		renderPlace(
			panel,
			size.align,
			(align) => {
				this.placeTouched = true;
				this.change({ ...this.size, align }, true);
			},
			(align) => preview(align && { align }),
		);

		if (!this.sizeTouched && !this.placeTouched) panel.createDiv({ cls: "ims-row-note", text: this.origin() });
		const buttons = panel.createDiv({ cls: "ims-popover-buttons" });
		if (this.onLink.size || this.onLink.place)
			actionButton(
				buttons,
				{
					icon: "eraser",
					text: "Remove this size",
					detail: "Takes it out of the link, so the picture follows its folder or note.",
				},
				() => void this.save(null),
			);
		actionButton(
			buttons,
			{ icon: "check", text: "Save", detail: "Writes the size into this picture's link.", cls: "mod-cta" },
			() => void this.save(this.chosen()),
		);
	}

	private origin(): string {
		const { source, rule } = this.plugin.display.explain(this.link.element);
		if (source === "link") return "This size is written on the picture itself.";
		if (source === "note") return "This size comes from the note's image-size property.";
		if (source === "rule" && rule)
			return `This size comes from your setting for ${rule.folder ? folderLabel(rule.folder) : "the whole vault"}.`;
		return "No size is set, so the picture fills the note if it can.";
	}

	/** Only what was changed here goes on the link; the rest keeps following the note or folder. */
	private chosen(): PictureSize {
		const size: PictureSize = {};
		if (this.sizeTouched || this.onLink.size) {
			size.height = this.size.height;
			size.width = this.size.width;
		}
		if (this.placeTouched || this.onLink.place) size.align = this.size.align;
		return size;
	}

	private async save(size: PictureSize | null): Promise<void> {
		const empty = !size || (!size.height && !size.width && !size.align);
		if (empty && !this.onLink.size && !this.onLink.place) {
			this.close();
			return;
		}
		try {
			await this.plugin.display.setLinkSize(this.link, empty ? null : size);
			this.settled = true;
		} catch (error) {
			new Notice(errorText(error), 10_000);
		}
		this.close();
	}
}
