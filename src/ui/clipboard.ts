import { Notice, TFile } from "obsidian";
import { canvasHolds, release } from "../canvas";
import type ImageStation from "../main";
import { errorText } from "./format";

/** Larger than any picture the engine opens, so nothing is scaled down. */
const FULL_SIZE = 16_384;

/**
 * Puts a picture on the clipboard and says how that went. PNG is the one type every app takes. It is handed over as a
 * promise, because a phone only allows this right after a tap.
 */
export async function copyToClipboard(png: Promise<Blob>): Promise<void> {
	const working = new Notice("Copying the picture", 0);
	try {
		try {
			await activeWindow.navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
		} catch {
			// When there is no picture to copy, its own reason says more than the clipboard's.
			await png;
			throw new Error("The picture could not be put on the clipboard. Click in Obsidian and try again.");
		}
		new Notice("Copied. Paste it wherever you need it.");
	} catch (error) {
		new Notice(errorText(error), 10_000);
	} finally {
		working.hide();
	}
}

/** Copies all of a picture in the vault, or one on screen that comes from elsewhere. One that moves stands still after. */
export const copyPicture = (plugin: ImageStation, from: TFile | HTMLImageElement): Promise<void> =>
	copyToClipboard(pictureAsPng(plugin, from));

async function pictureAsPng({ app, engine, actions }: ImageStation, from: TFile | HTMLImageElement) {
	if (from instanceof TFile) return engine.preview(await app.vault.readBinary(from), from.name, FULL_SIZE);
	const address = from.currentSrc;
	if (/^https?:/.test(address) && new URL(address).origin !== from.win.location.origin) {
		const { name, bytes } = await actions.readWebPicture(address);
		return engine.preview(await bytes.arrayBuffer(), name, FULL_SIZE);
	}
	const canvas = createEl("canvas", { attr: { width: from.naturalWidth, height: from.naturalHeight } });
	try {
		const context = canvas.getContext("2d");
		if (!context || !canvasHolds(context)) throw new Error(TOO_LARGE);
		context.drawImage(from, 0, 0, canvas.width, canvas.height);
		return await canvasAsPng(canvas);
	} catch (error) {
		if (error instanceof DOMException)
			throw new Error("The app that shows this picture does not let others copy it.", { cause: error });
		throw error;
	} finally {
		release(canvas);
	}
}

const TOO_LARGE = "This picture is too large to copy on this device.";

export function canvasAsPng(canvas: HTMLCanvasElement): Promise<Blob> {
	return new Promise((resolve, reject) =>
		canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(TOO_LARGE))), "image/png"),
	);
}
