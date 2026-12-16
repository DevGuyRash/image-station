export const picture =
	/\.(?:avif|jpe?g|jfif|png|webp|svg|bmp|ico|gif|tiff?|heic|heif|jxl|psd|tga|qoi|p[bgpn]m|jp2|j2k|hdr|exr)$/i;
export interface Link {
	from: number;
	to: number;
	raw: string;
	target: string;
	kind: "wiki" | "markdown" | "angle" | "html" | "property" | "canvas";
	web: boolean;
	/** How a value in a note's properties is quoted; empty when it is not. Undefined outside properties. */
	quote?: "'" | '"' | "";
}
export function decode(raw: string) {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

/** The path a link names, from the way it is written. */
export function targetOf(raw: string, kind: Link["kind"], quote?: Link["quote"]) {
	if (quote === "'") return raw.replaceAll("''", "'");
	return kind === "wiki" || kind === "canvas" ? raw : decode(raw.replace(/\\([() ])/g, "$1"));
}

/** Whether the `]` at `end` closes a picture. Captions may hold brackets of their own, however deep. */
function isEmbed(text: string, end: number) {
	let depth = 0;
	for (let i = end; i >= 0 && end - i < 4096; i--) {
		if (text[i - 1] === "\\") continue;
		if (text[i] === "]") depth++;
		if (text[i] === "[" && --depth === 0) return text[i - 1] === "!";
	}
	return false;
}

// Work in source offsets. Rendering Markdown would discard fences, reference definitions and spelling.
export function links(text: string, canvas = false): Link[] {
	const found: Link[] = [];
	function add(start: number, value: string, kind: Link["kind"], embed = false, quote?: Link["quote"]) {
		const raw = value.split("#")[0]!.trim();
		const target = targetOf(raw, kind, quote);
		const web = /^https?:\/\//i.test(target);
		if (
			!raw ||
			(web
				? (!embed ||
						/^(?:property|wiki)$/.test(kind) ||
						/^https?:\/\/(?:[\w.-]+\.)?(?:youtube\.com|youtu\.be|vimeo\.com)\//i.test(target)) &&
					!picture.test(target.split("?")[0]!)
				: !picture.test(target) || /^[a-z]+:/i.test(target))
		)
			return;
		const from = start + value.indexOf(raw);
		found.push({ from, to: from + raw.length, raw, target: web ? raw : target, kind, web, quote });
	}
	if (canvas) {
		for (const m of text.matchAll(/"(file|text)"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
			const raw = m[2]!,
				offset = m.index + m[0].length - raw.length - 1;
			// Other tools escape more than Obsidian does, so remember where each decoded character came from.
			const at: number[] = [];
			let value = "";
			for (const { 0: token, index } of raw.matchAll(/\\u[\da-f]{4}|\\.|[^\\]/gi)) {
				at.push(offset + index);
				value += token.length > 1 ? String(JSON.parse('"' + token + '"')) : token;
			}
			at.push(offset + raw.length);
			if (m[1] === "text")
				for (const link of links(value)) found.push({ ...link, from: at[link.from]!, to: at[link.to]! });
			else if (picture.test(value))
				found.push({ from: at[0]!, to: at.at(-1)!, raw: value, target: value, kind: "canvas", web: false });
		}
		return found;
	}
	const header = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?^---[ \t]*\r?$/m.exec(text);
	for (const m of text.matchAll(/!?\[\[([^\]|\n]+)(?:\|[^\n]*?)?\]\]/g))
		add(
			m.index + m[0].indexOf("[[") + 2,
			m[1]!.replace(/\\$/, ""),
			"wiki",
			m[0].startsWith("!"),
			header?.index === 0 && m.index < header[0].length && text[m.index - 1] === "'" ? "'" : undefined,
		);
	for (const m of text.matchAll(/\]\(\s*|^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*/gm)) {
		const start = m.index + m[0].length,
			embed = m[0][0] !== "]" || isEmbed(text, m.index);
		if (text[m.index - 1] === "\\") continue;
		if (text[start] === "<") {
			const end = text.indexOf(">", start + 1);
			if (end > start) add(start + 1, text.slice(start + 1, end), "angle", embed);
		} else {
			let end = start,
				depth = 0;
			for (; end < text.length; end++) {
				const c = text[end];
				if (c === "\\") {
					end++;
					continue;
				}
				if (c === "(") depth++;
				if ((c === ")" && depth-- === 0) || /\s/.test(c!)) break;
			}
			add(start, text.slice(start, end), "markdown", embed);
		}
	}
	for (const tag of text.matchAll(/<[a-z][\w:-]*\s+(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) {
		for (const m of tag[0].matchAll(/\s(src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
			const raw = m[2] ?? m[3] ?? m[4]!;
			add(
				tag.index + m.index + m[0].length - raw.length - (m[4] === undefined ? 1 : 0),
				raw,
				"html",
				m[1]?.toLowerCase() === "src",
			);
		}
	}
	if (header?.index === 0) {
		for (const m of header[0].matchAll(/^[ \t]*(?:[^:\n]+:[ \t]+|-[ \t]+)(.+)$/gm)) {
			const value = m[1]!,
				start = m.index + m[0].length - value.length;
			for (const part of value.matchAll(/(?:^\s*\[?\s*|,\s*)(?:"([^"]+)"|'((?:[^']|'')+)'|([^,\]\n]+))/g)) {
				const raw = (part[1] ?? part[2] ?? part[3]!).split(/\s+#/)[0]!;
				if (!raw.includes("[") && !raw.includes("]"))
					add(
						start + part.index + part[0].indexOf(raw),
						raw,
						"property",
						true,
						part[1] ? '"' : part[2] ? "'" : "",
					);
			}
		}
	}
	// Excalidraw external files also use bare URLs.
	for (const m of text.matchAll(/^[\w-]+:\s+(https?:\/\/\S+)/gm))
		if (text.includes("## Embedded Files")) add(m.index + m[0].length - m[1]!.length, m[1]!, "property", true);
	let end = -1;
	return found
		.sort((a, b) => a.from - b.from)
		.filter((link) => {
			if (link.from < end) return false;
			end = link.to;
			return true;
		});
}
export function folder(path: string) {
	return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}
export function join(dir: string, name: string) {
	return dir ? dir + "/" + name : name;
}
export function relativePath(source: string, target: string) {
	const parts = source.split("/");
	parts.pop();
	for (const part of target.split("/")) {
		if (part === "..") parts.pop();
		else if (part && part !== ".") parts.push(part);
	}
	return parts.join("/");
}
export function retarget(link: Link, source: string, path: string, unique: boolean) {
	const old = link.target;
	let next = path;
	if (!unique && !path.includes("/") && link.kind !== "canvas") next = "/" + path;
	if (/^\.\.?\//.test(old)) {
		const parts = source.split("/");
		parts.pop();
		const dest = path.split("/");
		while (parts.length && parts[0] === dest[0]) {
			parts.shift();
			dest.shift();
		}
		next = (parts.length ? "../".repeat(parts.length) : "./") + dest.join("/");
	} else if (old.startsWith("/")) next = "/" + path;
	else if (unique && !old.includes("/") && link.kind !== "canvas") next = path.split("/").pop()!;
	if (link.quote === "'") return next.replaceAll("'", "''");
	if (link.kind === "wiki" || link.kind === "canvas") return next;
	if (
		link.kind === "markdown" ||
		/%[\da-f]{2}/i.test(link.raw) ||
		(link.kind === "html" && (!link.raw.includes(" ") || next.includes("'")))
	) {
		return next
			.split("/")
			.map((part) =>
				encodeURIComponent(part).replaceAll("(", "%28").replaceAll(")", "%29").replaceAll("'", "%27"),
			)
			.join("/");
	}
	return next;
}

/** Adds the quotes a name needs to stay plain text among a note's properties. */
export function written(link: Link, raw: string) {
	const special = /^[\s\-?:&*!|>'"%@`#]|[,[\]{}]|:\s|\s#|:$/;
	if (link.quote !== "" || !special.test(raw)) return raw;
	return /["\\]/.test(raw) ? "'" + raw + "'" : '"' + raw + '"';
}
