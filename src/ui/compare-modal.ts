import { Menu, Modal, type TFile } from "obsidian";
import type { RunItem } from "../contracts";
import type ImageStation from "../main";
import { copyPicture } from "./clipboard";
import { actionButton } from "./controls";
import { errorText } from "./format";
import type { Viewer } from "./menus";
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
	private temporary: string | null = null;
	private closed = false;
	/** Where the picture is. A file that gets replaced is moved aside first, so its own path stops being true. */
	private path: string;
	/** Where each picture converted here came from, for when that is taken back. */
	private readonly origins = new Map<string, string>();
	private unfollow: (() => void) | null = null;

	constructor(
		private readonly plugin: ImageStation,
		private file: TFile,
	) {
		super(plugin.app);
		this.path = file.path;
		this.modalEl.addClass("ims-wide-modal");
	}

	/** Every picture in the folder as it is now, since converting one gives it another name. */
	private folder(): TFile[] {
		const name = new Intl.Collator(undefined, { numeric: true });
		return this.plugin.library
			.picturesUnder(this.path.split("/").slice(0, -1).join("/"), false)
			.sort((a, b) => name.compare(a.name, b.name));
	}

	override onOpen(): void {
		this.stage = new CompareStage(this.contentEl);
		const bar = this.contentEl.createDiv({ cls: "ims-view-bar" });
		if (this.folder().length > 1) {
			const turn = (symbol: string, text: string, by: number, key: string) => {
				const detail = `Shows the ${text.toLowerCase()} picture in this folder. The arrow keys do the same.`;
				actionButton(bar, { icon: symbol, text, detail }, () => this.turn(by));
				this.scope.register([], key, () => this.turn(by));
			};
			turn("arrow-left", "Previous", -1, "ArrowLeft");
			turn("arrow-right", "Next", 1, "ArrowRight");
		}
		const { plugin } = this;
		actionButton(
			bar,
			{
				icon: "clipboard-copy",
				text: "Copy",
				detail: "Puts the picture on the clipboard, to paste it somewhere else.",
			},
			() => void copyPicture(plugin, this.file),
		);
		const convert = actionButton(
			bar,
			{
				icon: "replace",
				text: "Convert",
				detail: "Makes it another type, here and in every note, or saves a copy as one.",
			},
			() => {
				const menu = new Menu();
				plugin.menus.addConversions(menu, this.file, this.viewer());
				convert.setAttribute("aria-expanded", "true");
				menu.onHide(() => convert.setAttribute("aria-expanded", "false"));
				const { left, top } = convert.getBoundingClientRect();
				menu.showAtPosition({ x: left, y: top, overlap: true }, convert.doc);
			},
		);
		convert.setAttrs({ "aria-haspopup": "menu", "aria-expanded": "false" });
		actionButton(bar, { icon: "pencil", text: "Edit", detail: "Crop, draw, write or change the colors." }, () =>
			this.edit(),
		);
		this.stage.element.addEventListener("contextmenu", (event) => {
			event.preventDefault();
			const menu = new Menu();
			plugin.menus.addPictureItems(menu, this.file, this.viewer());
			menu.showAtMouseEvent(event);
		});
		this.unfollow = plugin.history.onChange(() => this.follow());
		this.show(this.file);
	}

	private edit(): void {
		this.close();
		void this.plugin.edit(this.file);
	}

	/** For a menu about the picture shown now. By the time its work is done, another one may be. */
	private viewer(): Viewer {
		const { path } = this;
		return {
			edit: () => this.edit(),
			changed: (file) => {
				if (file.path !== path) this.origins.set(file.path, path);
				if (this.path === path) this.show(file);
			},
		};
	}

	/** Shows the original again after a change made here was taken back. */
	private follow(): void {
		const { vault } = this.app;
		let path: string | undefined = this.path;
		while (path && !vault.getFileByPath(path)) {
			const origin = this.origins.get(path);
			this.origins.delete(path);
			path = origin;
		}
		const file = path ? vault.getFileByPath(path) : null;
		if (file && file !== this.file) this.show(file);
	}

	private turn(by: number): void {
		const files = this.folder();
		const at = files.findIndex(({ path }) => path === this.path);
		const next = files[(at + by + files.length) % files.length];
		if (!next) return;
		// The buttons are about the next picture from here on, so the last one must not be what is on screen.
		this.stage.clear("");
		this.stage.setMessage("Opening", true);
		this.show(next);
	}

	private show(file: TFile): void {
		if (this.closed) return;
		const { stage } = this;
		this.file = file;
		this.path = file.path;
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
		this.unfollow?.();
		this.stage.destroy();
		this.release();
	}
}
