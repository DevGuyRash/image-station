import type {
	CopyFormat,
	Cut,
	Development,
	OptimizeOutcome,
	PictureInfo,
	PixelBox,
	Recipe,
	StillFormat,
	Tone,
} from "../contracts";

export type Bytes = Uint8Array<ArrayBuffer>;
export interface Picture {
	bytes: ArrayBuffer;
	name: string;
}
export type Task =
	| { op: "inspect"; bytes: ArrayBuffer; name: string }
	| { op: "optimize"; bytes: ArrayBuffer; name: string; recipe: Recipe }
	| { op: "preview"; bytes: ArrayBuffer; name: string; edge: number }
	| { op: "copyAs"; count: number; format: CopyFormat }
	| { op: "encode"; pixels: ImageData; format: StillFormat; quality: number | null }
	| Retouch;
/** The editor's work. Somebody is watching, so it gets a worker of its own. */
export type Retouch =
	| { op: "develop"; pixels: ImageData; development: Development }
	| { op: "suggestTone"; pixels: ImageData }
	| { op: "cutOut"; pixels: ImageData; cuts: Cut[] }
	| { op: "contentBox"; pixels: ImageData };
export type Result = PictureInfo | OptimizeOutcome | Blob | Bytes | ImageData | Tone | PixelBox;

// Workers ask for one picture at a time. SVG and some WebViews also
// need a canvas or image element on the document.
export type ResponseData = ImageData | Blob | Picture;
export type WorkerRequest =
	| { op: "page"; index: number }
	| { op: "read"; blob: Blob; colorSpace?: PredefinedColorSpace; width?: number; height?: number }
	| { op: "write"; pixels: ImageData; type: string; quality: number };
export type Reply =
	| { candidate: Extract<OptimizeOutcome, { status: "optimized" }> }
	| { result: Result }
	| { error: string }
	| { request: WorkerRequest };

/** Enough for the 24 megapixel photos of a phone, which are really 24.5, and for 26 megapixel cameras. */
const MAX_PIXELS = 26e6;

export function dimensions(width: number, height: number) {
	if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
		throw new Error("This picture has an invalid size.");
	if (width > 16383 || height > 16383 || width * height > MAX_PIXELS)
		throw new Error("This picture is too large to open safely. Try a smaller copy.");
}
