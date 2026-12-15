import type { Recipe, Run, RunItem } from "../contracts";
import type { Note } from "./library";
import { relativePath, retarget, targetOf, written, type Link } from "./links";

export interface Change {
	from: string | null;
	to: string | null;
	before?: string;
	after?: string;
	bytes?: Blob;
	incoming?: { path: string; bytes: Blob };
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
	kind?: Link["kind"];
}
export interface Entry extends RunItem {
	before?: string;
	after?: string;
	recipe?: Recipe;
	marks: Mark[];
	added: boolean;
	replacement?: boolean;
	/** An optimized copy that can be made again, leaving because its original came back. */
	remade?: boolean;
	dates?: { mtime: number; ctime: number };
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
export function unsupportedLink(note: string, path: string) {
	return note + " has a link to " + path + " that Image Station cannot update. Check that link first.";
}
export function patchNotes(notes: Note[], changes: Change[], entries: Entry[], paths: string[], partial = false) {
	const moved = new Map<string, number>(),
		web = new Map<string, number>(),
		recover = new Map<string, { mark: Mark; to: string }[]>();
	const final = new Set(paths);
	const introduced = new Set<string>();
	for (const [i, c] of changes.entries()) {
		if (c.from && c.from !== c.to) {
			moved.set(c.from, i);
			final.delete(c.from);
		}
		if (c.to && c.to.toLowerCase() !== c.from?.toLowerCase() && !final.has(c.to))
			introduced.add(c.to.toLowerCase());
		if (c.source) web.set(c.source.note + "\n" + c.source.url, i);
		if (c.undo && !c.from && c.to)
			for (const mark of c.undo.marks) {
				const group = recover.get(mark.note) ?? [];
				group.push({ mark, to: c.to });
				recover.set(mark.note, group);
			}
	}
	for (const c of changes) if (c.to) final.add(c.to);
	const byName = new Map<string, string[]>();
	for (const path of final) {
		const name = path.split("/").pop()!.toLowerCase();
		byName.set(name, [...(byName.get(name) ?? []), path.toLowerCase()]);
	}
	/** Every picture a target without a fixed start could mean, since part of a path is enough for Obsidian. */
	const meanings = (target: string) => {
		const wanted = target.toLowerCase();
		const named = byName.get(wanted.split("/").pop()!) ?? [];
		return named.filter((path) => path === wanted || path.endsWith("/" + wanted));
	};
	/** Whether a link spelled the old way would lead to this picture, and to no other. */
	const leadsTo = (mark: Mark, link: Link, path: string) => {
		const target = targetOf(mark.raw, mark.kind ?? link.kind, link.quote);
		if (target.startsWith("/") || link.kind === "canvas") return target.replace(/^\//, "") === path;
		if (/^\.\.?\//.test(target)) return relativePath(mark.note, target) === path;
		const found = meanings(target);
		return found.length === 1 && found[0] === path.toLowerCase();
	};
	const patches: Patch[] = [];
	for (const { file, text, refs, unknown } of notes) {
		for (const path of unknown.keys()) if (moved.has(path)) throw new Error(unsupportedLink(file.path, path));
		const edits: Replacement[] = [];
		const special = new Map<number, string>();
		const provenance = new Map<number, Mark>();
		for (const { mark, to } of recover.get(file.path) ?? []) {
			const matches = refs.flatMap((ref, i) => (ref.raw === mark.written ? [i] : []));
			if (matches.length && matches.length !== mark.total)
				throw new Error("Links in " + file.path + " have changed. Check the duplicate links before restoring.");
			const idx = matches[mark.ordinal];
			const link = refs[idx ?? -1];
			if (link) special.set(idx!, leadsTo(mark, link, to) ? mark.raw : retarget(link, file.path, to, false));
		}
		for (const [index, link] of refs.entries()) {
			const id = link.web ? web.get(file.path + "\n" + link.raw) : link.path ? moved.get(link.path) : undefined;
			const c = id === undefined ? undefined : changes[id];
			let next = special.get(index);
			if (c && id !== undefined) {
				const matches = c.undo?.marks.filter((m) => m.note === file.path && m.written === link.raw) ?? [];
				const rank = matches.length ? refs.slice(0, index).filter((r) => r.raw === link.raw).length : 0;
				const mark = matches.find((m) => m.ordinal === rank && (!m.kind || m.kind === link.kind));
				const unique = !!c.to && meanings(c.to.split("/").pop()!).length === 1;
				if (mark && !c.to && refs.filter((r) => r.raw === link.raw).length !== mark.total)
					throw new Error(file.path + " has new links to this picture.");
				if (!c.to && !mark) throw new Error(file.path + " still links to this picture. Remove the link first.");
				next =
					(mark && (!c.to || leadsTo(mark, link, c.to)) ? mark.raw : undefined) ??
					(c.to
						? retarget(link, file.path, c.to, unique && !(c.merge && link.target === c.to.split("/").pop()))
						: undefined);
				if (next !== undefined && next !== link.raw) {
					const origin = {
						note: file.path,
						ordinal: 0,
						total: 0,
						raw: link.raw,
						written: next,
						kind: link.kind,
					};
					entries[id]!.marks.push(origin);
					provenance.set(index, origin);
				}
			} else if (
				introduced.size &&
				next === undefined &&
				link.path &&
				link.kind !== "canvas" &&
				!/^\.{0,2}\//.test(link.target) &&
				meanings(link.target).some((path) => introduced.has(path) && path !== link.path!.toLowerCase())
			) {
				// A new namesake can steal an existing short link.
				next = retarget(link, file.path, link.path, false);
			}
			if (next !== undefined && next !== link.raw) {
				const spelled = file.extension === "canvas" ? JSON.stringify(next).slice(1, -1) : written(link, next);
				edits.push({ from: link.from, to: link.to, text: spelled });
			}
		}
		if (edits.length) {
			// Distinguish redirected links from links which already pointed at the kept duplicate.
			const occurrences = new Map<string, number>();
			for (const [index, ref] of refs.entries()) {
				const mark = provenance.get(index);
				const raw = mark?.written ?? ref.raw;
				const rank = occurrences.get(raw) ?? 0;
				if (mark) mark.ordinal = rank;
				occurrences.set(raw, rank + 1);
			}
			for (const mark of provenance.values()) mark.total = occurrences.get(mark.written)!;
			patches.push({ path: file.path, before: text, after: replaceIn(text, edits), edits });
		}
	}
	for (const [i, c] of changes.entries())
		if (!partial && c.source && !entries[i]!.marks.length)
			throw new Error("The web link changed. Check the note and try again.");
	return patches;
}

/** The replacements that turn a patched note back into what it was. */
export function inverse({ before, edits }: Patch): Replacement[] {
	let moved = 0;
	return edits.map(({ from, to, text }) => {
		const start = from + moved;
		moved += text.length - (to - from);
		return { from: start, to: start + text.length, text: before.slice(from, to) };
	});
}
/** The same replacements in a note that was typed in since, or null when the typing touched them. */
export function carry(edits: Replacement[], planned: string, current: string): Replacement[] | null {
	const shorter = Math.min(planned.length, current.length);
	let head = 0,
		tail = 0;
	while (head < shorter && planned[head] === current[head]) head++;
	while (tail < shorter - head && planned.at(-1 - tail) === current.at(-1 - tail)) tail++;
	const moved = current.length - planned.length;
	const result: Replacement[] = [];
	for (const { from, to, text } of edits) {
		if (to <= head) result.push({ from, to, text });
		else if (from >= planned.length - tail) result.push({ from: from + moved, to: to + moved, text });
		else return null;
	}
	return result;
}
export function replaceIn(text: string, edits: Replacement[]) {
	let result = "",
		start = 0;
	for (const edit of edits) {
		result += text.slice(start, edit.from) + edit.text;
		start = edit.to;
	}
	return result + text.slice(start);
}
