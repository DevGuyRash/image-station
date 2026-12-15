import {
	AbstractInputSuggest,
	FuzzySuggestModal,
	Modal,
	prepareFuzzySearch,
	Setting,
	type App,
	type TFolder,
} from "obsidian";

/** Asks a yes/no question. The button says what will happen. */
export function confirm(
	app: App,
	question: { title: string; detail: string; action: string; destructive?: boolean },
): Promise<boolean> {
	return new Promise((resolve) => {
		const modal = new Modal(app);
		let answer = false;
		modal.setTitle(question.title);
		modal.contentEl.createEl("p", { text: question.detail });
		new Setting(modal.contentEl)
			.setClass("ims-dialog-buttons")
			.addButton((button) => button.setButtonText("Cancel").onClick(() => modal.close()))
			.addButton((button) => {
				button.setButtonText(question.action).setCta();
				if (question.destructive) button.setDestructive();
				button.onClick(() => {
					answer = true;
					modal.close();
				});
			});
		modal.onClose = () => resolve(answer);
		modal.open();
	});
}

export function folderLabel(path: string): string {
	return path === "" || path === "/" ? "Whole vault" : path;
}

class FolderModal extends FuzzySuggestModal<TFolder> {
	constructor(
		app: App,
		private readonly choose: (folder: string) => void,
	) {
		super(app);
		this.setPlaceholder("Choose a folder");
	}
	override getItems(): TFolder[] {
		return this.app.vault.getAllFolders(true);
	}
	override getItemText(folder: TFolder): string {
		return folderLabel(folder.path);
	}
	override onChooseItem(folder: TFolder): void {
		this.choose(folder.isRoot() ? "" : folder.path);
	}
}

export function chooseFolder(app: App, choose: (folder: string) => void): void {
	new FolderModal(app, choose).open();
}

/** Folder suggestions under a text field. */
export class FolderSuggest extends AbstractInputSuggest<TFolder> {
	constructor(
		app: App,
		input: HTMLInputElement,
		private readonly choose: (folder: string) => void,
	) {
		super(app, input);
	}
	protected override getSuggestions(query: string): TFolder[] {
		const matches = prepareFuzzySearch(query);
		return this.app.vault.getAllFolders(false).filter((folder) => !query || matches(folder.path));
	}
	override renderSuggestion(folder: TFolder, element: HTMLElement): void {
		element.setText(folder.path);
	}
	override selectSuggestion(folder: TFolder): void {
		this.setValue(folder.path);
		this.choose(folder.path);
		this.close();
	}
}
