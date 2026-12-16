import { Component, debounce, Notice, Platform, setIcon, type TFile } from "obsidian";
import type { JobItem, Recipe, Trial } from "../contracts";
import type ImageStation from "../main";
import { UNDRAWABLE } from "../pictures";
import { sameRecipe } from "../recipe";
import { detailsLeft, wayBack } from "../words";
import { actionButton, icon, paintBar, redraw, renderChange, renderChoice, renderKind, tip } from "./controls";
import { chooseFolder } from "./dialogs";
import { picturesFrom } from "./drops";
import { weigh, type Estimate } from "./forecast";
import { countNotes, countPictures, errorText, formatBytes } from "./format";
import { describeRecipe, redraws, renderRecipe } from "./recipe-panel";
import { CompareStage } from "./stage";
import { keyOf, type Listed } from "./store";
import { createThumb, pictureUrl } from "./thumb";

interface Row {
	picture: Listed;
	element: HTMLElement;
	thumb: HTMLElement;
	name: HTMLElement;
	size: HTMLElement;
	bar: HTMLElement;
	foot: HTMLElement;
	signature: string;
}

/** What a row says, whether it is a forecast or what really happened. */
interface Standing {
	status: "unknown" | "working" | "changed" | "unchanged" | "failed";
	before: number;
	after: number;
	note: string;
	newPath?: string;
}

/** Longer lists wait for a click, because trying a whole vault takes a while and drains a phone. */
const FORECAST_LIMIT = Platform.isMobile ? 12 : 60;

/** Drop pictures, see what would happen to each of them, then run the lot. */
export class OptimizeTab extends Component {
	private readonly rows = new Map<string, Row>();
	private list!: HTMLElement;
	private drop!: HTMLElement;
	private summary!: HTMLElement;
	private summaryButtons!: HTMLElement;
	private recipe!: HTMLElement;
	private scope!: HTMLElement;
	private choices!: HTMLElement;
	/** A slider is moving, and drawing it again would take it out of someone's hand. */
	private sliding = false;
	private actions!: HTMLElement;
	private stage!: CompareStage;
	private verdict!: HTMLElement;
	private selected: string | null = null;
	/** Whether the choices below belong to the selected picture alone. */
	private alone = false;
	private everySize = false;
	private trial: AbortController | null = null;
	private trialUrls: string[] = [];
	private widest = 1;
	private readonly tryLater = debounce(
		() => {
			void this.tryOut();
			this.forecast();
		},
		300,
		true,
	);

	constructor(
		private readonly plugin: ImageStation,
		private readonly parent: HTMLElement,
	) {
		super();
	}

	override onload(): void {
		const { station } = this.plugin;
		const root = this.parent.createDiv({ cls: "ims-optimize" });
		const pile = root.createDiv({ cls: "ims-pile" });
		this.drop = pile.createDiv({ cls: "ims-drop" });
		this.renderDrop();
		const head = pile.createDiv({ cls: "ims-summary" });
		this.summary = head.createDiv({ cls: "ims-summary-facts" });
		this.summaryButtons = head.createDiv({ cls: "ims-summary-buttons" });
		this.list = pile.createDiv({
			cls: "ims-list",
			attr: { role: "listbox", "aria-label": "Pictures to optimize" },
		});

		const bench = root.createDiv({ cls: "ims-bench" });
		this.stage = new CompareStage(bench);
		this.verdict = bench.createDiv({ cls: "ims-verdict", attr: { "aria-live": "polite" } });
		this.recipe = bench.createDiv({ cls: "ims-recipe" });
		this.scope = this.recipe.createDiv({ cls: "ims-scope" });
		this.choices = this.recipe.createDiv({ cls: "ims-recipe-choices" });
		this.actions = bench.createDiv({ cls: "ims-run" });

		this.registerEvent(station.on("queue", () => this.renderQueue()));
		this.registerEvent(station.on("progress", () => this.renderProgress()));
		this.registerEvent(station.on("forecast", () => this.renderProgress()));
		this.registerEvent(station.on("recipe", () => this.onRecipe()));
		this.renderQueue();
		this.renderRecipe();
	}

	override onunload(): void {
		this.trial?.abort();
		this.tryLater.cancel();
		this.plugin.station.forecast.want([]);
		this.releaseTrial();
		this.stage.destroy();
	}

	private renderDrop(): void {
		const { app, station } = this.plugin;
		setIcon(this.drop.createDiv({ cls: "ims-drop-icon" }), "image-plus");
		const text = this.drop.createDiv({ cls: "ims-drop-text" });
		text.createDiv({ cls: "ims-drop-title", text: "Drop pictures or folders here" });
		text.createDiv({
			cls: "ims-drop-detail",
			text: "From your computer or from the file list. Nothing changes until you press Optimize.",
		});
		const buttons = this.drop.createDiv({ cls: "ims-drop-buttons" });
		const { library } = this.plugin;
		actionButton(
			buttons,
			{
				icon: "folder-plus",
				text: "Choose a folder",
				detail: "Adds every picture in a folder and its subfolders.",
			},
			() => chooseFolder(app, (folder) => this.addOrSay(library.picturesUnder(folder, true), "in that folder")),
		);
		actionButton(
			buttons,
			{
				icon: "file-image",
				text: "Pictures in this note",
				detail: "Adds the pictures shown by the note you last had open.",
			},
			() => void this.addFromNote(),
		);
		actionButton(buttons, { icon: "vault", text: "Whole vault", detail: "Adds every picture in this vault." }, () =>
			this.addOrSay(library.picturesUnder("", true), "in this vault"),
		);
		const input = this.drop.createEl("input", {
			cls: "ims-hidden",
			type: "file",
			attr: {
				multiple: "true",
				// Browsers report no type for the rarer ones.
				accept: ["image/*", ...UNDRAWABLE.map((type) => `.${type}`)].join(),
				"aria-label": "Pictures from this device",
			},
		});
		actionButton(
			buttons,
			{
				icon: "hard-drive-upload",
				text: "From this device",
				detail: "Picks pictures outside the vault. They are saved into it when you press Optimize.",
			},
			() => input.click(),
		);
		input.addEventListener("change", () => {
			station.addArrivals(picturesFrom(input.files));
			input.value = "";
		});
	}

	private addOrSay(files: TFile[], where: string): void {
		if (files.length) this.plugin.station.addFiles(files);
		else new Notice(`There are no pictures ${where}.`);
	}

	private async addFromNote(): Promise<void> {
		const note = this.plugin.lastNote();
		if (!note) {
			new Notice("Open a note first, then come back here.");
			return;
		}
		this.addOrSay(await this.plugin.library.picturesIn(note), `in ${note.basename}`);
	}

	// ------------------------------------------------------------ the pile

	private renderQueue(): void {
		const { station, app, engine } = this.plugin;
		const { pictures } = station;
		this.list.empty();
		this.rows.clear();
		this.parent.toggleClass("has-pictures", pictures.length > 0);
		if (!pictures.length) this.everySize = false;
		for (const picture of pictures) {
			const key = keyOf(picture);
			const file = "stat" in picture ? picture : null;
			const element = this.list.createDiv({
				cls: "ims-row",
				attr: { role: "option", tabindex: "0", "aria-selected": "false" },
			});
			let thumb: HTMLElement;
			if (file) thumb = createThumb(element, app, engine, file);
			else {
				thumb = element.createDiv({ cls: "ims-thumb" });
				thumb.createEl("img", { attr: { src: "url" in picture ? picture.url : "", alt: "", loading: "lazy" } });
			}
			const body = element.createDiv({ cls: "ims-row-body" });
			const top = body.createDiv({ cls: "ims-row-top" });
			const name = top.createSpan({ cls: "ims-row-name", text: picture.name });
			tip(name, file?.path ?? "New. It will be saved into your vault.", "");
			const size = top.createSpan({ cls: "ims-row-size" });
			const bar = body.createDiv({ cls: "ims-bar" });
			const foot = body.createDiv({ cls: "ims-row-foot" });
			const remove = element.createEl("button", { cls: "clickable-icon ims-row-remove" });
			setIcon(remove, "x");
			tip(remove, `Take ${picture.name} off the list`);
			remove.addEventListener("click", (event) => {
				event.stopPropagation();
				station.remove(key);
			});
			element.addEventListener("click", () => this.select(key));
			element.addEventListener("keydown", (event) => {
				if (event.target === element && (event.key === "Enter" || event.key === " ")) {
					event.preventDefault();
					this.select(key);
				}
			});
			this.rows.set(key, { picture, element, thumb, name, size, bar, foot, signature: "" });
		}
		if (!station.items && (!this.selected || !this.rows.has(this.selected))) {
			const first = pictures[0];
			if (first) this.select(keyOf(first));
			else {
				this.selected = null;
				this.alone = false;
				this.trial?.abort();
				this.verdict.empty();
				this.stage.clear("Add a picture to see the difference before anything changes.");
			}
		} else this.markSelected();
		this.renderProgress();
		this.renderRecipe();
		this.forecast();
	}

	private get tooMany(): boolean {
		return !this.everySize && this.plugin.station.count > FORECAST_LIMIT;
	}

	/** Works out what every other picture would weigh. The selected one is tried out on the stage. */
	private forecast(): void {
		const { station } = this.plugin;
		const { pictures } = station;
		const wanted = !station.items && !station.busy && !this.tooMany;
		station.forecast.want(
			wanted
				? pictures
						.filter((picture) => keyOf(picture) !== this.selected)
						.map((picture) => ({ picture, recipe: station.recipeFor(picture) }))
				: [],
		);
		this.renderProgress();
	}

	private renderProgress(): void {
		const { station } = this.plugin;
		const items = new Map(station.items?.map((item) => [item.path, item]));
		const standings = Array.from(this.rows, ([key, row]) => ({
			row,
			standing: this.standing(row.picture, items.get(key)),
		}));
		this.widest = Math.max(1, ...standings.map(({ standing: { before, after } }) => Math.max(before, after)));
		for (const { row, standing } of standings) this.paintRow(row, standing);
		this.parent.toggleClass("is-busy", station.busy);
		this.parent.toggleClass("is-finished", station.finished);
		const all = standings.map(({ standing }) => standing);
		this.renderSummary(all);
		this.renderSummaryButtons(this.tooMany && all.some(({ status }) => status === "unknown"));
		this.renderActions();
	}

	private standing(picture: Listed, item: JobItem | undefined): Standing {
		const { station } = this.plugin;
		if (!item) {
			const before = weigh(picture);
			const estimate = station.forecast.get({ picture, recipe: station.recipeFor(picture) });
			if (!estimate) return { status: "unknown", before, after: before, note: "" };
			return estimate.status === "changed"
				? { status: "changed", before, after: estimate.after, note: estimate.technique }
				: { status: estimate.status, before, after: before, note: estimate.detail };
		}
		const { status, sizeBefore: before, sizeAfter, newPath, detail = "" } = item;
		if ((status === "done" || status === "ready") && sizeAfter !== undefined)
			return { status: "changed", before, after: sizeAfter, note: detail, newPath };
		if (status === "working") return { status: "working", before, after: before, note: "Working on it" };
		if (status === "waiting") return { status: "unknown", before, after: before, note: "" };
		const note = detail || (status === "cancelled" ? "Stopped before this one" : "");
		return { status: status === "failed" ? "failed" : "unchanged", before, after: before, note };
	}

	private paintRow(row: Row, standing: Standing): void {
		const { station } = this.plugin;
		const own = station.hasOwn(row.picture) ? station.recipeFor(row.picture) : null;
		const signature = JSON.stringify([standing, own, this.widest]);
		if (row.signature === signature) return;
		row.signature = signature;
		const { status, before, after, note, newPath } = standing;
		row.element.setAttribute("data-status", status);
		row.size.setText(
			status === "changed" ? `${formatBytes(before)} to ${formatBytes(after)}` : formatBytes(before),
		);
		const change = station.items
			? "What it weighed, and what it weighs now."
			: "What it weighs, and what it would.";
		tip(row.size, status === "changed" ? change : "What it weighs now.");
		paintBar(row.bar, before, after, this.widest);
		row.foot.empty();
		if (status === "changed") renderChange(row.foot, before, after);
		if (note) tip(row.foot.createSpan({ cls: "ims-row-note", text: note }), note, "");
		if (own) {
			const badge = row.foot.createSpan({ cls: "ims-own" });
			icon(badge, "sliders-horizontal");
			badge.createSpan({ text: "Own settings" });
			tip(badge, describeRecipe(own), "Own settings");
		}
		if (newPath) this.showNewFile(row, newPath);
	}

	/** The old file is gone once its replacement is saved, and its thumbnail with it. */
	private showNewFile(row: Row, path: string): void {
		const { app, engine } = this.plugin;
		const file = app.vault.getFileByPath(path);
		if (!file || row.element.getAttribute("data-path") === path) return;
		row.element.setAttribute("data-path", path);
		row.name.setText(file.name);
		tip(row.name, path, "");
		const thumb = createThumb(row.element, app, engine, file);
		row.thumb.replaceWith(thumb);
		row.thumb = thumb;
	}

	private renderSummary(standings: Standing[]): void {
		const { station } = this.plugin;
		const { items } = station;
		const total = (list: Standing[], side: "before" | "after") =>
			list.reduce((sum, standing) => sum + standing[side], 0);
		this.summary.empty();
		if (!items) {
			if (standings.length) this.renderForecast(standings, total(standings, "before"), total(standings, "after"));
			return;
		}
		const done = standings.filter(({ status }) => status === "changed");
		const failed = items.filter(({ status }) => status === "failed").length;
		const before = total(done, "before");
		const after = total(done, "after");
		const settled = items.filter(({ status }) => status !== "waiting" && status !== "working").length;
		if (station.busy) {
			const meter = this.summary.createEl("progress", {
				cls: "ims-progress",
				attr: { max: String(items.length) },
			});
			meter.value = settled;
			this.summary.createSpan({
				text:
					settled < items.length
						? `${settled} of ${items.length} finished.`
						: "Saving the pictures and updating your notes.",
			});
			if (done.length) renderChange(this.summary, before, after);
			return;
		}
		const headline = this.summary.createDiv({
			cls: "ims-headline",
			text: done.length
				? after <= before
					? `You saved ${formatBytes(before - after)}`
					: `Converted ${countPictures(done.length)}`
				: "Nothing needed changing",
		});
		if (done.length && after < before) headline.setAttribute("data-change", "smaller");
		if (done.length) {
			const facts = this.summary.createDiv({ cls: "ims-total-facts" });
			facts.createSpan({
				text: `${countPictures(done.length)} went from ${formatBytes(before)} to ${formatBytes(after)}`,
			});
			renderChange(facts, before, after);
		}
		const facts = [
			station.notesUpdated ? `Links in ${countNotes(station.notesUpdated)} were updated.` : "",
			failed ? `${countPictures(failed)} could not be optimized. The reason is next to each one.` : "",
		]
			.filter(Boolean)
			.join(" ");
		if (facts) this.summary.createDiv({ cls: "ims-row-note", text: facts });
	}

	private renderSummaryButtons(waiting: boolean): void {
		const { station } = this.plugin;
		const { runIds } = station;
		const state = [waiting, station.count > 0, station.busy, station.finished, ...runIds].join();
		if (!changedState(this.summaryButtons, state)) return;
		const buttons = this.summaryButtons;
		buttons.empty();
		if (!station.count || station.busy) return;
		if (!station.finished) {
			if (waiting)
				actionButton(
					buttons,
					{
						icon: "gauge",
						text: "See every new size",
						detail: "Tries out the whole list without changing anything. This can take a while.",
					},
					() => {
						this.everySize = true;
						this.forecast();
					},
				);
			actionButton(
				buttons,
				{
					icon: "list-x",
					text: "Clear the list",
					detail: "Empties this list. Your pictures stay as they are.",
				},
				() => station.clear(),
			);
			return;
		}
		if (runIds.length)
			actionButton(
				buttons,
				{
					icon: "undo-2",
					text: "Put everything back",
					detail: "Brings back the originals of this run, and the links in your notes.",
				},
				() => void this.putBack(runIds),
			);
		actionButton(
			buttons,
			{
				icon: "list-restart",
				text: "Start a new list",
				detail: "Empties this list. Your pictures stay as they are.",
			},
			() => station.clear(),
		);
	}

	/** What the whole list weighs now, and what it would weigh. */
	private renderForecast(standings: Standing[], before: number, after: number): void {
		const open = standings.filter(({ status }) => status === "unknown").length;
		const known = standings.length - open;
		const facts = this.summary.createDiv({ cls: "ims-total-facts" });
		const size = facts.createSpan({
			cls: "ims-total-size",
			text:
				`${countPictures(standings.length)}, ${formatBytes(before)}` +
				(open || after === before ? "" : ` to ${formatBytes(after)}`),
		});
		tip(size, "What the whole list weighs, and what it would after optimizing.");
		if (known && !open) renderChange(facts, before, after);
		const bar = this.summary.createDiv({ cls: "ims-bar is-total" });
		paintBar(bar, before, after, Math.max(before, after, 1));
		tip(bar, "What stays, what you save in green, and what gets added in red.", "");
		if (open && !this.tooMany)
			this.summary.createSpan({
				cls: "ims-row-note",
				text: `Working out the new sizes, ${known} of ${standings.length}`,
			});
	}

	private async putBack(runIds: string[]): Promise<void> {
		for (const id of runIds) await this.plugin.putBack(id);
		this.plugin.station.clear();
	}

	// ------------------------------------------------------------ the bench

	private get picture(): Listed | null {
		return (this.selected && this.rows.get(this.selected)?.picture) || null;
	}

	private renderRecipe(): void {
		const { station } = this.plugin;
		const picture = station.items ? null : this.picture;
		const alone = this.alone && picture !== null;
		this.recipe.toggleClass("is-own", alone);
		const scoped = picture !== null && (station.count > 1 || station.hasOwn(picture));
		this.scope.toggle(scoped);
		redraw(this.scope, () => scoped && this.renderScope(picture, alone));
		if (this.sliding) return;
		redraw(this.choices, () =>
			renderRecipe(this.choices, alone ? station.recipeFor(picture) : station.recipe, (change) => {
				this.sliding = !redraws(change);
				station.setRecipe(change, alone ? picture : undefined);
				this.sliding = false;
			}),
		);
	}

	/** Who the choices below are for: everyone, or only the picture on the stage. */
	private renderScope(picture: Listed, alone: boolean): void {
		const { station } = this.plugin;
		const own = station.hasOwn(picture);
		const others = station.ownCount;
		const box = this.scope;
		const head = box.createDiv({ cls: "ims-group-head" });
		icon(head, "sliders-horizontal", "pink");
		head.createSpan({ text: "Who these settings are for" });
		renderChoice<"all" | "one">(
			box,
			"Who these settings are for",
			[
				{
					value: "all",
					name: "All pictures",
					icon: "images",
					detail: "Changes below reach every picture that has no settings of its own.",
				},
				{
					value: "one",
					name: "Only this one",
					icon: "image",
					detail: `Changes below reach only ${picture.name}. The others keep the shared settings.`,
				},
			],
			alone ? "one" : "all",
			(scope) => {
				this.alone = scope === "one";
				this.renderRecipe();
				this.renderActions();
			},
		);
		const note = box.createDiv({ cls: "ims-group-detail" });
		if (!alone)
			note.setText(
				others
					? `${countPictures(others)} ${others === 1 ? "has its" : "have their"} own settings and will not follow along.`
					: "Every picture on the list follows these.",
			);
		else if (own) note.setText(`${picture.name} has its own settings. Shared changes no longer reach it.`);
		else note.setText(`Change anything below and ${picture.name} gets its own settings.`);
		if (alone && own)
			actionButton(
				box,
				{
					icon: "undo-2",
					text: "Use the shared settings again",
					detail: `Drops what you set for ${picture.name}, so it follows all the others.`,
				},
				() => {
					this.alone = false;
					station.share(picture);
				},
			);
	}

	private onRecipe(): void {
		this.renderRecipe();
		this.renderProgress();
		if (!this.plugin.station.items) this.tryLater();
	}

	private renderActions(): void {
		const { station, settings } = this.plugin;
		const usual = sameRecipe(station.recipe, settings.recipe);
		const state = [station.busy, station.finished, station.count, this.alone, usual, wayBack(settings)].join();
		if (!changedState(this.actions, state)) return;
		redraw(this.actions, () => {
			if (station.busy)
				actionButton(
					this.actions,
					{
						icon: "square",
						text: "Stop and keep the finished ones",
						detail: "Pictures that are already compressed are saved. The rest stay as they are.",
					},
					() => station.stop(),
				);
			else {
				const run = actionButton(
					this.actions,
					{
						icon: "shrink",
						text: station.count ? `Optimize ${countPictures(station.count)}` : "Optimize",
						detail: `Saves the new files and updates your notes. ${wayBack(settings)}`,
						cls: "mod-cta",
					},
					() => void this.start(),
				);
				run.disabled = station.count === 0 || station.finished;
			}
			if (station.busy || this.alone || usual) return;
			actionButton(
				this.actions,
				{
					icon: "bookmark",
					text: "Use these choices every time",
					detail: "New lists, the right-click menu and pictures you add start with these.",
				},
				() => {
					settings.recipe = { ...station.recipe };
					void this.plugin.saveSettings().then(() => {
						new Notice("Saved. New lists start with these choices.");
						this.renderActions();
					});
				},
			);
		});
	}

	private async start(): Promise<void> {
		this.trial?.abort();
		this.stage.setMessage("");
		this.alone = false;
		const started = this.plugin.station.start();
		this.renderRecipe();
		await started;
	}

	// ------------------------------------------------------------ trying a recipe on one picture

	private select(key: string): void {
		this.selected = key;
		this.alone = this.picture !== null && this.plugin.station.hasOwn(this.picture);
		this.markSelected();
		this.renderRecipe();
		this.renderActions();
		void this.tryOut();
		this.forecast();
	}

	private markSelected(): void {
		for (const [key, { element }] of this.rows) {
			element.toggleClass("is-selected", key === this.selected);
			element.setAttribute("aria-selected", String(key === this.selected));
		}
	}

	private releaseTrial(): void {
		for (const url of this.trialUrls) URL.revokeObjectURL(url);
		this.trialUrls = [];
	}

	private async tryOut(): Promise<void> {
		const { station, actions, engine, app } = this.plugin;
		const { picture } = this;
		if (!picture || station.busy) return;
		const finished = station.items?.find((item) => item.path === this.selected);
		if (finished) {
			await this.showResult(finished);
			return;
		}
		this.trial?.abort();
		const trial = new AbortController();
		this.trial = trial;
		const recipe = station.recipeFor(picture);
		const remember = (estimate: Estimate) => station.forecast.set({ picture, recipe }, estimate);
		const urls: string[] = [];
		try {
			const before = weigh(picture);
			const source =
				"stat" in picture
					? await pictureUrl(app, engine, picture, 2400)
					: { url: picture.url, temporary: false };
			if (source.temporary) urls.push(source.url);
			if (trial.signal.aborted) return;
			const now = { url: source.url, label: "Now", bytes: before };
			this.stage.show(now, null);
			this.stage.setMessage("Trying it out", true);
			this.verdict.empty();
			const outcome = await actions.tryOut(picture, recipe, { signal: trial.signal });
			if (trial.signal.aborted) return;
			this.stage.setMessage("");
			if (outcome.status === "unchanged") {
				remember(outcome);
				this.verdict.setText(outcome.detail);
				return;
			}
			const after = outcome.bytes.byteLength;
			remember({ status: "changed", after, technique: outcome.technique });
			const url = URL.createObjectURL(new Blob([outcome.bytes], { type: mimeType(outcome) }));
			urls.push(url);
			this.stage.show(now, { url, label: "After", bytes: after });
			this.renderVerdict(before, outcome, recipe);
		} catch (error) {
			if (trial.signal.aborted) return;
			this.stage.setMessage("");
			remember({ status: "failed", detail: errorText(error) });
			this.verdict.setText(errorText(error));
		} finally {
			if (trial.signal.aborted) for (const url of urls) URL.revokeObjectURL(url);
			else {
				this.releaseTrial();
				this.trialUrls = urls;
			}
		}
	}

	private renderVerdict(before: number, outcome: Changed, recipe: Recipe): void {
		this.verdict.empty();
		renderChange(this.verdict, before, outcome.bytes.byteLength);
		if (outcome.before.kind !== outcome.after.kind) {
			const types = this.verdict.createSpan({ cls: "ims-kinds" });
			renderKind(types, outcome.before.kind);
			icon(types, "arrow-right");
			renderKind(types, outcome.after.kind);
		}
		const scaled = outcome.after.width !== outcome.before.width && outcome.after.width > 0;
		const facts = [
			// The arrow above already names the new type.
			outcome.technique.replace(
				/^(?:WebP|AVIF|JPEG|PNG)(?:, | (?=with))?/,
				outcome.before.kind === outcome.after.kind ? "$&" : "",
			),
			scaled ? `scaled to ${outcome.after.width} × ${outcome.after.height} pixels` : "",
		];
		const warning = detailsLeft(outcome.after, recipe, outcome.before);
		this.verdict.createSpan({ text: facts.filter(Boolean).join(", ") + (warning && `. ${warning}`) });
	}

	private async showResult(item: JobItem): Promise<void> {
		const { station, history, app, engine } = this.plugin;
		const now = item.status === "done" && item.newPath ? app.vault.getFileByPath(item.newPath) : null;
		if (!now) {
			const file = app.vault.getFileByPath(item.path);
			const arrival = station.arrivals.find(({ id }) => id === item.path);
			const url = file ? (await pictureUrl(app, engine, file, 2400)).url : arrival?.url;
			if (url) this.stage.show({ url, label: "Now", bytes: item.sizeBefore }, null);
			this.verdict.setText(item.detail ?? "");
			return;
		}
		const { run, record } =
			(await history.runs())
				.filter(({ id }) => station.runIds.includes(id))
				.flatMap((run) => run.items.map((record) => ({ run, record })))
				.find(({ record }) => record.currentPath === now.path) ?? {};
		const original = run && record ? await history.readOriginal(run.id, record.id) : null;
		if (this.selected !== item.path) return;
		const url = app.vault.getResourcePath(now);
		const after = { url, label: "After", bytes: item.sizeAfter ?? now.stat.size };
		if (original) {
			const before = URL.createObjectURL(new Blob([original], { type: svgType(record?.originalPath ?? "") }));
			this.releaseTrial();
			this.trialUrls = [before];
			this.stage.show({ url: before, label: "Before", bytes: item.sizeBefore }, after);
		} else this.stage.show(after, null);
		this.verdict.empty();
		renderChange(this.verdict, item.sizeBefore, after.bytes);
		this.verdict.createSpan({ text: item.detail ?? "" });
	}
}

/** Whether buttons have to be drawn again. Replacing one under the pointer between press and release loses the click. */
function changedState(element: HTMLElement, state: string): boolean {
	if (element.getAttribute("data-state") === state) return false;
	element.setAttribute("data-state", state);
	return true;
}

type Changed = Extract<Trial, { status: "optimized" }>;

function mimeType(outcome: Changed): string {
	return outcome.kind === "svg" ? "image/svg+xml" : `image/${outcome.kind}`;
}

/** Browsers recognize every picture type by content except SVG. */
export function svgType(path: string): string {
	return path.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "";
}
