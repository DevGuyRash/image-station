import { MarkdownView, TFile, type Plugin } from "obsidian";
import type { Library, LibraryReport, SettingsSource } from "../contracts";
import { PICTURE_NAME } from "../pictures";
import { folder, links, relativePath, type Link } from "./links";

export async function hash(bytes: ArrayBuffer) {
	return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (v) =>
		v.toString(16).padStart(2, "0"),
	).join("");
}
export function message(e: unknown) {
	return e instanceof Error ? e.message : "Could not finish. Check your files and free space.";
}
export async function pool<T>(items: T[], limit: number, fn: (item: T, index: number) => Promise<void>) {
	let index = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (index < items.length) {
			const i = index++;
			await fn(items[i]!, i);
		}
	});
	for (const result of await Promise.allSettled(workers)) if (result.status === "rejected") throw result.reason;
}
export interface Note {
	file: TFile;
	text: string;
	refs: (Link & { path?: string })[];
	unknown: Map<string, number>;
}
export const noteType = /^(md|canvas|excalidraw|base)$/i;
export class Catalog implements Library {
	revision = 0;
	private revisions = new WeakMap<TFile, number>();
	private cache = new WeakMap<TFile, { text: string; links: Link[] }>();
	readonly app;
	constructor(
		plugin: Plugin,
		private settings: SettingsSource,
	) {
		this.app = plugin.app;
		const vault = this.app.vault;
		const invalidate = (file: unknown) => {
			if (file instanceof TFile && noteType.test(file.extension)) {
				this.cache.delete(file);
				this.revisions.set(file, ++this.revision);
			}
		};
		plugin.registerEvent(vault.on("modify", invalidate));
		plugin.registerEvent(vault.on("create", invalidate));
		plugin.registerEvent(vault.on("rename", invalidate));
		plugin.registerEvent(this.app.workspace.on("editor-change", (_editor, info) => invalidate(info.file)));
	}
	isPicture(file: TFile) {
		return PICTURE_NAME.test(file.name);
	}
	private visible(file: TFile) {
		return (
			this.isPicture(file) &&
			!this.settings().ignoredFolders.some((dir) => file.path.startsWith(dir.replace(/^\/+|\/+$/g, "") + "/"))
		);
	}
	picturesUnder(dir: string, recursive: boolean) {
		dir = dir.replace(/^\/+|\/+$/g, "");
		return this.app.vault
			.getFiles()
			.filter(
				(f) => this.visible(f) && (recursive ? !dir || f.path.startsWith(dir + "/") : folder(f.path) === dir),
			);
	}
	editor(file: TFile) {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file === file && view.getMode() === "source") return view;
		}
	}
	private resolve(link: Link, source: string) {
		if (link.web) return;
		const { metadataCache, vault } = this.app;
		const target = link.target;
		if (link.kind === "canvas" || target.startsWith("/"))
			return vault.getFileByPath(target.replace(/^\//, "")) ?? undefined;
		const local = vault.getFileByPath(relativePath(source, target));
		if (/^\.\.?\//.test(target)) return local ?? undefined;
		return metadataCache.getFirstLinkpathDest(target, source) ?? vault.getFileByPath(target) ?? local ?? undefined;
	}
	async note(file: TFile, fresh = false): Promise<Note> {
		const open = this.editor(file);
		const cached = this.cache.get(file),
			version = this.revisions.get(file);
		const text =
			open?.editor.getValue() ?? (!fresh ? cached?.text : undefined) ?? (await this.app.vault.read(file));
		const parsed = cached?.text === text ? cached.links : links(text, file.extension === "canvas");
		if (!open && version === this.revisions.get(file)) this.cache.set(file, { text, links: parsed });
		const refs = parsed.map((link) => ({ ...link, path: this.resolve(link, file.path)?.path }));
		const unknown = new Map<string, number>();
		const cache = this.app.metadataCache;
		for (const [path, count] of Object.entries(cache.resolvedLinks[file.path] ?? {})) {
			if (!PICTURE_NAME.test(path)) continue;
			const missing = count - refs.filter((r) => r.path === path).length;
			if (missing > 0) unknown.set(path, missing);
		}
		// Cache offsets also catch a missed embed masked by a fenced reference to the same file.
		const indexed = cache.getFileCache(file);
		for (const group of [indexed?.embeds, indexed?.links]) {
			for (const ref of group ?? []) {
				const start = ref.position.start.offset,
					end = ref.position.end.offset;
				if (text.slice(start, end) !== ref.original) continue;
				const target = ref.link.split("#")[0]!;
				if (!PICTURE_NAME.test(target)) continue;
				const path = cache.getFirstLinkpathDest(target, file.path)?.path;
				if (path && !refs.some((r) => r.path === path && r.from >= start && r.to <= end))
					unknown.set(path, Math.max(1, unknown.get(path) ?? 0));
			}
		}
		return { file, text, refs, unknown };
	}
	async notes(signal?: AbortSignal, since = -1) {
		const files = this.app.vault
			.getFiles()
			.filter((f) => noteType.test(f.extension) && (this.revisions.get(f) ?? 0) > since);
		const result: Note[] = [];
		let last = performance.now();
		await pool(files, 8, async (file, i) => {
			signal?.throwIfAborted();
			if (performance.now() - last > 12) {
				last = performance.now();
				await new Promise((resolve) => window.setTimeout(resolve, 0));
			}
			result[i] = await this.note(file);
		});
		return result;
	}
	async scan(signal?: AbortSignal) {
		signal?.throwIfAborted();
		const report: LibraryReport = {
			pictures: this.picturesUnder("", true).map((file) => ({ file, uses: [] })),
			missing: [],
			web: [],
		};
		const byPath = new Map(report.pictures.map((p) => [p.file.path, p]));
		for (const { file, refs, unknown } of await this.notes(signal)) {
			const counts = new Map(unknown);
			for (const ref of refs) {
				if (ref.web) report.web.push({ file, url: ref.raw });
				else if (!ref.path) report.missing.push({ file, target: ref.raw });
				else counts.set(ref.path, (counts.get(ref.path) ?? 0) + 1);
			}
			for (const [path, count] of counts) byPath.get(path)?.uses.push({ file, count });
		}
		return report;
	}
	async picturesIn(file: TFile) {
		const files = new Set<TFile>();
		const note = await this.note(file, true);
		for (const path of [...note.refs.map((r) => r.path), ...note.unknown.keys()]) {
			const dest = path && this.app.vault.getFileByPath(path);
			if (dest && this.visible(dest)) files.add(dest);
		}
		return [...files];
	}
	async duplicates(files: TFile[], signal?: AbortSignal) {
		const sizes = new Map<number, TFile[]>(),
			groups = new Map<string, TFile[]>();
		for (const file of new Set(files)) {
			const size = file.stat.size;
			const group = sizes.get(size) ?? [];
			group.push(file);
			sizes.set(size, group);
		}
		for (const list of sizes.values())
			if (list.length > 1)
				for (const file of list) {
					signal?.throwIfAborted();
					const key = await hash(await this.app.vault.readBinary(file));
					const group = groups.get(key) ?? [];
					group.push(file);
					groups.set(key, group);
				}
		signal?.throwIfAborted();
		return [...groups.values()].filter((g) => g.length > 1);
	}
}
