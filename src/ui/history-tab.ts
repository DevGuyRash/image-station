import { Component, setIcon } from "obsidian";
import type { Run, RunAction, RunItem } from "../contracts";
import type ImageStation from "../main";
import { CompareModal } from "./compare-modal";
import { actionButton, changeOf, icon, renderChange, tip, type Tone } from "./controls";
import { confirm } from "./dialogs";
import { countNotes, countPictures, describeDate, describeDay, formatBytes } from "./format";
import { createThumb } from "./thumb";

const ACTIONS: Record<RunAction, { title: string; icon: string; tone: Tone }> = {
	optimize: { title: "Optimized", icon: "shrink", tone: "green" },
	edit: { title: "Edited", icon: "pencil", tone: "blue" },
	rename: { title: "Renamed", icon: "text-cursor-input", tone: "purple" },
	add: { title: "Added", icon: "image-plus", tone: "cyan" },
	merge: { title: "Merged duplicates of", icon: "combine", tone: "orange" },
	delete: { title: "Deleted", icon: "trash-2", tone: "red" },
	download: { title: "Saved from the web", icon: "download", tone: "pink" },
};

/** Every change the station made, newest first, each with a way back. */
export class HistoryTab extends Component {
	private root!: HTMLElement;
	private readonly open = new Set<string>();
	private drawing = 0;

	constructor(
		private readonly plugin: ImageStation,
		private readonly parent: HTMLElement,
	) {
		super();
	}

	override onload(): void {
		this.root = this.parent.createDiv({ cls: "ims-history" });
		this.register(this.plugin.history.onChange(() => void this.render()));
		void this.render();
	}

	private async render(): Promise<void> {
		const drawing = ++this.drawing;
		const [runs, stored] = await Promise.all([this.plugin.history.runs(), this.plugin.history.storedBytes()]);
		if (drawing !== this.drawing) return;
		this.root.empty();
		if (!runs.length) {
			const empty = this.root.createDiv({ cls: "ims-empty" });
			setIcon(empty.createDiv({ cls: "ims-empty-icon" }), "undo-2");
			empty.createDiv({ cls: "ims-empty-title", text: "Nothing to undo yet" });
			empty.createDiv({
				text: "Every change you make in the station shows up here, with a button to put it back.",
			});
			return;
		}
		const head = this.root.createDiv({ cls: "ims-history-head" });
		head.createSpan({
			text: stored
				? `Originals are using ${formatBytes(stored)}. ${this.policyText()}`
				: "No originals are stored.",
		});
		if (stored) {
			actionButton(
				head,
				{
					icon: "trash-2",
					text: "Delete the originals",
					detail: "Frees the space. Asks first, because past changes can no longer be put back.",
					cls: "is-danger",
				},
				() => void this.clear(stored, runs),
			);
		}
		for (const run of runs) this.renderRun(run);
	}

	private policyText(): string {
		const { originals } = this.plugin.settings;
		if (originals.keep === "forever") return "New ones are kept until you delete them.";
		if (originals.keep === "never") return "New changes do not keep originals.";
		return `New ones are kept for ${originals.days} days.`;
	}

	private async clear(stored: number, runs: Run[]): Promise<void> {
		const gone = runs.flatMap(({ items }) => items).filter((item) => canRestore(item) && item.currentPath === null);
		const sure = await confirm(this.plugin.app, {
			title: "Delete the stored originals?",
			detail: [
				`This frees ${formatBytes(stored)}. Pictures stay as they are now, and past changes can no longer be put back.`,
				gone.length
					? `${countPictures(gone.length)} you removed from the vault may exist nowhere else, and cannot be brought back after this.`
					: "",
			].join(" "),
			action: "Delete the originals",
			destructive: true,
		});
		if (sure) await this.plugin.history.clearOriginals();
	}

	private renderRun(run: Run): void {
		const details = this.root.createEl("details", { cls: "ims-runs" });
		details.open = this.open.has(run.id);
		const summary = details.createEl("summary", { cls: "ims-run-head" });
		const { title, icon: symbol, tone } = ACTIONS[run.action];
		icon(summary, symbol, tone);
		const text = summary.createDiv({ cls: "ims-run-text" });
		const single = run.items.length === 1 ? run.items[0] : undefined;
		text.createDiv({
			cls: "ims-run-title",
			text: `${title} ${single ? fileName(single.originalPath) : countPictures(run.items.length)}`,
		});
		const before = sum(run.items, "sizeBefore");
		const after = sum(run.items, "sizeAfter");
		const facts = [describeDay(run.startedAt)];
		const resized = before > 0 && after > 0 && before !== after;
		if (resized) facts.push(`${formatBytes(before)} to ${formatBytes(after)}`);
		if (run.notesUpdated) facts.push(`links updated in ${countNotes(run.notesUpdated)}`);
		const restorable = run.items.filter(canRestore);
		if (restorable.length && run.keptUntil) facts.push(`kept until ${describeDate(run.keptUntil)}`);
		text.createDiv({ cls: "ims-run-facts", text: facts.join(", ") });
		if (resized && changeOf(before, after) !== "same") renderChange(summary, before, after);

		if (restorable.length) {
			const button = this.putBackButton(
				summary,
				restorable.length > 1 ? "Put them back" : "Put it back",
				(event) => {
					event.preventDefault();
					button.disabled = true;
					void this.plugin.putBack(run.id).finally(() => (button.disabled = false));
				},
			);
		} else if (run.items.every(({ restored }) => restored))
			summary.createSpan({ cls: "ims-run-state", text: "Put back" });

		const body = details.createDiv({ cls: "ims-run-items" });
		const fill = () => {
			if (details.open) this.open.add(run.id);
			else this.open.delete(run.id);
			if (details.open && !body.hasChildNodes()) for (const item of run.items) this.renderItem(body, run, item);
		};
		details.addEventListener("toggle", fill);
		fill();
	}

	private putBackButton(parent: HTMLElement, text: string, action: (event: MouseEvent) => void): HTMLButtonElement {
		const detail = "Brings back what was there before, and the links in your notes.";
		return actionButton(parent, { icon: "undo-2", text, detail }, action);
	}

	private renderItem(parent: HTMLElement, run: Run, item: RunItem): void {
		const { app, engine } = this.plugin;
		const row = parent.createDiv({ cls: "ims-run-item" });
		const file = app.vault.getFileByPath(item.restored ? item.originalPath : (item.currentPath ?? ""));
		if (file) createThumb(row, app, engine, file);
		else setIcon(row.createDiv({ cls: "ims-thumb is-missing" }), "image-off");
		const text = row.createDiv({ cls: "ims-row-body" });
		const moved = item.currentPath && item.currentPath !== item.originalPath;
		const name = text.createDiv({
			cls: "ims-row-name",
			text: moved
				? `${fileName(item.originalPath)} is now ${fileName(item.currentPath ?? "")}`
				: fileName(item.originalPath),
		});
		tip(name, item.originalPath, "");
		const foot = text.createDiv({ cls: "ims-row-foot" });
		if (item.sizeBefore && item.sizeAfter && item.sizeBefore !== item.sizeAfter)
			renderChange(foot, item.sizeBefore, item.sizeAfter);
		foot.createSpan({ cls: "ims-row-note", text: item.technique });
		if (item.restored) {
			row.createSpan({ cls: "ims-run-state", text: "Put back" });
			return;
		}
		if (!canRestore(item)) {
			row.createSpan({ cls: "ims-run-state", text: "Original deleted" });
			return;
		}
		if (file && item.sizeBefore && item.sizeAfter && item.sizeBefore !== item.sizeAfter) {
			actionButton(
				row,
				{ icon: "columns-2", text: "Compare", detail: "Shows the original and the new picture side by side." },
				() => new CompareModal(this.plugin, run.id, item, file).open(),
			);
		}
		if (run.items.length > 1) {
			this.putBackButton(row, "Put it back", () => void this.plugin.putBack(run.id, [item.id]));
		}
	}
}

export function canRestore(item: RunItem): boolean {
	return !item.restored && item.hasOriginal;
}

export function fileName(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

function sum(items: RunItem[], key: "sizeBefore" | "sizeAfter"): number {
	return items.reduce((total, item) => total + item[key], 0);
}
