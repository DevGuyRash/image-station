import { Component, debounce, Notice, setIcon, type TFile } from "obsidian";
import type { JobItem, OptimizeOutcome, Recipe, UnchangedReason } from "../contracts";
import type ImageStation from "../main";
import { sameRecipe } from "../settings";
import { chooseFolder } from "./dialogs";
import { picturesFrom } from "./drops";
import { countNotes, countPictures, describeChange, errorText, formatBytes } from "./format";
import { renderRecipe } from "./recipe-panel";
import { CompareStage } from "./stage";
import { createThumb, pictureUrl } from "./thumb";

const UNCHANGED: Record<UnchangedReason, string> = {
	"already-small": "Already as small as it gets with these choices.",
	animation: "This one moves. Only Smart can shrink animations, and it left this one alone.",
	"unsupported-for-method": "This file type cannot be shrunk this way. Try Smart or Convert.",
};

interface Row {
	element: HTMLElement;
	thumb: HTMLElement;
	name: HTMLElement;
	note: HTMLElement;
	size: HTMLElement;
	signature: string;
}

/** Drop pictures, see what would happen to one of them, then run the lot. */
export class OptimizeTab extends Component {
	private readonly rows = new Map<string, Row>();
	private list!: HTMLElement;
	private drop!: HTMLElement;
	private summary!: HTMLElement;
	private recipe!: HTMLElement;
	private actions!: HTMLElement;
	private stage!: CompareStage;
	private verdict!: HTMLElement;
	private selected: string | null = null;
	private trial: AbortController | null = null;
	private trialUrls: string[] = [];
	private biggest = 1;
	private readonly tryLater = debounce(() => void this.tryOut(), 300, true);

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
		this.summary = pile.createDiv({ cls: "ims-summary", attr: { "aria-live": "polite" } });
		this.list = pile.createDiv({
			cls: "ims-list",
			attr: { role: "listbox", "aria-label": "Pictures to optimize" },
		});

		const bench = root.createDiv({ cls: "ims-bench" });
		this.stage = new CompareStage(bench);
		this.verdict = bench.createDiv({ cls: "ims-verdict", attr: { "aria-live": "polite" } });
		this.recipe = bench.createDiv({ cls: "ims-recipe" });
		this.actions = bench.createDiv({ cls: "ims-run" });

		this.registerEvent(station.on("queue", () => this.renderQueue()));
		this.registerEvent(station.on("progress", () => this.renderProgress()));
		this.registerEvent(station.on("recipe", () => this.onRecipe()));
		this.renderRecipe();
		this.renderQueue();
	}

	override onunload(): void {
		this.trial?.abort();
		this.tryLater.cancel();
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
		const add = (label: string, action: () => void) =>
			buttons.createEl("button", { text: label }).addEventListener("click", action);
		add("Choose a folder", () =>
			chooseFolder(app, (folder) =>
				this.addOrSay(this.plugin.library.picturesUnder(folder, true), "in that folder"),
			),
		);
		add("Pictures in this note", () => void this.addFromNote());
		add("Whole vault", () => this.addOrSay(this.plugin.library.picturesUnder("", true), "in this vault"));
		const input = this.drop.createEl("input", {
			cls: "ims-hidden",
			type: "file",
			attr: {
				multiple: "true",
				accept: "image/*,.heic,.heif,.tif,.tiff",
				"aria-label": "Pictures from this device",
			},
		});
		add("From this device", () => input.click());
		input.addEventListener("change", () => {
			void picturesFrom(input.files).then((pictures) => station.addArrivals(pictures));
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
		this.list.empty();
		this.rows.clear();
		this.parent.toggleClass("has-pictures", station.count > 0 || station.progress !== null);
		const entries = [
			...station.arrivals.map(({ id, name, bytes, url }) => ({
				key: id,
				name,
				size: bytes.byteLength,
				url,
				file: null,
			})),
			...station.files.map((file) => ({ key: file.path, name: file.name, size: file.stat.size, url: "", file })),
		];
		this.biggest = Math.max(
			1,
			...entries.map(({ size }) => size),
			...(station.progress?.items ?? []).map((item) => item.sizeBefore),
		);
		for (const { key, name, size, url, file } of entries) {
			const element = this.list.createDiv({
				cls: "ims-row",
				attr: { role: "option", tabindex: "0", "aria-selected": "false" },
			});
			let thumb: HTMLElement;
			if (file) thumb = createThumb(element, app, engine, file);
			else {
				thumb = element.createDiv({ cls: "ims-thumb" });
				thumb.createEl("img", { attr: { src: url, alt: "", loading: "lazy" } });
			}
			const body = element.createDiv({ cls: "ims-row-body" });
			const top = body.createDiv({ cls: "ims-row-top" });
			const label = top.createSpan({ cls: "ims-row-name", text: name, attr: { title: file?.path ?? name } });
			const sizeLabel = top.createSpan({ cls: "ims-row-size", text: formatBytes(size) });
			body.createDiv({ cls: "ims-bar" }).createDiv({ cls: "ims-bar-fill" });
			const note = body.createDiv({
				cls: "ims-row-note",
				text: file ? "" : "New. Will be saved into your vault.",
			});
			const remove = element.createEl("button", {
				cls: "clickable-icon ims-row-remove",
				attr: { "aria-label": `Take ${name} off the list` },
			});
			setIcon(remove, "x");
			remove.addEventListener("click", (event) => {
				event.stopPropagation();
				station.remove(key);
			});
			element.setCssProps({ "--ims-was": String(size / this.biggest), "--ims-now": String(size / this.biggest) });
			element.addEventListener("click", () => this.select(key));
			element.addEventListener("keydown", (event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					this.select(key);
				}
			});
			this.rows.set(key, { element, thumb, name: label, note, size: sizeLabel, signature: "" });
		}
		this.renderProgress();
		if (station.progress) return;
		const first = entries[0]?.key ?? null;
		if (!this.selected || !this.rows.has(this.selected)) {
			if (first) this.select(first);
			else {
				this.selected = null;
				this.trial?.abort();
				this.verdict.empty();
				this.stage.clear("Add a picture to see the difference before anything changes.");
			}
		} else this.markSelected();
	}

	private renderProgress(): void {
		const { station } = this.plugin;
		const { progress } = station;
		for (const item of progress?.items ?? []) this.paintRow(item);
		this.element("is-busy", station.busy);
		this.renderSummary();
		this.renderActions();
	}

	private element(cls: string, on: boolean): void {
		this.parent.toggleClass(cls, on);
	}

	private paintRow(item: JobItem): void {
		const row = this.rows.get(item.path);
		const signature = `${item.status}|${item.sizeAfter ?? ""}|${item.detail ?? ""}`;
		if (!row || row.signature === signature) return;
		row.signature = signature;
		row.element.setAttribute("data-status", item.status);
		if ((item.status === "done" || item.status === "ready") && item.sizeAfter !== undefined) {
			row.element.setCssProps({ "--ims-now": String(item.sizeAfter / this.biggest) });
			row.size.setText(`${formatBytes(item.sizeBefore)} to ${formatBytes(item.sizeAfter)}`);
			row.note.setText(
				`${describeChange(item.sizeBefore, item.sizeAfter)}${item.detail ? `, ${item.detail}` : ""}`,
			);
			if (item.status === "done" && item.newPath && item.newPath !== item.path)
				this.showNewFile(row, item.newPath);
		} else if (item.status === "working") row.note.setText("Working on it");
		else row.note.setText(item.detail ?? (item.status === "cancelled" ? "Stopped before this one" : ""));
	}

	/** The old file is gone once its replacement is saved, and its thumbnail with it. */
	private showNewFile(row: Row, path: string): void {
		const { app, engine } = this.plugin;
		const file = app.vault.getFileByPath(path);
		if (!file) return;
		row.name.setText(file.name);
		row.name.title = path;
		const thumb = createThumb(row.element, app, engine, file);
		row.thumb.replaceWith(thumb);
		row.thumb = thumb;
	}

	private renderSummary(): void {
		const { station } = this.plugin;
		const { progress } = station;
		this.summary.empty();
		if (station.saving) {
			this.summary.createSpan({ text: `Saving ${countPictures(station.arrivals.length)} into your vault` });
			return;
		}
		if (!progress) {
			if (!station.count) return;
			const total =
				station.files.reduce((sum, file) => sum + file.stat.size, 0) +
				station.arrivals.reduce((sum, { bytes }) => sum + bytes.byteLength, 0);
			this.summary.createSpan({ text: `${countPictures(station.count)}, ${formatBytes(total)}` });
			this.linkButton(this.summary, "Clear the list", () => station.clear());
			return;
		}
		const done = progress.items.filter(({ status }) => status === "done" || status === "ready");
		const failed = progress.items.filter(({ status }) => status === "failed").length;
		const before = done.reduce((sum, item) => sum + item.sizeBefore, 0);
		const after = done.reduce((sum, item) => sum + (item.sizeAfter ?? 0), 0);
		const settled = progress.items.filter(({ status }) => status !== "waiting" && status !== "working").length;
		if (!progress.finished) {
			const meter = this.summary.createEl("progress", {
				cls: "ims-progress",
				attr: { max: String(progress.items.length) },
			});
			meter.value = settled;
			const saved = formatBytes(Math.max(0, before - after));
			this.summary.createSpan({
				text:
					settled < progress.items.length
						? `${settled} of ${progress.items.length} finished. ${saved} smaller so far.`
						: "Saving the pictures and updating your notes.",
			});
			return;
		}
		this.summary.createDiv({
			cls: "ims-headline",
			text: done.length
				? after <= before
					? `You saved ${formatBytes(before - after)}`
					: `Converted ${countPictures(done.length)}`
				: "Nothing needed changing",
		});
		const facts = [
			done.length
				? `${countPictures(done.length)} went from ${formatBytes(before)} to ${formatBytes(after)}.`
				: "",
			progress.notesUpdated ? `Links in ${countNotes(progress.notesUpdated)} were updated.` : "",
			failed ? `${countPictures(failed)} could not be optimized. The reason is next to each one.` : "",
		];
		this.summary.createDiv({ text: facts.filter(Boolean).join(" ") });
		const buttons = this.summary.createDiv({ cls: "ims-summary-buttons" });
		const { runId } = progress;
		if (runId)
			this.linkButton(
				buttons,
				"Put everything back",
				() => void this.plugin.putBack(runId).then(() => station.clear()),
			);
		this.linkButton(buttons, "Start a new list", () => station.clear());
	}

	private linkButton(parent: HTMLElement, text: string, action: () => void): void {
		parent.createEl("button", { text }).addEventListener("click", action);
	}

	// ------------------------------------------------------------ the bench

	private renderRecipe(): void {
		this.recipe.empty();
		renderRecipe(this.recipe, this.plugin.station.recipe, (change) => this.plugin.station.setRecipe(change));
	}

	private shownRecipe: Recipe | null = null;

	private onRecipe(): void {
		const { recipe } = this.plugin.station;
		const shown = this.shownRecipe;
		const layoutChanged =
			!shown ||
			shown.method !== recipe.method ||
			shown.format !== recipe.format ||
			shown.fidelity !== recipe.fidelity;
		this.shownRecipe = recipe;
		if (layoutChanged) this.renderRecipe();
		this.renderActions();
		if (!this.plugin.station.progress) this.tryLater();
	}

	private renderActions(): void {
		const { station, settings } = this.plugin;
		this.actions.empty();
		const running = station.busy;
		const label = running ? (station.saving ? "Saving" : "Stop") : `Optimize ${countPictures(station.count)}`;
		const run = this.actions.createEl("button", {
			cls: running ? "" : "mod-cta",
			text: station.count || running ? label : "Optimize",
		});
		run.disabled = station.saving || (!running && (station.count === 0 || station.progress?.finished === true));
		run.addEventListener("click", () => (station.busy ? station.stop() : void this.start()));
		if (!running && !sameRecipe(station.recipe, settings.recipe)) {
			this.linkButton(this.actions, "Use these choices every time", () => {
				settings.recipe = { ...station.recipe };
				void this.plugin.saveSettings().then(() => {
					new Notice("Saved. New lists start with these choices.");
					this.renderActions();
				});
			});
		}
	}

	private async start(): Promise<void> {
		this.trial?.abort();
		this.stage.setMessage("");
		const { problems } = await this.plugin.station.start();
		if (problems.length) new Notice(problems.join("\n"), 10_000);
	}

	// ------------------------------------------------------------ trying a recipe on one picture

	private select(key: string): void {
		this.selected = key;
		this.markSelected();
		void this.tryOut();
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
		const { station, engine, app } = this.plugin;
		const key = this.selected;
		const finished = station.progress?.items.find((item) => item.path === key);
		if (!key || station.busy) return;
		if (finished) {
			await this.showResult(finished);
			return;
		}
		this.trial?.abort();
		const trial = new AbortController();
		this.trial = trial;
		const file = station.files.find(({ path }) => path === key);
		const arrival = station.arrivals.find(({ id }) => id === key);
		const name = file?.name ?? arrival?.name ?? "";
		const urls: string[] = [];
		const local = (bytes: BlobPart, type: string) => {
			const url = URL.createObjectURL(new Blob([bytes], { type }));
			urls.push(url);
			return url;
		};
		try {
			const bytes = file ? await app.vault.readBinary(file) : arrival?.bytes;
			if (!bytes || trial.signal.aborted) return;
			const size = bytes.byteLength;
			const source = file
				? await pictureUrl(app, engine, file, 2400)
				: { url: arrival?.url ?? "", temporary: false };
			if (source.temporary) urls.push(source.url);
			if (trial.signal.aborted) return;
			this.stage.show({ url: source.url, label: "Now", bytes: size }, null);
			this.stage.setMessage("Trying it out", true);
			this.verdict.setText("");
			const outcome = await engine.optimize(bytes.slice(0), name, station.recipe, { signal: trial.signal });
			if (trial.signal.aborted) return;
			this.stage.setMessage("");
			if (outcome.status === "unchanged") {
				this.verdict.setText(UNCHANGED[outcome.reason]);
				return;
			}
			const after = local(outcome.bytes, mimeType(outcome));
			this.stage.show(
				{ url: source.url, label: "Now", bytes: size },
				{ url: after, label: "After", bytes: outcome.bytes.byteLength },
			);
			this.renderVerdict(size, outcome);
		} catch (error) {
			if (trial.signal.aborted) return;
			this.stage.setMessage("");
			this.verdict.setText(errorText(error));
		} finally {
			if (trial.signal.aborted) for (const url of urls) URL.revokeObjectURL(url);
			else {
				this.releaseTrial();
				this.trialUrls = urls;
			}
		}
	}

	private renderVerdict(before: number, outcome: Extract<OptimizeOutcome, { status: "optimized" }>): void {
		this.verdict.empty();
		this.verdict.createEl("strong", { text: describeChange(before, outcome.bytes.byteLength) });
		const scaled = outcome.after.width !== outcome.before.width && outcome.after.width > 0;
		const facts = [
			outcome.technique,
			scaled ? `scaled to ${outcome.after.width} × ${outcome.after.height} pixels` : "",
		];
		this.verdict.createSpan({ text: facts.filter(Boolean).join(", ") });
	}

	private async showResult(item: JobItem): Promise<void> {
		const { station, history, app, engine } = this.plugin;
		const runId = station.progress?.runId;
		if (item.status !== "done" || !runId) {
			const file = app.vault.getFileByPath(item.path);
			if (file)
				this.stage.show(
					{ ...(await pictureUrl(app, engine, file, 2400)), label: "Now", bytes: item.sizeBefore },
					null,
				);
			this.verdict.setText(item.detail ?? "");
			return;
		}
		const run = (await history.runs()).find(({ id }) => id === runId);
		const record = run?.items.find(({ originalPath }) => originalPath === item.path);
		const now = app.vault.getFileByPath(item.newPath ?? item.path);
		const original = record ? await history.readOriginal(runId, record.id) : null;
		if (!now || this.selected !== item.path) return;
		const url = app.vault.getResourcePath(now);
		const after = { url, label: "After", bytes: item.sizeAfter ?? now.stat.size };
		if (original) {
			const before = URL.createObjectURL(new Blob([original], { type: svgType(item.path) }));
			this.releaseTrial();
			this.trialUrls = [before];
			this.stage.show({ url: before, label: "Before", bytes: item.sizeBefore }, after);
		} else this.stage.show(after, null);
		this.verdict.setText([describeChange(item.sizeBefore, after.bytes), item.detail].filter(Boolean).join(", "));
	}
}

function mimeType(outcome: Extract<OptimizeOutcome, { status: "optimized" }>): string {
	return outcome.kind === "svg" ? "image/svg+xml" : `image/${outcome.kind}`;
}

/** Browsers recognize every picture type by content except SVG. */
export function svgType(path: string): string {
	return path.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "";
}
