import type { PictureSize, SizeRule, SizeValue } from "../contracts";

/** Words for a share of the width a picture has in its note. */
export const PRESETS = { small: 25, medium: 50, large: 75, full: 100 };
const presets = new Map(Object.entries(PRESETS));

function dimension(text: string, pixels = false): SizeValue | undefined {
	const match = /^(\d+(?:\.\d+)?|\.\d+)(px|%|vh|vw|vmin|vmax|em|rem)?$/.exec(text);
	if (!match || (!match[2] && (!pixels || !/^\d+$/.test(text)))) return;
	const value = Number(match[1]);
	if (value > 0 && Number.isFinite(value)) return { value, unit: (match[2] ?? "px") as SizeValue["unit"] };
}

export function parseParts(parts: string[]) {
	const size: PictureSize = {};
	const kept: string[] = [];
	for (const part of parts) {
		const key = part.trim().toLowerCase();
		if (key === "left" || key === "center" || key === "right") {
			size.align = key;
			continue;
		}
		const preset = presets.get(key);
		if (preset) {
			size.width = { value: preset, unit: "%" };
			continue;
		}
		const pair = /^([\d.]+[a-z%]*)x([\d.]+[a-z%]*)$/.exec(key);
		if (pair) {
			const width = dimension(pair[1]!, true),
				height = dimension(pair[2]!, true);
			if (width && height) {
				Object.assign(size, { width, height });
				continue;
			}
		}
		const axis = /^([wh])=/.exec(key)?.[1];
		const d = dimension(axis ? key.slice(2) : key, !!axis || /^\d+$/.test(key));
		if (d) {
			if (axis === "h" || (!axis && d.unit === "vh")) size.height = d;
			else size.width = d;
			continue;
		}
		kept.push(part);
	}
	return { size, kept };
}

export function inFolder(path: string, folder: string, recursive: boolean) {
	const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
	const base = folder.replace(/^\/+|\/+$/g, "");
	return parent === base || (recursive && (!base || parent.startsWith(base + "/")));
}

export function ranked(rules: SizeRule[]) {
	const depth = (r: SizeRule) => r.folder.split("/").filter(Boolean).length;
	return rules
		.filter((r) => r.enabled)
		.reverse()
		.sort((a, b) => depth(b) - depth(a) || Number(b.reach === "stored") - Number(a.reach === "stored"));
}

export function hasDimensions(size: PictureSize) {
	return !!(size.width || size.height);
}

export function serialize(size: PictureSize | null) {
	if (!size) return [];
	const { width: w, height: h, align } = size;
	const parts: string[] = [];
	const css = (d: SizeValue) => d.value + d.unit;
	if (align) parts.push(align);
	if (w?.unit === "px" && Number.isInteger(w.value) && (!h || (h.unit === "px" && Number.isInteger(h.value))))
		parts.push(h ? w.value + "x" + h.value : String(w.value));
	else if (w && h) parts.push(css(w) + "x" + css(h));
	else if (w) parts.push((w.unit === "vh" ? "w=" : "") + css(w));
	else if (h) parts.push((h.unit === "vh" ? "" : "h=") + css(h));
	return parts;
}

/** The first rule in order that sets a size, and the first that sets a place. */
export function matching(order: SizeRule[], picture: string | undefined, note: string | undefined) {
	const matches = order.filter((rule) => {
		const path = rule.reach === "shown" ? note : picture;
		return !!path && inFolder(path, rule.folder, rule.recursive);
	});
	return {
		dimensions: matches.find((rule) => hasDimensions(rule.size)),
		alignment: matches.find((rule) => rule.size.align),
	};
}

/** A note's `image-size` property. */
export function noteSize(property: unknown): PictureSize {
	const text = typeof property === "number" || typeof property === "string" ? String(property) : "";
	return parseParts(text.split(/[\s|]+/)).size;
}
