import type { OutputFormat, Recipe, PictureInfo, OptimizeOutcome } from "../contracts";

export type Bytes = Uint8Array<ArrayBuffer>;
export type Task =
	| { op: "inspect"; bytes: ArrayBuffer }
	| { op: "optimize"; bytes: ArrayBuffer; recipe: Recipe }
	| { op: "preview"; bytes: ArrayBuffer; edge: number }
	| { op: "encode"; pixels: ImageData; format: OutputFormat; quality: number };
export type Result = PictureInfo | OptimizeOutcome | Blob | Bytes;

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
