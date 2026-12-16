import { Menu, Notice, TFile, TFolder, type TAbstractFile } from "obsidian";
import type { CopyFormat, OutputFormat, PictureLink, Recipe } from "../contracts";
import type ImageStation from "../main";
import { tidy } from "../recipe";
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

/** Everything the station adds to right-click menus, in the file list, the library and inside notes. */
export class PictureMenus {
	/** The picture under the latest right-click, so a menu Obsidian builds can offer to size it. */
	private pointed: PictureLink | null = null;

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
				this.onRenderedMenu(event);
			},
			{ capture: true },
		);
	}

	/**
	 * Right-clicking a picture in reading view, a callout or an embedded note makes Obsidian zoom it or show the menu of
	 * what surrounds it. This gives it the picture menu live preview has. A left click still zooms.
	 */
	private onRenderedMenu(event: MouseEvent): void {
		const link = this.pointed;
		if (!link || event.defaultPrevented || !link.element.closest(".markdown-rendered, .markdown-preview-view"))
			return;
		event.preventDefault();
		event.stopPropagation();
		const menu = new Menu();
		const { file } = link;
		// Fires file-menu, which adds our items along with everyone else's.
		if (file) this.plugin.app.workspace.handleLinkContextMenu(menu, file.path, link.note.path);
		else this.addSizeItem(menu, link);
		menu.showAtMouseEvent(event);
	}

	private onFileMenu(menu: Menu, file: TAbstractFile, source: string): void {
		const { plugin } = this;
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

	private addSizeItem(menu: Menu, link: PictureLink): void {
		menu.addItem((item) =>
			item
				.setSection(SECTION)
				.setTitle("Picture size")
				.setIcon("scaling")
				.onClick(() => this.plugin.addChild(new SizePopover(this.plugin, link))),
		);
	}

	addPictureItems(menu: Menu, file: TFile): void {
		const { plugin } = this;
		const add = (title: string, icon: string, action: () => void) =>
			menu.addItem((item) => item.setSection(SECTION).setTitle(title).setIcon(icon).onClick(action));
		add("View picture", "maximize", () => plugin.view(file));
		add("Edit picture", "pencil", () => void openEditor(plugin, file));
		add("Optimize picture", "shrink", () => void plugin.optimizeNow([file], plugin.settings.recipe));
		const others = CONVERSIONS.filter(({ extensions }) => !extensions.includes(file.extension.toLowerCase()));
		this.addSubmenu(
			menu,
			"Convert picture",
			"replace",
			others.map(({ format, name }) => ({
				title: `To ${name}`,
				action: () => void plugin.optimizeNow([file], this.conversion(format)),
			})),
		);
		this.addSubmenu(
			menu,
			"Save a copy as",
			"copy-plus",
			COPIES.map(({ format, name }) => ({ title: name, action: () => void plugin.copyAs([file], format) })),
		);
	}

	private addSubmenu(
		menu: Menu,
		title: string,
		icon: string,
		options: { title: string; action: () => void }[],
	): void {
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

	private conversion(format: OutputFormat): Recipe {
		return tidy({ ...this.plugin.settings.recipe, type: format });
	}
}
