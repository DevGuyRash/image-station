import { Platform, requestUrl, type Plugin, type TFile } from "obsidian";
import type {
	History,
	Library,
	PictureActions,
	PictureEngine,
	SettingsSource,
	Recipe,
	JobItem,
	JobItemStatus,
	JobProgress,
	Job,
	IncomingPicture,
	OptimizeOutcome,
	RunAction,
	EngineCallOptions,
	RecipeFor,
	Trial,
} from "../contracts";
import { unsupportedLink, type Change } from "./changes";
import { covers } from "../recipe";
import { whyUnchanged } from "../words";
import { Ledger } from "./history";
import { Catalog, hash, message, pool } from "./library";
import { PICTURE_NAME } from "../pictures";
import { folder, join, decode } from "./links";
import { Names, namePattern, replaceExtension } from "./names";

export interface VaultServices {
	library: Library;
	history: History;
	actions: PictureActions;
}

const unsettled = new Set<JobItemStatus>(["waiting", "working", "ready"]);

export function createVaultServices(plugin: Plugin, engine: PictureEngine, settings: SettingsSource): VaultServices {
	const library = new Catalog(plugin, settings),
		history = new Ledger(library, settings, plugin);
	const { vault, fileManager } = plugin.app;
	const active = new Set<AbortController>();
	plugin.register(() => {
		for (const controller of active) controller.abort();
	});
	const names = (except: TFile[] = []) => {
		const omit = new Set(except.map((f) => f.path));
		return new Names(
			vault
				.getAllLoadedFiles()
				.map((f) => f.path)
				.filter((p) => !omit.has(p)),
		);
	};
	function valid(file: TFile) {
		if (!library.isPicture(file) || vault.getFileByPath(file.path) !== file)
			throw new Error("Choose a picture that is still in the vault.");
	}
	/** Makes the change once nothing else can touch the vault, so paths and contents are checked when they count. */
	type Build = (reserved: Names) => Promise<Change>;
	/**
	 * Prepares pictures side by side, then saves them together as one run. Only saving is exclusive: a paste or the
	 * history must not wait for a long folder.
	 */
	function start(
		action: RunAction,
		items: JobItem[],
		prepare: (index: number, signal: AbortSignal) => Promise<Build | null>,
		after: Promise<unknown> = Promise.resolve(),
	): Job {
		const progress: JobProgress = { items, finished: false, runId: null, notesUpdated: 0 };
		const controller = new AbortController(),
			{ signal } = controller;
		const listeners = new Set<(p: JobProgress) => void>();
		const notify = () => {
			for (const fn of listeners)
				try {
					fn(progress);
				} catch (e) {
					console.error(e);
				}
		};
		active.add(controller);
		const settle = (item: JobItem, e: unknown) => {
			item.status = signal.aborted ? "cancelled" : "failed";
			item.detail = message(e);
		};
		const work = async () => {
			await after;
			await history.exclusive(() => Promise.resolve());
			const ready = new Map<number, Build>();
			await pool(items, Math.max(1, engine.concurrency), async (item, i) => {
				if (signal.aborted) return;
				item.status = "working";
				notify();
				try {
					const build = await prepare(i, signal);
					if (build) {
						ready.set(i, build);
						item.status = "ready";
					}
				} catch (e) {
					settle(item, e);
				} finally {
					notify();
				}
			});
			// Stopping keeps the pictures that are already compressed.
			if (!ready.size) return;
			await history.exclusive(async () => {
				const reserved = names();
				const changes = new Map<JobItem, Change>();
				for (const [i, item] of items.entries())
					try {
						const change = await ready.get(i)?.(reserved);
						if (change) changes.set(item, change);
					} catch (e) {
						item.status = "failed";
						item.detail = message(e);
					}
				// One unsupported link should only stop the conversion that needs to rewrite it.
				if (action === "optimize" && [...changes.values()].some((c) => c.from !== c.to)) {
					const blocked = new Map<string, string>();
					for (const note of await library.notes())
						for (const path of note.unknown.keys()) blocked.set(path, note.file.path);
					for (const [item, c] of changes) {
						if (!c.from || c.from === c.to) continue;
						const note = blocked.get(c.from);
						if (note) {
							changes.delete(item);
							item.status = "failed";
							item.detail = unsupportedLink(note, c.from);
						}
					}
				}
				if (!changes.size) return;
				const run = await history.commit(action, [...changes.values()]);
				progress.runId = run.id;
				progress.notesUpdated = run.notesUpdated;
				for (const [item, change] of changes) {
					item.status = "done";
					item.newPath = change.to!;
				}
			});
		};
		const done = work()
			.catch((e) => {
				for (const item of items) if (unsettled.has(item.status)) settle(item, e);
			})
			.then(() => {
				for (const item of items) if (unsettled.has(item.status)) item.status = "cancelled";
				active.delete(controller);
				progress.finished = true;
				notify();
				listeners.clear();
				return progress;
			});
		return {
			progress,
			done,
			cancel: () => controller.abort(),
			onChange(fn) {
				listeners.add(fn);
				return () => {
					listeners.delete(fn);
				};
			},
		};
	}
	// A Blob can leave memory while a large folder waits for its turn to be saved.
	const stored = (bytes: Uint8Array) => new Blob([bytes.slice()]);

	const choose = <T>(recipe: RecipeFor<T>, picture: T): Recipe => ({
		...(typeof recipe === "function" ? recipe(picture) : recipe),
	});
	const judge = (result: OptimizeOutcome, recipe: Recipe): Trial =>
		result.status === "optimized" ? result : { status: "unchanged", detail: whyUnchanged(result, recipe) };
	/** What a recipe makes of a picture in the vault. Nothing is saved. */
	async function attempt(
		file: TFile,
		recipe: Recipe,
		options?: EngineCallOptions,
	): Promise<{ digest: string; trial: Trial }> {
		valid(file);
		const { path } = file;
		const data = await vault.readBinary(file);
		const digest = await hash(data);
		const previous = history.previous(path, digest);
		if (previous && covers(previous, recipe)) {
			const detail = "Already optimized. These settings would not compress it further.";
			return { digest, trial: { status: "unchanged", detail } };
		}
		return { digest, trial: judge(await engine.optimize(data, file.name, recipe, options), recipe) };
	}
	/** Until the past is read once, nobody can tell which pictures were already optimized. */
	let past: Promise<void> | undefined;
	async function tryOut(picture: TFile | IncomingPicture, recipe: Recipe, options?: EngineCallOptions) {
		if (!("bytes" in picture)) {
			past ??= history.exclusive(() => Promise.resolve());
			await past.catch((error: unknown) => {
				past = undefined;
				throw error;
			});
			return (await attempt(picture, recipe, options)).trial;
		}
		return judge(await engine.optimize(await picture.bytes.arrayBuffer(), picture.name, recipe, options), recipe);
	}

	let optimizing: Promise<unknown> = Promise.resolve();
	function optimize(files: TFile[], recipe: RecipeFor<TFile>): Job {
		const unique = [...new Set(files)];
		const recipes = unique.map((file) => choose(recipe, file));
		const items: JobItem[] = unique.map((file) => ({
			path: file.path,
			status: "waiting",
			sizeBefore: file.stat.size,
		}));
		const job = start(
			"optimize",
			items,
			async (i, signal) => {
				const item = items[i]!,
					file = unique[i]!,
					from = item.path;
				if (file.path !== from) throw new Error("The picture moved while waiting.");
				const recipe = recipes[i]!;
				const { digest, trial } = await attempt(file, recipe, { signal });
				if (trial.status === "unchanged") {
					item.status = "unchanged";
					item.detail = trial.detail;
					return null;
				}
				const bytes = stored(trial.bytes),
					{ extension, technique } = trial;
				item.sizeAfter = bytes.size;
				item.detail = technique;
				return async (reserved) => {
					await history.read(from, digest);
					const to =
						file.extension.toLowerCase() === extension
							? from
							: reserved.reserve(replaceExtension(from, extension));
					return { from, to, bytes, before: digest, recipe, technique };
				};
			},
			optimizing,
		);
		optimizing = job.done;
		return job;
	}

	/** Optimizes a picture that is not in the vault yet. It is saved as it is when that fails, never lost. */
	async function prepareNew(
		input: IncomingPicture,
		recipe: Recipe | null,
		item: JobItem,
		signal: AbortSignal,
		where: { folder: string | null; sourcePath: string },
		index: number,
	): Promise<Build> {
		// A copy, because the file may be gone from the computer by the time it is saved.
		const data = await input.bytes.arrayBuffer(),
			original = new Blob([data]);
		let name = input.name.split(/[\\/]/).pop()!,
			bytes = original,
			technique = "Saved as it was";
		if (!PICTURE_NAME.test(name)) throw new Error("Choose a picture with a supported file name.");
		let applied: Recipe | undefined;
		if (recipe)
			try {
				const result = await engine.optimize(data, name, recipe, { signal });
				if (result.status === "optimized") {
					bytes = stored(result.bytes);
					name = replaceExtension(name, result.extension);
					technique = result.technique;
					applied = { ...recipe };
				}
			} catch {
				signal.throwIfAborted();
				technique = "Saved as it was, because it could not be optimized";
			}
		const pattern = settings().addNamePattern;
		const size = /\{(width|height)\}/.test(pattern)
			? await engine.inspect(await bytes.arrayBuffer(), name, { signal }).catch(() => undefined)
			: undefined;
		item.sizeBefore = original.size;
		item.sizeAfter = bytes.size;
		item.detail = technique;
		return async (reserved) => {
			const { folder: dir, sourcePath } = where,
				date = new Date();
			const clean = namePattern("", name, "", index, date);
			const path =
				dir === null
					? await fileManager.getAvailablePathForAttachment(clean, sourcePath)
					: join(dir.replace(/^\/+|\/+$/g, ""), clean);
			const note = sourcePath.split("/").pop()!.replace(/\.md$/i, "");
			const to = reserved.reserve(namePattern(pattern, path, note, index, date, size));
			const before = replaceExtension(to, input.name.split(".").pop()!);
			return {
				from: null,
				to,
				bytes,
				technique,
				recipe: applied,
				incoming: applied && {
					path: before === to ? to : reserved.reserve(before),
					bytes: original,
				},
			};
		};
	}
	async function download(url: string, signal: AbortSignal): Promise<IncomingPicture> {
		const parsed = new URL(url);
		if (!/^https?:$/.test(parsed.protocol)) throw new Error("Choose a web address.");
		// requestUrl has no abort handle. A late response must never start an import.
		signal.throwIfAborted();
		let timer = 0;
		let cancel: () => void;
		const limit = new Promise<never>((_, reject) => {
			cancel = () => reject(new Error("Download cancelled."));
			timer = window.setTimeout(() => reject(new Error("The website did not respond. Try again later.")), 15000);
			signal.addEventListener("abort", cancel, { once: true });
		});
		const { arrayBuffer: bytes } = await Promise.race([requestUrl({ url }), limit]).finally(() => {
			window.clearTimeout(timer);
			signal.removeEventListener("abort", cancel);
		});
		if (bytes.byteLength > 25 * 1024 * 1024) throw new Error("This picture is larger than 25 MB.");
		const name = decode(parsed.pathname.split("/").pop()!) || "Picture";
		const { kind } = await engine.inspect(bytes.slice(0), name, { signal });
		return { name: replaceExtension(name, kind), bytes: new Blob([bytes]) };
	}
	const actions: PictureActions = {
		tryOut,
		optimize,
		async planRename(files, pattern) {
			const reserved = names(files),
				date = new Date();
			const report = pattern.includes("{note}") ? await library.scan() : undefined;
			const plan = [];
			const counts = new Map<string, number>();
			for (const file of files) {
				valid(file);
				const note = report?.pictures.find((p) => p.file === file)?.uses[0]?.file.basename ?? "";
				const size = /\{(width|height)\}/.test(pattern)
					? await vault
							.readBinary(file)
							.then((bytes) => engine.inspect(bytes, file.name))
							.catch(() => undefined)
					: undefined;
				// Each note or folder in the name counts its own pictures from 1.
				const series = (pattern.includes("{note}") ? note : "") + "\n" + folder(file.path);
				const n = (counts.get(series) ?? 0) + 1;
				counts.set(series, n);
				plan.push({ file, newPath: reserved.reserve(namePattern(pattern, file.path, note, n, date, size)) });
			}
			return plan;
		},
		rename: (plan) =>
			history.exclusive(() =>
				history.commit(
					"rename",
					plan
						.filter((p) => p.file.path !== p.newPath)
						.map(({ file, newPath }) => {
							valid(file);
							return { from: file.path, to: newPath, technique: "Renamed" };
						}),
				),
			),
		remove: (files) =>
			history.exclusive(() =>
				history.commit(
					"delete",
					[...new Set(files)].map((file) => {
						valid(file);
						return { from: file.path, to: null, technique: "Removed" };
					}),
				),
			),
		mergeDuplicates: (keep, others) =>
			history.exclusive(async () => {
				valid(keep);
				const digest = await hash(await vault.readBinary(keep));
				return history.commit(
					"merge",
					[...new Set(others)]
						.filter((f) => f !== keep)
						.map((file) => {
							valid(file);
							return {
								from: file.path,
								to: keep.path,
								before: digest,
								after: digest,
								merge: true,
								technique: "Merged duplicate",
							};
						}),
				);
			}),
		saveEdit: (file, bytes, extension, asCopy, opened) =>
			history.exclusive(async () => {
				valid(file);
				const target = replaceExtension(file.path, extension);
				const to = asCopy || target !== file.path ? names().reserve(target) : target;
				await history.commit("edit", [
					{
						from: asCopy ? null : file.path,
						before: asCopy ? undefined : await hash(opened),
						to,
						bytes: new Blob([bytes]),
						technique: "Edited",
					},
				]);
				return vault.getFileByPath(to)!;
			}),
		async copyAs(files, format) {
			const [first] = files;
			if (!first) throw new Error("Choose a picture first.");
			files.forEach(valid);
			// They are all in memory at once, so say no before reading them instead of taking Obsidian down.
			const room = Platform.isMobile ? 100e6 : 400e6;
			if (files.reduce((sum, file) => sum + file.stat.size, 0) > room)
				throw new Error("These pictures are too large to put together here. Try fewer of them.");
			const pictures = [];
			for (const file of files) pictures.push({ bytes: await vault.readBinary(file), name: file.name });
			const bytes = new Blob([await engine.copyAs(pictures, format)]);
			return history.exclusive(async () => {
				const to = names().reserve(replaceExtension(first.path, format));
				await history.commit("add", [{ from: null, to, bytes, technique: `${format.toUpperCase()} copy` }]);
				return vault.getFileByPath(to)!;
			});
		},
		add(pictures, recipe, where) {
			const items: JobItem[] = pictures.map(({ name, bytes }) => ({
				path: name,
				status: "waiting",
				sizeBefore: bytes.size,
			}));
			const recipes = pictures.map((picture) => recipe && choose(recipe, picture));
			return start("add", items, (i, signal) =>
				prepareNew(pictures[i]!, recipes[i]!, items[i]!, signal, where, i + 1),
			);
		},
		readWebPicture: (url) => download(url, new AbortController().signal),
		saveWebPictures(pictures, recipe) {
			const unique = [...new Map(pictures.map((pic) => [pic.file.path + "\n" + pic.url, pic])).values()];
			const items: JobItem[] = unique.map(({ url }) => ({ path: url, status: "waiting", sizeBefore: 0 }));
			return start("download", items, async (i, signal) => {
				const { file, url } = unique[i]!;
				const linked = async () => {
					if (!(await library.note(file, true)).refs.some((link) => link.web && link.raw === url))
						throw new Error("This link has changed.");
				};
				await linked();
				const where = { folder: null, sourcePath: file.path };
				const build = await prepareNew(await download(url, signal), recipe, items[i]!, signal, where, i + 1);
				return async (reserved) => {
					await linked();
					return { ...(await build(reserved)), source: { note: file.path, url } };
				};
			});
		},
	};
	return { library, history, actions };
}
