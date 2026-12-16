import { MarkdownView, TFile, getLinkpath, type Plugin } from "obsidian";
import type { Display, Library, SettingsSource, PictureSize, SizeExplanation } from "../contracts";
import { PICTURE_NAME } from "../pictures";
import { decode } from "../vault/links";
import { reachOf } from "./reach";
import { edit, type Section } from "./edit";
import { paint, clear, writtenAlt } from "./paint";
import { hasDimensions, matching, noteSize, parseParts, ranked } from "./size";

const embeds = ".image-embed,.video-embed";
const selector = "img:not(.cm-widgetBuffer,.emoji),video";
function mediaOf(el: HTMLElement) {
	if (el.matches(selector)) return el;
	return (el.closest(embeds) ?? el).querySelector<HTMLElement>(selector);
}
function container(media: HTMLElement) {
	return media.closest<HTMLElement>(embeds) ?? media;
}

export function createDisplay(plugin: Plugin, library: Library, settings: SettingsSource): Display {
	const { app } = plugin;
	const { workspace, metadataCache: cache, vault } = app;
	const docs = new Map<Document, MutationObserver>();
	const sections = new WeakMap<HTMLElement, Section>();
	const previews = new WeakMap<HTMLElement, PictureSize>();
	// Obsidian detaches off-screen sections and measures them synchronously on re-entry.
	// Keep their sizes until unload without retaining closed notes.
	const tracked = new Set<WeakRef<HTMLElement>>();
	const known = new WeakSet<HTMLElement>();
	const collected = new FinalizationRegistry<WeakRef<HTMLElement>>((ref) => tracked.delete(ref));
	let disposed = false;
	function repaint(file?: TFile) {
		for (const ref of tracked) {
			const media = ref.deref();
			if (media && (!file || noteOf(media) === file)) update(media);
		}
	}
	const properties = new WeakMap<TFile, unknown>();
	function sectionOf(media: HTMLElement) {
		for (let el: HTMLElement | null = media; el; el = el.parentElement) {
			const section = sections.get(el);
			if (section) return section;
			if (el.classList.contains("markdown-embed")) break;
		}
	}
	let rules = ranked(settings().sizeRules);
	function noteOf(media: HTMLElement) {
		const section = sectionOf(media);
		const nested = media.closest(".markdown-embed[src]");
		let file: TFile | null = null;
		if (section) file = vault.getFileByPath(section.path);
		if (!file) {
			workspace.iterateAllLeaves(({ view }) => {
				if (view.containerEl.contains(media)) {
					if (view instanceof MarkdownView) file = view.file;
					else if ("file" in view) file = (view as { file: TFile | null }).file;
				}
			});
		}
		if (nested) {
			const path = getLinkpath(nested.getAttribute("src") ?? "");
			if (path && (!section || !nested.contains(section.root)))
				file = cache.getFirstLinkpathDest(path, file?.path ?? "");
		}
		return file;
	}

	/** A percent sign can be part of a file's name, so the target counts as written before it counts as encoded. */
	function fileOf(src: string, note: TFile | null): TFile | null {
		if (!src || /^(?:https?:|data:|blob:|app:)/i.test(src)) return null;
		const find = (target: string) => cache.getFirstLinkpathDest(getLinkpath(target), note?.path ?? "");
		return find(src) ?? find(decode(src));
	}

	function resolve(media: HTMLElement, note: TFile | null) {
		const el = container(media);
		const src = el.getAttribute("src") ?? media.getAttribute("src") ?? "";
		const file = fileOf(src, note);
		const alt = writtenAlt(el) ?? writtenAlt(media) ?? "";
		const { size: link, kept } = parseParts(alt.split(/\\?\|/));
		const text = kept.join("|").trim();
		const caption = text === src || text === file?.name || text === src.split("/").pop() ? "" : text;
		const width = Number(el.getAttribute("width") ?? media.getAttribute("width"));
		const height = Number(el.getAttribute("height") ?? media.getAttribute("height"));
		if (width > 0) link.width = { value: width, unit: "px" };
		if (height > 0) link.height = { value: height, unit: "px" };
		const property: unknown = note ? cache.getFileCache(note)?.frontmatter?.["image-size"] : undefined;
		if (note) properties.set(note, property);
		const front = noteSize(property);
		const { dimensions, alignment } = matching(rules, file?.path, note?.path);
		const align = link.align ?? front.align ?? alignment?.size.align;
		const layers = [
			{ source: "link", size: link },
			{ source: "note", size: front },
			{ source: "rule", size: dimensions?.size ?? {} },
		] as const;
		const winner = layers.find((layer) => hasDimensions(layer.size));
		const alignSource = link.align ? "link" : front.align ? "note" : align ? "rule" : "none";
		const source = winner?.source ?? alignSource;
		const size: PictureSize = { ...winner?.size };
		if (align) size.align = align;
		const explanation: SizeExplanation = { size, source, alignSource };
		if (source === "rule") explanation.rule = winner ? dimensions : alignment;
		const preview = previews.get(media);
		const native = width > 0 && (!link.height || height > 0);
		const sized = preview && hasDimensions(preview);
		const own = native ? (align ? { align } : {}) : size;
		const applied = sized ? { align, ...preview } : preview?.align ? { ...own, align: preview.align } : own;
		return {
			file,
			explanation,
			applied,
			caption,
			fit: !sized && winner?.source === "rule" ? (dimensions?.fit ?? "exact") : ("exact" as const),
		};
	}
	function update(media: HTMLElement) {
		if (disposed) return;
		if (!media.closest(embeds) && !media.matches("img[alt][src],video[src]")) return;
		if (media.closest(".metadata-container,.external-link-icon,.favicon,.iconize-icon,.image-captions-caption"))
			return;
		if (
			!media.closest(".markdown-rendered,.markdown-source-view,.canvas-node,.markdown-preview-view") &&
			!sectionOf(media)
		)
			return;
		const note = noteOf(media);
		const { applied, fit, caption } = resolve(media, note);
		if (!known.has(media)) {
			const ref = new WeakRef(media);
			known.add(media);
			tracked.add(ref);
			collected.register(media, ref);
		}
		paint(media, applied, fit, caption, settings().captions);
	}
	function scan(root: ParentNode, fn: (el: HTMLElement) => void) {
		if (root.instanceOf(HTMLElement) && root.matches(selector)) fn(root);
		root.querySelectorAll<HTMLElement>(selector).forEach(fn);
	}
	plugin.registerMarkdownPostProcessor((root, ctx) => {
		const section = { root, path: ctx.sourcePath, info: () => ctx.getSectionInfo(root) };
		sections.set(root, section);
		scan(root, (media) => {
			const nested = media.closest(".markdown-embed");
			if (nested && !nested.contains(root)) return;
			update(media);
		});
	}, -1000);
	function observe(doc: Document) {
		if (docs.has(doc)) return;
		const observer = new MutationObserver((records) => {
			const pending = new Set<HTMLElement>();
			for (const record of records) {
				const target = record.target;
				if (target.instanceOf(HTMLElement)) {
					const host = target.closest<HTMLElement>(embeds + ",figure");
					const media = host ? mediaOf(host) : target.matches(selector) ? target : null;
					if (media) pending.add(media);
				}
				for (const node of record.addedNodes)
					if (node.instanceOf(HTMLElement)) scan(node, (m) => pending.add(m));
			}
			for (const media of pending) if (media.isConnected) update(media);
		});
		docs.set(doc, observer);
		observer.observe(doc.body, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["alt", "src", "width", "height"],
		});
		scan(doc, update);
	}
	function close(doc: Document) {
		docs.get(doc)?.disconnect();
		docs.delete(doc);
		for (const ref of tracked) {
			const media = ref.deref();
			if (media?.ownerDocument === doc) {
				clear(media);
				tracked.delete(ref);
				known.delete(media);
			}
		}
	}
	observe(activeDocument);
	workspace.iterateAllLeaves((l) => observe(l.view.containerEl.doc));
	plugin.registerEvent(vault.on("rename", () => repaint()));
	workspace.onLayoutReady(() => {
		plugin.registerEvent(
			// Obsidian goes on showing the picture it has loaded when another takes its name.
			vault.on("create", (file) => {
				if (disposed || !(file instanceof TFile) || !PICTURE_NAME.test(file.name)) return;
				const now = vault.getResourcePath(file),
					[address] = now.split("?");
				for (const ref of tracked) {
					const media = ref.deref();
					if (!media?.instanceOf(HTMLImageElement)) continue;
					if (media.src !== now && media.src.split("?")[0] === address) media.src = now;
				}
			}),
		);
	});
	plugin.registerEvent(workspace.on("window-open", (w) => observe(w.doc)));
	plugin.registerEvent(workspace.on("window-close", (w) => close(w.doc)));
	plugin.registerEvent(
		cache.on("changed", (file, _data, metadata) => {
			const value: unknown = metadata.frontmatter?.["image-size"];
			if (properties.has(file) && properties.get(file) === value) return;
			properties.set(file, value);
			repaint(file);
		}),
	);
	return {
		refresh() {
			rules = ranked(settings().sizeRules);
			repaint();
		},
		reachOf: (rule) => reachOf(rule, settings().sizeRules, library, app),
		explain(element) {
			const media = mediaOf(element);
			return media
				? resolve(media, noteOf(media)).explanation
				: { source: "none", alignSource: "none", size: {} };
		},
		findPicture(target) {
			if (!target || !("closest" in target)) return null;
			const el = (target as HTMLElement).closest<HTMLElement>(embeds + ",figure," + selector);
			const media = el && mediaOf(el);
			const note = media && noteOf(media);
			return media && note ? { element: container(media), note, file: resolve(media, note).file } : null;
		},
		async setLinkSize(link, size) {
			const media = mediaOf(link.element);
			if (!media || noteOf(media) !== link.note)
				throw new Error("Open the note and try resizing the picture again.");
			await edit(app, link, size, sectionOf(media));
		},
		preview(element, size) {
			const media = mediaOf(element);
			if (!media) return;
			if (size) previews.set(media, size);
			else previews.delete(media);
			update(media);
		},
		dispose() {
			disposed = true;
			for (const doc of docs.keys()) close(doc);
		},
	};
}
