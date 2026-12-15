import type { TFile, Vault } from "obsidian";
import type { Library, SizeRule } from "../contracts";
import { inFolder } from "./size";

export async function reachOf(
	rule: SizeRule,
	library: Pick<Library, "picturesIn" | "picturesUnder">,
	vault: Pick<Vault, "getMarkdownFiles">,
) {
	if (rule.reach === "stored") return library.picturesUnder(rule.folder, rule.recursive);
	const pictures = new Set<TFile>();
	for (const note of vault.getMarkdownFiles()) {
		if (!inFolder(note.path, rule.folder, rule.recursive)) continue;
		for (const file of await library.picturesIn(note)) pictures.add(file);
	}
	return [...pictures];
}
