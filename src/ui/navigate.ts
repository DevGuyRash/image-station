import { MarkdownView, type App, type TFile } from "obsidian";

/** Opens a note and brings the first mention of some text into view. */
export async function openInNote(app: App, note: TFile, text: string): Promise<void> {
	const leaf = app.workspace.getLeaf("tab");
	await leaf.openFile(note);
	if (!(leaf.view instanceof MarkdownView)) return;
	const content = await app.vault.cachedRead(note);
	const index = [text, encodeURI(text)].map((part) => content.indexOf(part)).find((found) => found >= 0);
	if (index === undefined) return;
	leaf.view.setEphemeralState({ line: content.slice(0, index).split("\n").length - 1 });
}
