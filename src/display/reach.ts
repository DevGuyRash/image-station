import { getLinkpath, type App, type TFile } from "obsidian";
import type { Library, PictureSize, SizeRule } from "../contracts";
import { hasDimensions, inFolder, matching, noteSize, parseParts, ranked } from "./size";

/** Follows the same precedence as the display, for every place a picture is shown. */
export async function reachOf(
	rule: SizeRule,
	rules: SizeRule[],
	library: Pick<Library, "picturesIn" | "picturesUnder">,
	{ vault, metadataCache }: { vault: Pick<App["vault"], "getMarkdownFiles">; metadataCache: Cache },
) {
	const active = { ...rule, enabled: true };
	const order = ranked(rules.includes(rule) ? rules.map((other) => (other === rule ? active : other)) : [active]);
	const changed = new Set<TFile>();
	const reached = new Set<TFile>();
	const judge = (file: TFile, note: TFile | null, own: PictureSize) => {
		reached.add(file);
		const { dimensions, alignment } = matching(order, file.path, note?.path);
		if ((dimensions === active && !hasDimensions(own)) || (alignment === active && !own.align)) changed.add(file);
	};
	const stored = rule.reach === "stored" ? new Set(library.picturesUnder(rule.folder, rule.recursive)) : null;
	for (const note of vault.getMarkdownFiles()) {
		if (!stored && !inFolder(note.path, rule.folder, rule.recursive)) continue;
		const scope = stored ?? new Set(await library.picturesIn(note));
		const { embeds = [], links = [], frontmatter } = metadataCache.getFileCache(note) ?? {};
		const front = noteSize(frontmatter?.["image-size"]);
		const seen = new Set<TFile>();
		for (const { link, displayText } of embeds) {
			const file = metadataCache.getFirstLinkpathDest(getLinkpath(link), note.path);
			if (!file || !scope.has(file)) continue;
			seen.add(file);
			const { size } = parseParts((displayText ?? "").split(/\\?\|/));
			judge(file, note, { ...front, ...size });
		}
		// A link to open a picture does not show it.
		for (const { link } of links) {
			const file = metadataCache.getFirstLinkpathDest(getLinkpath(link), note.path);
			if (file) seen.add(file);
		}
		// Pictures in code blocks and properties carry no size that Obsidian knows about.
		if (!stored) for (const file of scope) if (!seen.has(file)) judge(file, note, front);
	}
	// A stored picture that no note embeds would still be sized wherever it turns up.
	if (stored) for (const file of stored) if (!reached.has(file)) judge(file, null, {});
	return { changed: [...changed], kept: [...reached].filter((file) => !changed.has(file)) };
}

interface Cache {
	getFileCache(file: TFile): ReturnType<App["metadataCache"]["getFileCache"]>;
	getFirstLinkpathDest(path: string, source: string): TFile | null;
}
