import { Component, ItemView, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type ImageStation from "../main";
import { icon, tip } from "./controls";
import { readDrop } from "./drops";
import { HistoryTab } from "./history-tab";
import { LibraryTab } from "./library-tab";
import { OptimizeTab } from "./optimize-tab";
import { SizesTab } from "./sizes-tab";

export const STATION_VIEW = "image-station";
export type StationTab = "optimize" | "library" | "sizes" | "history";

const TABS: { tab: StationTab; name: string; icon: string; detail: string }[] = [
	{ tab: "optimize", name: "Optimize", icon: "shrink", detail: "Make pictures smaller or change their file type." },
	{
		tab: "library",
		name: "Library",
		icon: "images",
		detail: "See every picture and fix what is unused, doubled or gone.",
	},
	{
		tab: "sizes",
		name: "Sizes in notes",
		icon: "scaling",
		detail: "Decide how big pictures look. The files stay the same.",
	},
	{ tab: "history", name: "History", icon: "undo-2", detail: "Put back anything the station changed." },
];

export class StationView extends ItemView {
	private tab: StationTab = "optimize";
	private panel: Component | null = null;
	private panelEl!: HTMLElement;
	private tabsEl!: HTMLElement;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: ImageStation,
	) {
		super(leaf);
		this.icon = "images";
		this.navigation = false;
	}

	override getViewType(): string {
		return STATION_VIEW;
	}

	override getDisplayText(): string {
		return "Image Station";
	}

	override getState(): Record<string, unknown> {
		return { tab: this.tab };
	}

	override async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const tab = (state as { tab?: unknown } | null)?.tab;
		if (TABS.some((known) => known.tab === tab)) this.show(tab as StationTab);
		await super.setState(state, result);
	}

	protected override async onOpen(): Promise<void> {
		this.contentEl.empty();
		this.contentEl.addClass("ims-station");
		this.tabsEl = this.contentEl.createDiv({
			cls: "ims-tabs",
			attr: { role: "tablist", "aria-label": "Image Station" },
		});
		this.panelEl = this.contentEl.createDiv({ cls: "ims-panel", attr: { role: "tabpanel" } });
		this.acceptDrops();
		this.show(this.tab);
	}

	protected override async onClose(): Promise<void> {
		if (this.panel) this.removeChild(this.panel);
		this.panel = null;
	}

	show(tab: StationTab): void {
		this.tab = tab;
		if (!this.panelEl) return;
		this.tabsEl.empty();
		for (const { tab: each, name, icon: symbol, detail } of TABS) {
			const button = this.tabsEl.createEl("button", {
				cls: "ims-tab",
				attr: { role: "tab", "aria-selected": String(each === tab) },
			});
			icon(button, symbol);
			button.createSpan({ text: name });
			tip(button, detail, name);
			button.addEventListener("click", () => {
				this.show(each);
				this.app.workspace.requestSaveLayout();
			});
		}
		if (this.panel) this.removeChild(this.panel);
		this.panelEl.empty();
		this.panelEl.className = "ims-panel";
		const panels = { optimize: OptimizeTab, library: LibraryTab, sizes: SizesTab, history: HistoryTab };
		this.panel = this.addChild(new panels[tab](this.plugin, this.panelEl));
	}

	/** The whole station is a drop target, whichever tab is open. */
	private acceptDrops(): void {
		let depth = 0;
		const over = (on: boolean) => this.contentEl.toggleClass("is-drop-target", on);
		this.registerDomEvent(this.contentEl, "dragenter", () => over(++depth > 0));
		this.registerDomEvent(this.contentEl, "dragleave", () => over((depth = Math.max(0, depth - 1)) > 0));
		this.registerDomEvent(this.contentEl, "dragover", (event) => {
			event.preventDefault();
			if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
		});
		this.registerDomEvent(this.contentEl, "drop", (event) => {
			event.preventDefault();
			event.stopPropagation();
			depth = 0;
			over(false);
			void readDrop(this.app, this.plugin.library, event).then(({ files, arrivals }) => {
				if (!files.length && !arrivals.length) {
					void this.plugin.announce("There were no pictures in what you dropped.");
					return;
				}
				if (this.tab !== "optimize") this.show("optimize");
				if (files.length) this.plugin.station.addFiles(files);
				if (arrivals.length) this.plugin.station.addArrivals(arrivals);
			});
		});
	}
}
