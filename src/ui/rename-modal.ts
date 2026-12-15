import { debounce, Modal, Notice, Setting, type TFile } from "obsidian";
import type { RenamePlanItem } from "../contracts";
import type ImageStation from "../main";
import { tip } from "./controls";
import { countPictures, errorText } from "./format";
import { fileName } from "./history-tab";

const PATTERNS = [
	{ pattern: "{note} {n}", name: "Note name and number" },
	{ pattern: "{date} {name}", name: "Date first" },
	{ pattern: "{folder} {nn}", name: "Folder and number" },
	{ pattern: "{name} {width}x{height}", name: "With its size" },
];
const PREVIEWED = 8;

/** Names pictures from a pattern and shows every new name before anything changes. */
export class RenameModal extends Modal {
	private plan: RenamePlanItem[] = [];
	private planning = 0;

	constructor(
		private readonly plugin: ImageStation,
		private readonly files: TFile[],
	) {
		super(plugin.app);
		this.setTitle(files.length === 1 ? `Rename ${files[0]?.name ?? ""}` : `Rename ${countPictures(files.length)}`);
	}

	override onOpen(): void {
		const single = this.files.length === 1 ? this.files[0] : undefined;
		let pattern = single ? single.basename : "{note} {n}";
		const { contentEl } = this;
		const preview = createDiv({ cls: "ims-rename-preview", attr: { "aria-live": "polite" } });
		const buttons = new Setting(contentEl);
		const refresh = async () => {
			const planning = ++this.planning;
			try {
				const plan = pattern.trim() ? await this.plugin.actions.planRename(this.files, pattern) : [];
				if (planning !== this.planning) return;
				this.plan = plan;
				this.renderPlan(preview);
			} catch (error) {
				if (planning === this.planning) preview.setText(errorText(error));
			}
		};
		const later = debounce(() => void refresh(), 200, true);
		const field = new Setting(contentEl)
			.setName("New name")
			.setDesc("The file type stays. Links in your notes follow along.");
		field.addText((text) => {
			text.setValue(pattern).onChange((value) => {
				pattern = value;
				later();
			});
			text.inputEl.addClass("ims-wide-input");
			text.inputEl.addEventListener("keydown", (event) => event.key === "Enter" && void this.apply());
			const chips = contentEl.createDiv({ cls: "ims-chips" });
			for (const option of PATTERNS) {
				const chip = chips.createEl("button", { text: option.name });
				tip(chip, `Fills in ${option.pattern}`);
				chip.addEventListener("click", () => {
					pattern = option.pattern;
					text.setValue(pattern);
					void refresh();
				});
			}
		});
		contentEl.createDiv({
			cls: "ims-row-note",
			text: "Pieces you can mix in: {name}, {note}, {folder}, {date}, {time}, {n}, {nn}, {nnn}, {width}, {height}",
		});
		contentEl.append(preview, buttons.settingEl);
		buttons.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()));
		buttons.addButton((button) =>
			button
				.setButtonText("Rename")
				.setCta()
				.onClick(() => void this.apply()),
		);
		void refresh();
	}

	private renderPlan(preview: HTMLElement): void {
		preview.empty();
		const changes = this.plan.filter(({ file, newPath }) => file.path !== newPath);
		if (!changes.length) {
			preview.setText("These are the names they already have.");
			return;
		}
		for (const { file, newPath } of changes.slice(0, PREVIEWED)) {
			const row = preview.createDiv({ cls: "ims-rename-row" });
			row.createSpan({ cls: "ims-rename-old", text: file.name });
			row.createSpan({ text: fileName(newPath) });
		}
		if (changes.length > PREVIEWED)
			preview.createDiv({ cls: "ims-row-note", text: `and ${changes.length - PREVIEWED} more` });
	}

	private async apply(): Promise<void> {
		const changes = this.plan.filter(({ file, newPath }) => file.path !== newPath);
		this.close();
		if (!changes.length) return;
		try {
			const run = await this.plugin.actions.rename(changes);
			void this.plugin.announce(`Renamed ${countPictures(run.items.length)}.`, run.id);
		} catch (error) {
			new Notice(errorText(error), 10_000);
		}
	}
}
