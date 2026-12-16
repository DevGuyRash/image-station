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
export type Task =
	| { op: "inspect"; bytes: ArrayBuffer; name: string }
	| { op: "optimize"; bytes: ArrayBuffer; name: string; recipe: Recipe }
	| { op: "preview"; bytes: ArrayBuffer; name: string; edge: number }
	| { op: "copyAs"; pictures: { bytes: ArrayBuffer; name: string }[]; format: CopyFormat }
	| { op: "encode"; pixels: ImageData; format: StillFormat; quality: number | null }
	| Retouch;
/** The editor's work. Somebody is watching, so it gets a worker of its own. */
export type Retouch =
	| { op: "develop"; pixels: ImageData; development: Development }
	| { op: "suggestTone"; pixels: ImageData }
	| { op: "cutOut"; pixels: ImageData; cuts: Cut[] }
	| { op: "contentBox"; pixels: ImageData };
export type Result = PictureInfo | OptimizeOutcome | Blob | Bytes | ImageData | Tone | PixelBox;

// Some WebViews only expose a canvas on the document. SVG also needs an image element.
export type Render =
	| { op: "read"; blob: Blob; colorSpace?: PredefinedColorSpace; width?: number; height?: number }
	| { op: "write"; pixels: ImageData; type: string; quality: number }
	| { op: "scale"; pixels: ImageData; width: number; height: number };
export type Reply = { result: Result } | { error: string } | { render: Render };

export function dimensions(width: number, height: number, mobile: boolean) {
	if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
		throw new Error("This picture has an invalid size.");
	if (width > 16383 || height > 16383 || width * height > (mobile ? 8 : 24) * 1e6)
		throw new Error("This picture is too large to open safely. Try a smaller copy.");
}
