import { folder, join } from "./links";
export function replaceExtension(path: string, extension: string) {
	if (!/^[a-z0-9]+$/i.test(extension)) throw new Error("Choose a valid file type.");
	return path.replace(/\.[^./]+$/, "") + "." + extension;
}
export function namePattern(
	pattern: string,
	path: string,
	note: string,
	n: number,
	date: Date,
	size?: { width: number; height: number },
) {
	const pad = (num: number) => String(num).padStart(2, "0");
	const name = path.split("/").pop()!;
	const dir = folder(path).split("/").pop()!;
	const tokens: Record<string, string> = {
		name: name.replace(/\.[^.]*$/, ""),
		folder: dir,
		note: note || dir,
		date: [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-"),
		time: [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join("-"),
		width: String(size?.width ?? 0),
		height: String(size?.height ?? 0),
	};
	const stem = (pattern || "{name}")
		.replace(/\{(\w+)\}/g, (match: string, key: string) =>
			/^n{1,3}$/.test(key) ? String(n).padStart(key.length, "0") : (tokens[key] ?? match),
		)
		.replace(/[\\/:*?"<>|#^[\]%]/g, "-")
		.trim()
		.replace(/^\.+|[. ]+$/g, "");
	return join(folder(path), (stem || "Picture") + "." + name.split(".").pop()!);
}
export class Names {
	private taken: Set<string>;
	constructor(paths: string[]) {
		this.taken = new Set(paths.map((p) => p.toLowerCase()));
	}
	reserve(path: string) {
		let candidate = path;
		for (let n = 1; this.taken.has(candidate.toLowerCase()); n++)
			candidate = path.replace(/(\.[^./]+)$/, " " + n + "$1");
		this.taken.add(candidate.toLowerCase());
		return candidate;
	}
}
