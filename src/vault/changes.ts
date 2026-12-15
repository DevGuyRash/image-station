import type { Recipe, Run, RunItem } from "../contracts";
import type { Note } from "./library";
import { retarget } from "./links";

export interface Change {
	from: string | null;
	to: string | null;
	before?: string;
	after?: string;
	bytes?: ArrayBuffer;
	incoming?: { path: string; bytes: ArrayBuffer };
	technique: string;
	recipe?: Recipe;
	merge?: boolean;
	source?: { note: string; url: string };
	undo?: Entry;
}
interface Mark {
	note: string;
	ordinal: number;
	total: number;
	raw: string;
	written: string;
}
export interface Entry extends RunItem {
	before?: string;
	after?: string;
	recipe?: Recipe;
	marks: Mark[];
	added: boolean;
}
export interface RecordRun extends Run {
	items: Entry[];
	undoOf?: string;
	undone?: string[];
}
export interface Replacement {
	from: number;
	to: number;
	text: string;
}
export interface Patch {
	path: string;
	before: string;
	after: string;
	edits: Replacement[];
}
export function patchNotes(notes: Note[], changes: Change[], entries: Entry[], paths: string[]) {
	const moved = new Map<string, number>(),
		web = new Map<string, number>(),
		recover = new Map<string, Mark[]>();
	const final = new Set(paths);
	const introduced = new Set<string>();
	for (const [i, c] of changes.entries()) {
		if (c.from && c.from !== c.to) {
			moved.set(c.from, i);
			final.delete(c.from);
		}
		if (c.to && c.to.toLowerCase() !== c.from?.toLowerCase() && !final.has(c.to))
			introduced.add(c.to.split("/").pop()!.toLowerCase());
		if (c.source) web.set(c.source.note + "\n" + c.source.url, i);
		if (c.undo && !c.from)
			for (const mark of c.undo.marks) {
				const group = recover.get(mark.note) ?? [];
				group.push(mark);
				recover.set(mark.note, group);
			}
	}
	for (const c of changes) if (c.to) final.add(c.to);
	const counts = new Map<string, number>();
	for (const path of final) {
		const name = path.split("/").pop()!.toLowerCase();
		counts.set(name, (counts.get(name) ?? 0) + 1);
	}
	const patches: Patch[] = [];
	for (const { file, text, refs } of notes) {
		const edits: Replacement[] = [];
		const special = new Map<number, string>();
		const provenance = new Map<number, Mark>();
		for (const mark of recover.get(file.path) ?? []) {
			const matches = refs.flatMap((ref, i) => (ref.raw === mark.written ? [i] : []));
			if (matches.length && matches.length !== mark.total)
				throw new Error("Links in " + file.path + " have changed. Check the duplicate links before restoring.");
			const idx = matches[mark.ordinal];
			if (idx !== undefined) special.set(idx, mark.raw);
		}
		for (const [index, link] of refs.entries()) {
			const id = link.web ? web.get(file.path + "\n" + link.raw) : link.path ? moved.get(link.path) : undefined;
			const c = id === undefined ? undefined : changes[id];
			let next = special.get(index);
			if (c && id !== undefined) {
				const mark = c.undo?.marks.find((m) => m.note === file.path && m.written === link.raw);
				const unique = !!c.to && counts.get(c.to.split("/").pop()!.toLowerCase()) === 1;
				if (mark && !c.to && refs.filter((r) => r.raw === link.raw).length !== mark.total)
					throw new Error(file.path + " has new links to this picture.");
				if (!c.to && !mark) throw new Error(file.path + " still links to this picture. Remove the link first.");
				next =
					(mark && (!c.to || unique || mark.raw.includes("/")) ? mark.raw : undefined) ??
					(c.to
						? retarget(link, file.path, c.to, unique && !(c.merge && link.target === c.to.split("/").pop()))
						: undefined);
				if (next !== undefined && next !== link.raw) {
					const origin = { note: file.path, ordinal: 0, total: 0, raw: link.raw, written: next };
					entries[id]!.marks.push(origin);
					provenance.set(index, origin);
				}
			} else if (
				next === undefined &&
				link.path &&
				!link.target.includes("/") &&
				counts.get(link.target.toLowerCase())! > 1 &&
				introduced.has(link.target.toLowerCase())
			) {
				// A new namesake can steal an existing short link.
				next = retarget(link, file.path, link.path, false);
			}
			if (
				next !== undefined &&
				next !== link.raw &&
				file.extension === "canvas" &&
				JSON.stringify(next).slice(1, -1) !== next
			)
				throw new Error("Choose a simpler name for this canvas link.");
			if (next !== undefined && next !== link.raw) edits.push({ from: link.from, to: link.to, text: next });
		}
		if (edits.length) {
			// Distinguish redirected links from links which already pointed at the kept duplicate.
			const occurrences = new Map<string, number>();
			for (const [index, ref] of refs.entries()) {
				const mark = provenance.get(index);
				const written = mark?.written ?? ref.raw;
				const rank = occurrences.get(written) ?? 0;
				if (mark) mark.ordinal = rank;
				occurrences.set(written, rank + 1);
			}
			for (const mark of provenance.values()) mark.total = occurrences.get(mark.written)!;
			let after = "",
				start = 0;
			for (const edit of edits) {
				after += text.slice(start, edit.from) + edit.text;
				start = edit.to;
			}
			patches.push({ path: file.path, before: text, after: after + text.slice(start), edits });
		}
	}
	for (const [i, c] of changes.entries())
		if (c.source && !entries[i]!.marks.length)
			throw new Error("The web link changed. Check the note and try again.");
	return patches;
}
