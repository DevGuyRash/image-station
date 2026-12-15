import { Modal, type TFile } from "obsidian";
import type { RunItem } from "../contracts";
import type ImageStation from "../main";
import { errorText } from "./format";
import { CompareStage } from "./stage";
import { svgType } from "./optimize-tab";
import { pictureUrl } from "./thumb";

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
		const undrawable = /\.(heic|heif|tiff?)$/i.test(this.item.originalPath);
		const blob = undrawable
			? await engine.preview(original.slice(0), this.item.originalPath, 2400)
			: new Blob([original], { type: svgType(this.item.originalPath) });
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

/** One picture, as large as the window allows. */
export class ViewModal extends Modal {
	private stage: CompareStage | null = null;
	private url: { url: string; temporary: boolean } | null = null;

	constructor(
		private readonly plugin: ImageStation,
		private readonly file: TFile,
	) {
		super(plugin.app);
		this.modalEl.addClass("ims-wide-modal");
		this.setTitle(file.name);
	}

	override onOpen(): void {
		const stage = new CompareStage(this.contentEl);
		this.stage = stage;
		pictureUrl(this.app, this.plugin.engine, this.file, 4096).then(
			(url) => {
				this.url = url;
				stage.show({ url: url.url, label: this.file.name, bytes: this.file.stat.size }, null);
			},
			(error: unknown) => stage.clear(errorText(error)),
		);
	}

	override onClose(): void {
		this.stage?.destroy();
		if (this.url?.temporary) URL.revokeObjectURL(this.url.url);
	}
}
