import type { PictureActions, Recipe } from "../contracts";
import { recipeKey } from "../recipe";
import { errorText } from "./format";
import type { Listed } from "./store";

/** What optimizing would do to one picture, without the bytes. */
export type Estimate =
	{ status: "changed"; after: number; technique: string } | { status: "unchanged" | "failed"; detail: string };

export interface Wish {
	picture: Listed;
	recipe: Recipe;
}

export const weigh = (picture: Listed) => ("stat" in picture ? picture.stat.size : picture.bytes.size);

/**
 * Tries pictures out in the background to see what each would weigh, and remembers the answers. It leaves a worker free
 * for the picture someone is looking at.
 */
export class Forecast {
	private readonly known = new WeakMap<Listed, Map<string, Estimate>>();
	private readonly running = new Map<string, AbortController>();
	private waiting: Wish[] = [];
	private readonly lanes: number;
	private readonly ids = new WeakMap<Listed, number>();
	private nextId = 1;

	constructor(
		private readonly actions: () => PictureActions,
		concurrency: number,
		private readonly changed: () => void,
	) {
		this.lanes = Math.max(1, concurrency - 1);
	}

	get({ picture, recipe }: Wish): Estimate | undefined {
		return this.known.get(picture)?.get(this.stamp({ picture, recipe }));
	}

	set({ picture, recipe }: Wish, estimate: Estimate, stamp = this.stamp({ picture, recipe })): void {
		const answers = this.known.get(picture) ?? new Map<string, Estimate>();
		this.known.set(picture, answers.set(stamp, estimate));
		this.changed();
	}

	/** Replaces what is being worked out. Whatever is no longer wanted stops. */
	want(wishes: Wish[]): void {
		const open = new Map(wishes.filter((wish) => !this.get(wish)).map((wish) => [this.id(wish), wish]));
		for (const [id, controller] of this.running) {
			if (open.delete(id)) continue;
			controller.abort();
			this.running.delete(id);
		}
		this.waiting = [...open.values()];
		this.pump();
	}

	/** An edited file is a new question. */
	private stamp({ picture, recipe }: Wish): string {
		return `${weigh(picture)} ${"stat" in picture ? picture.stat.mtime : ""} ${recipeKey(recipe)}`;
	}

	private id(wish: Wish): string {
		const id = this.ids.get(wish.picture) ?? this.nextId++;
		this.ids.set(wish.picture, id);
		return `${id} ${this.stamp(wish)}`;
	}

	private pump(): void {
		while (this.running.size < this.lanes) {
			const wish = this.waiting.shift();
			if (!wish) return;
			void this.work(wish);
		}
	}

	private async work(wish: Wish): Promise<void> {
		const id = this.id(wish),
			stamp = this.stamp(wish),
			controller = new AbortController();
		this.running.set(id, controller);
		let estimate: Estimate;
		try {
			const trial = await this.actions().tryOut(wish.picture, wish.recipe, { signal: controller.signal });
			estimate =
				trial.status === "optimized"
					? { status: "changed", after: trial.bytes.byteLength, technique: trial.technique }
					: trial;
		} catch (error) {
			estimate = { status: "failed", detail: errorText(error) };
		}
		if (controller.signal.aborted) return;
		this.running.delete(id);
		this.set(wish, estimate, stamp);
		this.pump();
	}
}
