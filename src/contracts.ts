/**
 * The seams between the parts of Image Station. `engine` turns bytes into better bytes and knows nothing about
 * vaults; `vault` applies results to files and notes and can undo them; `display` decides how big pictures look.
 * `ui` only talks to these interfaces.
 */
import type { TFile } from "obsidian";

// ---------------------------------------------------------------- engine

export type OutputFormat = "webp" | "avif" | "jpeg" | "png";
export type PictureKind = OutputFormat | "gif" | "svg" | "bmp" | "ico" | "tiff" | "heic";

/** How far lossy compression may go before the visual check rejects it. */
export type Fidelity = "highest" | "balanced" | "smallest";

/**
 * every-pixel: nothing may change, so JPEG and AVIF cannot offer it
 * a fidelity:  as small as possible while it still passes the visual check
 * number:      exactly `quality`, with no check; only for one chosen lossy type
 */
export type Detail = "every-pixel" | Fidelity | "number";

export interface Recipe {
	/**
	 * smart: try several types and keep the smallest result (the default)
	 * keep:  stay the type it is, so no link has to change
	 * a type: become that type, even when that makes the file larger
	 */
	type: "smart" | "keep" | OutputFormat;
	detail: Detail;
	/** 1 to 100. Used by the `number` detail only. */
	quality: number;
	/** Used with a chosen type only: turns SVG drawings into it too. Otherwise they are left as they are. */
	drawings: boolean;
	/** Longest side in pixels; larger pictures are scaled down. Null keeps every pixel. Never applies to SVG. */
	maxEdge: number | null;
	/**
	 * Keep camera details, capture date and location where the output type can hold them. When off they are removed
	 * even from a picture that cannot be made smaller; `after.hasMetadata` says whether any are left.
	 */
	keepMetadata: boolean;
	/** CSS hex colour placed behind transparent areas when the output is JPEG. */
	matte: string;
	/** Unless the type changes to a chosen one, a result saving less than this percentage leaves the original alone. */
	minSavingPercent: number;
}

export interface PictureInfo {
	kind: PictureKind;
	/** As displayed, after applying the EXIF orientation. SVG uses its viewBox or declared size; 0 when unknown. */
	width: number;
	height: number;
	animated: boolean;
	/** Whether any pixel is actually transparent; null when it was not checked. */
	transparent: boolean | null;
	/** Whether the file carries camera or location details. */
	hasMetadata: boolean;
}

export type UnchangedReason = "already-small" | "animation" | "drawing" | "editable" | "unsupported";

export type OptimizeOutcome =
	| {
			status: "optimized";
			bytes: Uint8Array<ArrayBuffer>;
			/** Type of `bytes`. SVG stays SVG unless `drawings` asked for a picture. */
			kind: PictureKind;
			/** File extension without the dot. */
			extension: string;
			before: PictureInfo;
			after: PictureInfo;
			/** 0 to 1 perceptual similarity to the original at output size; null when it does not apply. */
			similarity: number | null;
			/** Plain description of what won, such as "AVIF" or "WebP, every pixel kept". */
			technique: string;
	  }
	| { status: "unchanged"; reason: UnchangedReason; before: PictureInfo };

export interface EngineCallOptions {
	signal?: AbortSignal;
}

/** Runs off the main thread. Rejects with a PictureError for files it cannot read and an AbortError on cancel. */
export interface PictureEngine {
	inspect(bytes: ArrayBuffer, name: string, options?: EngineCallOptions): Promise<PictureInfo>;
	optimize(bytes: ArrayBuffer, name: string, recipe: Recipe, options?: EngineCallOptions): Promise<OptimizeOutcome>;
	/** A picture any Obsidian version can display, no larger than maxEdge. For HEIC and TIFF, which it cannot show. */
	preview(bytes: ArrayBuffer, name: string, maxEdge: number, options?: EngineCallOptions): Promise<Blob>;
	/** Pixels from the editor canvas, encoded to the given kind. */
	encode(
		pixels: ImageData,
		format: OutputFormat,
		quality: number,
		options?: EngineCallOptions,
	): Promise<Uint8Array<ArrayBuffer>>;
	/** Pictures that can usefully be submitted at once. */
	readonly concurrency: number;
	dispose(): void;
}

/** `message` is shown to people: a plain sentence saying what is wrong with the file. */
export class PictureError extends Error {
	override name = "PictureError";
}

// ---------------------------------------------------------------- vault

export interface PictureUse {
	/** The note or canvas containing the link. */
	file: TFile;
	count: number;
}

export interface LibraryPicture {
	file: TFile;
	/** Notes and canvases that link to it. */
	uses: PictureUse[];
}

export interface MissingPicture {
	file: TFile;
	/** The link target as written, such as "diagram.png". */
	target: string;
}

export interface WebPicture {
	file: TFile;
	url: string;
}

export interface LibraryReport {
	pictures: LibraryPicture[];
	missing: MissingPicture[];
	web: WebPicture[];
}

export interface Library {
	/** Every picture in the vault and where it is used. Cached per file; cheap to call again. */
	scan(signal?: AbortSignal): Promise<LibraryReport>;
	/** Pictures linked from one note, in order of first appearance. */
	picturesIn(note: TFile): Promise<TFile[]>;
	/** Pictures in a folder ("" or "/" is the whole vault). */
	picturesUnder(folder: string, recursive: boolean): TFile[];
	/** Groups of two or more files with identical bytes. */
	duplicates(pictures: TFile[], signal?: AbortSignal): Promise<TFile[][]>;
	isPicture(file: TFile): boolean;
}

/** `ready` pictures are compressed and wait to be saved together, so every note changes once. */
export type JobItemStatus = "waiting" | "working" | "ready" | "done" | "unchanged" | "failed" | "cancelled";

export interface JobItem {
	/** Where the picture is. For one that is not in the vault yet, the name or web address it was given. */
	path: string;
	status: JobItemStatus;
	sizeBefore: number;
	/** Set once ready. */
	sizeAfter?: number;
	/** Set once done; differs from `path` when the type changed. */
	newPath?: string;
	/** Plain sentence for `unchanged` and `failed`, or the winning technique for `ready` and `done`. */
	detail?: string;
}

export interface JobProgress {
	items: readonly JobItem[];
	finished: boolean;
	/** Set once finished, when anything in the vault changed. */
	runId: string | null;
	/** Notes whose links were updated. */
	notesUpdated: number;
}

export interface Job {
	readonly progress: JobProgress;
	/** Called on every change; returns an unsubscribe function. */
	onChange(listener: (progress: JobProgress) => void): () => void;
	/** Starts no further picture, saves the ones that are ready, and leaves every link working. */
	cancel(): void;
	/** Resolves when all work, including link updates, has stopped. Never rejects for a single bad picture. */
	readonly done: Promise<JobProgress>;
}

/** Applies to changes made from now on. What is already stored keeps the time it was promised. */
export type OriginalsPolicy = { keep: "days"; days: number } | { keep: "forever" } | { keep: "never" };

export type RunAction = "optimize" | "edit" | "rename" | "add" | "merge" | "delete" | "download";

export interface RunItem {
	id: string;
	originalPath: string;
	/** Where the picture is now, also after someone moves it in Obsidian; null when the run removed it. */
	currentPath: string | null;
	sizeBefore: number;
	sizeAfter: number;
	technique: string;
	restored: boolean;
	/** False once the stored original has been cleared; such an item cannot be put back. */
	hasOriginal: boolean;
}

export interface Run {
	id: string;
	action: RunAction;
	/** Epoch milliseconds. */
	startedAt: number;
	items: RunItem[];
	notesUpdated: number;
	/** When its originals are deleted, in epoch milliseconds; null keeps them until they are cleared. */
	keptUntil: number | null;
}

export interface RestoreResult {
	restored: number;
	/** Pictures left alone, each with a plain reason, such as having been edited since. */
	skipped: { path: string; reason: string }[];
}

export interface History {
	/** Newest first. */
	runs(): Promise<Run[]>;
	/** Puts pictures and the links to them back. Omit itemIds for the whole run. */
	restore(runId: string, itemIds?: string[]): Promise<RestoreResult>;
	/** The stored original, for before/after comparison; null once cleared. */
	readOriginal(runId: string, itemId: string): Promise<ArrayBuffer | null>;
	/** Bytes used by stored originals. */
	storedBytes(): Promise<number>;
	/** Deletes every stored earlier version of the picture that is now at `path`. */
	forget(path: string): Promise<void>;
	/** Deletes every stored original. The list of runs stays. */
	clearOriginals(): Promise<void>;
	/** Deletes originals whose time is up. */
	prune(): Promise<void>;
	onChange(listener: () => void): () => void;
}

export interface IncomingPicture {
	name: string;
	/** Read only when its turn comes, so a large folder of photos never has to fit in memory. */
	bytes: Blob;
}

export interface RenamePlanItem {
	file: TFile;
	newPath: string;
}

/** One recipe for all, or a way to look up each picture's own. Read once, when the work is handed over. */
export type RecipeFor<T> = Recipe | ((picture: T) => Recipe);

/** What optimizing would do. `detail` is a plain sentence saying why nothing would change. */
export type Trial = Extract<OptimizeOutcome, { status: "optimized" }> | { status: "unchanged"; detail: string };

/** Every operation that changes the vault. Each one records a run that History can put back. */
export interface PictureActions {
	/** Optimizes one picture without saving anything, exactly as `optimize` or `add` would. */
	tryOut(picture: TFile | IncomingPicture, recipe: Recipe, options?: EngineCallOptions): Promise<Trial>;
	optimize(files: TFile[], recipe: RecipeFor<TFile>): Job;
	/** Saves new pictures, optimized, into `folder`, or where Obsidian puts attachments of `sourcePath` when null. Items keep the order given. */
	add(
		pictures: IncomingPicture[],
		recipe: RecipeFor<IncomingPicture> | null,
		where: { folder: string | null; sourcePath: string },
	): Job;
	/**
	 * Writes edited bytes. `extension` may differ from the file's; `asCopy` leaves the original in place. Without
	 * `asCopy` it refuses when the picture no longer holds `opened`, the bytes the edit started from.
	 */
	saveEdit(file: TFile, bytes: ArrayBuffer, extension: string, asCopy: boolean, opened: ArrayBuffer): Promise<TFile>;
	/** Expands a naming pattern; see docs/naming.md for the tokens. Resolves clashes inside the plan. */
	planRename(files: TFile[], pattern: string): Promise<RenamePlanItem[]>;
	rename(plan: RenamePlanItem[]): Promise<Run>;
	/** Points every link at `keep`, then removes the others. */
	mergeDuplicates(keep: TFile, others: TFile[]): Promise<Run>;
	remove(files: TFile[]): Promise<Run>;
	/** Downloads pictures linked from the web and points the notes at the local copies. */
	saveWebPictures(pictures: WebPicture[], recipe: Recipe | null): Job;
}

// ---------------------------------------------------------------- display

/** For heights, % means % of the window height. For widths, % means % of the note's text width. */
export type SizeUnit = "px" | "%" | "vh" | "vw" | "vmin" | "vmax" | "em" | "rem";

export interface SizeValue {
	value: number;
	unit: SizeUnit;
}

export type Align = "left" | "center" | "right";

export interface PictureSize {
	width?: SizeValue;
	height?: SizeValue;
	align?: Align;
}

/** limit: shrink bigger pictures only. exact: also enlarge smaller ones. Shapes are never stretched. */
export type SizeFit = "limit" | "exact";

export interface SizeRule {
	id: string;
	enabled: boolean;
	/** Vault folder; "" is the whole vault. */
	folder: string;
	recursive: boolean;
	/** Pictures kept in the folder, or pictures shown by notes in the folder. */
	reach: "stored" | "shown";
	size: PictureSize;
	fit: SizeFit;
}

export interface PictureLink {
	note: TFile;
	/** The embed element in the document. */
	element: HTMLElement;
	/** The picture shown, or null when it is on the web or missing. */
	file: TFile | null;
}

export type SizeSource = "link" | "note" | "rule" | "none";

export interface SizeExplanation {
	size: PictureSize;
	/** Where the width and height come from, or the place when neither is set. */
	source: SizeSource;
	alignSource: SizeSource;
	rule?: SizeRule;
}

/**
 * Precedence, per property (width and height together, align on its own):
 * the link itself, then the note's `image-size` property, then the most specific enabled rule
 * (deeper folder first; at equal depth "stored" beats "shown"; then the later rule).
 */
export interface Display {
	/** Call after settings change; repaints every open note. */
	refresh(): void;
	/**
	 * Pictures in a rule's reach: those it sizes or places somewhere, and those that follow something closer instead.
	 * A rule that is turned off is judged as if it were on.
	 */
	reachOf(rule: SizeRule): Promise<{ changed: TFile[]; kept: TFile[] }>;
	/** The size in force for a picture on screen and where it comes from. */
	explain(element: HTMLElement): SizeExplanation;
	/** The embed element for something inside or around it, or null. */
	findPicture(target: EventTarget | null): PictureLink | null;
	/** Rewrites the size in the link that produced this element. Null removes it. Keeps captions. */
	setLinkSize(link: PictureLink, size: PictureSize | null): Promise<void>;
	/** Shows a size without saving it; null ends the preview. What it leaves out stays as the note or folder has it. */
	preview(element: HTMLElement, size: PictureSize | null): void;
	dispose(): void;
}

// ---------------------------------------------------------------- settings

export interface ImageStationSettings {
	schema: 1;
	recipe: Recipe;
	originals: OriginalsPolicy;
	/** Optimize pictures as they are pasted or dropped into a note. */
	optimizeOnAdd: boolean;
	/** Name pattern for pasted or dropped pictures; empty keeps Obsidian's name. */
	addNamePattern: string;
	/** Folders never touched by folder or vault runs and hidden from the library. */
	ignoredFolders: string[];
	sizeRules: SizeRule[];
	/** Show link text as a caption under pictures. */
	captions: boolean;
}

/** Live view of the settings; parts read it at use time rather than copying it. */
export type SettingsSource = () => Readonly<ImageStationSettings>;
