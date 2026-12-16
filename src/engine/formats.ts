import * as formats from "../../wasm/formats.js";
import binary from "../../wasm/formats.wasm";
import type { CopyFormat } from "../contracts";
import type { Header } from "./container";
import type { Bytes } from "./protocol";
import { lazy } from "./wasm";

export const load = lazy(formats, binary);

/** A page of a copy: its pixels, and the file itself for types that can hold it as it is. */
export interface Page {
	pixels: ImageData;
	bytes: Bytes;
	header: Header;
}

export function readRare(_bytes: Bytes, _header: Header, _mobile: boolean): Promise<ImageData> {
	throw new Error("This file is not a recognized picture. Try a different file.");
}

export function copyAs(_pages: Page[], _format: CopyFormat): Promise<Bytes> {
	throw new Error("This device cannot save that kind of picture.");
}

/** Shapes traced from pixels, as an SVG. Null when the picture has too much going on to be worth tracing. */
export function trace(_pixels: ImageData, _closeness: "highest" | "balanced" | "smallest"): Promise<Bytes | null> {
	return Promise.resolve(null);
}
