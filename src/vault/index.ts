import type { Plugin } from "obsidian";
import type { History, Library, PictureActions, PictureEngine, SettingsSource } from "../contracts";

export interface VaultServices {
	library: Library;
	history: History;
	actions: PictureActions;
}

export function createVaultServices(_plugin: Plugin, _engine: PictureEngine, _settings: SettingsSource): VaultServices {
	const missing = new Proxy({}, { get: () => () => Promise.reject(new Error("Not built yet")) });
	return { library: missing as Library, history: missing as History, actions: missing as PictureActions };
}
