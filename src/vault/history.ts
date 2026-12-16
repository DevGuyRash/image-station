import { readRecipe } from "../recipe";
import { Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Notice, type Plugin, TFile, type WorkspaceLeaf } from "obsidian";
import type { History, RestoreResult, RunAction, SettingsSource } from "../contracts";
import { hash, message, noteType, type Catalog } from "./library";
import { carry, inverse, patchNotes, replaceIn } from "./changes";
import type { Change, Entry, Patch, RecordRun, Replacement } from "./changes";
import { PICTURE_NAME } from "../pictures";
import { folder, join, relativePath } from "./links";

const root = ".image-station";
const pending = root + "/pending.json";
const original = (id: string, item: string) => root + "/" + id + "-" + item + ".bin";
const replacement = (run: RecordRun, item: Entry) => original(run.id, item.id) + ".replacement";
const record = (id: string) => root + "/" + id + ".json";
// A sibling rename captures the actual bytes at removal, even on another volume.
function staged(run: RecordRun, item: Entry) {
	return join(
		folder(item.originalPath),
		"Image Station " + run.id + "-" + item.id + "." + item.originalPath.split(".").pop()!,
	);
}
class LinkedPicture extends Error {
	constructor(note: string) {
		super(note + " still has a link to this picture.");
	}
}
const changed = "The picture changed or moved. Check it and try again.";
interface Journal {
	run: RecordRun;
	patches: Patch[];
}
function checkPath(path: string) {
	if (
		!PICTURE_NAME.test(path) ||
		path.split("/").some((part) => !part || part.startsWith(".") || part.includes("\\"))
	)
		throw new Error("Choose a valid picture path inside the vault.");
}
function parseRun(text: string): RecordRun {
	const run = JSON.parse(text) as RecordRun;
	if (
		!/^[\da-f-]{36}$/.test(run.id) ||
		!Array.isArray(run.items) ||
		!Number.isFinite(run.startedAt) ||
		(run.keptUntil != null && !Number.isFinite(run.keptUntil)) ||
		(run.undoOf !== undefined && (!/^[\da-f-]{36}$/.test(run.undoOf) || !Array.isArray(run.undone)))
	)
		throw new Error("Could not read picture history.");
	run.keptUntil ??= null;
	for (const item of run.items) {
		if (
			!/^\d+$/.test(item.id) ||
			!Array.isArray(item.marks) ||
			item.marks.some(
				(m) =>
					typeof m.note !== "string" ||
					typeof m.raw !== "string" ||
					typeof m.written !== "string" ||
					!Number.isInteger(m.ordinal) ||
					!Number.isInteger(m.total),
			) ||
			(item.before !== undefined && !/^[a-f0-9]{64}$/.test(item.before)) ||
			(item.after !== undefined && !/^[a-f0-9]{64}$/.test(item.after)) ||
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
	private internalMoves = new WeakSet<TFile>();
	private stopped = false;
	private moves: { from: string; to: string; folder: boolean }[] = [];
	/** Stored pictures without a record, left when Obsidian closed before the run could start. */
	private strays: string[] = [];
	private warned = new Set<string>();
	private warnOnce(key: string, detail: string, duration?: number) {
		if (this.warned.has(key)) return;
		this.warned.add(key);
		new Notice(detail, duration);
	}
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
		plugin.registerEvent(
			this.vault.on("rename", (file, from) => {
				const to = file.path;
				if (file instanceof TFile) {
					if (this.internalMoves.has(file) || /^Image Station [a-f\d-]{36}-\d+\./.test(file.name)) return;
					if (!PICTURE_NAME.test(to) && !noteType.test(file.extension)) return;
				}
				// A folder brings an event for everything in it, and one pass over the records serves them all.
				this.moves.push({ from, to, folder: !(file instanceof TFile) });
				if (this.moves.length > 1) return;
				void this.exclusive(() => this.follow()).catch((e) => {
					this.moves = [];
					new Notice(message(e));
				});
			}),
		);
		void this.prune().catch((e) => new Notice("Image Station: " + message(e)));
	}
	/** Keeps the records on pictures and notes that were moved or renamed outside Image Station. */
	private async follow() {
		const moves = this.moves.splice(0);
		const folders = moves.filter((move) => move.folder);
		const files = new Map<string, string>(),
			first = new Map<string, string>();
		for (const { from, to, folder } of moves) {
			if (folder) continue;
			const start = first.get(from) ?? from;
			first.delete(from);
			first.set(to, start);
		}
		for (const [to, start] of first) if (!files.has(start)) files.set(start, to);
		const inFolders = (path: string) =>
			folders.reduce(
				(now, { from, to }) => (now.startsWith(from + "/") ? to + now.slice(from.length) : now),
				path,
			);
		// Records run from new to old. Where one starts, an older change to the same picture ends.
		const earlier = new Map<string, string>();
		for (const run of this.records) {
			const recorded = JSON.stringify(run);
			for (const item of run.items) {
				const from = item.currentPath,
					start = item.originalPath;
				item.originalPath = inFolders(start);
				if (from !== null) {
					const to = earlier.get(from + "\n" + item.after) ?? files.get(from);
					item.currentPath = to && PICTURE_NAME.test(to) ? to : inFolders(from);
					// Undo belongs where the picture is now.
					if (run.action !== "merge" && folder(from) === folder(start))
						item.originalPath = join(folder(item.currentPath), start.split("/").pop()!);
				}
				if (item.before && item.originalPath !== start)
					earlier.set(start + "\n" + item.before, item.originalPath);
				for (const mark of item.marks) mark.note = files.get(mark.note) ?? inFolders(mark.note);
			}
			const data = JSON.stringify(run);
			if (data !== recorded) await this.publish(record(run.id), data);
		}
		this.notify();
	}
	exclusive<T>(fn: () => Promise<T>): Promise<T> {
		const execute = async () => {
			if (this.stopped) throw new Error("Image Station has stopped.");
			await this.load();
			return fn();
		};
		// Web Locks outlive plugin instances and are released if the owning window closes.
		const work = this.tail.then(
			async () => await navigator.locks.request("image-station:" + this.vault.getName(), execute),
		);
		this.tail = work.then(
			() => undefined,
			() => undefined,
		);
		return work;
	}
	// A pending journal without a run rolls back. A published run still needs its final link check.
	private async load() {
		if (await this.disk.exists(root)) {
			const { files } = await this.disk.list(root);
			for (const prior of files.filter((p) => p.endsWith(".json.previous"))) {
				const path = prior.slice(0, -".previous".length);
				if (files.includes(path)) await this.disk.remove(prior);
				else {
					await this.disk.rename(prior, path);
					files.push(path);
				}
			}
			const records: RecordRun[] = [];
			const stored = new Set(files);
			for (const path of files)
				if (/\/[a-f\d-]{36}\.json$/.test(path))
					try {
						const run = parseRun(await this.disk.read(path));
						if (path !== record(run.id)) throw new Error("Picture history has the wrong name.");
						records.push(run);
					} catch (e) {
						// One damaged record must not take the others, or the whole plugin, with it.
						console.error("Image Station skipped " + path, e);
						this.warnOnce(path, "Image Station could not read " + path + ". Its pictures were kept.");
					}
			this.records = records.sort((a, b) => b.startedAt - a.startedAt);
			const journals: string[] = [];
			let unclear = false;
			for (const path of files.filter((p) => p === pending || /\/recover-[a-f\d-]{36}\.json$/.test(p)))
				try {
					const known: boolean = unclear;
					const data = await this.disk.read(path);
					journals.push(data);
					unclear = true;
					const journal = JSON.parse(data) as Journal;
					if (
						!Array.isArray(journal.patches) ||
						journal.patches.some(
							(p) =>
								typeof p.before !== "string" ||
								typeof p.after !== "string" ||
								typeof p.path !== "string" ||
								!Array.isArray(p.edits) ||
								p.path
									.split("/")
									.some((part) => !part || part.startsWith(".") || part.includes("\\")) ||
								!noteType.test(p.path.split(".").pop()!),
						)
					)
						throw new Error("Cannot read the unfinished run.");
					parseRun(JSON.stringify(journal.run));
					unclear = known;
					const published = records.findIndex((r) => r.id === journal.run.id);
					if (published >= 0) {
						try {
							await this.linkGuard(journal).stillUnlinked();
						} catch (e) {
							if (!(e instanceof LinkedPicture)) throw e;
							await this.disk.remove(record(journal.run.id));
							records.splice(published, 1);
							new Notice(message(e) + " Image Station is putting the picture back.");
						}
					}
					if (!records.some((r) => r.id === journal.run.id)) await this.rollback(journal, path, true);
					else {
						await this.clearReplacements(journal.run);
						await this.disk.remove(path);
					}
				} catch (e) {
					this.warnOnce(path, "Image Station kept the unfinished change in " + root + ". " + message(e));
					if (path === pending)
						await this.disk.rename(path, root + "/recover-" + crypto.randomUUID() + ".json");
				}
			this.strays = files.filter((path) => {
				const id = /\/([a-f\d-]{36})-\d+\.bin(?:\.replacement)?$/.exec(path)?.[1];
				return id && !unclear && !stored.has(record(id)) && !journals.some((data) => data.includes(id));
			});
			for (const run of records) {
				for (const entry of run.items) entry.hasOriginal = stored.has(original(run.id, entry.id));
				this.markUndo(run);
			}
		}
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
		return this.exclusive(async () => {
			let total = 0;
			for (const { items } of this.records)
				for (const item of items) if (item.hasOriginal) total += item.before ? item.sizeBefore : item.sizeAfter;
			for (const path of this.strays) total += (await this.disk.stat(path))?.size ?? 0;
			return total;
		});
	}
	clearOriginals() {
		return this.exclusive(() => this.expire(true));
	}
	forget(path: string) {
		return this.exclusive(async () => {
			const { bytes } = await this.read(path);
			const now = await hash(bytes);
			// Follow the contents back. Names change, and another picture may have had this one before.
			const versions = new Set([now]);
			for (let known = 0; known !== versions.size;) {
				known = versions.size;
				for (const run of this.records)
					for (const { before, after } of run.items)
						if (before && after && versions.has(after)) versions.add(before);
			}
			versions.delete(now);
			// A rename or a duplicate elsewhere can hold the same version.
			for (const run of this.records)
				for (const item of run.items) if (versions.has(item.before ?? item.after!)) await this.drop(run, item);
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
		return this.exclusive(() => this.expire());
	}
	private async expire(clear = false) {
		let changed = false;
		for (const run of this.records) {
			if (!clear && !run.undoOf && (run.keptUntil == null || Date.now() < run.keptUntil)) continue;
			for (const item of run.items) if (await this.drop(run, item)) changed = true;
		}
		// Another device may still be bringing in the record that belongs to a stored picture.
		const old = Date.now() - 7 * 86400000;
		for (const path of this.strays)
			if (clear || ((await this.disk.stat(path))?.mtime ?? old) < old) {
				await this.disk.remove(path);
				changed = true;
			}
		if (changed) this.notify();
	}
	previous(path: string, digest: string) {
		for (const run of this.records) {
			if (run.undoOf) continue;
			const item = run.items.find((i) => i.currentPath === path && i.after === digest && !i.restored);
			if (item?.recipe) return readRecipe(item.recipe);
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
	private async copyAside(path: string, data: string | ArrayBuffer) {
		const dir = folder(path),
			extension = path.split(".").pop()!,
			wanted = new Blob([data]);
		// Recovery can be interrupted too, and has to find what it already kept.
		for (const file of this.vault.getFiles())
			if (
				file.name.startsWith("Recovered ") &&
				file.extension === extension &&
				folder(file.path) === dir &&
				file.stat.size === wanted.size &&
				(await hash(await this.vault.readBinary(file))) === (await hash(await wanted.arrayBuffer()))
			)
				return;
		const name = join(dir, "Recovered " + crypto.randomUUID() + "." + extension);
		if (typeof data === "string") {
			const file = await this.vault.create(name, data);
			if ((await this.vault.read(file)) !== data) throw new Error("Check the free space for " + name);
		} else {
			await this.create(name, data);
			await this.read(name, await hash(data));
		}
		new Notice(
			"Image Station found another version of " + path + ". Check both files. The other copy is " + name + ".",
			0,
		);
	}
	private async writeNote(patch: Patch, rebase?: () => Promise<void>) {
		const file = this.vault.getFileByPath(patch.path);
		if (!file && !rebase) {
			await this.copyAside(patch.path, patch.before);
			return;
		}
		if (!file || !noteType.test(file.extension)) throw new Error("Cannot find " + patch.path);
		const conflict = new Error(file.path + " changed while updating links. Check the note and try again.");
		let rebased = false;
		for (let attempt = 0; attempt < 8; attempt++) {
			const view = this.catalog.editor(file);
			const current = view?.editor.getValue() ?? (await this.vault.read(file));
			const planned = rebase ? patch.before : patch.after,
				wanted = rebase ? patch.after : patch.before;
			if (current === wanted) return;
			let edits: Replacement[] | null = rebase ? patch.edits : inverse(patch);
			if (current !== planned)
				if (rebase) {
					// Storing the plan takes a moment. Someone may type through it, again and again.
					edits = rebased ? carry(edits, planned, current) : null;
					if (!edits) {
						await rebase();
						rebased = true;
						continue;
					}
				} else if (planned.startsWith(current) || wanted.startsWith(current)) {
					// A short prefix is a possible interrupted write. Keep even that version before repairing it.
					await this.copyAside(file.path, current);
					edits = [{ from: 0, to: current.length, text: wanted }];
				} else {
					edits = carry(edits, planned, current);
					if (!edits) {
						await this.copyAside(file.path, wanted);
						return;
					}
				}
			if (!edits.length) return;
			const next = replaceIn(current, edits);
			if (view) {
				const cm = (view.editor as typeof view.editor & { cm?: EditorView }).cm;
				if (!cm) throw conflict;
				if (cm.state.doc.toString() !== current) continue;
				cm.dispatch({
					changes: edits.map((e) => ({ from: e.from, to: e.to, insert: e.text })),
					annotations: Transaction.addToHistory.of(false),
				});
				if (rebase) Object.assign(patch, { before: current, after: next, edits });
				// Someone typing fast can change the note more than once between the save and the check.
				const versions = new Set([view.editor.getValue()]);
				const { workspace } = this.catalog.app;
				const typing = workspace.on("editor-change", () => void versions.add(view.editor.getValue()));
				try {
					await view.save();
					const saved = await this.vault.read(file);
					if (!versions.has(saved) && saved !== view.editor.getValue()) throw conflict;
				} finally {
					workspace.offref(typing);
				}
				return;
			}
			try {
				await this.vault.process(file, (text) => {
					if (text !== current) throw conflict;
					return next;
				});
			} catch (e) {
				if (e !== conflict) throw e;
				continue;
			}
			if (rebase) Object.assign(patch, { before: current, after: next, edits });
			if ((await this.vault.read(file)) !== next) throw conflict;
			return;
		}
		throw conflict;
	}
	private async move(file: TFile, path: string) {
		this.internalMoves.add(file);
		try {
			await this.vault.rename(file, path);
		} finally {
			this.internalMoves.delete(file);
		}
	}
	private async bringBack(run: RecordRun, item: Entry) {
		const path = item.originalPath,
			file = this.vault.getFileByPath(path),
			digest = file && (await hash(await this.vault.readBinary(file))),
			temp = this.vault.getFileByPath(staged(run, item)),
			intact = !!temp && (await hash(await this.vault.readBinary(temp))) === item.before;
		if (item.replacement) {
			const data = await this.disk.readBinary(replacement(run, item));
			if ((await hash(data)) !== item.after) throw new Error("Check the saved replacement for " + path + ".");
			if (digest !== item.after) await this.copyAside(path, data);
		}
		if (temp && !intact)
			this.warnOnce(
				temp.path,
				"Another version of " + path + " arrived. Check both pictures. The other one is " + temp.path + ".",
				0,
			);
		if (digest === item.before) {
			if (temp && intact) await this.removeVerified(temp);
			return;
		}
		if (!file && temp && intact) {
			await this.move(temp, path);
			await this.read(path, item.before);
			return;
		}
		const bytes = await this.get(run.id, item);
		if (!bytes) throw new Error("Keep the Image Station folder. Recovery needs its originals.");
		if (file && digest) {
			const known = run.items.find((i) => i.currentPath === path && i.after === digest);
			if (!known && !run.items.some((i) => i.currentPath === path)) {
				await this.copyAside(path, bytes);
				return;
			}
			// Capture the actual occupant rather than overwriting a newer sync arrival.
			const other = join(folder(path), "Recovered " + crypto.randomUUID() + "." + file.extension);
			await this.move(file, other);
			await this.create(path, bytes, item.dates);
			await this.read(path, item.before);
			if (known && (await hash(await this.vault.readBinary(file))) === digest) await this.clear(file, known);
			else new Notice("Image Station restored " + path + ". Check the other version in " + other + ".", 0);
		} else await this.create(path, bytes, item.dates);
		await this.read(path, item.before);
		if (temp && intact) await this.removeVerified(temp);
	}
	/** Takes away a picture this run made. One the engine made can be made again. */
	private async clear(file: TFile, item: Entry) {
		if (item.recipe) await this.removeVerified(file);
		else await this.trash(file, item.after!);
	}
	private async create(path: string, data: ArrayBuffer, dates?: Entry["dates"]) {
		const dir = folder(path);
		if (dir && !(await this.disk.exists(dir))) await this.vault.createFolder(dir);
		await this.vault.createBinary(path, data, dates);
	}
	/** `recovering` after a restart, when whoever was adding a picture is no longer there to save it another way. */
	private async rollback({ run, patches }: Journal, journalPath = pending, recovering = false) {
		const old = new Set(run.items.filter((i) => !i.added).map((i) => i.originalPath));
		let failed: Error | undefined;
		for (const item of run.items)
			try {
				if (!item.added) await this.bringBack(run, item);
				else if (recovering && !run.undoOf && run.action === "add") {
					const data = await this.get(run.id, item);
					if (data) await this.copyAside(item.originalPath, data);
				}
			} catch (e) {
				// One damaged original must not hold back the others.
				failed ??= e instanceof Error ? e : new Error(message(e));
			}
		if (failed) throw failed;
		for (const patch of patches) await this.writeNote(patch);
		const referenced = new Set<string>();
		for (const note of await this.catalog.notes()) {
			for (const ref of note.refs) if (ref.path) referenced.add(ref.path);
			// Obsidian can still report the links that were in a note until a moment ago.
			if (patches.some((patch) => patch.path === note.file.path)) continue;
			for (const path of note.unknown.keys()) referenced.add(path);
		}
		for (const item of run.items) {
			const path = item.currentPath;
			if (!path || referenced.has(path) || old.has(path) || (run.action === "merge" && !run.undoOf)) continue;
			const file = this.vault.getFileByPath(path);
			if (file && (await hash(await this.vault.readBinary(file))) === item.after) await this.clear(file, item);
		}
		await this.disk.remove(journalPath);
		await this.discard(run);
	}
	private async removeVerified(file: TFile) {
		// Only for a verified staging copy with the original already in the journal.
		const path = file.path;
		await this.vault.delete(file);
		if (this.vault.getAbstractFileByPath(path) || (await this.disk.exists(path)))
			throw new Error("Could not remove " + path + ". Check its permissions.");
	}
	private async clearReplacements(run: RecordRun) {
		for (const item of run.items)
			if (item.replacement) {
				const path = replacement(run, item);
				if (await this.disk.exists(path)) await this.disk.remove(path);
			}
	}
	private async discard(run: RecordRun) {
		await this.clearReplacements(run);
		for (const item of run.items) {
			const path = original(run.id, item.id);
			if (await this.disk.exists(path)) await this.disk.remove(path);
		}
	}
	private async publish(path: string, data: string) {
		const tmp = path + ".tmp";
		await this.disk.write(tmp, data);
		if ((await this.disk.read(tmp)) !== data) throw new Error("Could not store picture history. Check free space.");
		// Some adapters reject rename over an existing file. Leave a recoverable copy across the gap.
		const prior = path + ".previous";
		const replacing = await this.disk.exists(path);
		if (replacing) await this.disk.rename(path, prior);
		try {
			await this.disk.rename(tmp, path);
		} catch (e) {
			// A rename may have taken effect even if the adapter reported failure.
			if (!(await this.disk.exists(path))) {
				if (replacing) await this.disk.rename(prior, path);
				throw e;
			}
			if ((await this.disk.read(path)) !== data) throw e;
		}
		if (replacing) await this.disk.remove(prior);
	}
	async commit(action: RunAction, changes: Change[], undoOf?: string): Promise<RecordRun> {
		const policy = this.settings().originals,
			startedAt = Date.now();
		const run: RecordRun = {
			id: crypto.randomUUID(),
			startedAt,
			action,
			items: [],
			notesUpdated: 0,
			keptUntil:
				undoOf || policy.keep === "never"
					? startedAt
					: policy.keep === "days"
						? startedAt + policy.days * 86400000
						: null,
			undoOf,
			undone: undoOf ? changes.map((c) => c.undo!.id) : undefined,
		};
		if (!changes.length) return run;
		if (this.stopped) throw new Error("Image Station has stopped.");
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
				const source = c.from ? await this.read(c.from, c.before) : null;
				const data = source?.bytes ?? (await c.incoming?.bytes.arrayBuffer()) ?? bytes!;
				const dates = source?.file.stat;
				const item: Entry = {
					id: String(i),
					originalPath: c.from ?? c.incoming?.path ?? c.to!,
					currentPath: c.to,
					added: !c.from,
					remade: !!c.undo?.recipe && c.to !== null ? true : undefined,
					dates: dates && { mtime: dates.mtime, ctime: dates.ctime },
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
				// An edit by hand exists nowhere else until it is in the vault. What the engine makes can be made again.
				if (bytes && c.from === c.to && !undoOf && !c.recipe) {
					item.replacement = true;
					const path = replacement(run, item);
					await this.disk.writeBinary(path, bytes);
					if ((await hash(await this.disk.readBinary(path))) !== item.after)
						throw new Error("Could not store the new picture. Check free space.");
				}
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
			const reopen = await this.holdTabs(changes);
			try {
				const verify = await this.apply(journal, changes, paths);
				await this.publish(record(run.id), JSON.stringify(run));
				// Publication itself yields to note saves. Recheck before allowing the originals to expire.
				await verify();
			} catch (e) {
				if (await this.disk.exists(record(run.id))) await this.disk.remove(record(run.id));
				await this.rollback(journal);
				throw e;
			} finally {
				await reopen();
			}
		} catch (e) {
			if (!(await this.disk.exists(pending)) && !(await this.disk.exists(pending + ".previous")))
				await this.discard(run);
			throw e;
		}
		this.records.unshift(run);
		this.markUndo(run);
		try {
			await this.clearReplacements(run);
			await this.disk.remove(pending);
			await this.expire();
		} catch (e) {
			new Notice(message(e));
		}
		this.notify();
		return structuredClone(run);
	}
	/** Obsidian closes the tab of a file that goes away, also when its replacement is about to arrive. */
	private async holdTabs(changes: Change[]) {
		const held: { leaf: WorkspaceLeaf; change: Change }[] = [];
		this.catalog.app.workspace.iterateAllLeaves((leaf) => {
			const path = leaf.getViewState().state?.file;
			const change = changes.find((c) => c.from && c.to && c.from === path);
			if (change) held.push({ leaf, change });
		});
		for (const { leaf } of held) await leaf.setViewState({ type: "empty" });
		return async () => {
			for (const { leaf, change } of held) {
				const file = this.vault.getFileByPath(change.to!) ?? this.vault.getFileByPath(change.from!);
				if (file) await leaf.openFile(file, { active: false }).catch(console.error);
			}
		};
	}
	private async trash(file: TFile, expected: string) {
		const path = file.path;
		await this.catalog.app.fileManager.trashFile(file).catch(() => {});
		if (!(await this.disk.exists(path))) return;
		// Some Linux desktops decline the system trash, and no trash takes a file from a folder on another disk.
		const { file: left, bytes } = await this.read(path, expected);
		if (!(await this.disk.exists(".trash"))) await this.disk.mkdir(".trash");
		let kept = ".trash/" + left.name;
		for (let n = 1; await this.disk.exists(kept); n++)
			kept = ".trash/" + left.basename + " " + n + "." + left.extension;
		await this.disk.writeBinary(kept, bytes);
		if ((await hash(await this.disk.readBinary(kept))) !== expected)
			throw new Error("Could not move " + path + " to the trash. Check free space.");
		await this.removeVerified(left);
		this.warnOnce("trash", "Your trash did not take a picture. Find it in the .trash folder of this vault.");
	}
	private async vacate(run: RecordRun, item: Entry) {
		const path = item.originalPath;
		const { file } = await this.read(path, item.before);
		if (this.stopped) throw new Error("Image Station has stopped.");
		// A rename or a merged duplicate leaves the same picture behind, so there is nothing to keep.
		if (run.keptUntil === run.startedAt && item.before !== item.after && !item.remade) {
			await this.trash(file, item.before!);
		} else {
			const temp = staged(run, item);
			await this.move(file, temp);
			await this.read(temp, item.before);
			await this.removeVerified(file);
		}
	}
	private async apply(journal: Journal, changes: Change[], paths: string[]) {
		const { run, patches } = journal;
		const { occupied, leaving, stillUnlinked } = this.linkGuard(journal);

		for (const [i, c] of changes.entries()) {
			if (this.stopped) throw new Error("Image Station has stopped.");
			const item = run.items[i]!;
			if (!c.to) continue;

			if (!c.merge) {
				const data = (await c.bytes?.arrayBuffer()) ?? (await this.get(run.id, item));
				if (!data) throw new Error(changed);
				const existing = occupied.get(c.to);
				if (existing) await this.vacate(run, existing);
				const dates = c.undo?.dates ?? (run.action === "rename" ? item.dates : undefined);
				if (await this.disk.exists(c.to)) throw new Error(c.to + " is already taken.");
				await this.create(c.to, data, dates);
			}
			await this.read(c.to, item.after);
		}
		for (const patch of patches)
			await this.writeNote(patch, async () => {
				const file = this.vault.getFileByPath(patch.path);
				if (!file) throw new Error("Cannot find " + patch.path);
				const note = await this.catalog.note(file, true);
				for (const item of run.items) item.marks = item.marks.filter((m) => m.note !== patch.path);
				const [next] = patchNotes([note], changes, run.items, paths, true);
				Object.assign(patch, next ?? { before: note.text, after: note.text, edits: [] });
				// Publish the exact new preimage before attempting the conditional write again.
				await this.publish(pending, JSON.stringify(journal));
			});

		await stillUnlinked();
		for (const item of leaving.values()) {
			if (item.currentPath) await this.read(item.currentPath, item.after);
			await this.vacate(run, item);
			if (item.currentPath) await this.read(item.currentPath, item.after);
			await stillUnlinked();
		}
		return stillUnlinked;
	}
	private linkGuard({ run, patches }: Journal) {
		const occupied = new Map(run.items.filter((i) => !i.added).map((i) => [i.originalPath, i]));
		const kept = new Set(run.items.map((i) => i.currentPath));
		const leaving = new Map([...occupied].filter(([path]) => !kept.has(path)));

		const names = new Set([...leaving.keys()].map((p) => p.split("/").pop()!.toLowerCase()));
		const written = new Map(patches.map((p) => [p.path, p]));
		let checked = -1;
		const stillUnlinked = async () => {
			// Every key changes a note. Someone who keeps typing must not hold this up for as long as they type.
			for (let pass = 0; pass < 50 && leaving.size && checked !== this.catalog.revision; pass++) {
				const since = checked;
				checked = this.catalog.revision;
				for (const note of await this.catalog.notes(undefined, since)) {
					// Obsidian can still report the links we just replaced, the longer the more someone types.
					const replaced = (path: string) =>
						written.has(note.file.path)
							? leaving.get(path)!.marks.filter((mark) => mark.note === note.file.path).length
							: 0;
					for (const [path, count] of note.unknown)
						if (leaving.has(path) && count > replaced(path)) throw new LinkedPicture(note.file.path);
					for (const { path, target, web } of note.refs) {
						if (web || kept.has(target)) continue;
						const raw = target.replace(/^\//, "");
						if (
							path
								? leaving.has(path)
								: leaving.has(raw) ||
									leaving.has(relativePath(note.file.path, target)) ||
									names.has(raw.toLowerCase())
						)
							throw new LinkedPicture(note.file.path);
					}
				}
			}
		};
		return { occupied, leaving, stillUnlinked };
	}
	/** Where a merged picture's links are now that other pictures of the same merge have taken theirs back. */
	private remaining(run: RecordRun, item: Entry) {
		const back = run.items.filter((other) => other.restored).flatMap((other) => other.marks);
		return item.marks.map((mark) => {
			const left = back.filter((other) => other.note === mark.note && other.written === mark.written);
			return {
				...mark,
				total: mark.total - left.length,
				ordinal: mark.ordinal - left.filter((other) => other.ordinal < mark.ordinal).length,
			};
		});
	}
	restore(id: string, ids?: string[]): Promise<RestoreResult> {
		return this.exclusive(async () => {
			const run = this.records.find((r) => r.id === id && !r.undoOf);
			if (!run) throw new Error("Could not find this run.");
			const result: RestoreResult = { restored: 0, skipped: [] };
			await this.putBack(
				run,
				run.items.filter((item) => !item.restored && (!ids || ids.includes(item.id))),
				result,
			);
			return result;
		});
	}
	private async putBack(run: RecordRun, items: Entry[], result: RestoreResult) {
		const changes: Change[] = [];
		for (const item of items)
			try {
				const data = await this.get(run.id, item);
				if (!data) throw new Error("The stored original was cleared.");
				if (item.currentPath) await this.read(item.currentPath, item.after);
				changes.push({
					from: run.action === "merge" ? null : item.currentPath,
					to: item.added && !(item.before && run.action === "add") ? null : item.originalPath,
					bytes: new Blob([data]),
					before: item.after,
					technique: "Restored",
					undo: { ...item, marks: run.action === "merge" ? this.remaining(run, item) : item.marks },
				});
			} catch (e) {
				result.skipped.push({ path: item.originalPath, reason: message(e) });
			}
		let again = true;
		while (again) {
			again = false;
			for (const c of [...changes])
				if (c.to && this.vault.getAbstractFileByPath(c.to) && !changes.some((other) => other.from === c.to)) {
					result.skipped.push({ path: c.to, reason: "Another file now uses this name." });
					changes.splice(changes.indexOf(c), 1);
					again = true;
				}
		}
		try {
			await this.commit(run.action, changes, run.id);
			result.restored += changes.length;
		} catch (e) {
			const left = items.filter((item) => changes.some((c) => c.undo!.id === item.id));
			if (left.length === 1 || this.stopped) {
				for (const item of left) result.skipped.push({ path: item.originalPath, reason: message(e) });
				return;
			}
			// One picture that cannot go back must not keep the others. Narrow it down by halves.
			const half = Math.ceil(left.length / 2);
			await this.putBack(run, left.slice(0, half), result);
			await this.putBack(run, left.slice(half), result);
		}
	}
}
