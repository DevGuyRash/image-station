import { EditorView } from "@codemirror/view";
import { MarkdownView, type App, type MarkdownSectionInformation, type EmbedCache } from "obsidian";
import type { PictureLink, PictureSize } from "../contracts";
import { parseParts, serialize } from "./size";

export interface Section {
	path: string;
	root: HTMLElement;
	info: () => MarkdownSectionInformation | null;
}

function uncertain(): never {
	throw new Error("I couldn't identify this picture's link. Edit the link in the note instead.");
}

function rewrite(raw: string, size: PictureSize | null, table: boolean) {
	const sep = table ? "\\|" : "|";
	const wiki = raw.startsWith("![[") && raw.endsWith("]]");
	const end = wiki ? raw.length - 2 : raw.indexOf("](");
	if (end < 2 || !raw.startsWith("![") || (!wiki && /[[\]]/.test(raw.slice(2, end)))) uncertain();
	const parts = raw.slice(wiki ? 3 : 2, end).split(sep);
	const start = wiki ? "![[" + parts.shift() : "![";
	const { kept } = parseParts(parts);
	const fields = [...kept, ...serialize(size)];
	return start + (wiki && fields.length ? sep : "") + fields.join(sep) + raw.slice(end);
}

function locate(app: App, { note, element }: PictureLink, section: Section | undefined) {
	if (!element.isConnected || note.extension !== "md") uncertain();
	const cache = app.metadataCache.getFileCache(note);
	const src = element.getAttribute("src") ?? element.querySelector("img,video")?.getAttribute("src");
	if (!src) uncertain();
	const info = section?.info();
	// Rendered callouts and tables have an isolated DOM inside the editor widget.
	const widget = element.closest<HTMLElement>(".cm-embed-block");
	const cm = EditorView.findFromDOM(widget?.closest<HTMLElement>(".cm-content") ?? element);
	const embedded = element.closest(".markdown-embed");
	// External images are absent from the metadata cache. Only use a rendered section or the editor widget position.
	if (/^https?:\/\//i.test(src)) {
		const text = info?.text ?? (!embedded ? cm?.state.doc.toString() : undefined);
		if (!text) uncertain();
		const pattern = /!\[[^[\]\n]*\]\((https?:\/\/[^\s)]+)(?:\s+"[^"\n]*")?\)/gi;
		let match: RegExpExecArray | undefined;
		if (info && section) {
			const lines = text.split("\n");
			const start = info.lineStart ? lines.slice(0, info.lineStart).join("\n").length + 1 : 0;
			const block = lines.slice(info.lineStart, info.lineEnd + 1).join("\n");
			// Exclude inline examples, escaped images and HTML. An unmatched occurrence must never shift the ordinal.
			if (/[`<]|\\!/.test(block)) uncertain();
			const candidates = Array.from(block.matchAll(pattern)).filter((m) => m[1] === src);
			const peers = Array.from(section.root.querySelectorAll("img,video")).filter(
				(e) => e.getAttribute("src") === src,
			);
			if (candidates.length !== peers.length || block.split(src).length - 1 !== peers.length) uncertain();
			match =
				candidates[peers.indexOf(element.matches("img,video") ? element : element.querySelector("img,video")!)];
			if (match) match.index += start;
		} else if (cm && !embedded) {
			pattern.lastIndex = cm.posAtDOM(widget ?? element);
			const pos = pattern.lastIndex;
			match = pattern.exec(text) ?? undefined;
			if (match?.index !== pos || match[1] !== src) uncertain();
		}
		if (!match) uncertain();
		return {
			original: match[0],
			from: match.index,
			to: match.index + match[0].length,
			table: !!element.closest("table"),
		};
	}
	const target = app.metadataCache.getFirstLinkpathDest(src, note.path);
	let matches = (cache?.embeds ?? []).filter(
		(e) => e.link === src || (target && app.metadataCache.getFirstLinkpathDest(e.link, note.path) === target),
	);

	let root: Element | null = null;
	if (info && section) {
		matches = matches.filter((e) => e.position.start.line >= info.lineStart && e.position.end.line <= info.lineEnd);
		root = section.root;
	} else if (cm && !embedded) {
		const pos = cm.posAtDOM(widget ?? element);
		const here = matches.filter((e) => e.position.start.offset === pos);
		const block = widget ?? element.closest("table,.callout");
		if (!block) {
			if (here.length !== 1) {
				// A new widget can precede its cache entry. Trust only a complete link at this exact document position.
				const raw = /^!\[\[([^|\]\n]+)(?:\|[^\]\n]*)?\]\]/.exec(
					cm.state.doc.sliceString(pos, cm.state.doc.lineAt(pos).to),
				);
				if (!raw || raw[1] !== src) uncertain();
				return { original: raw[0], from: pos, to: pos + raw[0].length, table: false };
			}
			matches = here;
		} else {
			const range = cache?.sections?.find((s) => s.position.start.offset <= pos && s.position.end.offset >= pos);
			if (!range) uncertain();
			matches = matches.filter(
				(e) =>
					e.position.start.offset >= range.position.start.offset &&
					e.position.end.offset <= range.position.end.offset,
			);
			root = block;
		}
	} else uncertain();
	let hit: EmbedCache | undefined;
	if (matches.length === 1) hit = matches[0];
	else if (root) {
		const peers = Array.from(root.querySelectorAll(".image-embed,.video-embed")).filter(
			(el) => el.closest(".markdown-embed") === embedded && el.getAttribute("src") === src,
		);
		const same = matches.filter((e) => e.link === src);
		if (peers.length === same.length) hit = same[peers.indexOf(element)];
	}
	if (!hit) uncertain();
	const { start, end } = hit.position;
	return {
		original: hit.original,
		from: start.offset,
		to: end.offset,
		table: !!element.closest("table") || hit.original.includes("\\|"),
	};
}

export async function edit(app: App, link: PictureLink, size: PictureSize | null, section?: Section) {
	const { original, from, to, table } = locate(app, link, section);
	const replacement = rewrite(original, size, table);
	function apply(text: string) {
		if (text.slice(from, to) !== original) uncertain();
		return text.slice(0, from) + replacement + text.slice(to);
	}
	const views = app.workspace
		.getLeavesOfType("markdown")
		.map((l) => l.view)
		.filter((v): v is MarkdownView => v instanceof MarkdownView && v.file === link.note);
	// A reading pane also exposes an editor, but changes to that hidden editor never reach disk.
	const view = views.find((v) => v.getMode() === "source");
	if (view) {
		const editor = view.editor;
		apply(editor.getValue());
		editor.replaceRange(replacement, editor.offsetToPos(from), editor.offsetToPos(to));
	} else await app.vault.process(link.note, apply);
}
