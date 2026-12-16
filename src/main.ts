import { Notice, Plugin, TFile } from "obsidian";
import type {
	CopyFormat,
	Display,
	History,
	ImageStationSettings,
	Library,
	PictureActions,
	PictureEngine,
	Recipe,
	SizeRule,
} from "./contracts";
import { createDisplay } from "./display/index";
import { createEngine } from "./engine/index";
import { DEFAULT_SETTINGS, readSettings } from "./settings";
import { copyPicture } from "./ui/clipboard";
import { ViewModal } from "./ui/compare-modal";
import { openEditor } from "./ui/editor/modal";
import { countPictures, describeChange, errorText, formatBytes } from "./ui/format";
import { canRestore } from "./ui/history-tab";
import { IncomingPictures } from "./ui/incoming";
import { PictureMenus } from "./ui/menus";
import { StationSettingTab } from "./ui/settings-tab";
import { STATION_VIEW, StationView, type StationTab } from "./ui/station-view";
import { StationStore } from "./ui/store";
import { createVaultServices } from "./vault/index";

export default class ImageStation extends Plugin {
	settings: ImageStationSettings = DEFAULT_SETTINGS;
	engine!: PictureEngine;
	library!: Library;
	history!: History;
	actions!: PictureActions;
	display!: Display;
	station!: StationStore;
	menus!: PictureMenus;
	private lastNotePath: string | null = null;

	override async onload(): Promise<void> {
		this.settings = readSettings(await this.loadData());
		const settings = () => this.settings;
		this.engine = createEngine();
		const services = createVaultServices(this, this.engine, settings);
		this.library = services.library;
		this.history = services.history;
		this.actions = services.actions;
		this.display = createDisplay(this, this.library, settings);
		this.station = new StationStore(this);

		this.registerView(STATION_VIEW, (leaf) => new StationView(leaf, this));
		this.addSettingTab(new StationSettingTab(this));
		this.menus = new PictureMenus(this);
		new IncomingPictures(this);
		this.addRibbonIcon("images", "Open Image Station", () => void this.openStation());
		this.registerCommands();
		// The station is not a note, so "this note" means the last one that was open.
		this.registerEvent(
			this.app.workspace.on("file-open", (file) => {
				if (file?.extension === "md") this.lastNotePath = file.path;
			}),
		);
		this.app.workspace.onLayoutReady(
			() => void this.history.prune().catch((error: unknown) => void this.announce(errorText(error))),
		);
	}

	override onunload(): void {
		this.station.dispose();
		this.display.dispose();
		this.engine.dispose();
	}

	override async onExternalSettingsChange(): Promise<void> {
		this.settings = readSettings(await this.loadData());
		this.display.refresh();
		this.station.trigger("rules");
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.display.refresh();
	}

	private registerCommands(): void {
		this.addCommand({ id: "open", name: "Open", callback: () => void this.openStation() });
		this.addCommand({
			id: "browse",
			name: "Browse all pictures",
			callback: () => void this.openStation("library"),
		});
		this.addCommand({ id: "sizes", name: "Set picture sizes", callback: () => void this.openStation("sizes") });
		this.addCommand({ id: "history", name: "Show history", callback: () => void this.openStation("history") });
		this.addCommand({
			id: "optimize-note",
			name: "Optimize pictures in this note",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (file?.extension !== "md") return false;
				if (!checking) void this.optimizeNote(file);
				return true;
			},
		});
		this.addCommand({
			id: "optimize-vault",
			name: "Optimize pictures in the whole vault",
			callback: () => this.openOptimize(this.library.picturesUnder("", true)),
		});
		const onPicture = (id: string, name: string, action: (file: TFile) => void) =>
			this.addCommand({
				id,
				name,
				checkCallback: (checking) => {
					const file = this.app.workspace.getActiveFile();
					if (!file || !this.library.isPicture(file)) return false;
					if (!checking) action(file);
					return true;
				},
			});
		onPicture(
			"optimize-picture",
			"Optimize this picture",
			(file) => void this.optimizeNow([file], this.settings.recipe),
		);
		onPicture("copy-picture", "Copy this picture", (file) => void copyPicture(this, file));
		onPicture("edit-picture", "Edit this picture", (file) => void this.edit(file));
		this.addCommand({ id: "undo", name: "Put back the last change", callback: () => void this.undoLast() });
	}

	// ------------------------------------------------------------ for the interface

	async openStation(tab?: StationTab): Promise<void> {
		const { workspace } = this.app;
		const open = workspace.getLeavesOfType(STATION_VIEW)[0];
		const leaf = open ?? workspace.getLeaf("tab");
		if (!open || tab) await leaf.setViewState({ type: STATION_VIEW, active: true, state: tab ? { tab } : {} });
		await workspace.revealLeaf(leaf);
	}

	openOptimize(files: TFile[]): void {
		if (this.station.busy) {
			void this.announce("The station is still working on another list. Add these when it is done.");
			return;
		}
		this.station.addFiles(files);
		void this.openStation("optimize");
	}

	async optimizeNote(note: TFile): Promise<void> {
		const files = await this.library.picturesIn(note);
		if (files.length) this.openOptimize(files);
		else void this.announce(`There are no pictures in ${note.basename}.`);
	}

	lastNote(): TFile | null {
		const active = this.app.workspace.getActiveFile();
		if (active?.extension === "md") return active;
		return this.lastNotePath ? this.app.vault.getFileByPath(this.lastNotePath) : null;
	}

	/**
	 * One-click optimizing: no station, just a message with the result and a way back. Returns the pictures that changed,
	 * which are new files.
	 */
	async optimizeNow(files: TFile[], recipe: Recipe): Promise<TFile[]> {
		const working = new Notice(
			files.length === 1 ? `Working on ${files[0]?.name ?? ""}` : `Working on ${countPictures(files.length)}`,
			0,
		);
		try {
			const { items, runId } = await this.actions.optimize(files, recipe).done;
			const done = items.filter(({ status }) => status === "done");
			const first = items[0];
			if (!done.length) {
				void this.announce(first?.detail ?? "Nothing needed changing.");
				return [];
			}
			const before = done.reduce((sum, { sizeBefore }) => sum + sizeBefore, 0);
			const after = done.reduce((sum, { sizeAfter }) => sum + (sizeAfter ?? 0), 0);
			void this.announce(
				`${formatBytes(before)} to ${formatBytes(after)}, ${describeChange(before, after)}.`,
				runId,
			);
			return done.flatMap(({ newPath }) => this.app.vault.getFileByPath(newPath ?? "") ?? []);
		} catch (error) {
			void this.announce(errorText(error));
			return [];
		} finally {
			working.hide();
		}
	}

	/** A new file next to the picture, for use outside Obsidian. */
	async copyAs(files: TFile[], format: CopyFormat): Promise<void> {
		const working = new Notice("Making a copy", 0);
		try {
			const copy = await this.actions.copyAs(files, format);
			void this.announce(`Saved a copy as ${copy.name}.`);
		} catch (error) {
			void this.announce(errorText(error));
		} finally {
			working.hide();
		}
	}

	async putBack(runId: string, itemIds?: string[]): Promise<void> {
		try {
			const { restored, skipped } = await this.history.restore(runId, itemIds);
			const lines = [restored ? `Put back ${countPictures(restored)}.` : "Nothing was put back."];
			for (const { path, reason } of skipped.slice(0, 5)) lines.push(`${path}: ${reason}`);
			if (skipped.length > 5) lines.push(`and ${skipped.length - 5} more.`);
			void this.announce(lines.join("\n"));
		} catch (error) {
			void this.announce(errorText(error));
		}
	}

	private async undoLast(): Promise<void> {
		const run = (await this.history.runs()).find(({ items }) => items.some(canRestore));
		if (run) await this.putBack(run.id);
		else void this.announce("There is nothing to put back.");
	}

	addSizeRule(folder: string): void {
		const { sizeRules } = this.settings;
		if (!sizeRules.some((rule) => rule.folder === folder)) {
			const rule: SizeRule = {
				id: window.crypto.randomUUID(),
				enabled: true,
				folder,
				recursive: true,
				reach: "stored",
				size: { height: { value: 70, unit: "vh" }, align: "center" },
				fit: "limit",
			};
			this.settings.sizeRules = [...sizeRules, rule];
			void this.saveSettings();
		}
		this.station.trigger("rules");
	}

	view(file: TFile): void {
		new ViewModal(this, file).open();
	}

	edit(file: TFile): Promise<void> {
		return openEditor(this, file);
	}

	/** Whether anything from a run can still be put back. */
	async canPutBack(runId: string): Promise<boolean> {
		const run = (await this.history.runs()).find(({ id }) => id === runId);
		return run?.items.some(canRestore) ?? false;
	}

	/** A message, with a button to put the change back when that is possible. */
	async announce(message: string, runId: string | null = null): Promise<void> {
		if (!runId || !(await this.canPutBack(runId).catch(() => false))) {
			new Notice(message, 6000);
			return;
		}
		const body = createFragment();
		body.createDiv({ text: message });
		const button = body.createEl("button", { cls: "ims-notice-button", text: "Put it back" });
		const notice = new Notice(body, 10_000);
		button.addEventListener("click", () => {
			notice.hide();
			void this.putBack(runId);
		});
	}
}
