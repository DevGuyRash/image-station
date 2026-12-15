import { Component, Notice, setIcon } from "obsidian";
import type { PictureLink, PictureSize } from "../contracts";
import type ImageStation from "../main";
import { folderLabel } from "./dialogs";
import { errorText } from "./format";
import { renderChoice } from "./recipe-panel";
import { ALIGNMENTS, HEIGHT_UNITS, renderSizeControl, WIDTH_UNITS } from "./sizes-tab";

const PRESETS: { value: string; name: string; size: PictureSize }[] = [
	{ value: "small", name: "Small", size: { height: { value: 25, unit: "vh" } } },
	{ value: "medium", name: "Medium", size: { height: { value: 45, unit: "vh" } } },
	{ value: "large", name: "Large", size: { height: { value: 75, unit: "vh" } } },
	{ value: "full", name: "Full width", size: { width: { value: 100, unit: "%" } } },
];

/** Sizes one picture right where it sits in the note. The picture follows along until it is saved or dropped. */
export class SizePopover extends Component {
	private panel!: HTMLElement;
	private size: PictureSize;
	private readonly fromLink: boolean;
	private sizeTouched = false;
	private placeTouched = false;
	private settled = false;

	constructor(
		private readonly plugin: ImageStation,
		private readonly link: PictureLink,
	) {
		super();
		const { size, source } = plugin.display.explain(link.element);
		this.size = { ...size };
		this.fromLink = source === "link";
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
				if (!this.panel.contains(event.target as Node)) this.close();
			},
			{ capture: true },
		);
		this.registerDomEvent(
			doc,
			"keydown",
			(event) => {
				if (event.key !== "Escape") return;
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
		const top = Math.min(Math.max(picture.top, gap), win.innerHeight - height - gap);
		this.panel.setCssProps({ "--ims-left": `${Math.max(gap, left)}px`, "--ims-top": `${Math.max(gap, top)}px` });
	}

	private change(size: PictureSize, redraw: boolean): void {
		this.size = size;
		this.plugin.display.preview(this.link.element, size);
		if (redraw) this.render();
	}

	private render(): void {
		const { panel, size } = this;
		panel.empty();
		const head = panel.createDiv({ cls: "ims-popover-head" });
		head.createSpan({ text: "Picture size" });
		const close = head.createEl("button", {
			cls: "clickable-icon",
			attr: { "aria-label": "Close without saving" },
		});
		setIcon(close, "x");
		close.addEventListener("click", () => this.close());

		const same = (a: PictureSize, b: PictureSize) =>
			a.height?.value === b.height?.value &&
			a.height?.unit === b.height?.unit &&
			a.width?.value === b.width?.value &&
			a.width?.unit === b.width?.unit;
		renderChoice(
			panel,
			"Ready-made sizes",
			PRESETS,
			PRESETS.find((preset) => same(preset.size, size))?.value ?? null,
			(value) => {
				const preset = PRESETS.find((option) => option.value === value);
				this.sizeTouched = true;
				this.change({ ...preset?.size, align: size.align }, true);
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
		const place = panel.createDiv({ cls: "ims-size-control" });
		place.createSpan({ cls: "ims-size-name", text: "Place" });
		renderChoice(place, "Place", ALIGNMENTS, size.align ?? null, (align) => {
			this.placeTouched = true;
			this.change({ ...this.size, align: this.size.align === align ? undefined : align }, true);
		});

		panel.createDiv({ cls: "ims-row-note", text: this.origin() });
		const buttons = panel.createDiv({ cls: "ims-popover-buttons" });
		if (this.fromLink)
			buttons
				.createEl("button", { text: "Remove this size" })
				.addEventListener("click", () => void this.save(null));
		buttons
			.createEl("button", { cls: "mod-cta", text: "Save" })
			.addEventListener("click", () => void this.save(this.chosen()));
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
		if (this.sizeTouched || this.fromLink) {
			size.height = this.size.height;
			size.width = this.size.width;
		}
		if (this.placeTouched || this.fromLink) size.align = this.size.align;
		return size;
	}

	private async save(size: PictureSize | null): Promise<void> {
		const empty = !size || (!size.height && !size.width && !size.align);
		if (empty && !this.fromLink) {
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
