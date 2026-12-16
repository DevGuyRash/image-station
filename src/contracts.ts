/**
 * The seams between the parts of Image Station. `engine` turns bytes into better bytes and knows nothing about
 * vaults; `vault` applies results to files and notes and can undo them; `display` decides how big pictures look.
 * `ui` only talks to these interfaces.
 */
import type { TFile } from "obsidian";

// ---------------------------------------------------------------- engine

/** Types one still picture can be saved as and edited in. */
export type StillFormat = "webp" | "avif" | "jpeg" | "png";
/** Types a picture can become. Notes show every one of them. */
export type OutputFormat = StillFormat | "gif" | "svg";
/** Types Obsidian does not show in a note, or that hold no picture of their own. Only made as a separate copy. */
export type CopyFormat = "pdf" | "tiff" | "ico" | "bmp" | "jxl";
/** Types that only the Rust readers know. */
export type RareKind = "tiff" | "jxl" | "psd" | "tga" | "qoi" | "pnm" | "jp2" | "hdr" | "exr";
export type PictureKind = OutputFormat | "bmp" | "ico" | "heic" | RareKind;

/** How far lossy compression may go before the visual check rejects it. */
export type Fidelity = "highest" | "balanced" | "smallest";

/**
 * every-pixel: nothing may change. A JPEG can be packed better without touching its pixels, but nothing else can become
 *              a JPEG this way, and AVIF and GIF cannot offer it
 * a fidelity:  as small as possible while it still passes the visual check; for SVG, how closely shapes are traced
 * number:      exactly `quality`, with no check; only for one chosen lossy type
 * size:        the best looking file of at most `targetBytes`, scaled down only when quality alone cannot reach it
 */
export type Detail = "every-pixel" | Fidelity | "number" | "size";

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
	/** Used by the `size` detail only. */
	targetBytes: number;
	/** thorough: try more ways and search harder. Several times slower, never larger. */
	effort: "normal" | "thorough";
	/**
	 * Used with a chosen type only: turns SVG drawings into it too, and files another app can still take apart, such
	 * as Excalidraw pictures and layered Photoshop documents. Otherwise they are left as they are.
	 */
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
	/**
	 * A picture any Obsidian version can display, no larger than maxEdge. For types it cannot show, such as HEIC, TIFF
	 * and JPEG XL, and for the clipboard. A small SVG drawing is enlarged, because it is sharp at any size.
	 */
	preview(bytes: ArrayBuffer, name: string, maxEdge: number, options?: EngineCallOptions): Promise<Blob>;
	/** Pixels from the editor canvas, as small as that quality allows. A null quality keeps every pixel. */
	encode(
		pixels: ImageData,
		format: StillFormat,
		quality: number | null,
		options?: EngineCallOptions,
	): Promise<Uint8Array<ArrayBuffer>>;
	/** A new file in a type that cannot replace the picture. PDF takes several pictures, one to a page. */
	copyAs(
		pictures: { bytes: ArrayBuffer; name: string }[],
		format: CopyFormat,
		options?: EngineCallOptions,
	): Promise<Uint8Array<ArrayBuffer>>;

	// The editor's pixel work. These never wait behind optimizing, and take the pixels handed to them.

	/** Light, color and hidden areas, applied to pixels that may be a smaller view of the picture. */
	develop(pixels: ImageData, development: Development, options?: EngineCallOptions): Promise<ImageData>;
	/** Light and color that would bring out what is in the picture. */
	suggestTone(pixels: ImageData, options?: EngineCallOptions): Promise<Tone>;
	/** Makes the areas around some points clear, with soft edges. */
	cutOut(pixels: ImageData, cuts: Cut[], options?: EngineCallOptions): Promise<ImageData>;
	/** The part inside an even border, or the whole picture when there is none. */
	contentBox(pixels: ImageData, options?: EngineCallOptions): Promise<PixelBox>;

	/** Pictures that can usefully be submitted at once. */
	readonly concurrency: number;
	dispose(): void;
}

export interface PixelBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Each from -100 to 100 unless noted; 0 leaves the picture alone. */
export interface Tone {
	brightness: number;
	contrast: number;
	/** Bright parts only: negative brings detail back, positive brightens. */
	highlights: number;
	/** Dark parts only: positive opens them up. */
	shadows: number;
	/** -100 is black and white. */
	saturation: number;
	/** Negative is bluer, positive more orange. */
	warmth: number;
	/** Negative is greener, positive more pink. */
	tint: number;
	/** Negative softens, positive sharpens. */
	sharpness: number;
	/** 0 to 100: brown like an old photo. */
	sepia: number;
	/** Swaps light and dark, colors included. */
	invert: boolean;
}

/** An area made unreadable at a glance. Not for secrets: what is underneath can sometimes be worked out. */
export interface HiddenArea extends PixelBox {
	how: "blur" | "pixelate";
}

export interface Development {
	tone: Tone;
	/** In pixels of the picture handed over. */
	hidden: HiddenArea[];
	/** How large the pixels are compared with the full picture, so that a small view looks like what gets saved. */
	scale: number;
}

export interface Cut {
	x: number;
	y: number;
	/** 0 to 100: how far a color may be from the one at the point. */
	tolerance: number;
	/** Only the area touching the point, or every place in the picture with that color. */
	connected: boolean;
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
	/** Saves a copy in another type next to the first picture. The pictures themselves do not change. */
	copyAs(files: TFile[], format: CopyFormat): Promise<TFile>;
	/** Downloads pictures linked from the web and points the notes at the local copies. */
	saveWebPictures(pictures: WebPicture[], recipe: Recipe | null): Job;
	/** Downloads a picture without saving it anywhere. */
	readWebPicture(url: string): Promise<IncomingPicture>;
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
