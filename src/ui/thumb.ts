import { setIcon, type App, type TFile } from "obsidian";
import type { PictureEngine } from "../contracts";

/** Types no Obsidian version can draw; these need a converted preview. */
const UNDRAWABLE = new Set("heic heif tif tiff jxl psd tga qoi pbm pgm ppm pnm jp2 j2k hdr exr".split(" "));

export function isDrawable(extension: string): boolean {
	return !UNDRAWABLE.has(extension.toLowerCase());
}

/** URL for showing a vault picture. The caller revokes it when `temporary` is set. */
export async function pictureUrl(
	app: App,
	engine: PictureEngine,
	file: TFile,
	maxEdge: number,
): Promise<{ url: string; temporary: boolean }> {
	if (isDrawable(file.extension)) return { url: app.vault.getResourcePath(file), temporary: false };
	const blob = await engine.preview(await app.vault.readBinary(file), file.name, maxEdge);
	return { url: URL.createObjectURL(blob), temporary: true };
}

/** A small picture that loads when scrolled into view and shows an icon if it cannot be drawn. */
export function createThumb(parent: HTMLElement, app: App, engine: PictureEngine, file: TFile): HTMLElement {
	const frame = parent.createDiv({ cls: "ims-thumb" });
	const fail = () => {
		frame.empty();
		frame.addClass("is-missing");
		setIcon(frame, "image-off");
	};
	const show = (url: string, done?: () => void) => {
		const image = frame.createEl("img", {
			attr: { loading: "lazy", decoding: "async", alt: "", draggable: "false" },
		});
		image.addEventListener("load", () => done?.(), { once: true });
		image.addEventListener("error", () => (done?.(), fail()), { once: true });
		image.src = url;
	};
	if (isDrawable(file.extension)) show(app.vault.getResourcePath(file));
	else {
		const observer = new IntersectionObserver((entries) => {
			if (!entries.some((entry) => entry.isIntersecting)) return;
			observer.disconnect();
			pictureUrl(app, engine, file, 320).then(({ url }) => show(url, () => URL.revokeObjectURL(url)), fail);
		});
		observer.observe(frame);
	}
	return frame;
}
