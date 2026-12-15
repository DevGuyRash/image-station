import { PluginSettingTab, type SettingDefinitionItem } from "obsidian";
import type { OriginalsPolicy } from "../contracts";
import type ImageStation from "../main";
import { chooseFolder } from "./dialogs";
import { renderRecipe } from "./recipe-panel";

const KEEP: Record<string, string> = {
	"7": "For 7 days",
	"30": "For 30 days",
	"90": "For 90 days",
	forever: "Until I delete them",
	never: "Never",
};

export class StationSettingTab extends PluginSettingTab {
	override icon = "images";

	constructor(private readonly plugin: ImageStation) {
		super(plugin.app, plugin);
	}

	override getSettingDefinitions(): SettingDefinitionItem[] {
		const { plugin } = this;
		const { settings } = plugin;
		const save = () => void plugin.saveSettings();
		return [
			{
				name: "Open the station",
				desc: "Optimize, browse, size and undo, all in one place.",
				render: (setting) => {
					setting.addButton((button) =>
						button
							.setButtonText("Open")
							.setCta()
							.onClick(() => {
								(this.app as typeof this.app & { setting?: { close(): void } }).setting?.close();
								void plugin.openStation("optimize");
							}),
					);
				},
			},
			{
				name: "Optimize pictures as I add them",
				desc: "Pictures you paste or drop into a note are made smaller before they are saved.",
				aliases: ["paste", "drop", "automatic", "compress"],
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle.setValue(settings.optimizeOnAdd).onChange((value) => {
							settings.optimizeOnAdd = value;
							save();
							this.update();
						}),
					);
				},
			},
			{
				name: "Name for added pictures",
				desc: "Empty keeps the usual name. You can mix in {note}, {date}, {time}, {n} and {name}.",
				visible: () => settings.optimizeOnAdd,
				render: (setting) => {
					setting.addText((text) =>
						text
							.setPlaceholder("{note} {n}")
							.setValue(settings.addNamePattern)
							.onChange((value) => {
								settings.addNamePattern = value.trim();
								save();
							}),
					);
				},
			},
			{
				name: "Keep originals",
				desc: "Changes you make from now on can be put back for this long. Earlier ones keep the time they were given. Originals live in a hidden folder in your vault.",
				aliases: ["backup", "undo", "restore"],
				render: (setting) => {
					setting.addDropdown((dropdown) =>
						dropdown
							.addOptions(KEEP)
							.setValue(policyKey(settings.originals))
							.onChange((value) => {
								settings.originals =
									value === "forever" || value === "never"
										? { keep: value }
										: { keep: "days", days: Number(value) };
								save();
							}),
					);
				},
			},
			{
				name: "Show captions",
				desc: "Shows the text in a picture's link under the picture. Leave this off if another plugin does it.",
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle.setValue(settings.captions).onChange((value) => {
							settings.captions = value;
							save();
						}),
					);
				},
			},
			{
				type: "list",
				heading: "Folders to leave alone",
				emptyState: "Every folder is included.",
				items: settings.ignoredFolders.map((folder) => ({ name: folder })),
				addItem: {
					name: "Add a folder",
					action: () =>
						chooseFolder(this.app, (folder) => {
							if (!folder || settings.ignoredFolders.includes(folder)) return;
							settings.ignoredFolders = [...settings.ignoredFolders, folder];
							save();
							this.update();
						}),
				},
				onDelete: (index) => {
					settings.ignoredFolders = settings.ignoredFolders.filter((_, position) => position !== index);
					save();
					this.update();
				},
			},
			{
				type: "group",
				heading: "How pictures are optimized",
				items: [
					{
						name: "Method",
						desc: "Used for quick actions and as the starting point in the station.",
						aliases: ["smart", "quality", "webp", "avif", "jpeg", "png", "metadata", "resize"],
						render: (setting) => {
							setting.settingEl.addClass("ims-settings-method");
							const box = setting.settingEl.createDiv({ cls: "ims-settings-recipe" });
							const draw = () => {
								box.empty();
								renderRecipe(box, settings.recipe, (change) => {
									const redraw = "method" in change || "format" in change || "fidelity" in change;
									settings.recipe = { ...settings.recipe, ...change };
									plugin.station.setRecipe(settings.recipe);
									save();
									if (redraw) draw();
								});
							};
							draw();
						},
					},
				],
			},
		];
	}
}

function policyKey(policy: OriginalsPolicy): string {
	return policy.keep === "days" ? String(policy.days) : policy.keep;
}
