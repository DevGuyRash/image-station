import type { PictureInfo, Recipe, OptimizeOutcome } from "../contracts";
import { rasterSVG, scaledSize } from "./codecs";
import { ascii, requireValid } from "./binary";
import { hasDetails, header } from "./container";
import { dimensions, type Bytes } from "./protocol";
import { similarity, transparent } from "./quality";

function* embeddedPictures(text: string) {
	for (const match of text.matchAll(/data:image\/(?:gif|png|jpe?g|webp|avif);base64,([\w+/=\s]+)/gi))
		yield header(unbase64(match[1]!));
}
/** Excalidraw keeps the drawing itself in comments, with or without a metadata element around them. */
const editable = (text: string) => /application\/vnd\.excalidraw/.test(text);
export function svgHasDetails(text: string): boolean {
	if (!editable(text) && /<(?:\w+:)?metadata\b|<x:xmpmeta\b/i.test(text)) return true;
	return [...embeddedPictures(text)].some(hasDetails);
}

export async function openSVG(bytes: Bytes, mobile: boolean) {
	const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	if (/<!ENTITY|<script\b|<foreignObject\b/i.test(text))
		throw new Error("This SVG contains active content. Export a static copy first.");
	const root = /<svg\b[^>]*>/i.exec(text.replace(/<!--[\s\S]*?-->/g, ""))?.[0];
	requireValid(root);
	const attr = (name: string) => new RegExp("\\s" + name + "\\s*=\\s*([\"'])(.*?)\\1", "i").exec(root)?.[2]?.trim();
	const box = attr("viewBox")
		?.split(/[\s,]+/)
		.map(Number);
	const length = (value?: string) => (value && /^\d+(?:\.\d+)?(?:px)?$/.test(value) ? parseFloat(value) : 0);
	let width = length(attr("width")),
		height = length(attr("height"));
	if (box?.length === 4 && box[2]! > 0 && box[3]! > 0) {
		width ||= height ? (height * box[2]!) / box[3]! : box[2]!;
		height ||= (width * box[3]!) / box[2]!;
	}
	width = Math.round(width);
	height = Math.round(height);
	dimensions(width || 300, height || 150);
	let animated = /<(?:animate\w*|set|discard)\b|@(?:-webkit-)?keyframes\b|\banimation(?:-name)?\s*:/i.test(text);
	// Bound raster children before the document renderer allocates them.
	let total = 0;
	for (const embedded of embeddedPictures(text)) {
		dimensions(embedded.width, embedded.height);
		animated ||= embedded.animated;
		total += embedded.width * embedded.height;
		if (total > (mobile ? 26 : 48) * 1e6)
			throw new Error("This SVG contains too many large pictures. Try a smaller copy.");
	}
	const pixels = await rasterSVG(text, width || 300, height || 150);
	const info: PictureInfo = {
		kind: "svg",
		width,
		height,
		animated,
		transparent: animated ? null : transparent(pixels),
		hasMetadata: svgHasDetails(text),
	};
	return { text, pixels, info };
}
/** A small drawing made again at a size where it is still sharp. Scaling up its pixels would blur it. */
export async function enlargedSVG({ text, pixels }: Awaited<ReturnType<typeof openSVG>>, edge: number) {
	const { width, height } = scaledSize(pixels, Math.min(edge, 2048), true);
	return width > pixels.width ? rasterSVG(text, width, height) : pixels;
}
function unbase64(value: string) {
	const binary = atob(value);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}
function base64(bytes: Bytes) {
	let value = "";
	for (let i = 0; i < bytes.length; i += 24576) value += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)));
	return value;
}

// Only rewrite raster data URLs on image elements. Never serialize the surrounding XML.
// Avoid touching CDATA, styles, text nodes, path precision, accessibility IDs and namespaces.
export async function shrinkSVG(
	svg: Awaited<ReturnType<typeof openSVG>>,
	recipe: Recipe,
	min: number,
	optimize: (b: Bytes, r: Recipe) => Promise<OptimizeOutcome>,
) {
	const { text, pixels } = svg;
	const drawing = editable(text);
	const keepDetails = recipe.keepMetadata || drawing;
	// Only collapse XML separators outside quotes. Text content, including
	// significant whitespace inside tspans and style blocks, stays byte-for-byte.
	const details = /<((?:\w+:)?metadata)\b(?:[^>"']|"[^"]*"|'[^']*')*?(?:\/>|>[\s\S]*?<\/\1\s*>)/;
	const gentle = text.replace(
		new RegExp(
			/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/.source +
				(keepDetails ? "" : "|" + details.source) +
				/|<[a-zA-Z](?:[^>"']|"[^"]*"|'[^']*')*>/.source,
			"g",
		),
		(tag) => {
			if (!keepDetails && /^<(?:\w+:)?metadata\b/.test(tag)) return "";
			if (tag.startsWith("<!--")) return drawing || /copyright|licen[cs]e|@preserve|^<!--!/i.test(tag) ? tag : "";
			if (tag.startsWith("<!")) return tag;
			return tag.replace(/"[^"]*"|'[^']*'|\s+|=/g, (part, offset: number) => {
				if (!/^\s/.test(part)) return part;
				return tag[offset - 1] === "=" || "=/>".includes(tag[offset + part.length]!) ? "" : " ";
			});
		},
	);
	const parts: string[] = [];
	let offset = 0;
	const tokens = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(?:\w+:)?image\b[^>]*>/gi;
	for (const match of gentle.matchAll(tokens)) {
		const tag = match[0];
		if (tag.startsWith("<!")) continue;
		const uri = /\s(?:xlink:)?href\s*=\s*(["'])(data:image\/(?:png|jpe?g|webp|avif);base64,([\w+/=\s]+))\1/i.exec(
			tag,
		);
		if (!uri) continue;
		try {
			const b = unbase64(uri[3]!);
			const kind = header(b).kind;
			if (!["png", "jpeg", "webp", "avif"].includes(kind)) continue;
			const result = await optimize(b, {
				...recipe,
				maxEdge: null,
				type: "smart",
				minSavingPercent: 0,
			});
			if (result.status !== "optimized") continue;
			parts.push(
				gentle.slice(offset, match.index),
				tag.replace(uri[2]!, "data:image/" + result.kind + ";base64," + base64(result.bytes)),
			);
			offset = match.index + tag.length;
		} catch {
			/* Leave an unreadable embedded picture intact. */
		}
	}
	const candidates = offset ? [parts.join("") + gentle.slice(offset), gentle] : [gentle];
	for (const candidate of candidates) {
		if (candidate === text) continue;
		const rendered = await rasterSVG(candidate, pixels.width, pixels.height);
		const score = await similarity(pixels, rendered);
		if (score >= min) return { bytes: ascii(candidate), score, pixels: rendered };
	}
}
