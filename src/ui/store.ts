import { debounce, Events, TFile } from "obsidian";
import type { IncomingPicture, Job, JobItem, Recipe } from "../contracts";
import type ImageStation from "../main";
import { tidy } from "../recipe";
import { Forecast } from "./forecast";

export interface Arrival extends IncomingPicture {
	id: string;
	url: string;
}

/** A picture on the list: one in the vault, or one that still has to be saved there. */
export type Listed = TFile | Arrival;

export const keyOf = (picture: Listed) => ("id" in picture ? picture.id : picture.path);

/** What the station is working on. It outlives the tab, so closing the station never interrupts a run. */
export class StationStore extends Events {
	files: TFile[] = [];
	arrivals: Arrival[] = [];
	/** The choices for every picture that has none of its own. */
	recipe: Recipe;
	private readonly own = new Map<Listed, Recipe>();
	readonly forecast: Forecast;
	/** What happened to everything on the list. An arrival's item carries its id as the path. */
	items: JobItem[] | null = null;
	/** The runs to put back, oldest first. */
	runIds: string[] = [];
	notesUpdated = 0;
	busy = false;
	private job: Job | null = null;
	private stopped = false;
	private nextArrival = 1;

	constructor(private readonly plugin: ImageStation) {
		super();
		this.recipe = { ...plugin.settings.recipe };
		this.forecast = new Forecast(
			() => plugin.actions,
			plugin.engine.concurrency,
			() => this.trigger("forecast"),
		);
		// A list can wait for days while its pictures are renamed, moved or deleted somewhere else.
		const { vault } = plugin.app;
		const refresh = debounce(() => this.trigger("queue"), 100, true);
		plugin.registerEvent(
			vault.on("rename", (file) => {
				if (file instanceof TFile && !this.items && this.files.includes(file)) refresh();
			}),
		);
		plugin.registerEvent(
			vault.on("delete", (file) => {
				if (!(file instanceof TFile) || this.items || !this.files.includes(file)) return;
				this.files = this.files.filter((listed) => listed !== file);
				this.own.delete(file);
				refresh();
			}),
		);
	}

	get pictures(): Listed[] {
		return [...this.arrivals, ...this.files];
	}

	get finished(): boolean {
		return this.items !== null && !this.busy;
	}

	get count(): number {
		return this.files.length + this.arrivals.length;
	}

	/** The newest come first, where they can be seen on a long list. */
	addFiles(files: TFile[]): void {
		if (this.finished) this.clear();
		const known = new Set(this.files);
		this.files = [...files.filter((file) => !known.has(file)), ...this.files];
		this.trigger("queue");
	}

	addArrivals(pictures: IncomingPicture[]): void {
		if (this.finished) this.clear();
		for (const picture of pictures) {
			const url = URL.createObjectURL(picture.bytes);
			this.arrivals.push({ ...picture, id: `arrival-${this.nextArrival++}`, url });
		}
		this.trigger("queue");
	}

	remove(key: string): void {
		for (const picture of this.own.keys()) if (keyOf(picture) === key) this.own.delete(picture);
		this.files = this.files.filter((file) => file.path !== key);
		this.arrivals = this.arrivals.filter((arrival) => {
			if (arrival.id !== key) return true;
			URL.revokeObjectURL(arrival.url);
			return false;
		});
		this.trigger("queue");
	}

	clear(): void {
		if (this.busy) return;
		for (const arrival of this.arrivals) URL.revokeObjectURL(arrival.url);
		this.files = [];
		this.arrivals = [];
		this.own.clear();
		this.items = null;
		this.runIds = [];
		this.notesUpdated = 0;
		this.trigger("queue");
	}

	recipeFor(picture: Listed): Recipe {
		return this.own.get(picture) ?? this.recipe;
	}

	hasOwn(picture: Listed): boolean {
		return this.own.has(picture);
	}

	get ownCount(): number {
		return this.own.size;
	}

	/** Changes the shared choices, or gives one picture its own, which shared changes no longer reach. */
	setRecipe(change: Partial<Recipe>, picture?: Listed): void {
		if (picture) this.own.set(picture, tidy({ ...this.recipeFor(picture), ...change }));
		else this.recipe = tidy({ ...this.recipe, ...change });
		this.trigger("recipe");
	}

	/** Lets a picture follow the shared choices again. */
	share(picture: Listed): void {
		this.own.delete(picture);
		this.trigger("recipe");
	}

	/** Saves anything dropped from outside, then optimizes the vault pictures. */
	async start(): Promise<void> {
		if (this.busy || this.count === 0) return;
		const { files, arrivals, plugin } = this;
		// Looked up now, so nothing changed while the first half runs can reach the second.
		const recipes = new Map(this.pictures.map((picture) => [picture, this.recipeFor(picture)]));
		const recipeFor = (picture: IncomingPicture | TFile) => recipes.get(picture as Listed) ?? this.recipe;
		this.forecast.want([]);
		this.busy = true;
		this.stopped = false;
		const settled: JobItem[] = [];
		const rest: JobItem[] = files.map(({ path, stat }) => ({ path, status: "waiting", sizeBefore: stat.size }));
		const follow = async (job: Job, rename: (item: JobItem, index: number) => JobItem, rest: JobItem[]) => {
			this.job = job;
			const show = () => {
				this.items = [...settled, ...job.progress.items.map(rename), ...rest];
				this.trigger("progress");
			};
			show();
			job.onChange(show);
			if (this.stopped) job.cancel();
			const { items, runId, notesUpdated } = await job.done;
			settled.push(...items.map(rename));
			this.items = [...settled, ...rest];
			if (runId && (await this.plugin.canPutBack(runId))) this.runIds.push(runId);
			this.notesUpdated += notesUpdated;
		};
		if (arrivals.length) {
			const sourcePath = plugin.lastNote()?.path ?? "";
			await follow(
				plugin.actions.add(arrivals, recipeFor, { folder: null, sourcePath }),
				(item, index) => ({ ...item, path: arrivals[index]?.id ?? item.path }),
				rest,
			);
		}
		if (files.length) await follow(plugin.actions.optimize(files, recipeFor), (item) => item, []);
		this.job = null;
		this.busy = false;
		this.trigger("progress");
	}

	stop(): void {
		this.stopped = true;
		this.job?.cancel();
	}

	dispose(): void {
		this.stop();
		this.forecast.want([]);
		for (const arrival of this.arrivals) URL.revokeObjectURL(arrival.url);
	}
}
