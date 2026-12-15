import { Events, type TFile } from "obsidian";
import type { IncomingPicture, Job, JobProgress, Recipe } from "../contracts";
import type ImageStation from "../main";
import { errorText } from "./format";

export interface Arrival extends IncomingPicture {
	id: string;
	url: string;
}

/** What the station is working on. It outlives the tab, so closing the station never interrupts a run. */
export class StationStore extends Events {
	files: TFile[] = [];
	arrivals: Arrival[] = [];
	recipe: Recipe;
	job: Job | null = null;
	progress: JobProgress | null = null;
	/** Set while pictures from outside the vault are being saved into it. */
	saving = false;
	private nextArrival = 1;

	constructor(private readonly plugin: ImageStation) {
		super();
		this.recipe = { ...plugin.settings.recipe };
	}

	get busy(): boolean {
		return this.saving || (this.job !== null && !this.progress?.finished);
	}

	get count(): number {
		return this.files.length + this.arrivals.length;
	}

	addFiles(files: TFile[]): void {
		if (this.progress?.finished) this.clear();
		const known = new Set(this.files.map((file) => file.path));
		this.files = [...this.files, ...files.filter((file) => !known.has(file.path))];
		this.trigger("queue");
	}

	addArrivals(pictures: IncomingPicture[]): void {
		if (this.progress?.finished) this.clear();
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
		this.job = null;
		this.progress = null;
		this.trigger("queue");
	}

	setRecipe(change: Partial<Recipe>): void {
		this.recipe = { ...this.recipe, ...change };
		this.trigger("recipe");
	}

	/** Saves anything dropped from outside, then optimizes the vault pictures. */
	async start(): Promise<{ problems: string[] }> {
		const problems: string[] = [];
		if (this.busy || this.count === 0) return { problems };
		const recipe = { ...this.recipe };
		if (this.arrivals.length) {
			this.saving = true;
			this.trigger("queue");
			try {
				const sourcePath = this.plugin.app.workspace.getActiveFile()?.path ?? "";
				const arrivals = this.arrivals;
				const result = await this.plugin.actions.add(arrivals, recipe, { folder: null, sourcePath });
				for (const { name, reason } of result.failed) problems.push(`${name}: ${reason}`);
				const failed = new Set(result.failed.map(({ name }) => name));
				for (const arrival of arrivals) if (!failed.has(arrival.name)) URL.revokeObjectURL(arrival.url);
				this.arrivals = arrivals.filter(({ name }) => failed.has(name));
				this.trigger("saved", result.files);
			} catch (error) {
				problems.push(errorText(error));
			} finally {
				this.saving = false;
				this.trigger("queue");
			}
		}
		if (this.files.length) {
			const job = this.plugin.actions.optimize(this.files, recipe);
			this.job = job;
			this.progress = job.progress;
			const stop = job.onChange((progress) => {
				this.progress = progress;
				this.trigger("progress");
			});
			this.trigger("queue");
			this.progress = await job.done;
			stop();
			this.trigger("queue");
		}
		return { problems };
	}

	stop(): void {
		this.job?.cancel();
	}

	dispose(): void {
		this.job?.cancel();
		for (const arrival of this.arrivals) URL.revokeObjectURL(arrival.url);
	}
}
