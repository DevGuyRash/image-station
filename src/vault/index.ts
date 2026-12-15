import { requestUrl, type Plugin, type TFile } from "obsidian";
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
	RunAction,
} from "../contracts";
import { unsupportedLink, type Change } from "./changes";
import { Ledger } from "./history";
import { Catalog, hash, message, pool } from "./library";
import { folder, join, decode, picture } from "./links";
import { Names, namePattern, replaceExtension } from "./names";

export interface VaultServices {
	library: Library;
	history: History;
	actions: PictureActions;
}

function covered(previous: Recipe | undefined, next: Recipe) {
	if (
		!previous ||
		previous.method !== next.method ||
		(previous.keepMetadata && !next.keepMetadata) ||
		(next.maxEdge ?? Infinity) < (previous.maxEdge ?? Infinity)
	)
		return false;
	if (next.method === "convert")
		return previous.format === next.format && (next.format === "png" || next.quality >= previous.quality);
	const order = ["highest", "balanced", "smallest"];
	return next.method === "lossless" || order.indexOf(next.fidelity) <= order.indexOf(previous.fidelity);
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

	let optimizing: Promise<unknown> = Promise.resolve();
	function optimize(files: TFile[], recipe: Recipe): Job {
		recipe = { ...recipe };
		const unique = [...new Set(files)];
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
				valid(file);
				if (file.path !== from) throw new Error("The picture moved while waiting.");
				const data = await vault.readBinary(file);
				const digest = await hash(data);
				const unchanged = (detail: string) => {
					item.status = "unchanged";
					item.detail = detail;
					return null;
				};
				if (covered(history.previous(from, digest), recipe))
					return unchanged("Already optimized. These settings would not compress it further.");
				const result = await engine.optimize(data, file.name, recipe, { signal });
				if (result.status === "unchanged")
					return unchanged(
						{
							"already-small": "Already small enough.",
							animation: "Kept the animation.",
							drawing: 'Drawings are left as they are unless you turn on "Convert drawings too".',
							"unsupported-for-method": "Try another method for this picture.",
						}[result.reason],
					);
				const bytes = stored(result.bytes),
					{ extension, technique } = result;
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
		let name = input.name.split(/[\\/]/).pop()!,
			bytes = new Blob([input.bytes]),
			technique = "Saved as it was";
		if (!picture.test(name)) throw new Error("Choose a picture with a supported file name.");
		let applied: Recipe | undefined;
		if (recipe)
			try {
				const result = await engine.optimize(input.bytes.slice(0), name, recipe, { signal });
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
		item.sizeBefore = input.bytes.byteLength;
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
			const original = replaceExtension(to, input.name.split(".").pop()!);
			return {
				from: null,
				to,
				bytes,
				technique,
				recipe: applied,
				incoming: applied && {
					path: original === to ? to : reserved.reserve(original),
					bytes: input.bytes,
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
		return { name: replaceExtension(name, kind), bytes };
	}
	const actions: PictureActions = {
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
		add(pictures, recipe, where) {
			const items: JobItem[] = pictures.map(({ name, bytes }) => ({
				path: name,
				status: "waiting",
				sizeBefore: bytes.byteLength,
			}));
			return start("add", items, (i, signal) =>
				prepareNew(pictures[i]!, recipe, items[i]!, signal, where, i + 1),
			);
		},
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
