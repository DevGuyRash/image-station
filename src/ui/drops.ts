import { TFile, TFolder, type App, type TAbstractFile } from "obsidian";
import type { IncomingPicture, Library } from "../contracts";

const PICTURE_NAME = /\.(png|jpe?g|webp|avif|gif|svg|bmp|ico|tiff?|heic|heif)$/i;

function looksLikePicture(file: File): boolean {
	return file.type.startsWith("image/") || PICTURE_NAME.test(file.name);
}

export async function picturesFrom(files: FileList | File[] | null): Promise<IncomingPicture[]> {
	const pictures = Array.from(files ?? []).filter(looksLikePicture);
	return Promise.all(pictures.map(async (file) => ({ name: file.name, bytes: await file.arrayBuffer() })));
}

/** Folders dropped from a computer only expose their contents through entries, a batch at a time. */
async function filesInEntry(entry: FileSystemEntry): Promise<File[]> {
	if (entry.isFile) {
		const file = await new Promise<File | null>((resolve) =>
			(entry as FileSystemFileEntry).file(resolve, () => resolve(null)),
		);
		return file ? [file] : [];
	}
	const reader = (entry as FileSystemDirectoryEntry).createReader();
	const found: File[] = [];
	for (;;) {
		const batch = await new Promise<FileSystemEntry[]>((resolve) => reader.readEntries(resolve, () => resolve([])));
		if (!batch.length) return found;
		for (const child of batch) found.push(...(await filesInEntry(child)));
	}
}

export interface Dropped {
	files: TFile[];
	arrivals: IncomingPicture[];
}

interface DragManager {
	draggable?: { type: string; file?: TAbstractFile; files?: TAbstractFile[] } | null;
}

/** Pictures from a drop, whether from the computer, Obsidian's file list or a picture dragged out of a note. */
export async function readDrop(app: App, library: Library, event: DragEvent): Promise<Dropped> {
	const transfer = event.dataTransfer;
	// Obsidian keeps what is being dragged on an undocumented manager; without it, fall back to the dragged text.
	const dragged = (app as App & { dragManager?: DragManager }).dragManager?.draggable;
	let items: TAbstractFile[] = dragged?.files ?? (dragged?.file ? [dragged.file] : []);
	if (!items.length) {
		const text = transfer?.getData("text/plain") ?? "";
		items = text
			.split("\n")
			.map(
				(line) =>
					line
						.trim()
						.replace(/^!?\[\[|\]\]$/g, "")
						.split("|")[0] ?? "",
			)
			.map((line) => obsidianUrlPath(line) ?? line)
			.map((path) => app.metadataCache.getFirstLinkpathDest(path, "") ?? app.vault.getAbstractFileByPath(path))
			.filter((file): file is TAbstractFile => file !== null);
	}
	if (items.length) {
		const files = items.flatMap((item) => {
			if (item instanceof TFolder) return library.picturesUnder(item.path, true);
			return item instanceof TFile && library.isPicture(item) ? [item] : [];
		});
		return { files: [...new Set(files)], arrivals: [] };
	}
	// Entries must be read before the first await, when the browser empties the transfer.
	const entries = Array.from(transfer?.items ?? []).flatMap((item) => item.webkitGetAsEntry() ?? []);
	const plain = Array.from(transfer?.files ?? []);
	const files = entries.length ? (await Promise.all(entries.map(filesInEntry))).flat() : plain;
	return { files: [], arrivals: await picturesFrom(files) };
}

function obsidianUrlPath(text: string): string | null {
	if (!text.startsWith("obsidian://open")) return null;
	try {
		return new URL(text).searchParams.get("file");
	} catch {
		return null;
	}
}
