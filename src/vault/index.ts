import { requestUrl, type Plugin, type TFile } from "obsidian";
import type {
	History,
	Library,
	PictureActions,
	PictureEngine,
	SettingsSource,
	Recipe,
	JobItemStatus,
	JobProgress,
	Job,
	IncomingPicture,
	WebPicture,
} from "../contracts";
import type { Change } from "./changes";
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
	function optimize(files: TFile[], recipe: Recipe): Job {
		recipe = { ...recipe };
		const unique = [...new Set(files)];
		const items: JobProgress["items"][number][] = unique.map((file) => ({
			path: file.path,
			status: "waiting",
			sizeBefore: file.stat.size,
		}));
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
		const cancel = () => controller.abort();
		active.add(controller);
		const changes = new Map<number, Change>();
		const done = history
			.exclusive(async () => {
				const reserved = names();
				await pool(unique, Math.max(1, engine.concurrency), async (file, i) => {
					if (signal.aborted) return;
					const item = items[i]!;
					item.status = "working";
					notify();
					try {
						valid(file);
						if (file.path !== item.path) throw new Error("The picture moved while waiting.");
						const data = await vault.readBinary(file);
						const digest = await hash(data);
						if (covered(history.previous(item.path, digest), recipe)) {
							item.status = "unchanged";
							item.detail = "Already optimized. These settings would not compress it further.";
							return;
						}
						signal.throwIfAborted();
						const result = await engine.optimize(data, file.name, recipe, { signal });
						signal.throwIfAborted();
						if (result.status === "unchanged") {
							item.status = "unchanged";
							item.detail = {
								"already-small": "Already small enough.",
								animation: "Kept the animation.",
								"unsupported-for-method": "Try another method for this picture.",
							}[result.reason];
							return;
						}
						await history.read(item.path, digest);
						const to =
							file.extension.toLowerCase() === result.extension
								? item.path
								: reserved.reserve(replaceExtension(item.path, result.extension));
						// A Blob can leave memory while a large folder waits for its turn to be saved.
						const bytes = new Blob([result.bytes.slice()]);
						Object.assign(item, {
							status: "ready",
							newPath: to,
							sizeAfter: bytes.size,
							detail: result.technique,
						});
						changes.set(i, {
							from: item.path,
							to,
							bytes,
							before: digest,
							recipe,
							technique: result.technique,
						});
					} catch (e) {
						item.status = signal.aborted ? "cancelled" : "failed";
						item.detail = message(e);
					} finally {
						notify();
					}
				});
				// Stopping keeps the pictures that are already compressed.
				for (const [i, c] of changes) {
					try {
						await history.read(c.from!, c.before);
					} catch (e) {
						changes.delete(i);
						items[i]!.status = "failed";
						items[i]!.detail = message(e);
					}
				}
				if (!changes.size) return;
				const run = await history.commit("optimize", [...changes.values()]);
				progress.runId = run.id;
				progress.notesUpdated = run.notesUpdated;
				for (const i of changes.keys()) items[i]!.status = "done";
			})
			.catch((e) => {
				for (const item of items)
					if (unsettled.has(item.status)) {
						item.status = signal.aborted ? "cancelled" : "failed";
						item.detail = message(e);
					}
			})
			.then(() => {
				for (const item of items) if (unsettled.has(item.status)) item.status = "cancelled";
				changes.clear();
				active.delete(controller);
				progress.finished = true;
				notify();
				listeners.clear();
				return progress;
			});
		return {
			progress,
			done,
			cancel,
			onChange(fn) {
				listeners.add(fn);
				return () => {
					listeners.delete(fn);
				};
			},
		};
	}

	async function incoming(
		input: IncomingPicture,
		recipe: Recipe | null,
		dir: string | null,
		source: string,
		index: number,
		reserved: Names,
	): Promise<Change> {
		let name = input.name.split(/[\\/]/).pop()!,
			bytes = input.bytes,
			technique = "Original";
		if (!picture.test(name)) throw new Error("Choose a picture with a supported file name.");
		let applied: Recipe | undefined;
		if (recipe)
			try {
				const result = await engine.optimize(bytes.slice(0), name, recipe);
				if (result.status === "optimized") {
					bytes = result.bytes.slice().buffer;
					name = replaceExtension(name, result.extension);
					technique = result.technique;
					applied = recipe;
				}
			} catch {
				technique = "Saved the original because optimization failed.";
			}
		const pattern = settings().addNamePattern;
		const size = /\{(width|height)\}/.test(pattern)
			? await engine.inspect(bytes.slice(0), name).catch(() => undefined)
			: undefined;
		const clean = namePattern("", name, "", index, new Date());
		const path =
			dir === null
				? await fileManager.getAvailablePathForAttachment(clean, source)
				: join(dir.replace(/^\/+|\/+$/g, ""), clean);
		const to = reserved.reserve(
			namePattern(pattern, path, source.split("/").pop()!.replace(/\.md$/i, ""), index, new Date(), size),
		);
		const incoming = applied
			? { path: replaceExtension(to, input.name.split(".").pop()!), bytes: input.bytes }
			: undefined;
		return { from: null, to, bytes: new Blob([bytes]), technique, recipe: applied, incoming };
	}
	async function download({ url, file }: WebPicture, index: number, recipe: Recipe | null, reserved: Names) {
		const parsed = new URL(url);
		if (!/^https?:$/.test(parsed.protocol)) throw new Error("Choose a web address.");
		const response = await requestUrl({ url });
		const bytes = response.arrayBuffer;
		if (bytes.byteLength > 25 * 1024 * 1024) throw new Error("This picture is larger than 25 MB.");
		const name = decode(parsed.pathname.split("/").pop()!) || "Picture";
		const info = await engine.inspect(bytes.slice(0), name);
		const change = await incoming(
			{ name: replaceExtension(name, info.kind), bytes },
			recipe,
			null,
			file.path,
			index,
			reserved,
		);
		change.source = { note: file.path, url };
		return change;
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
					? await engine.inspect(await vault.readBinary(file), file.name)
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
		saveEdit: (file, bytes, extension, asCopy) =>
			history.exclusive(async () => {
				valid(file);
				const target = replaceExtension(file.path, extension);
				const to = asCopy || target !== file.path ? names().reserve(target) : target;
				await history.commit("edit", [
					{ from: asCopy ? null : file.path, to, bytes: new Blob([bytes]), technique: "Edited" },
				]);
				return vault.getFileByPath(to)!;
			}),
		add: (pictures, recipe, where) =>
			history.exclusive(async () => {
				const failed: { name: string; reason: string }[] = [],
					files: TFile[] = [],
					reserved = names();
				for (const [i, pic] of pictures.entries())
					try {
						const change = await incoming(pic, recipe, where.folder, where.sourcePath, i + 1, reserved);
						await history.commit("add", [change]);
						files.push(vault.getFileByPath(change.to!)!);
					} catch (e) {
						failed.push({ name: pic.name, reason: message(e) });
					}
				return { files, failed };
			}),
		saveWebPictures: (pictures, recipe) =>
			history.exclusive(async () => {
				const failed: { url: string; reason: string }[] = [],
					changes: Change[] = [],
					reserved = names();
				const seen = new Set<string>();
				for (const [i, pic] of pictures.entries())
					try {
						const key = pic.file.path + "\n" + pic.url;
						if (seen.has(key)) continue;
						seen.add(key);
						if (!(await library.note(pic.file, true)).refs.some((link) => link.web && link.raw === pic.url))
							throw new Error("This link has changed.");
						changes.push(await download(pic, i + 1, recipe, reserved));
					} catch (e) {
						failed.push({ url: pic.url, reason: message(e) });
					}
				return { run: changes.length ? await history.commit("download", changes) : null, failed };
			}),
	};
	return { library, history, actions };
}
