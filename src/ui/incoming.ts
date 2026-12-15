import { type Editor, type MarkdownFileInfo, type MarkdownView, type TFile } from "obsidian";
import type { IncomingPicture } from "../contracts";
import type ImageStation from "../main";
import { picturesFrom } from "./drops";
import { countPictures, errorText } from "./format";

/** Optimizes pictures on their way into a note, when that is switched on. */
export class IncomingPictures {
	private next = 1;

	constructor(private readonly plugin: ImageStation) {
		const { workspace } = plugin.app;
		plugin.registerEvent(
			workspace.on("editor-paste", (event, editor, info) => {
				if (event.defaultPrevented || !this.wants(event.clipboardData)) return;
				event.preventDefault();
				void this.take(Array.from(event.clipboardData?.files ?? []), editor, info);
			}),
		);
		plugin.registerEvent(
			workspace.on("editor-drop", (event, editor, info) => {
				if (event.defaultPrevented || !this.wants(event.dataTransfer)) return;
				event.preventDefault();
				const { files } = event.dataTransfer ?? {};
				const taken = Array.from(files ?? []);
				// Obsidian types leave out the CodeMirror editor; it is the only way from a point on screen to a position.
				const view = (editor as Editor & { cm?: { posAtCoords(at: { x: number; y: number }): number | null } })
					.cm;
				const offset = view?.posAtCoords({ x: event.clientX, y: event.clientY });
				if (offset !== null && offset !== undefined) editor.setCursor(editor.offsetToPos(offset));
				void this.take(taken, editor, info);
			}),
		);
	}

	/** Only plain pictures. Text copied along with a picture, as from a web page or spreadsheet, stays Obsidian's to handle. */
	private wants(transfer: DataTransfer | null): boolean {
		if (!this.plugin.settings.optimizeOnAdd || !transfer) return false;
		const files = Array.from(transfer.files);
		return (
			files.length > 0 &&
			files.every((file) => file.type.startsWith("image/")) &&
			!transfer.types.includes("text/plain")
		);
	}

	/** A marker holds the place in the note, because the person may keep typing while pictures are processed. */
	private async take(files: File[], editor: Editor, info: MarkdownView | MarkdownFileInfo): Promise<void> {
		const { plugin } = this;
		const note = info.file;
		const marker = `%%adding ${countPictures(files.length)} ${Date.now()}-${this.next++}%%`;
		// What the paste replaces stays in the note until there is something to replace it with.
		const selected = editor.getSelection();
		editor.replaceSelection(selected + marker);
		const sourcePath = note?.path ?? "";
		const embeds: string[] = [];
		const problems: string[] = [];
		const { vault, fileManager } = plugin.app;
		const pictures = picturesFrom(files).map(named);
		const { items } = await plugin.actions.add(pictures, plugin.settings.recipe, { folder: null, sourcePath }).done;
		for (const [index, { name, bytes }] of pictures.entries()) {
			const item = items[index];
			let file = item?.newPath ? vault.getFileByPath(item.newPath) : null;
			try {
				// What was pasted may exist nowhere else, so save it the way Obsidian would.
				file ??= await vault.createBinary(
					await fileManager.getAvailablePathForAttachment(name, sourcePath),
					await bytes.arrayBuffer(),
				);
				embeds.push(embed(plugin, file, sourcePath));
			} catch (error) {
				problems.push(`${name}: ${errorText(error)}`);
			}
		}
		if (problems.length) void plugin.announce(problems.join("\n"));
		const text = embeds.join("\n");
		const place = (content: string) => {
			const at = content.indexOf(marker);
			const from = embeds.length && content.slice(0, at).endsWith(selected) ? at - selected.length : at;
			return at < 0 ? null : { from, to: at + marker.length };
		};
		const found = place(editor.getValue());
		if (found) editor.replaceRange(text, editor.offsetToPos(found.from), editor.offsetToPos(found.to));
		else if (note)
			await vault.process(note, (content) => {
				const { from, to } = place(content) ?? { from: 0, to: 0 };
				return to ? content.slice(0, from) + text + content.slice(to) : content;
			});
	}
}

/** The clipboard calls every picture image.png; use the name Obsidian would. */
function named(picture: IncomingPicture): IncomingPicture {
	const match = /^image\.(\w+)$/i.exec(picture.name);
	return match ? { ...picture, name: `Pasted image ${timestamp()}.${match[1] ?? "png"}` } : picture;
}

/** Local time as 20260131140509. */
function timestamp(now = new Date()): string {
	const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
	return local.toISOString().replace(/\D/g, "").slice(0, 14);
}

function embed(plugin: ImageStation, file: TFile, sourcePath: string): string {
	const link = plugin.app.fileManager.generateMarkdownLink(file, sourcePath);
	return link.startsWith("!") ? link : `!${link}`;
}
