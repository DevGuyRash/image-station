import { PluginSettingTab, type SettingDefinitionItem } from "obsidian";
import type { OriginalsPolicy } from "../contracts";
import type ImageStation from "../main";
import { tidy } from "../recipe";
import { mark, redraw, renderPicker, renderToggle, type Choice } from "./controls";
import { chooseFolder } from "./dialogs";
import { redraws, renderRecipe } from "./recipe-panel";

const KEEP: Choice<string>[] = [
	{ value: "7", name: "For 7 days", detail: "Changes can be put back for a week." },
	{ value: "30", name: "For 30 days", detail: "Changes can be put back for a month." },
	{ value: "90", name: "For 90 days", detail: "Changes can be put back for three months." },
	{ value: "forever", name: "Until I delete them", detail: "Takes the most space. You can clear them in History." },
	{ value: "never", name: "Never", detail: "Takes no space, and changes cannot be put back." },
];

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
					mark(setting, "images", "blue");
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
				type: "group",
				heading: "Pictures you add",
				items: [
					{
						name: "Optimize pictures as I add them",
						desc: "Pictures you paste or drop into a note are made smaller before they are saved.",
						aliases: ["paste", "drop", "automatic", "compress"],
						render: (setting) => {
							mark(setting, "image-plus", "green");
							renderToggle(
								setting,
								settings.optimizeOnAdd,
								"On shrinks each picture you paste or drop into a note. Off leaves them to Obsidian.",
								(value) => {
									settings.optimizeOnAdd = value;
									save();
									this.update();
								},
							);
						},
					},
					{
						name: "Name for added pictures",
						desc: "Empty keeps the usual name. You can mix in {note}, {date}, {time}, {n} and {name}.",
						visible: () => settings.optimizeOnAdd,
						render: (setting) => {
							mark(setting, "text-cursor-input", "purple");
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
				],
			},
			{
				type: "group",
				heading: "How pictures are optimized",
				items: [
					{
						name: "Where the station starts",
						desc: "Also used by the right-click menu and for pictures you add.",
						aliases: [
							"smart",
							"quality",
							"convert",
							"webp",
							"avif",
							"jpeg",
							"png",
							"gif",
							"svg",
							"metadata",
							"resize",
							"kilobytes",
						],
						render: (setting) => {
							setting.settingEl.addClass("ims-settings-method");
							mark(setting, "shrink", "green");
							const box = setting.settingEl.createDiv({ cls: "ims-settings-recipe" });
							const draw = () =>
								redraw(box, () =>
									renderRecipe(box, settings.recipe, (change) => {
										settings.recipe = tidy({ ...settings.recipe, ...change });
										plugin.station.setRecipe(settings.recipe);
										save();
										if (redraws(change)) draw();
									}),
								);
							draw();
						},
					},
				],
			},
			{
				type: "group",
				heading: "Undo",
				items: [
					{
						name: "Keep originals",
						desc: "Changes you make from now on can be put back for this long. Earlier ones keep the time they were given. Originals live in a hidden folder in your vault.",
						aliases: ["backup", "undo", "restore"],
						render: (setting) => {
							mark(setting, "undo-2", "orange");
							const policy = policyKey(settings.originals);
							const own = {
								value: policy,
								name: `For ${policy} days`,
								detail: "A time of your own.",
							};
							const options = KEEP.some(({ value }) => value === policy) ? KEEP : [own, ...KEEP];
							renderPicker(setting.controlEl, "Keep originals", options, policy, (value) => {
								settings.originals =
									value === "forever" || value === "never"
										? { keep: value }
										: { keep: "days", days: Number(value) };
								save();
							});
						},
					},
				],
			},
			{
				type: "group",
				heading: "In your notes",
				items: [
					{
						name: "Show captions",
						desc: "Shows the text in a picture's link under the picture. Leave this off if another plugin does it.",
						render: (setting) => {
							mark(setting, "captions", "cyan");
							renderToggle(
								setting,
								settings.captions,
								"On shows ![[photo.png|At dusk]] with “At dusk” under it. Off shows only the picture.",
								(value) => {
									settings.captions = value;
									save();
								},
							);
						},
					},
				],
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
		];
	}
}

function policyKey(policy: OriginalsPolicy): string {
	return policy.keep === "days" ? String(policy.days) : policy.keep;
}
