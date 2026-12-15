import { Notice, type Plugin, type TFile } from "obsidian";
import type { History, OriginalsPolicy, RestoreResult, RunAction, SettingsSource } from "../contracts";
import { hash, message, noteType, type Catalog } from "./library";
import { patchNotes, type Patch, type RecordRun, type Entry, type Change } from "./changes";
import { picture } from "./links";

const root = ".image-station";
const pending = root + "/pending.json";
const original = (id: string, item: string) => root + "/" + id + "-" + item + ".bin";
const record = (id: string) => root + "/" + id + ".json";
const changed = "The picture changed or moved. Check it and try again.";
interface Journal {
	run: RecordRun;
	patches: Patch[];
}
function checkPath(path: string) {
	if (!picture.test(path) || path.split("/").some((part) => !part || part.startsWith(".") || part.includes("\\")))
		throw new Error("Choose a valid picture path inside the vault.");
}
function parseRun(text: string): RecordRun {
	const run = JSON.parse(text) as RecordRun;
	if (!/^[\da-f-]{36}$/.test(run.id) || !Array.isArray(run.items)) throw new Error("Could not read picture history.");
	for (const item of run.items) {
		if (
			!/^\d+$/.test(item.id) ||
			!Array.isArray(item.marks) ||
			typeof item.added !== "boolean" ||
			(!item.added && !item.before) ||
			(item.currentPath && !item.after)
		)
			throw new Error("Could not read a picture record.");
		checkPath(item.originalPath);
		if (item.currentPath !== null) checkPath(item.currentPath);
	}
	return run;
}

export class Ledger implements History {
	private vault;
	private disk;
	private listeners = new Set<() => void>();
	private tail: Promise<void>;
	private records: RecordRun[] = [];
	private loaded = false;
	private stopped = false;
	constructor(
		private catalog: Catalog,
		private settings: SettingsSource,
		plugin: Plugin,
	) {
		this.vault = catalog.app.vault;
		this.disk = this.vault.adapter;
		this.tail = new Promise<void>((resolve) => catalog.app.workspace.onLayoutReady(resolve));
		plugin.register(() => {
			this.stopped = true;
		});
		catalog.ready = this.prune();
		void catalog.ready.catch((e) => new Notice("Image Station: " + message(e)));
	}
	exclusive<T>(fn: () => Promise<T>): Promise<T> {
		const work = this.tail.then(async () => {
			if (this.stopped) throw new Error("Image Station has stopped.");
			await this.load();
			return fn();
		});
		this.tail = work.then(
			() => undefined,
			() => undefined,
		);
		return work;
	}
	// A published run commits the transaction. A pending journal without that record must roll back.
	private async load() {
		if (this.loaded) return;
		if (await this.disk.exists(root)) {
			const { files } = await this.disk.list(root);
			const records: RecordRun[] = [];
			const stored = new Set(files);
			for (const path of files)
				if (/\/[a-f\d-]{36}\.json$/.test(path))
					try {
						records.push(parseRun(await this.disk.read(path)));
					} catch (e) {
						// One damaged record must not take the others, or the whole plugin, with it.
						console.error("Image Station skipped " + path, e);
					}
			this.records = records.sort((a, b) => b.startedAt - a.startedAt);
			if (await this.disk.exists(pending)) {
				const data = await this.disk.read(pending);
				const journal = JSON.parse(data) as Journal;
				if (
					!Array.isArray(journal.patches) ||
					journal.patches.some(
						(p) =>
							typeof p.before !== "string" || typeof p.after !== "string" || typeof p.path !== "string",
					)
				)
					throw new Error("Cannot read the unfinished run.");
				parseRun(JSON.stringify(journal.run));
				if (!stored.has(record(journal.run.id))) await this.rollback(journal);
				else await this.disk.remove(pending);
			}
			for (const run of records) {
				for (const entry of run.items) entry.hasOriginal = stored.has(original(run.id, entry.id));
				this.markUndo(run);
			}
		}
		this.loaded = true;
	}
	private markUndo(run: RecordRun) {
		if (run.undoOf)
			for (const item of this.records.find((r) => r.id === run.undoOf)?.items ?? [])
				if (run.undone?.includes(item.id)) item.restored = true;
	}
	onChange(fn: () => void) {
		this.listeners.add(fn);
		return () => {
			this.listeners.delete(fn);
		};
	}
	private notify() {
		for (const fn of this.listeners)
			try {
				fn();
			} catch (e) {
				console.error(e);
			}
	}
	runs() {
		return this.exclusive(async () => structuredClone(this.records.filter((r) => !r.undoOf)));
	}
	async get(id: string, item: Entry) {
		if (!item.hasOriginal) return null;
		const data = await this.disk.readBinary(original(id, item.id));
		if ((await hash(data)) !== (item.before ?? item.after)) throw new Error("The stored picture is damaged.");
		return data;
	}
	readOriginal(id: string, key: string) {
		return this.exclusive(async () => {
			const item = this.records.find((r) => r.id === id)?.items.find((i) => i.id === key);
			return item ? this.get(id, item) : null;
		});
	}
	storedBytes() {
		return this.exclusive(async () =>
			this.records.reduce(
				(total, r) =>
					total +
					r.items.reduce((n, i) => n + (i.hasOriginal ? (i.before ? i.sizeBefore : i.sizeAfter) : 0), 0),
				0,
			),
		);
	}
	clearOriginals() {
		return this.exclusive(() => this.expire({ keep: "never" }));
	}
	forget(path: string) {
		return this.exclusive(async () => {
			// Walk back through renames, conversions and undone runs, since each may hold the same picture.
			for (const run of this.records)
				for (const item of run.items)
					if (item.currentPath === path) {
						await this.drop(run, item);
						if (run.action === "merge") continue;
						path = item.originalPath;
						break;
					}
			this.notify();
		});
	}
	private async drop(run: RecordRun, item: Entry) {
		if (!item.hasOriginal) return false;
		await this.disk.remove(original(run.id, item.id));
		item.hasOriginal = false;
		return true;
	}
	prune() {
		return this.exclusive(() => this.expire(this.settings().originals));
	}
	private async expire(policy: OriginalsPolicy) {
		let changed = false;
		for (const run of this.records) {
			if (
				!run.undoOf &&
				(policy.keep === "forever" ||
					(policy.keep === "days" && Date.now() - run.startedAt < policy.days * 86400000))
			)
				continue;
			for (const item of run.items) if (await this.drop(run, item)) changed = true;
		}
		if (changed) this.notify();
	}
	previous(path: string, digest: string) {
		for (const run of this.records) {
			if (run.undoOf) continue;
			const item = run.items.find((i) => i.currentPath === path && i.after === digest && !i.restored);
			if (item?.recipe) return item.recipe;
			if (item && run.action === "rename") path = item.originalPath;
		}
	}
	async read(path: string, expected?: string) {
		const file = this.vault.getFileByPath(path);
		if (!file) throw new Error(changed);
		const bytes = await this.vault.readBinary(file);
		if (expected && (await hash(bytes)) !== expected) throw new Error(changed);
		if (file.path !== path || this.vault.getFileByPath(path) !== file) throw new Error(changed);
		return { file, bytes };
	}
	private async writeNote(patch: Patch, reverse = false) {
		const file = this.vault.getFileByPath(patch.path);
		if (!file && reverse) return;
		if (!file || !noteType.test(file.extension)) throw new Error("Cannot find " + patch.path);
		const before = reverse ? patch.after : patch.before,
			after = reverse ? patch.before : patch.after;
		const view = this.catalog.editor(file);
		const conflict = new Error(file.path + " changed while updating links. Check the note and try again.");
		const current = view?.editor.getValue() ?? (await this.vault.read(file));
		if (reverse && current !== before) {
			// A concurrent editor owns this version. Leave it in place and retain any outputs it references.
			return;
		}
		if (current !== before) throw conflict;
		if (view) {
			const editor = view.editor;
			const changes = patch.edits.map((edit) => ({
				from: editor.offsetToPos(edit.from),
				to: editor.offsetToPos(edit.to),
				text: edit.text,
			}));
			if (reverse) editor.setValue(after);
			else editor.transaction({ changes });
			await view.save();
		} else
			await this.vault.process(file, (text) => {
				if (text !== before) throw conflict;
				return after;
			});
		if ((await this.vault.read(file)) !== after) throw conflict;
	}
	private async rollback({ run, patches }: Journal) {
		// Restore occupied paths first, then references, then discard only known new bytes.
		const old = new Set(run.items.filter((i) => !i.added).map((i) => i.originalPath));
		for (const item of run.items) {
			if (item.added) continue;
			const path = item.originalPath,
				file = this.vault.getFileByPath(path);
			const bytes = await this.get(run.id, item);
			if (!bytes) throw new Error("Keep the Image Station folder. Recovery needs its originals.");
			if (!file) await this.vault.createBinary(path, bytes);
			else {
				const digest = await hash(await this.vault.readBinary(file));
				if (digest === item.before) continue;
				if (!run.items.some((i) => i.currentPath === path && i.after === digest)) throw new Error(changed);
				await this.vault.modifyBinary(file, bytes);
			}
		}
		for (const patch of patches) await this.writeNote(patch, true);
		const referenced = new Set<string>();
		for (const note of await this.catalog.notes())
			for (const ref of note.refs) if (ref.path) referenced.add(ref.path);
		for (const item of run.items) {
			const path = item.currentPath;
			if (!path || referenced.has(path) || old.has(path) || (run.action === "merge" && !run.undoOf)) continue;
			const file = this.vault.getFileByPath(path);
			if (file && (await hash(await this.vault.readBinary(file))) === item.after) await this.removeVerified(file);
		}
		await this.disk.remove(pending);
		await this.discard(run);
	}
	private async removeVerified(file: TFile) {
		// The journal owns recovery. On Linux trashFile can resolve with the file still present.
		const path = file.path;
		await this.vault.delete(file);
		if (this.vault.getAbstractFileByPath(path))
			throw new Error("Could not remove " + path + ". Check its permissions.");
	}
	private async discard(run: RecordRun) {
		for (const item of run.items) {
			const path = original(run.id, item.id);
			if (await this.disk.exists(path)) await this.disk.remove(path);
		}
	}
	private async publish(path: string, data: string) {
		const tmp = path + ".tmp";
		await this.disk.write(tmp, data);
		if ((await this.disk.read(tmp)) !== data) throw new Error("Could not store picture history. Check free space.");
		await this.disk.rename(tmp, path);
	}
	async commit(action: RunAction, changes: Change[], undoOf?: string): Promise<RecordRun> {
		const run: RecordRun = {
			id: crypto.randomUUID(),
			startedAt: Date.now(),
			action,
			items: [],
			notesUpdated: 0,
			keptUntil: null,
			undoOf,
			undone: undoOf ? changes.map((c) => c.undo!.id) : undefined,
		};
		if (!changes.length) return run;
		if (this.stopped) throw new Error("Image Station has stopped.");
		await this.load();
		const inputs = new Set(changes.map((c) => c.from).filter(Boolean));
		if (inputs.size !== changes.filter((c) => c.from).length) throw new Error("Choose each picture once.");
		const outputs = new Set<string>();
		for (const c of changes) {
			if (c.from) checkPath(c.from);
			if (c.incoming) checkPath(c.incoming.path);
			if (!c.to) continue;
			checkPath(c.to);
			if (c.merge) continue;
			if (outputs.has(c.to.toLowerCase()) || (!inputs.has(c.to) && this.vault.getAbstractFileByPath(c.to)))
				throw new Error(c.to + " is already taken.");
			outputs.add(c.to.toLowerCase());
		}
		if (!(await this.disk.exists(root))) await this.disk.mkdir(root);
		const ignore = root + "/.gitignore";
		if (!(await this.disk.exists(ignore)) || (await this.disk.read(ignore)).trim() !== "*")
			await this.disk.write(ignore, "*\n");
		if ((await this.disk.read(ignore)).trim() !== "*") throw new Error("Could not protect the originals folder.");
		try {
			for (const [i, c] of changes.entries()) {
				const bytes = await c.bytes?.arrayBuffer();
				const data = c.from ? (await this.read(c.from, c.before)).bytes : (c.incoming?.bytes ?? bytes!);
				const item: Entry = {
					id: String(i),
					originalPath: c.from ?? c.incoming?.path ?? c.to!,
					currentPath: c.to,
					added: !c.from,
					before: c.from || c.incoming ? (c.before ?? (await hash(data))) : undefined,
					after: c.to ? (c.after ?? (await hash(bytes ?? data))) : undefined,
					recipe: c.recipe ? { ...c.recipe } : undefined,
					technique: c.technique,
					marks: [],
					sizeBefore: c.from || c.incoming ? data.byteLength : 0,
					sizeAfter: c.to ? (bytes ?? data).byteLength : 0,
					restored: false,
					hasOriginal: true,
				};
				run.items.push(item);
				await this.disk.writeBinary(original(run.id, item.id), data);
				await this.get(run.id, item);
			}
			const paths = this.vault
				.getFiles()
				.filter((f) => this.catalog.isPicture(f))
				.map((f) => f.path);
			const patches = changes.every((c) => c.from === c.to)
				? []
				: patchNotes(await this.catalog.notes(), changes, run.items, paths);
			run.notesUpdated = patches.length;
			const journal = { run, patches };
			await this.publish(pending, JSON.stringify(journal));
			try {
				await this.apply(journal, changes);
				await this.publish(record(run.id), JSON.stringify(run));
			} catch (e) {
				await this.rollback(journal);
				throw e;
			}
		} catch (e) {
			if (await this.disk.exists(pending)) this.loaded = false;
			else await this.discard(run);
			throw e;
		}
		this.records.unshift(run);
		this.markUndo(run);
		try {
			await this.disk.remove(pending);
			await this.expire(this.settings().originals);
		} catch (e) {
			this.loaded = false;
			new Notice(message(e));
		}
		this.notify();
		return structuredClone(run);
	}
	private async apply({ run, patches }: Journal, changes: Change[]) {
		const occupied = new Map(run.items.filter((i) => !i.added).map((i) => [i.originalPath, i]));
		const kept = new Set<string>();
		for (const [i, c] of changes.entries()) {
			if (this.stopped) throw new Error("Image Station has stopped.");
			const item = run.items[i]!;
			if (!c.to) continue;
			kept.add(c.to);
			if (!c.merge) {
				const data = (await c.bytes?.arrayBuffer()) ?? (await this.get(run.id, item));
				if (!data) throw new Error(changed);
				const existing = occupied.get(c.to);
				if (existing) await this.vault.modifyBinary((await this.read(c.to, existing.before)).file, data);
				else await this.vault.createBinary(c.to, data);
			}
			await this.read(c.to, item.after);
		}
		for (const patch of patches) await this.writeNote(patch);
		const leaving = [...occupied].filter(([path]) => !kept.has(path));
		if (!leaving.length) return;
		// Someone may link to a picture while it is being replaced. Other edits must not undo a long run.
		let checked = -1;
		const stillUnlinked = async () => {
			while (checked !== this.catalog.revision) {
				checked = this.catalog.revision;
				for (const note of await this.catalog.notes())
					for (const { path, target } of note.refs)
						if (path && occupied.has(path) && !kept.has(path) && !kept.has(target))
							throw new Error(note.file.path + " still has a link to this picture.");
			}
		};
		// History cannot bring back a picture that leaves while originals are off, or one whose adding is undone.
		const last = !!run.undoOf || this.settings().originals.keep === "never";
		for (const [path, item] of leaving) {
			if (item.currentPath) await this.read(item.currentPath, item.after);
			const { file } = await this.read(path, item.before);
			await stillUnlinked();
			if (last && item.currentPath === null) await this.catalog.app.fileManager.trashFile(file);
			else await this.removeVerified(file);
		}
	}
	restore(id: string, ids?: string[]): Promise<RestoreResult> {
		return this.exclusive(async () => {
			const run = this.records.find((r) => r.id === id && !r.undoOf);
			if (!run) throw new Error("Could not find this run.");
			const result: RestoreResult = { restored: 0, skipped: [] };
			const changes: Change[] = [];
			for (const item of run.items) {
				if (item.restored || (ids && !ids.includes(item.id))) continue;
				try {
					const data = await this.get(id, item);
					if (!data) throw new Error("The stored original was cleared.");
					if (item.currentPath) await this.read(item.currentPath, item.after);
					changes.push({
						from: run.action === "merge" ? null : item.currentPath,
						to: item.added && !(item.before && run.action === "add") ? null : item.originalPath,
						bytes: new Blob([data]),
						before: item.after,
						technique: "Restored",
						undo: item,
					});
				} catch (e) {
					result.skipped.push({ path: item.originalPath, reason: message(e) });
				}
			}
			let again = true;
			while (again) {
				again = false;
				for (const c of [...changes])
					if (
						c.to &&
						this.vault.getAbstractFileByPath(c.to) &&
						!changes.some((other) => other.from === c.to)
					) {
						result.skipped.push({ path: c.to, reason: "Another file now uses this name." });
						changes.splice(changes.indexOf(c), 1);
						again = true;
					}
			}
			try {
				await this.commit(run.action, changes, id);
				result.restored = changes.length;
			} catch (e) {
				for (const c of changes) result.skipped.push({ path: c.undo!.originalPath, reason: message(e) });
			}
			return result;
		});
	}
}
