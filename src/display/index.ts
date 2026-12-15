import type { Plugin } from "obsidian";
import type { Display, Library, SettingsSource } from "../contracts";

export function createDisplay(_plugin: Plugin, _library: Library, _settings: SettingsSource): Display {
	return {
		refresh: () => undefined,
		reachOf: async () => [],
		explain: () => ({ size: {}, source: "none" }),
		findPicture: () => null,
		setLinkSize: async () => undefined,
		preview: () => undefined,
		dispose: () => undefined,
	};
}
