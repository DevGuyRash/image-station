import type { SizeValue } from "../contracts";

export function formatBytes(bytes: number): string {
	if (bytes < 1000) return `${bytes} B`;
	const units = ["KB", "MB", "GB"];
	let value = bytes / 1000;
	let unit = 0;
	while (value >= 999.5 && unit < units.length - 1) {
		value /= 1000;
		unit++;
	}
	return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

export function countPictures(count: number): string {
	return count === 1 ? "1 picture" : `${count.toLocaleString()} pictures`;
}

export function countNotes(count: number): string {
	return count === 1 ? "1 note" : `${count.toLocaleString()} notes`;
}

/** "87% smaller", "12% bigger" or "same size". */
export function describeChange(before: number, after: number): string {
	const percent = Math.round((1 - after / before) * 100);
	if (before <= 0 || percent === 0) return "about the same size";
	return percent > 0 ? `${percent}% smaller` : `${-percent}% bigger`;
}

export function describeDay(time: number, now = Date.now()): string {
	const day = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
	const days = Math.round((day(now) - day(time)) / 86_400_000);
	const clock = new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
	if (days === 0) return `Today, ${clock}`;
	if (days === 1) return `Yesterday, ${clock}`;
	return `${describeDate(time)}, ${clock}`;
}

export function describeDate(time: number): string {
	return new Date(time).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });
}

const HEIGHT_UNITS: Partial<Record<SizeValue["unit"], string>> = {
	"%": "% of the window height",
	vh: "% of the window height",
};
const WIDTH_UNITS: Partial<Record<SizeValue["unit"], string>> = {
	"%": "% of the note width",
	vw: "% of the window width",
};

export function describeSize(value: SizeValue, side: "width" | "height"): string {
	const named = (side === "height" ? HEIGHT_UNITS : WIDTH_UNITS)[value.unit];
	return named ? `${value.value}${named}` : `${value.value} ${value.unit === "px" ? "pixels" : value.unit}`;
}

export function errorText(error: unknown): string {
	return error instanceof Error && error.message ? error.message : "Something went wrong. Nothing was changed.";
}
