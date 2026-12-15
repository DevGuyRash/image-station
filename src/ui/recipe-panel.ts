import { ColorComponent, Setting, ToggleComponent } from "obsidian";
import type { Fidelity, Method, OutputFormat, Recipe } from "../contracts";

const METHODS: { method: Method; name: string; detail: string }[] = [
	{
		method: "smart",
		name: "Smart",
		detail: "Tries several ways on each picture and keeps the smallest one that still looks the same.",
	},
	{
		method: "same-type",
		name: "Keep the file type",
		detail: "Shrinks a PNG as a PNG, a JPEG as a JPEG. No link changes.",
	},
	{ method: "lossless", name: "Keep every pixel", detail: "Smaller files with nothing lost. Saves less." },
	{ method: "convert", name: "Convert", detail: "Turns every picture into the type you pick." },
];

const FORMATS: { format: OutputFormat; name: string; detail: string }[] = [
	{ format: "webp", name: "WebP", detail: "Small, quick and opens almost everywhere." },
	{
		format: "avif",
		name: "AVIF",
		detail: "Usually the smallest. Slower to make, and some older apps cannot open it.",
	},
	{ format: "jpeg", name: "JPEG", detail: "Opens everywhere. No transparency." },
	{ format: "png", name: "PNG", detail: "Opens everywhere and keeps every pixel. Biggest files." },
];

const FIDELITIES: { fidelity: Fidelity; name: string; detail: string }[] = [
	{ fidelity: "highest", name: "Highest", detail: "Holds up when you zoom in." },
	{ fidelity: "balanced", name: "Balanced", detail: "Looks the same at normal size." },
	{ fidelity: "smallest", name: "Smallest", detail: "Slight softness if you look closely." },
];

const EDGES = [
	{ value: "", name: "Keep the full size" },
	{ value: "3840", name: "3840 pixels (4K screen)" },
	{ value: "2560", name: "2560 pixels (large screen)" },
	{ value: "1920", name: "1920 pixels (laptop screen)" },
	{ value: "1280", name: "1280 pixels (half a screen)" },
];

let groupNumber = 0;

/** Every choice about how pictures are optimized. Calls `change` with only what changed. */
export function renderRecipe(parent: HTMLElement, recipe: Recipe, change: (change: Partial<Recipe>) => void): void {
	const group = `ims-method-${++groupNumber}`;
	const methods = parent.createDiv({
		cls: "ims-methods",
		attr: { role: "radiogroup", "aria-label": "How to optimize" },
	});
	for (const { method, name, detail } of METHODS) {
		const label = methods.createEl("label", { cls: "ims-method" });
		label.toggleClass("is-chosen", recipe.method === method);
		const input = label.createEl("input", { type: "radio", attr: { name: group, value: method } });
		input.checked = recipe.method === method;
		const text = label.createDiv();
		text.createDiv({ cls: "ims-method-name", text: name });
		text.createDiv({ cls: "ims-method-detail", text: detail });
		input.addEventListener("change", () => change({ method }));
	}

	if (recipe.method === "smart" || recipe.method === "same-type") {
		renderSegments(
			parent,
			"Detail to keep",
			FIDELITIES.map(({ fidelity, ...rest }) => ({ value: fidelity, ...rest })),
			recipe.fidelity,
			(fidelity) => change({ fidelity }),
		);
	}
	if (recipe.method === "convert") {
		renderSegments(
			parent,
			"New file type",
			FORMATS.map(({ format, ...rest }) => ({ value: format, ...rest })),
			recipe.format,
			(format) => change({ format }),
		);
		if (recipe.format !== "png") {
			new Setting(parent)
				.setName("Quality")
				.setDesc("Higher looks better and makes bigger files.")
				.addSlider((slider) =>
					slider
						.setLimits(30, 100, 1)
						.setValue(recipe.quality)
						.onChange((quality) => change({ quality })),
				);
		}
		if (recipe.format === "jpeg") {
			new Setting(parent)
				.setName("Background")
				.setDesc("Fills transparent areas, which JPEG cannot store.")
				.addColorPicker((picker: ColorComponent) =>
					picker.setValue(recipe.matte).onChange((matte) => change({ matte })),
				);
		}
	}

	if (recipe.method === "convert") {
		new Setting(parent)
			.setName("Convert drawings too")
			.setDesc(
				"SVG drawings stay sharp at any size. As pictures they blur when you zoom in, and often get bigger. Excalidraw and draw.io can no longer open them.",
			)
			.addToggle((toggle) => toggle.setValue(recipe.drawings).onChange((drawings) => change({ drawings })));
	}
	new Setting(parent)
		.setName("Longest side")
		.setDesc("Scales bigger pictures down. Leaves smaller ones alone.")
		.addDropdown((dropdown) => {
			const current = recipe.maxEdge === null ? "" : String(recipe.maxEdge);
			for (const { value, name } of EDGES) dropdown.addOption(value, name);
			if (!EDGES.some(({ value }) => value === current)) dropdown.addOption(current, `${current} pixels`);
			dropdown.setValue(current).onChange((value) => change({ maxEdge: value ? Number(value) : null }));
		});
	new Setting(parent)
		.setName("Keep camera details")
		.setDesc("Date, camera and location. Off removes them, which is safer for pictures you share.")
		.addToggle((toggle: ToggleComponent) =>
			toggle.setValue(recipe.keepMetadata).onChange((keepMetadata) => change({ keepMetadata })),
		);
}

/** A short row of choices with the chosen one explained underneath. */
function renderSegments<T extends string>(
	parent: HTMLElement,
	title: string,
	options: { value: T; name: string; detail: string }[],
	chosen: T,
	choose: (value: T) => void,
): void {
	const field = parent.createDiv({ cls: "ims-field" });
	field.createDiv({ cls: "ims-field-name", text: title });
	renderChoice(field, title, options, chosen, choose);
	const detail = options.find(({ value }) => value === chosen)?.detail;
	if (detail) field.createDiv({ cls: "ims-field-detail", text: detail });
}

export function renderChoice<T extends string>(
	parent: HTMLElement,
	title: string,
	options: { value: T; name: string }[],
	chosen: T | null,
	choose: (value: T) => void,
): HTMLElement {
	const row = parent.createDiv({ cls: "ims-segments", attr: { role: "group", "aria-label": title } });
	for (const { value, name } of options) {
		const button = row.createEl("button", { text: name, attr: { "aria-pressed": String(value === chosen) } });
		button.toggleClass("is-chosen", value === chosen);
		button.addEventListener("click", () => choose(value));
	}
	return row;
}
