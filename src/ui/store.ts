import { Events, type TFile } from "obsidian";
import type { IncomingPicture, Job, JobItem, Recipe } from "../contracts";
import type ImageStation from "../main";

export interface Arrival extends IncomingPicture {
	id: string;
	url: string;
}

/** What the station is working on. It outlives the tab, so closing the station never interrupts a run. */
export class StationStore extends Events {
	files: TFile[] = [];
	arrivals: Arrival[] = [];
	recipe: Recipe;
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
	}

	get finished(): boolean {
		return this.items !== null && !this.busy;
	}

	get count(): number {
		return this.files.length + this.arrivals.length;
	}

	addFiles(files: TFile[]): void {
		if (this.finished) this.clear();
		const known = new Set(this.files.map((file) => file.path));
		this.files = [...this.files, ...files.filter((file) => !known.has(file.path))];
		this.trigger("queue");
	}

	addArrivals(pictures: IncomingPicture[]): void {
		if (this.finished) this.clear();
		for (const picture of pictures) {
			const url = URL.createObjectURL(new Blob([picture.bytes]));
			this.arrivals.push({ ...picture, id: `arrival-${this.nextArrival++}`, url });
		}
		this.trigger("queue");
	}

	remove(key: string): void {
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
		this.items = null;
		this.runIds = [];
		this.notesUpdated = 0;
		this.trigger("queue");
	}

	setRecipe(change: Partial<Recipe>): void {
		this.recipe = { ...this.recipe, ...change };
		this.trigger("recipe");
	}

	/** Saves anything dropped from outside, then optimizes the vault pictures. */
	async start(): Promise<void> {
		if (this.busy || this.count === 0) return;
		const { files, arrivals, plugin } = this;
		const recipe = { ...this.recipe };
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
				plugin.actions.add(arrivals, recipe, { folder: null, sourcePath }),
				(item, index) => ({ ...item, path: arrivals[index]?.id ?? item.path }),
				rest,
			);
		}
		if (files.length) await follow(plugin.actions.optimize(files, recipe), (item) => item, []);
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
		for (const arrival of this.arrivals) URL.revokeObjectURL(arrival.url);
	}
}
