import { Plugin } from "obsidian";
import type { Display, History, ImageStationSettings, Library, PictureActions, PictureEngine } from "./contracts";
import { createDisplay } from "./display/index";
import { createEngine } from "./engine/index";
import { DEFAULT_SETTINGS } from "./settings";
import { createVaultServices } from "./vault/index";

export default class ImageStation extends Plugin {
	settings: ImageStationSettings = DEFAULT_SETTINGS;
	engine!: PictureEngine;
	library!: Library;
	history!: History;
	actions!: PictureActions;
	display!: Display;

	override async onload(): Promise<void> {
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<ImageStationSettings> | null) };
		const settings = () => this.settings;
		this.engine = createEngine();
		const services = createVaultServices(this, this.engine, settings);
		this.library = services.library;
		this.history = services.history;
		this.actions = services.actions;
		this.display = createDisplay(this, this.library, settings);
	}

	override onunload(): void {
		this.display.dispose();
		this.engine.dispose();
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.display.refresh();
	}
}
