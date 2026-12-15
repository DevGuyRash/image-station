import { Component, debounce, Menu, Notice, setIcon, type TFile } from "obsidian";
import type { LibraryPicture, LibraryReport } from "../contracts";
import type ImageStation from "../main";
import { confirm } from "./dialogs";
import { countNotes, countPictures, errorText, formatBytes } from "./format";
import { openInNote } from "./navigate";
import { renderChoice } from "./recipe-panel";
import { RenameModal } from "./rename-modal";
import { createThumb } from "./thumb";

type Filter = "all" | "unused" | "duplicates" | "missing" | "web";
type Order = "biggest" | "newest" | "name";

const PAGE = 120;

const EMPTY: Record<Filter, string> = {
	all: "No pictures match.",
	unused: "Every picture is used somewhere. Nothing to tidy up.",
	duplicates: "No two pictures are the same file.",
	missing: "Every picture link leads to a picture.",
	web: "No note shows a picture straight from the web.",
};

/** Every picture in the vault, and the problems worth fixing. */
export class LibraryTab extends Component {
	private report: LibraryReport | null = null;
	private groups: TFile[][] | null = null;
	private filter: Filter = "all";
	private order: Order = "biggest";
	private query = "";
	private readonly selected = new Set<string>();
	private focused: string | null = null;
	private shown: LibraryPicture[] = [];
	private work: AbortController | null = null;
	private filters!: HTMLElement;
	private notice!: HTMLElement;
	private grid!: HTMLElement;
	private side!: HTMLElement;
	private bar!: HTMLElement;
	private more: IntersectionObserver | null = null;

	constructor(
		private readonly plugin: ImageStation,
		private readonly parent: HTMLElement,
	) {
		super();
	}

	override onload(): void {
		const root = this.parent.createDiv({ cls: "ims-library" });
		const tools = root.createDiv({ cls: "ims-library-tools" });
		this.filters = tools.createDiv();
		const search = tools.createEl("input", {
			type: "search",
			attr: { placeholder: "Find by name or folder", "aria-label": "Find pictures" },
		});
		const refind = debounce(
			() => {
				this.query = search.value.trim().toLowerCase();
				this.renderGrid();
			},
			150,
			true,
		);
		search.addEventListener("input", refind);
		const sort = tools.createEl("select", { cls: "dropdown", attr: { "aria-label": "Sort pictures" } });
		for (const [value, text] of [
			["biggest", "Biggest first"],
			["newest", "Newest first"],
			["name", "By name"],
		] as const) {
			sort.createEl("option", { value, text });
		}
		sort.addEventListener("change", () => {
			this.order = sort.value as Order;
			this.renderGrid();
		});
		this.notice = root.createDiv({ cls: "ims-library-notice", attr: { "aria-live": "polite" } });
		const body = root.createDiv({ cls: "ims-library-body" });
		this.grid = body.createDiv({ cls: "ims-grid" });
		this.side = body.createDiv({ cls: "ims-side" });
		this.bar = root.createDiv({ cls: "ims-select-bar" });

		const { vault, metadataCache } = this.plugin.app;
		const rescan = debounce(() => void this.scan(), 800, true);
		this.registerEvent(metadataCache.on("changed", rescan));
		this.registerEvent(vault.on("create", (file) => "extension" in file && rescan()));
		this.registerEvent(vault.on("delete", rescan));
		this.registerEvent(vault.on("rename", rescan));
		this.register(() => {
			rescan.cancel();
			refind.cancel();
			this.work?.abort();
			this.more?.disconnect();
		});
		this.notice.setText("Looking through your notes");
		void this.scan();
	}

	private async scan(): Promise<void> {
		this.work?.abort();
		const work = new AbortController();
		this.work = work;
		try {
			const report = await this.plugin.library.scan(work.signal);
			if (work.signal.aborted) return;
			this.report = report;
			this.groups = null;
			this.render();
			const groups = await this.plugin.library.duplicates(
				report.pictures.map(({ file }) => file),
				work.signal,
			);
			if (work.signal.aborted) return;
			this.groups = groups;
			this.renderFilters();
			if (this.filter === "duplicates") this.renderGrid();
		} catch (error) {
			if (!work.signal.aborted) this.notice.setText(errorText(error));
		}
	}

	private render(): void {
		const present = new Set(this.report?.pictures.map(({ file }) => file.path));
		for (const path of this.selected) if (!present.has(path)) this.selected.delete(path);
		this.renderFilters();
		this.renderGrid();
	}

	private renderFilters(): void {
		const { report, groups } = this;
		if (!report) return;
		const unused = report.pictures.filter(({ uses }) => uses.length === 0).length;
		const extra = groups?.reduce((sum, group) => sum + group.length - 1, 0);
		const label = (name: string, count: number | undefined) =>
			count === undefined ? name : `${name} ${count.toLocaleString()}`;
		this.filters.empty();
		renderChoice<Filter>(
			this.filters,
			"Which pictures to show",
			[
				{ value: "all", name: label("All", report.pictures.length) },
				{ value: "unused", name: label("Unused", unused) },
				{ value: "duplicates", name: label("Duplicates", extra) },
				{ value: "missing", name: label("Missing", report.missing.length) },
				{ value: "web", name: label("From the web", report.web.length) },
			],
			this.filter,
			(filter) => {
				this.filter = filter;
				this.selected.clear();
				this.render();
			},
		);
	}

	// ------------------------------------------------------------ the grid

	private renderGrid(): void {
		const { report } = this;
		if (!report) return;
		this.more?.disconnect();
		const scroll = this.grid.scrollTop;
		this.grid.empty();
		this.grid.removeClass("is-list");
		this.shown = [];
		if (this.filter === "missing") this.renderMissing(report);
		else if (this.filter === "web") this.renderWeb(report);
		else if (this.filter === "duplicates") this.renderDuplicates(report);
		else {
			this.shown = this.sorted(report.pictures.filter((picture) => this.matches(picture)));
			const total = this.shown.reduce((sum, { file }) => sum + file.stat.size, 0);
			this.say(
				this.shown.length ? `${countPictures(this.shown.length)}, ${formatBytes(total)}` : EMPTY[this.filter],
			);
			this.renderPage(0);
		}
		this.grid.scrollTop = scroll;
		this.renderSide();
		this.renderBar();
	}

	private matches({ file, uses }: LibraryPicture): boolean {
		if (this.filter === "unused" && uses.length) return false;
		return !this.query || file.path.toLowerCase().includes(this.query);
	}

	private sorted(pictures: LibraryPicture[]): LibraryPicture[] {
		const orders: Record<Order, (a: TFile, b: TFile) => number> = {
			biggest: (a, b) => b.stat.size - a.stat.size,
			newest: (a, b) => b.stat.mtime - a.stat.mtime,
			name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }),
		};
		return pictures.sort((a, b) => orders[this.order](a.file, b.file));
	}

	private say(text: string): void {
		this.notice.setText(text);
	}

	private renderPage(from: number): void {
		for (const picture of this.shown.slice(from, from + PAGE)) this.renderTile(this.grid, picture);
		if (from + PAGE >= this.shown.length) return;
		const sentinel = this.grid.createDiv({ cls: "ims-grid-more" });
		this.more = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return;
				this.more?.disconnect();
				sentinel.remove();
				this.renderPage(from + PAGE);
			},
			{ root: this.grid, rootMargin: "600px" },
		);
		this.more.observe(sentinel);
	}

	private renderTile(parent: HTMLElement, picture: LibraryPicture): HTMLElement {
		const { app, engine } = this.plugin;
		const { file, uses } = picture;
		const tile = parent.createDiv({
			cls: "ims-tile",
			attr: { tabindex: "0", role: "button", "aria-label": file.name, "data-path": file.path },
		});
		tile.toggleClass("is-focused", this.focused === file.path);
		createThumb(tile, app, engine, file);
		const tick = tile.createEl("input", {
			type: "checkbox",
			cls: "ims-tile-tick",
			attr: { "aria-label": `Select ${file.name}` },
		});
		tick.checked = this.selected.has(file.path);
		tile.toggleClass("is-selected", tick.checked);
		tick.addEventListener("click", (event) => {
			event.stopPropagation();
			this.toggle(file.path, tick.checked, event.shiftKey);
		});
		tile.createDiv({ cls: "ims-tile-name", text: file.name, attr: { title: file.path } });
		tile.createDiv({
			cls: "ims-tile-facts",
			text: `${formatBytes(file.stat.size)}, ${uses.length ? countNotes(uses.length) : "unused"}`,
		});
		tile.addEventListener("click", (event) => {
			if (event.ctrlKey || event.metaKey || event.shiftKey)
				this.toggle(file.path, !this.selected.has(file.path), event.shiftKey);
			else this.focus(file.path);
		});
		tile.addEventListener("dblclick", () => this.plugin.view(file));
		tile.addEventListener("keydown", (event) => {
			if (event.target !== tile) return;
			if (event.key === "Enter") this.focus(file.path);
			else if (event.key === " ") this.toggle(file.path, !this.selected.has(file.path), false);
			else return;
			event.preventDefault();
		});
		tile.addEventListener("contextmenu", (event) => {
			event.preventDefault();
			this.focus(file.path);
			const menu = new Menu();
			this.plugin.addPictureItems(menu, file);
			menu.showAtMouseEvent(event);
		});
		return tile;
	}

	private lastToggled: string | null = null;

	private toggle(path: string, on: boolean, range: boolean): void {
		const paths = this.shown.map(({ file }) => file.path);
		const from = this.lastToggled ? paths.indexOf(this.lastToggled) : -1;
		const to = paths.indexOf(path);
		const changed =
			range && from >= 0 && to >= 0 ? paths.slice(Math.min(from, to), Math.max(from, to) + 1) : [path];
		for (const item of changed)
			if (on) this.selected.add(item);
			else this.selected.delete(item);
		this.lastToggled = path;
		this.paintSelection();
		this.renderBar();
	}

	private paintSelection(): void {
		for (const tile of Array.from(this.grid.querySelectorAll<HTMLElement>(".ims-tile"))) {
			const path = tile.getAttribute("data-path") ?? "";
			tile.toggleClass("is-selected", this.selected.has(path));
			tile.toggleClass("is-focused", this.focused === path);
			const tick = tile.querySelector<HTMLInputElement>(".ims-tile-tick");
			if (tick) tick.checked = this.selected.has(path);
		}
	}

	private focus(path: string): void {
		this.focused = this.focused === path ? null : path;
		this.paintSelection();
		this.renderSide();
	}

	// ------------------------------------------------------------ problems

	private renderDuplicates(report: LibraryReport): void {
		if (!this.groups) {
			this.say("Comparing pictures");
			return;
		}
		const byPath = new Map(report.pictures.map((picture) => [picture.file.path, picture]));
		const groups = this.groups.filter((group) =>
			group.some((file) => !this.query || file.path.toLowerCase().includes(this.query)),
		);
		const wasted = groups.reduce((sum, group) => sum + (group[0]?.stat.size ?? 0) * (group.length - 1), 0);
		this.say(
			groups.length
				? `Merging these frees ${formatBytes(wasted)}. Links move to the copy you keep.`
				: EMPTY.duplicates,
		);
		this.grid.addClass("is-list");
		for (const group of groups) {
			const row = this.grid.createDiv({ cls: "ims-duplicates" });
			const tiles = row.createDiv({ cls: "ims-duplicates-tiles" });
			const pictures = group
				.flatMap((file) => byPath.get(file.path) ?? [])
				.sort((a, b) => b.uses.length - a.uses.length || a.file.path.length - b.file.path.length);
			for (const picture of pictures) {
				const tile = this.renderTile(tiles, picture);
				tile.createEl("button", { text: "Keep this one" }).addEventListener("click", (event) => {
					event.stopPropagation();
					const others = pictures.filter((other) => other !== picture).map(({ file }) => file);
					void this.act(() => this.plugin.actions.mergeDuplicates(picture.file, others));
				});
			}
			this.shown.push(...pictures);
		}
	}

	private renderMissing(report: LibraryReport): void {
		const missing = report.missing.filter(
			({ file, target }) => !this.query || `${file.path} ${target}`.toLowerCase().includes(this.query),
		);
		this.say(
			missing.length
				? "These links do not lead to a picture. Open the note to fix or remove them."
				: EMPTY.missing,
		);
		this.grid.addClass("is-list");
		for (const { file, target } of missing) {
			const row = this.grid.createDiv({ cls: "ims-problem" });
			setIcon(row.createDiv({ cls: "ims-thumb is-missing" }), "image-off");
			const text = row.createDiv({ cls: "ims-row-body" });
			text.createDiv({ cls: "ims-row-name", text: target });
			text.createDiv({ cls: "ims-row-note", text: `in ${file.path}` });
			row.createEl("button", { text: "Open the note" }).addEventListener(
				"click",
				() => void openInNote(this.plugin.app, file, target),
			);
		}
	}

	private renderWeb(report: LibraryReport): void {
		const web = report.web.filter(
			({ file, url }) => !this.query || `${file.path} ${url}`.toLowerCase().includes(this.query),
		);
		this.grid.addClass("is-list");
		this.notice.empty();
		if (!web.length) {
			this.say(EMPTY.web);
			return;
		}
		this.notice.createSpan({
			text: "These vanish if the website removes them. Saving a copy downloads each one from its website.",
		});
		this.notice
			.createEl("button", { text: `Save ${countPictures(web.length)}` })
			.addEventListener("click", () => void this.saveWeb(web));
		for (const picture of web) {
			const row = this.grid.createDiv({ cls: "ims-problem" });
			setIcon(row.createDiv({ cls: "ims-thumb is-missing" }), "globe");
			const text = row.createDiv({ cls: "ims-row-body" });
			text.createDiv({ cls: "ims-row-name", text: picture.url });
			text.createDiv({ cls: "ims-row-note", text: `in ${picture.file.path}` });
			row.createEl("button", { text: "Open the note" }).addEventListener(
				"click",
				() => void openInNote(this.plugin.app, picture.file, picture.url),
			);
			row.createEl("button", { text: "Save a copy" }).addEventListener(
				"click",
				() => void this.saveWeb([picture]),
			);
		}
	}

	private async saveWeb(pictures: LibraryReport["web"]): Promise<void> {
		const progress = new Notice(`Saving ${countPictures(pictures.length)}`, 0);
		await this.act(async () => {
			const { items } = await this.plugin.actions.saveWebPictures(pictures, this.plugin.settings.recipe).done;
			const failed = items.filter(({ status }) => status !== "done");
			const saved = items.length - failed.length;
			if (saved) new Notice(`Saved ${countPictures(saved)} into your vault.`);
			if (failed.length)
				new Notice(failed.map(({ path, detail }) => `${path}\n${detail ?? ""}`).join("\n\n"), 12_000);
		});
		progress.hide();
	}

	// ------------------------------------------------------------ one picture

	private renderSide(): void {
		this.side.empty();
		const picture = this.report?.pictures.find(({ file }) => file.path === this.focused);
		this.parent.toggleClass("has-side", picture !== undefined);
		if (!picture) return;
		const { file, uses } = picture;
		const { app, engine } = this.plugin;
		const close = this.side.createEl("button", {
			cls: "clickable-icon ims-side-close",
			attr: { "aria-label": "Close details" },
		});
		setIcon(close, "x");
		close.addEventListener("click", () => this.focus(file.path));
		const thumb = createThumb(this.side, app, engine, file);
		thumb.addEventListener("click", () => this.plugin.view(file));
		this.side.createDiv({ cls: "ims-side-name", text: file.name });
		const facts = this.side.createDiv({ cls: "ims-row-note", text: formatBytes(file.stat.size) });
		const image = thumb.querySelector("img");
		const measure = () =>
			image?.naturalWidth &&
			facts.setText(`${image.naturalWidth} × ${image.naturalHeight} pixels, ${formatBytes(file.stat.size)}`);
		if (image?.complete) measure();
		else image?.addEventListener("load", measure, { once: true });
		this.side.createDiv({
			cls: "ims-row-note",
			text: file.parent?.isRoot() ? "In the top folder" : `In ${file.parent?.path ?? ""}`,
		});

		const buttons = this.side.createDiv({ cls: "ims-side-buttons" });
		const add = (text: string, action: () => void) =>
			buttons.createEl("button", { text }).addEventListener("click", action);
		add("View", () => this.plugin.view(file));
		add("Edit", () => void this.plugin.edit(file));
		add("Optimize", () => this.plugin.openOptimize([file]));
		add("Rename", () => this.rename([file]));
		add("Copy link", () => void this.copyLinks([file]));

		this.side.createDiv({
			cls: "ims-side-heading",
			text: uses.length ? `Used in ${countNotes(uses.length)}` : "Not used in any note",
		});
		for (const use of uses) {
			const link = this.side.createEl("button", {
				cls: "ims-side-use",
				text: use.file.basename,
				attr: { title: use.file.path },
			});
			link.addEventListener("click", () => void openInNote(app, use.file, file.name));
		}
	}

	// ------------------------------------------------------------ many pictures

	private selection(): TFile[] {
		return (this.report?.pictures ?? []).map(({ file }) => file).filter((file) => this.selected.has(file.path));
	}

	private renderBar(): void {
		this.bar.empty();
		const files = this.selection();
		this.bar.toggleClass("is-open", files.length > 0);
		if (!files.length) return;
		const total = files.reduce((sum, file) => sum + file.stat.size, 0);
		this.bar.createSpan({ text: `${countPictures(files.length)} selected, ${formatBytes(total)}` });
		const add = (text: string, action: () => void, cls = "") =>
			this.bar.createEl("button", { text, cls }).addEventListener("click", action);
		if (this.selected.size < this.shown.length) {
			add("Select all", () => {
				for (const { file } of this.shown) this.selected.add(file.path);
				this.paintSelection();
				this.renderBar();
			});
		}
		add("Clear", () => {
			this.selected.clear();
			this.paintSelection();
			this.renderBar();
		});
		add("Copy links", () => void this.copyLinks(files));
		add("Rename", () => this.rename(files));
		add("Delete", () => void this.remove(files), "mod-warning");
		add("Optimize", () => this.plugin.openOptimize(files), "mod-cta");
	}

	private rename(files: TFile[]): void {
		new RenameModal(this.plugin, files).open();
	}

	private async copyLinks(files: TFile[]): Promise<void> {
		const { app } = this.plugin;
		const links = files.map((file) => `!${app.fileManager.generateMarkdownLink(file, "").replace(/^!/, "")}`);
		await navigator.clipboard.writeText(links.join("\n"));
		new Notice(files.length === 1 ? "Link copied. Paste it into a note." : "Links copied. Paste them into a note.");
	}

	private async remove(files: TFile[]): Promise<void> {
		const used = new Set((this.report?.pictures ?? []).flatMap(({ file, uses }) => (uses.length ? [file] : [])));
		const unused = files.filter((file) => !used.has(file));
		const staying = files.length - unused.length;
		if (!unused.length) {
			new Notice(
				staying === 1
					? "A note still uses this picture. Take it out of the note first."
					: "Notes still use these pictures. Take them out of the notes first.",
			);
			return;
		}
		const { originals } = this.plugin.settings;
		const sure = await confirm(this.plugin.app, {
			title: `Delete ${countPictures(unused.length)}?`,
			detail: [
				staying
					? `${countPictures(staying)} will stay because notes still use ${staying === 1 ? "it" : "them"}.`
					: "No note uses them.",
				originals.keep === "never"
					? "Originals are not kept, so this deletes them the way Obsidian is set to delete files."
					: originals.keep === "days"
						? `You can put them back from History for ${originals.days} days. After that they are gone.`
						: "You can put them back from History.",
			].join(" "),
			action: "Delete",
			destructive: true,
		});
		if (!sure) return;
		await this.act(() => this.plugin.actions.remove(unused));
	}

	private async act(action: () => Promise<unknown>): Promise<void> {
		try {
			await action();
			this.selected.clear();
			await this.scan();
		} catch (error) {
			new Notice(errorText(error), 10_000);
		}
	}
}
