import { Menu, Notice, TFile, TFolder, type TAbstractFile } from "obsidian";
import type { CopyFormat, OutputFormat, PictureLink, Recipe } from "../contracts";
import type ImageStation from "../main";
import { tidy } from "../recipe";
import { copyPicture, type Shown } from "./clipboard";
import { openEditor } from "./editor/modal";
import { countPictures } from "./format";
import { SizePopover } from "./size-popover";

const CONVERSIONS: { format: OutputFormat; name: string; extensions: string[] }[] = [
	{ format: "webp", name: "WebP", extensions: ["webp"] },
	{ format: "avif", name: "AVIF", extensions: ["avif"] },
	{ format: "jpeg", name: "JPEG", extensions: ["jpg", "jpeg"] },
	{ format: "png", name: "PNG", extensions: ["png"] },
	{ format: "gif", name: "GIF", extensions: ["gif"] },
	{ format: "svg", name: "SVG, as shapes", extensions: ["svg"] },
];
/** Obsidian shows none of these in a note, so they are only made next to the picture. */
const COPIES: { format: CopyFormat; name: string }[] = [
	{ format: "pdf", name: "PDF" },
	{ format: "tiff", name: "TIFF, for printing" },
	{ format: "ico", name: "ICO, for icons" },
	{ format: "bmp", name: "BMP, for old apps" },
	{ format: "jxl", name: "JPEG XL" },
];
const SECTION = "image-station";
/** Pictures that fill a tab, or the screen after a click. Obsidian has no menu for these. */
const ALONE = '.workspace-leaf-content[data-type="image"] .image-container img, .lightbox img';

interface Option {
	title: string;
	action: () => void;
}

/** What is different in a window that shows one picture and stays open. */
export interface Viewer {
	edit(): void;
	/** The picture was replaced by this one. */
	changed(file: TFile): void;
}

/** Everything the station adds to right-click menus, in the file list, the library and inside notes. */
export class PictureMenus {
	/** The picture under the latest right-click, so a menu Obsidian builds can offer to size it. */
	private pointed: PictureLink | null = null;
	/** The same for what is there when it is not a picture from the vault, so that it can be copied. */
	private shown: Shown | null = null;

	constructor(private readonly plugin: ImageStation) {
		const { workspace } = plugin.app;
		plugin.registerEvent(workspace.on("file-menu", (menu, file, source) => this.onFileMenu(menu, file, source)));
		plugin.registerEvent(workspace.on("files-menu", (menu, files) => this.onFilesMenu(menu, files)));
		this.watch(activeDocument);
		plugin.registerEvent(workspace.on("window-open", (_, win) => this.watch(win.document)));
	}

	private watch(doc: Document): void {
		this.plugin.registerDomEvent(
			doc,
			"contextmenu",
			(event) => {
				this.pointed = this.plugin.display.findPicture(event.target);
				this.shown = this.shownAt(event.target as Element);
				if (!event.defaultPrevented) this.onRenderedMenu(event);
			},
			{ capture: true },
		);
	}

	/**
	 * Right-clicking a picture in reading view, a callout or an embedded note makes Obsidian zoom it or show the menu of
	 * what surrounds it. This gives it the picture menu live preview has. A left click still zooms.
	 */
	private onRenderedMenu(event: MouseEvent): void {
		const menu = new Menu();
		const { workspace } = this.plugin.app;
		const link = this.pointed;
		const alone = (event.target as Element).closest<HTMLImageElement>(ALONE);
		if (alone) {
			const file = this.fileIn(alone);
			// The zoomed picture covers everything, so there is no room for what the other choices would open.
			if (file && !alone.closest(".lightbox")) this.addLinkItems(menu, file, "");
			else this.addCopyItem(menu, file ?? alone);
		} else if ((link?.element ?? this.shown)?.closest(".markdown-rendered, .markdown-preview-view")) {
			if (link?.file) this.addLinkItems(menu, link.file, link.note.path);
			else if (link) {
				if (this.shown) this.addCopyItem(menu, this.shown);
				this.addSizeItem(menu, link);
			} else {
				const drawing = this.shown?.closest(".internal-embed")?.getAttribute("src") ?? "";
				workspace.handleLinkContextMenu(menu, drawing, workspace.getActiveFile()?.path ?? "");
			}
		} else return;
		event.preventDefault();
		event.stopPropagation();
		menu.showAtMouseEvent(event);
	}

	/** What Obsidian and every plugin offer for a file that is linked to. They add it through file-menu, as we do. */
	private addLinkItems(menu: Menu, file: TFile, note: string): void {
		// Obsidian takes what follows this sign for a heading, and would offer to create a note with the rest as its name.
		if (file.path.includes("#")) this.onFileMenu(menu, file, "link-context-menu");
		else this.plugin.app.workspace.handleLinkContextMenu(menu, file.path, note);
	}

	/** A picture from the web, or one another plugin draws for a file of its own. Excalidraw may use shapes for that. */
	private shownAt(target: Element): Shown | null {
		const { pointed } = this;
		if (pointed?.file && this.plugin.library.isPicture(pointed.file)) return null;
		if (pointed) {
			const { element } = pointed;
			const image = element.instanceOf(HTMLImageElement) ? element : element.querySelector("img");
			return image?.naturalWidth && !this.fileIn(image) ? image : null;
		}
		const shapes = target.closest(".image-embed")?.querySelectorAll<SVGSVGElement>("svg:not(.svg-icon)");
		return Array.from(shapes ?? []).find((each) => each.contains(target)) ?? null;
	}

	/** The picture in the vault that an image on screen was loaded from. What follows the question mark is its age. */
	private fileIn(image: HTMLImageElement): TFile | null {
		const { library, app } = this.plugin;
		const address = (url: string) => url.split("?")[0];
		const shown = address(image.currentSrc);
		return (
			app.vault
				.getFiles()
				.find((file) => library.isPicture(file) && address(app.vault.getResourcePath(file)) === shown) ?? null
		);
	}

	private onFileMenu(menu: Menu, file: TAbstractFile, source: string): void {
		const { plugin } = this;
		if (this.shown && source === "link-context-menu") this.addCopyItem(menu, this.shown);
		if (file instanceof TFolder) {
			menu.addItem((item) =>
				item
					.setSection(SECTION)
					.setTitle("Optimize pictures in this folder")
					.setIcon("shrink")
					.onClick(() => {
						const files = plugin.library.picturesUnder(file.path, true);
						if (files.length) plugin.openOptimize(files);
						else new Notice("There are no pictures in that folder.");
					}),
			);
			menu.addItem((item) =>
				item
					.setSection(SECTION)
					.setTitle("Set picture size for this folder")
					.setIcon("scaling")
					.onClick(() => {
						plugin.addSizeRule(file.isRoot() ? "" : file.path);
						void plugin.openStation("sizes");
					}),
			);
		} else if (file instanceof TFile && file.extension === "md") {
			menu.addItem((item) =>
				item
					.setSection(SECTION)
					.setTitle("Optimize pictures in this note")
					.setIcon("shrink")
					.onClick(() => void plugin.optimizeNote(file)),
			);
		} else if (file instanceof TFile && plugin.library.isPicture(file)) {
			const link = source === "link-context-menu" ? this.pointed : null;
			if (link?.file === file) this.addSizeItem(menu, link);
			this.addPictureItems(menu, file);
		}
	}

	private onFilesMenu(menu: Menu, files: TAbstractFile[]): void {
		const { library } = this.plugin;
		const pictures = files.flatMap((file) => {
			if (file instanceof TFolder) return library.picturesUnder(file.path, true);
			return file instanceof TFile && library.isPicture(file) ? [file] : [];
		});
		if (!pictures.length) return;
		menu.addItem((item) =>
			item
				.setSection(SECTION)
				.setTitle(`Optimize ${countPictures(pictures.length)}`)
				.setIcon("shrink")
				.onClick(() => this.plugin.openOptimize([...new Set(pictures)])),
		);
		menu.addItem((item) =>
			item
				.setSection(SECTION)
				.setTitle(`Make one PDF of ${countPictures(pictures.length)}`)
				.setIcon("file-text")
				.onClick(() => void this.plugin.copyAs([...new Set(pictures)], "pdf")),
		);
	}

	private addCopyItem(menu: Menu, from: TFile | Shown): void {
		menu.addItem((item) =>
			item
				.setSection(SECTION)
				.setTitle("Copy picture")
				.setIcon("clipboard-copy")
				.onClick(() => void copyPicture(this.plugin, from)),
		);
	}

	private addSizeItem(menu: Menu, link: PictureLink): void {
		menu.addItem((item) =>
			item
				.setSection(SECTION)
				.setTitle("Picture size")
				.setIcon("scaling")
				.onClick(() => this.plugin.addChild(new SizePopover(this.plugin, link))),
		);
	}

	addPictureItems(menu: Menu, file: TFile, viewer?: Viewer): void {
		const { plugin } = this;
		const add = (title: string, icon: string, action: () => void) =>
			menu.addItem((item) => item.setSection(SECTION).setTitle(title).setIcon(icon).onClick(action));
		this.addCopyItem(menu, file);
		if (!viewer) add("View picture", "maximize", () => plugin.view(file));
		add("Edit picture", "pencil", () => (viewer ? viewer.edit() : void openEditor(plugin, file)));
		add("Optimize picture", "shrink", () => void this.optimize(file, plugin.settings.recipe, viewer));
		this.addSubmenu(menu, "Convert picture", "replace", this.conversions(file, viewer));
		this.addSubmenu(menu, "Save a copy as", "copy-plus", this.copies(file));
	}

	/** Every type a picture can become, for a button that opens a menu. */
	addConversions(menu: Menu, file: TFile, viewer: Viewer): void {
		for (const { title, action } of this.conversions(file, viewer))
			menu.addItem((item) => item.setTitle(title).setIcon("replace").onClick(action));
		menu.addSeparator();
		for (const { title, action } of this.copies(file))
			menu.addItem((item) => item.setTitle(`Save a copy as ${title}`).setIcon("copy-plus").onClick(action));
	}

	private conversions(file: TFile, viewer?: Viewer): Option[] {
		const { recipe } = this.plugin.settings;
		return CONVERSIONS.filter(({ extensions }) => !extensions.includes(file.extension.toLowerCase())).map(
			({ format, name }) => ({
				title: `To ${name}`,
				action: () => void this.optimize(file, tidy({ ...recipe, type: format }), viewer),
			}),
		);
	}

	private copies(file: TFile): Option[] {
		return COPIES.map(({ format, name }) => ({
			title: name,
			action: () => void this.plugin.copyAs([file], format),
		}));
	}

	private async optimize(file: TFile, recipe: Recipe, viewer?: Viewer): Promise<void> {
		const [made] = await this.plugin.optimizeNow([file], recipe);
		if (made) viewer?.changed(made);
	}

	private addSubmenu(menu: Menu, title: string, icon: string, options: Option[]): void {
		menu.addItem((item) => {
			item.setSection(SECTION).setTitle(title).setIcon(icon);
			const fill = (target: Menu) => {
				for (const option of options)
					target.addItem((entry) => entry.setTitle(option.title).onClick(option.action));
			};
			// Submenus work everywhere but are missing from the published types.
			const submenu = (item as typeof item & { setSubmenu?: () => Menu }).setSubmenu?.();
			if (submenu) fill(submenu);
			else
				item.onClick((event) => {
					const list = new Menu();
					fill(list);
					if (event instanceof MouseEvent) list.showAtMouseEvent(event);
				});
		});
	}
}
