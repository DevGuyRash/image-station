import type { PictureSize, SizeFit, SizeValue } from "../contracts";

/**
 * Puts a size, an alignment and a caption on one picture or video, and takes them off again. Repeating a call with
 * the same arguments changes nothing in the page, so it is safe to call from a MutationObserver.
 *
 * Reading view puts the picture straight into the text, so the picture carries its own width. Live preview wraps it in
 * shrink-wrapped elements that hold the resize corner; a percentage on the picture would then refer to its own width,
 * so the outermost of those that still hugs the picture carries the width instead.
 */

const MEDIA = "image-station-media";
/** The element hugging the picture, when there is one. */
const HUG = "image-station-hug";
/** Elements around a captioned or aligned picture that take the full line. */
const LINE = "image-station-line";
const ALIGNED = "image-station-aligned";
const SIZED = "image-station-sized";
const EXACT = "image-station-exact";
/** Enlarging to a height while the file's shape, and so the width, is still unknown. */
const PENDING = "image-station-pending";
const CAPTION = "image-station-caption";
const ALIGN = { left: "image-station-left", center: "image-station-center", right: "image-station-right" } as const;
const OWN_CLASSES = [MEDIA, HUG, LINE, ALIGNED, SIZED, EXACT, PENDING, ...Object.values(ALIGN)];
const WIDTH = "--image-station-width";
const HEIGHT = "--image-station-height";

/** The Image Captions plugin's elements. */
const OTHER_FIGURE = "figure.image-captions-figure";
const OTHER_CAPTION = "figcaption.image-captions-caption";

interface Painted {
	args: [size: PictureSize, fit: SizeFit, caption: string, showCaption: boolean];
	embed: HTMLElement | null;
	caption: HTMLElement | null;
	/** Everything carrying our classes. */
	styled: HTMLElement[];
}

const painted = new WeakMap<HTMLElement, Painted>();
const replacedAlts = new WeakMap<Element, { original: string; shown: string }>();

export function paint(
	media: HTMLElement,
	size: PictureSize,
	fit: SizeFit,
	caption: string,
	showCaption: boolean,
): void {
	const before = painted.get(media);
	// Not .internal-embed: that would also match the embedded note around a web picture.
	const embed = media.closest<HTMLElement>(".image-embed, .video-embed");
	const wrapper = media.closest<HTMLElement>(".image-wrapper");
	const figure = media.closest<HTMLElement>(OTHER_FIGURE);
	const content = wrapper ?? media;

	cleanAlts(media, embed, figure, caption);
	const otherCaption = figure?.querySelector<HTMLElement>(OTHER_CAPTION) ?? null;
	const ownCaption = placeCaption(
		content,
		before?.caption ?? embed?.querySelector<HTMLElement>(`.${CAPTION}`) ?? null,
		showCaption && !otherCaption ? caption : "",
	);

	const sized = size.width !== undefined || size.height !== undefined;
	const needsShape = fit === "exact" && size.height !== undefined;
	const shape = needsShape ? shapeOf(media) : null;
	const sizeClasses = sized ? [SIZED] : [];
	if (sized && fit === "exact") sizeClasses.push(needsShape && shape === null ? PENDING : EXACT);
	const alignClasses = size.align ? [ALIGNED, ALIGN[size.align]] : [];

	const classes = new Map<HTMLElement, string[]>();
	let box = media;
	if (wrapper) box = embed && !figure && !ownCaption ? embed : wrapper;
	if (sized || size.align || ownCaption) {
		classes.set(media, [MEDIA, ...sizeClasses]);
		classes.set(box, [box === media ? MEDIA : HUG, ...sizeClasses, ...alignClasses]);
		if (figure) classes.set(figure, [LINE]);
	}
	// An unaligned picture without a caption stays in its line of text.
	if (embed && embed !== box && (size.align || ownCaption || (sized && figure))) classes.set(embed, [LINE]);
	for (const element of [ownCaption, otherCaption]) if (element) classes.set(element, alignClasses);

	for (const element of new Set([...(before?.styled ?? []), ...classes.keys()])) {
		setClasses(element, classes.get(element) ?? []);
		const carriesSize = sized && element === box;
		setProperty(element, WIDTH, carriesSize ? widthLimit(size, shape) : "");
		setProperty(element, HEIGHT, carriesSize && size.height ? cssLength(size.height, "vh") : "");
		dropEmptyAttributes(element);
	}
	painted.set(media, {
		args: [size, fit, caption, showCaption],
		embed,
		caption: ownCaption,
		styled: [...classes.keys()],
	});

	// Known once the file's header is read, and again if the picture is swapped.
	for (const event of ["load", "loadedmetadata"]) {
		if (needsShape) media.addEventListener(event, repaint);
		else media.removeEventListener(event, repaint);
	}
}

/** Removes everything `paint` added, also when the picture has been moved since. */
export function clear(media: HTMLElement): void {
	const state = painted.get(media);
	if (!state) return;
	painted.delete(media);
	media.removeEventListener("load", repaint);
	media.removeEventListener("loadedmetadata", repaint);
	state.caption?.remove();
	for (const element of state.styled) {
		setClasses(element, []);
		setProperty(element, WIDTH, "");
		setProperty(element, HEIGHT, "");
		dropEmptyAttributes(element);
	}
	restoreAlt(media);
	if (state.embed) restoreAlt(state.embed);
}

/** The alt text as Obsidian wrote it, sizes included, for an embed or picture whose alt `paint` may have cleaned. */
export function writtenAlt(element: Element): string | null {
	const current = element.getAttribute("alt");
	const replaced = replacedAlts.get(element);
	return replaced && replaced.shown === current ? replaced.original : current;
}

function repaint(event: Event): void {
	const media = event.currentTarget as HTMLElement;
	const state = painted.get(media);
	if (state) paint(media, ...state.args);
}

// ---------------------------------------------------------------- size

/** The largest width allowed. With a known shape, a height limits the width too. */
function widthLimit({ width, height }: PictureSize, shape: number | null): string {
	const limits = ["100%"];
	if (width) limits.push(cssLength(width, "%"));
	if (height && shape !== null) limits.push(`calc(${cssLength(height, "vh")} * ${shape})`);
	return `min(${limits.join(", ")})`;
}

function cssLength({ value, unit }: SizeValue, percent: "%" | "vh"): string {
	return `${value}${unit === "%" ? percent : unit}`;
}

/** Width divided by height, or null until the browser knows it. */
function shapeOf(media: HTMLElement): number | null {
	const [width, height] =
		media.tagName === "VIDEO"
			? [(media as HTMLVideoElement).videoWidth, (media as HTMLVideoElement).videoHeight]
			: [(media as HTMLImageElement).naturalWidth, (media as HTMLImageElement).naturalHeight];
	return width > 0 && height > 0 ? Number((width / height).toFixed(5)) : null;
}

// ---------------------------------------------------------------- captions

function placeCaption(content: HTMLElement, existing: HTMLElement | null, text: string): HTMLElement | null {
	if (!text) {
		existing?.remove();
		return null;
	}
	// Screen readers already get the same words from the picture's alt text.
	const element = existing ?? createSpan({ cls: CAPTION, attr: { "aria-hidden": "true" } });
	if (element.textContent !== text) element.textContent = text;
	if (content.nextSibling !== element) content.after(element);
	return element;
}

/**
 * Takes sizes out of the alt text, which is where Image Captions reads its captions from. It works for either load
 * order: a caption it has already drawn from the old text is dropped or replaced.
 */
function cleanAlts(media: HTMLElement, embed: HTMLElement | null, figure: HTMLElement | null, caption: string): void {
	// The same test Image Captions uses to choose between the embed's alt and the picture's.
	const fromEmbed = embed !== null && (embed.hasAttribute("src") || embed.hasAttribute("alt"));
	const source = fromEmbed ? embed : media;
	const changed = cleanAlt(source, caption, "");
	// Inside an embed the picture's alt is only for screen readers, so a file name beats nothing.
	if (fromEmbed) cleanAlt(media, caption, embed.getAttribute("src") ?? "");
	if (!changed) return;

	const stale = figure?.querySelector<HTMLElement>(OTHER_CAPTION);
	if (!stale) return;
	// Inside an embed, removing it makes Image Captions draw it again, Markdown included. Elsewhere it never looks twice.
	// Only done when the alt changed: its caption may rightly differ from ours when it has a caption regex.
	if (embed || !caption) {
		stale.remove();
		return;
	}
	// A new element, because Image Captions may still be filling the old one.
	const fresh = stale.cloneNode() as HTMLElement;
	fresh.dataset.captionText = source.getAttribute("alt") ?? "";
	fresh.textContent = caption;
	stale.replaceWith(fresh);
}

/** Returns whether the attribute changed. */
function cleanAlt(element: Element, caption: string, whenEmpty: string): boolean {
	const original = writtenAlt(element);
	if (original === null) return false;
	const current = element.getAttribute("alt");
	const isFileName = !caption && original === element.getAttribute("src");
	if (isFileName || original.trim() === caption) {
		replacedAlts.delete(element);
		if (current === original) return false;
		element.setAttribute("alt", original);
		return true;
	}
	// The trailing space tells our text from the same words written by Obsidian after someone removes the size from
	// the link. Image Captions' "%" placeholders must stay exact.
	const shown = caption ? (caption.endsWith("%") ? caption : `${caption} `) : whenEmpty;
	replacedAlts.set(element, { original, shown });
	if (current === shown) return false;
	element.setAttribute("alt", shown);
	return true;
}

function restoreAlt(element: Element): void {
	const original = writtenAlt(element);
	if (original !== null && original !== element.getAttribute("alt")) element.setAttribute("alt", original);
	replacedAlts.delete(element);
}

// ---------------------------------------------------------------- writing only what changed

function setClasses(element: Element, wanted: string[]): void {
	for (const name of OWN_CLASSES) {
		// classList.add and remove count as a mutation even when nothing changes.
		if (element.classList.contains(name) !== wanted.includes(name)) element.classList.toggle(name);
	}
}

function setProperty(element: HTMLElement, name: string, value: string): void {
	if (element.style.getPropertyValue(name) !== value) element.setCssProps({ [name]: value });
}

function dropEmptyAttributes(element: Element): void {
	for (const name of ["class", "style"]) if (element.getAttribute(name) === "") element.removeAttribute(name);
}
