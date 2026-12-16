import { Modal, type TFile } from "obsidian";
import type { RunItem } from "../contracts";
import type ImageStation from "../main";
import { actionButton } from "./controls";
import { errorText } from "./format";
import { CompareStage } from "./stage";
import { svgType } from "./optimize-tab";
import { isDrawable, pictureUrl } from "./thumb";

/** A stored original next to the picture in use now. */
export class CompareModal extends Modal {
	private stage: CompareStage | null = null;
	private urls: string[] = [];

	constructor(
		private readonly plugin: ImageStation,
		private readonly runId: string,
		private readonly item: RunItem,
		private readonly file: TFile,
	) {
		super(plugin.app);
		this.modalEl.addClass("ims-wide-modal");
		this.setTitle(file.name);
	}

	override onOpen(): void {
		this.stage = new CompareStage(this.contentEl);
		this.stage.setMessage("Opening", true);
		this.load().catch((error: unknown) => this.stage?.clear(errorText(error)));
	}

	private async load(): Promise<void> {
		const { history, engine, app } = this.plugin;
		const original = await history.readOriginal(this.runId, this.item.id);
		if (!original) {
			this.stage?.clear("The original was deleted, so there is nothing to compare with.");
			return;
		}
		const { originalPath } = this.item;
		const blob = isDrawable(originalPath.split(".").pop() ?? "")
			? new Blob([original], { type: svgType(originalPath) })
			: await engine.preview(original.slice(0), originalPath, 2400);
		const before = URL.createObjectURL(blob);
		const now = await pictureUrl(app, engine, this.file, 2400);
		this.urls.push(before, ...(now.temporary ? [now.url] : []));
		this.stage?.show(
			{ url: before, label: "Before", bytes: original.byteLength },
			{ url: now.url, label: "After", bytes: this.file.stat.size },
		);
	}

	override onClose(): void {
		this.stage?.destroy();
		for (const url of this.urls) URL.revokeObjectURL(url);
	}
}

/** One picture, as large as the window allows, with the others in its folder one key away. */
export class ViewModal extends Modal {
	private stage!: CompareStage;
	private readonly files: TFile[];
	private temporary: string | null = null;
	private closed = false;

	constructor(
		private readonly plugin: ImageStation,
		private file: TFile,
	) {
		super(plugin.app);
		this.modalEl.addClass("ims-wide-modal");
		const name = new Intl.Collator(undefined, { numeric: true });
		this.files = plugin.library
			.picturesUnder(file.parent?.path ?? "", false)
			.sort((a, b) => name.compare(a.name, b.name));
	}

	override onOpen(): void {
		this.stage = new CompareStage(this.contentEl);
		const bar = this.contentEl.createDiv({ cls: "ims-view-bar" });
		if (this.files.length > 1) {
			const turn = (symbol: string, text: string, by: number, key: string) => {
				const detail = `Shows the ${text.toLowerCase()} picture in this folder. The arrow keys do the same.`;
				actionButton(bar, { icon: symbol, text, detail }, () => this.turn(by));
				this.scope.register([], key, () => this.turn(by));
			};
			turn("arrow-left", "Previous", -1, "ArrowLeft");
			turn("arrow-right", "Next", 1, "ArrowRight");
		}
		actionButton(bar, { icon: "pencil", text: "Edit", detail: "Crop, draw, write or change the colors." }, () => {
			this.close();
			void this.plugin.edit(this.file);
		});
		this.show();
	}

	private turn(by: number): void {
		const { files, file } = this;
		const next = files[(files.indexOf(file) + by + files.length) % files.length];
		if (!next) return;
		this.file = next;
		this.show();
	}

	private show(): void {
		const { file, stage } = this;
		this.setTitle(file.name);
		pictureUrl(this.app, this.plugin.engine, file, 4096).then(
			({ url, temporary }) => {
				// Another picture may have been asked for meanwhile.
				if (this.closed || this.file !== file) {
					if (temporary) URL.revokeObjectURL(url);
					return;
				}
				this.release();
				if (temporary) this.temporary = url;
				stage.show({ url, label: file.name, bytes: file.stat.size }, null);
			},
			(error: unknown) => this.file === file && stage.clear(errorText(error)),
		);
	}

	private release(): void {
		if (this.temporary) URL.revokeObjectURL(this.temporary);
		this.temporary = null;
	}

	override onClose(): void {
		this.closed = true;
		this.stage.destroy();
		this.release();
	}
}
