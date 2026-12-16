import { Setting } from "obsidian";
import type { Detail, Recipe } from "../contracts";
import { allows, targetType } from "../recipe";
import { formatBytes } from "./format";
import { icon, mark, renderChoice, renderPicker, renderToggle, tip, type Choice, type Tone } from "./controls";

type Type = Recipe["type"];

const TYPES: Choice<Type>[] = [
	{
		value: "smart",
		name: "Best for each",
		detail: "Tries several file types on each picture and keeps the smallest. Links in your notes follow along.",
	},
	{
		value: "keep",
		name: "Keep as is",
		detail: "A PNG stays a PNG and a JPEG stays a JPEG, only smaller. No link changes.",
	},
	{ value: "webp", name: "WebP", detail: "Makes WebP files. Small, and opens almost everywhere." },
	{
		value: "avif",
		name: "AVIF",
		detail: "Makes AVIF files. Often the smallest, but slow to make, and older apps cannot open it.",
	},
	{
		value: "jpeg",
		name: "JPEG",
		detail: "Makes JPEG files. Opens everywhere, but has no transparency.",
	},
	{
		value: "png",
		name: "PNG",
		detail: "Makes PNG files. Opens everywhere. Photos often get bigger.",
	},
	{
		value: "gif",
		name: "GIF",
		detail: "Makes GIF files. Moves everywhere, even in very old apps, but has only 256 colors.",
	},
	{
		value: "svg",
		name: "SVG",
		detail: "Redraws the picture as shapes that stay sharp at any size. Good for logos and icons, not for photos.",
	},
];

const DETAILS: Choice<Detail>[] = [
	{
		value: "every-pixel",
		name: "Every pixel",
		detail: "Each pixel stays exactly as it is, unless you scale the picture down. Saves less.",
	},
	{ value: "highest", name: "Highest", detail: "Holds up when you zoom in." },
	{ value: "balanced", name: "Balanced", detail: "Looks the same at normal size." },
	{ value: "smallest", name: "Smallest", detail: "Smallest files. Slightly soft if you look closely." },
	{
		value: "size",
		name: "Under a size",
		detail: "The best looking file that stays under a size you pick. Scaled down only if nothing else helps.",
	},
	{
		value: "number",
		name: "Set a number",
		detail: "You pick the quality from 30 to 100. Nothing checks that the picture still looks the same.",
	},
];

const SIZES: Choice<string>[] = [
	[100_000, "Opens at once, even on a slow phone."],
	[250_000, "Good for a page with many pictures."],
	[500_000, "Good for one large picture."],
	[1_000_000, "Plenty for a photo that fills the screen."],
	[2_000_000, "Fits most forms that limit what you upload."],
	[5_000_000, "Fits in any email."],
	[10_000_000, "The free limit of many chat apps."],
].map(([bytes, detail]) => ({ value: String(bytes), name: formatBytes(Number(bytes)), detail: String(detail) }));

const EDGES: Choice<string>[] = [
	{ value: "", name: "Keep the full size", detail: "No picture is scaled down." },
	...[
		[3840, "Fills a 4K screen."],
		[2560, "Fills a large screen."],
		[1920, "Fills most laptop screens."],
		[1280, "Plenty for a picture in a note."],
	].map(([edge, detail]) => ({
		value: String(edge),
		name: `${edge} pixels`,
		detail: `${detail} Smaller pictures stay as they are.`,
	})),
];

const nameOf = <T extends string>(options: Choice<T>[], value: T) =>
	options.find((option) => option.value === value)?.name ?? value;

/** "WebP, highest detail", to tell apart pictures that have their own choices. */
export function describeRecipe(recipe: Recipe): string {
	const detail =
		recipe.detail === "number"
			? `quality ${recipe.quality}`
			: recipe.detail === "every-pixel"
				? "every pixel"
				: recipe.detail === "size"
					? `under ${formatBytes(recipe.targetBytes)}`
					: `${nameOf(DETAILS, recipe.detail).toLowerCase()} detail`;
	return [
		nameOf(TYPES, recipe.type),
		detail,
		recipe.maxEdge ? `${recipe.maxEdge} pixels` : "",
		recipe.effort === "thorough" ? "taking more time" : "",
	]
		.filter(Boolean)
		.join(", ");
}

function blocked(type: Type, detail: Detail): string | undefined {
	if (allows(type, detail)) return undefined;
	const name = nameOf(TYPES, type);
	if (detail === "every-pixel")
		return type === "gif"
			? "GIF has only 256 colors. Pick WebP or PNG to keep every pixel."
			: type === "svg"
				? "Shapes only come close to a picture. Pick WebP or PNG to keep every pixel."
				: `${name} always changes pixels a little. Pick WebP or PNG to keep every one.`;
	if (type === "smart") return "A number means something else for every file type. Pick WebP, AVIF or JPEG first.";
	return type === "keep"
		? "Not every file type can do this. Pick WebP, AVIF or JPEG first."
		: `${name} cannot be told how good to look. Pick WebP, AVIF or JPEG for that.`;
}

/** A slider or a color reports every step, and drawing the panel again would take it out of someone's hand. */
export function redraws(change: Partial<Recipe>): boolean {
	return !("quality" in change || "matte" in change);
}

/** Every choice about how pictures are optimized. Calls `change` with only what changed. */
export function renderRecipe(parent: HTMLElement, recipe: Recipe, change: (change: Partial<Recipe>) => void): void {
	const target = targetType(recipe);

	const type = group(parent, "File type", "replace", "purple", "What kind of file each picture becomes.");
	renderChoice(type, "File type", TYPES, recipe.type, (value) => change({ type: value }));
	explain(type, TYPES, recipe.type);
	if (target === "jpeg")
		row(type)
			.setName("Background")
			.setDesc("Fills transparent areas, which JPEG cannot store.")
			.addColorPicker((picker) => picker.setValue(recipe.matte).onChange((matte) => change({ matte })));
	if (target && target !== "svg")
		renderToggle(
			row(type)
				.setName("Convert drawings too")
				.setDesc(
					"SVG drawings stay sharp at any size. As pictures they blur when you zoom in, and often get bigger. Excalidraw and draw.io can no longer open them, and Photoshop files lose their layers.",
				),
			recipe.drawings,
			"On turns drawings into pictures too. Off leaves them as drawings.",
			(drawings) => change({ drawings }),
		);

	const detail = group(parent, "Detail to keep", "eye", "blue", "How close the result stays to the original.");
	renderChoice(
		detail,
		"Detail to keep",
		DETAILS.map((option) => ({ ...option, blocked: blocked(recipe.type, option.value) })),
		recipe.detail,
		(value) => change({ detail: value }),
	);
	explain(detail, DETAILS, recipe.detail);
	if (recipe.detail === "size") {
		const setting = row(detail).setName("No bigger than");
		const size = String(recipe.targetBytes);
		const own = { value: size, name: formatBytes(recipe.targetBytes), detail: "A size of your own." };
		const sizes = SIZES.some(({ value }) => value === size) ? SIZES : [...SIZES, own];
		renderPicker(setting.controlEl, "No bigger than", sizes, size, (value) =>
			change({ targetBytes: Number(value) }),
		);
	}
	if (recipe.detail === "number") {
		const setting = row(detail).setName("Quality").setDesc("Higher looks better and makes bigger files.");
		const value = setting.controlEl.createSpan({ cls: "ims-quality", text: String(recipe.quality) });
		setting.addSlider((slider) =>
			slider
				.setLimits(30, 100, 1)
				.setInstant(true)
				.setValue(recipe.quality)
				.onChange((quality) => {
					value.setText(String(quality));
					change({ quality });
				})
				.then(({ sliderEl }) =>
					tip(sliderEl, "Drag left for smaller files, right for better looks.", "Quality"),
				),
		);
	}

	const more = parent.createDiv({ cls: "ims-group" });
	const edge = row(more).setName("Longest side").setDesc("Scales bigger pictures down.");
	mark(edge, "scaling", "cyan");
	const current = recipe.maxEdge === null ? "" : String(recipe.maxEdge);
	const edges = EDGES.some(({ value }) => value === current)
		? EDGES
		: [...EDGES, { value: current, name: `${current} pixels`, detail: "A size of your own." }];
	renderPicker(edge.controlEl, "Longest side", edges, current, (value) =>
		change({ maxEdge: value ? Number(value) : null }),
	);
	const time = row(more)
		.setName("Take more time")
		.setDesc("Tries more ways to make each picture smaller. Several times slower.");
	renderToggle(
		time,
		recipe.effort === "thorough",
		"On searches much longer for the smallest file. It never looks worse. Off is quick and nearly as small.",
		(on) => change({ effort: on ? "thorough" : "normal" }),
	);
	mark(time, "hourglass", "green");
	const cannot = target === "avif" || target === "gif" || target === "svg";
	const camera = row(more)
		.setName("Keep camera details")
		.setDesc(
			cannot
				? `Date, camera and location. Pictures turned into ${nameOf(TYPES, target)} lose them.`
				: "Date, camera and location. Off removes them, which is safer for pictures you share.",
		);
	renderToggle(
		camera,
		recipe.keepMetadata && !cannot,
		cannot
			? `${nameOf(TYPES, target)} files made here cannot hold camera details. Pick another file type to keep them.`
			: "On keeps them in the file. Off removes them, also from pictures that cannot get any smaller.",
		(keepMetadata) => change({ keepMetadata }),
	);
	camera.setDisabled(cannot);
	mark(camera, "map-pin", "orange");
}

/** One choice in a group. The group is already a card, and themes and phones make one of every "setting-item". */
function row(parent: HTMLElement): Setting {
	const setting = new Setting(parent);
	setting.settingEl.removeClass("setting-item");
	setting.settingEl.addClass("ims-setting");
	return setting;
}

function group(parent: HTMLElement, name: string, symbol: string, tone: Tone, detail: string): HTMLElement {
	const box = parent.createDiv({ cls: "ims-group" });
	const head = box.createDiv({ cls: "ims-group-head" });
	icon(head, symbol, tone);
	head.createSpan({ text: name });
	tip(head, detail, name);
	return box;
}

/** What the chosen option does, for anyone who cannot hover. */
function explain<T extends string>(parent: HTMLElement, options: Choice<T>[], chosen: T): void {
	const detail = options.find(({ value }) => value === chosen)?.detail;
	if (detail) parent.createDiv({ cls: "ims-group-detail", text: detail });
}
