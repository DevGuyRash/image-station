import { Menu, Notice, TFile, TFolder, type TAbstractFile } from "obsidian";
import type { OutputFormat, PictureLink, Recipe } from "../contracts";
import type ImageStation from "../main";
import { openEditor } from "./editor-modal";
import { countPictures } from "./format";
import { SizePopover } from "./size-popover";

const CONVERSIONS: { format: OutputFormat; name: string; extensions: string[] }[] = [
	{ format: "webp", name: "WebP", extensions: ["webp"] },
	{ format: "avif", name: "AVIF", extensions: ["avif"] },
	{ format: "jpeg", name: "JPEG", extensions: ["jpg", "jpeg"] },
	{ format: "png", name: "PNG", extensions: ["png"] },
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
		const file = this.fileOf(link);
		// Fires file-menu, which adds our items along with everyone else's.
		if (file) this.plugin.app.workspace.handleLinkContextMenu(menu, file.path, link.note.path);
		else this.addSizeItem(menu, link);
		menu.showAtMouseEvent(event);
	}

	fileOf(link: PictureLink): TFile | null {
		const source = link.element.getAttribute("src") ?? "";
		const path = decodeSafely(source).split("#")[0] ?? "";
		return this.plugin.app.metadataCache.getFirstLinkpathDest(path, link.note.path);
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
			if (link && this.fileOf(link)?.path === file.path) this.addSizeItem(menu, link);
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
		menu.addItem((item) => {
			item.setSection(SECTION).setTitle("Convert picture").setIcon("replace");
			// Submenus work everywhere but are missing from the published types.
			const submenu = (item as typeof item & { setSubmenu?: () => Menu }).setSubmenu?.();
			const fill = (target: Menu) => {
				for (const { format, name, extensions } of CONVERSIONS) {
					if (extensions.includes(file.extension.toLowerCase())) continue;
					target.addItem((option) =>
						option
							.setTitle(`To ${name}`)
							.onClick(() => void plugin.optimizeNow([file], this.conversion(format))),
					);
				}
			};
			if (submenu) fill(submenu);
			else
				item.onClick((event) => {
					const options = new Menu();
					fill(options);
					if (event instanceof MouseEvent) options.showAtMouseEvent(event);
				});
		});
	}

	private conversion(format: OutputFormat): Recipe {
		return { ...this.plugin.settings.recipe, method: "convert", format };
	}
}

function decodeSafely(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}
