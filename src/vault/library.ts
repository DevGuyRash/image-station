import { MarkdownView, TFile, type Plugin } from "obsidian";
import type { Library, LibraryReport, SettingsSource } from "../contracts";
import { folder, links, picture, relativePath, type Link } from "./links";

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
}
export const noteType = /^(md|canvas|excalidraw|base)$/i;
export class Catalog implements Library {
	ready = Promise.resolve();
	revision = 0;
	private cache = new WeakMap<TFile, { text: string; links: Link[] }>();
	readonly app;
	constructor(
		plugin: Plugin,
		private settings: SettingsSource,
	) {
		this.app = plugin.app;
		const vault = this.app.vault;
		plugin.registerEvent(
			vault.on("modify", (file) => {
				if (file instanceof TFile && noteType.test(file.extension)) {
					this.cache.delete(file);
					this.revision++;
				}
			}),
		);
		plugin.registerEvent(
			vault.on("create", (file) => {
				if (file instanceof TFile && noteType.test(file.extension)) this.revision++;
			}),
		);
		plugin.registerEvent(
			vault.on("rename", (file, old) => {
				if (file instanceof TFile && (noteType.test(file.extension) || noteType.test(old.split(".").pop()!))) {
					this.cache.delete(file);
					this.revision++;
				}
			}),
		);
		plugin.registerEvent(
			this.app.workspace.on("editor-change", () => {
				this.revision++;
			}),
		);
	}
	isPicture(file: TFile) {
		return picture.test(file.name);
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
			version = this.revision;
		const text =
			open?.editor.getValue() ?? (!fresh ? cached?.text : undefined) ?? (await this.app.vault.read(file));
		const parsed = cached?.text === text ? cached.links : links(text, file.extension === "canvas");
		if (!open && version === this.revision) this.cache.set(file, { text, links: parsed });
		return { file, text, refs: parsed.map((link) => ({ ...link, path: this.resolve(link, file.path)?.path })) };
	}
	async notes(signal?: AbortSignal) {
		const files = this.app.vault.getFiles().filter((f) => noteType.test(f.extension));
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
		await this.ready;
		signal?.throwIfAborted();
		const report: LibraryReport = {
			pictures: this.picturesUnder("", true).map((file) => ({ file, uses: [] })),
			missing: [],
			web: [],
		};
		const byPath = new Map(report.pictures.map((p) => [p.file.path, p]));
		for (const { file, refs } of await this.notes(signal)) {
			const counts = new Map<string, number>();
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
		await this.ready;
		const files = new Set<TFile>();
		for (const link of (await this.note(file, true)).refs) {
			const dest = link.path && this.app.vault.getFileByPath(link.path);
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
