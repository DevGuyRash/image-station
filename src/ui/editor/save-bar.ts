import { Notice, type TFile } from "obsidian";
import type { StillFormat } from "../../contracts";
import type ImageStation from "../../main";
import { wayBack } from "../../words";
import { actionButton, redraw, renderChange, renderPicker, type Choice } from "../controls";
import { errorText, formatBytes } from "../format";
import type { Painter } from "./painter";
import { outputSize, type EditState } from "./state";

const STILLS: Record<string, StillFormat> = { png: "png", jpg: "jpeg", jpeg: "jpeg", webp: "webp", avif: "avif" };

const FORMATS: Choice<StillFormat>[] = [
	{ value: "webp", name: "WebP", detail: "Small, and opens almost everywhere." },
	{ value: "avif", name: "AVIF", detail: "Often the smallest. Older apps cannot open it." },
	{ value: "jpeg", name: "JPEG", detail: "Opens everywhere. Clear areas turn white." },
	{ value: "png", name: "PNG", detail: "Opens everywhere and keeps every pixel. Photos get big." },
];
type Keep = "all" | "high" | "small";
const KEEPS: Choice<Keep>[] = [
	{ value: "all", name: "Every pixel", detail: "Exactly what you see. The biggest file." },
	{ value: "high", name: "High detail", detail: "Looks the same. A good choice for most pictures." },
	{ value: "small", name: "Small file", detail: "Slightly soft if you look closely." },
];
const QUALITY: Record<Keep, number | null> = { all: null, high: 92, small: 75 };

/** Above this many pixels, finding out what a file weighs would keep the computer busy after every change. */
const WEIGHABLE = 8e6;

type Output = { state: EditState; format: StillFormat; keep: Keep };

/** The bottom of the editor: what to save as, what that weighs, and the buttons that save it. */
export class SaveBar {
	private format: StillFormat;
	private keep: Keep = "high";
	private state: EditState | null = null;
	private edited = false;
	private busy = false;
	private timer = 0;
	private stopper: AbortController | null = null;
	private last: (Output & { bytes: Promise<Uint8Array<ArrayBuffer>> }) | null = null;
	private weight!: HTMLElement;
	private buttons: HTMLButtonElement[] = [];

	constructor(
		private readonly bar: HTMLElement,
		private readonly plugin: ImageStation,
		private readonly painter: Painter,
		private readonly source: { file: TFile; vector: boolean; bytes: number },
		private readonly save: (asCopy: boolean) => void,
	) {
		this.format = source.vector ? "png" : (STILLS[source.file.extension.toLowerCase()] ?? "webp");
		if (this.format === "png") this.keep = "all";
		this.render();
	}

	dispose(): void {
		window.clearTimeout(this.timer);
		this.stopper?.abort();
	}

	/** Told about every finished change. */
	update(state: EditState, edited: boolean): void {
		this.state = state;
		this.edited = edited;
		this.allow();
		this.weigh();
	}

	setBusy(busy: boolean): void {
		this.busy = busy;
		this.allow();
	}

	/** The ending for the new file. Someone's own spelling, such as JPG, stays. */
	get extension(): string {
		const { extension } = this.source.file;
		if (STILLS[extension.toLowerCase()] === this.format) return extension;
		return this.format === "jpeg" ? "jpg" : this.format;
	}

	/** What the weight was measured on is also what gets saved. */
	encoded(state: EditState, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
		const { format, keep, last } = this;
		if (last?.state === state && last.format === format && last.keep === keep) return last.bytes;
		const bytes = this.painter.finished(state).then((canvas) => {
			const pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height);
			if (!pixels) throw new Error("This picture is too large to edit on this device.");
			return this.plugin.engine.encode(pixels, format, QUALITY[keep], { signal });
		});
		const made = (this.last = { state, format, keep, bytes });
		bytes.catch(() => {
			if (this.last === made) this.last = null;
		});
		return bytes;
	}

	/** PNG is the one type every app takes from a clipboard. */
	private async toClipboard(): Promise<void> {
		const { state } = this;
		if (!state) return;
		const png = this.painter
			.finished(state)
			.then((canvas) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png")))
			.then((blob) => {
				if (!blob) throw new Error("This picture is too large to copy on this device.");
				return blob;
			});
		try {
			// Handed over as a promise, because a phone only allows this right after a tap.
			await this.bar.win.navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
			new Notice("Copied. Paste it wherever you need it.");
		} catch (error) {
			new Notice(errorText(error), 10_000);
		}
	}

	/** Choosing another type is reason enough to save. */
	private get changed(): boolean {
		return this.edited || this.format !== STILLS[this.source.file.extension.toLowerCase()];
	}

	private allow(): void {
		for (const button of this.buttons) button.disabled = this.busy || !this.changed;
	}

	private weigh(): void {
		window.clearTimeout(this.timer);
		this.stopper?.abort();
		this.weight.empty();
		const { state } = this;
		if (!state || !this.changed) return;
		const { width, height } = outputSize(state);
		if (width * height > WEIGHABLE) return;
		this.weight.setText("…");
		const { signal } = (this.stopper = new AbortController());
		this.timer = window.setTimeout(() => {
			this.encoded(state, signal).then(
				({ length }) => {
					if (signal.aborted) return;
					this.weight.setText(formatBytes(length));
					if (!this.source.vector) renderChange(this.weight, this.source.bytes, length);
				},
				() => !signal.aborted && this.weight.empty(),
			);
		}, 600);
	}

	private render(): void {
		const { bar, source } = this;
		redraw(bar, () => {
			const type = bar.createDiv({ cls: "ims-editor-save-as" });
			type.createSpan({ text: "Save as" });
			renderPicker(type, "File type", FORMATS, this.format, (format) => {
				this.format = format;
				if (format === "png") this.keep = "all";
				else if (this.keep === "all") this.keep = "high";
				this.render();
				this.allow();
				this.weigh();
			});
			if (this.format !== "png")
				renderPicker(
					type,
					"Detail",
					this.format === "jpeg" ? KEEPS.filter(({ value }) => value !== "all") : KEEPS,
					this.keep,
					(keep) => {
						this.keep = keep;
						this.weigh();
					},
				);
			this.weight = type.createDiv({ cls: "ims-editor-weight", attr: { role: "status" } });
			const row = bar.createDiv({ cls: "ims-editor-buttons" });
			if (source.vector)
				row.createSpan({
					cls: "ims-row-note",
					text: "An SVG is a drawing, so the edited version is saved as a separate picture.",
				});
			actionButton(
				row,
				{
					icon: "clipboard-copy",
					text: "Copy",
					detail: "Puts the edited picture on the clipboard, to paste it somewhere else. Nothing is saved.",
				},
				() => void this.toClipboard(),
			);
			const copy = actionButton(
				row,
				{
					icon: "copy-plus",
					text: "Save a copy",
					detail: "Keeps the picture as it was and saves this next to it.",
					cls: source.vector ? "mod-cta" : "",
				},
				() => this.save(true),
			);
			this.buttons = [copy];
			if (source.vector) return;
			const detail = `Every note shows the edited picture. ${wayBack(this.plugin.settings)}`;
			const save = actionButton(row, { icon: "check", text: "Save", detail, cls: "mod-cta" }, () =>
				this.save(false),
			);
			this.buttons.push(save);
		});
	}
}
