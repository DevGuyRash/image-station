import type { Choice, Tone as Colour } from "../controls";
import type { ArrowEnds, CoverKind, MarkTool, ShapeFill, ShapeKind, TextLook } from "./marks";

export type Tool =
	| "move"
	| "crop"
	| "light"
	| "background"
	| "arrow"
	| "shape"
	| "pen"
	| "text"
	| "step"
	| "cover"
	| "border"
	| "size";

export interface ToolInfo {
	tool: Tool;
	name: string;
	icon: string;
	key: string;
	tone: Colour;
	detail: string;
	/** What to do next, for someone who has just chosen it. */
	hint: string;
}

export const TOOLS: ToolInfo[][] = [
	[
		{
			tool: "move",
			name: "Move",
			icon: "mouse-pointer-2",
			key: "V",
			tone: "blue",
			detail: "Pick up anything you have drawn, to move, change or remove it.",
			hint: "Click something you have drawn. Drag anywhere else to move around the picture.",
		},
	],
	[
		{
			tool: "crop",
			name: "Crop and turn",
			icon: "crop",
			key: "C",
			tone: "green",
			detail: "Keep only a part, straighten, turn or mirror.",
			hint: "Drag the frame around the part to keep.",
		},
		{
			tool: "light",
			name: "Light and color",
			icon: "sun",
			key: "L",
			tone: "yellow",
			detail: "Ready-made looks, and sliders for everything else.",
			hint: "Pick a look, or start with Improve it for me.",
		},
		{
			tool: "background",
			name: "Background",
			icon: "eraser",
			key: "K",
			tone: "pink",
			detail: "Make the background clear, or put a color behind clear areas.",
			hint: "Click the background in the picture to make it clear.",
		},
	],
	[
		{
			tool: "arrow",
			name: "Arrow",
			icon: "move-up-right",
			key: "A",
			tone: "red",
			detail: "Point at something.",
			hint: "Drag from the start to the tip. Hold Shift for a straight one.",
		},
		{
			tool: "shape",
			name: "Shape",
			icon: "square",
			key: "S",
			tone: "orange",
			detail: "Put a box or a circle around something.",
			hint: "Drag around something. Hold Shift for a square or a circle.",
		},
		{
			tool: "pen",
			name: "Pen",
			icon: "pencil",
			key: "P",
			tone: "cyan",
			detail: "Draw by hand, or mark text like with a highlighter.",
			hint: "Draw on the picture. Hold Shift for a straight line.",
		},
		{
			tool: "text",
			name: "Text",
			icon: "type",
			key: "T",
			tone: "purple",
			detail: "Write on the picture.",
			hint: "Click where the words should start, and type.",
		},
		{
			tool: "step",
			name: "Steps",
			icon: "list-ordered",
			key: "N",
			tone: "blue",
			detail: "Numbers that count up by themselves, for instructions.",
			hint: "Click once for every step.",
		},
		{
			tool: "cover",
			name: "Cover up",
			icon: "eye-off",
			key: "H",
			tone: "faint",
			detail: "Hide something private.",
			hint: "Drag over what nobody should see.",
		},
	],
	[
		{
			tool: "border",
			name: "Border",
			icon: "frame",
			key: "B",
			tone: "green",
			detail: "Space around the picture, round corners and a shadow.",
			hint: "Makes a screenshot stand out on the page.",
		},
		{
			tool: "size",
			name: "Picture size",
			icon: "scaling",
			key: "Z",
			tone: "cyan",
			detail: "Make the whole picture bigger or smaller.",
			hint: "Smaller pictures make smaller files.",
		},
	],
];

export const toolInfo = (tool: Tool): ToolInfo => TOOLS.flat().find((each) => each.tool === tool)!;

export const isDrawing = (tool: Tool): tool is Tool & MarkTool =>
	["arrow", "shape", "pen", "text", "step", "cover"].includes(tool);

/** How the next mark will look. Kept while Obsidian runs, so that a series of screenshots looks the same. */
export interface Style {
	color: string;
	/** 1 to 10. */
	thickness: number;
	marker: boolean;
	ends: ArrowEnds;
	shape: ShapeKind;
	fill: ShapeFill;
	look: TextLook;
	how: CoverKind;
}

export const COLORS: [string, string][] = [
	["#e5484d", "Red"],
	["#f76b15", "Orange"],
	["#ffb224", "Yellow"],
	["#30a46c", "Green"],
	["#0091ff", "Blue"],
	["#8e4ec6", "Purple"],
	["#e93d82", "Pink"],
	["#111111", "Black"],
	["#ffffff", "White"],
];

export const ENDS: Choice<ArrowEnds>[] = [
	{ value: "one", name: "Arrow", icon: "move-up-right", detail: "A tip where you let go." },
	{ value: "both", name: "Both ways", icon: "move-diagonal", detail: "A tip on either end." },
	{ value: "none", name: "Line", icon: "slash", detail: "No tips." },
];
export const SHAPES: Choice<ShapeKind>[] = [
	{ value: "box", name: "Box", icon: "square", detail: "Sharp corners." },
	{ value: "rounded", name: "Rounded", icon: "squircle", detail: "Soft corners." },
	{ value: "ellipse", name: "Circle", icon: "circle", detail: "A circle, or an oval." },
];
export const FILLS: Choice<ShapeFill>[] = [
	{ value: "outline", name: "Outline", detail: "Only the edge. What is inside stays as it is." },
	{ value: "tint", name: "Tinted", detail: "The edge, and a thin layer of the color inside." },
	{ value: "solid", name: "Filled", detail: "Nothing inside can be seen." },
	{ value: "spotlight", name: "Spotlight", detail: "What is inside stays bright. Everything around it turns dark." },
];
export const PENS: Choice<"pen" | "marker">[] = [
	{ value: "pen", name: "Pen", icon: "pencil", detail: "A solid line." },
	{ value: "marker", name: "Highlighter", icon: "highlighter", detail: "Wide and see-through, like on paper." },
];
export const LOOKS: Choice<TextLook>[] = [
	{ value: "outline", name: "Outlined", detail: "A thin edge around the letters, readable on any picture." },
	{ value: "label", name: "Label", detail: "Letters on a colored label." },
	{ value: "plain", name: "Plain", detail: "Only the letters." },
];
export const COVERS: Choice<CoverKind>[] = [
	{
		value: "solid",
		name: "Solid",
		icon: "square",
		detail: "The safe one. Nothing is left underneath once you save.",
	},
	{
		value: "blur",
		name: "Blurred",
		icon: "droplet",
		detail: "Looks softer, but text can sometimes still be worked out. Not for passwords or account numbers.",
	},
	{
		value: "pixelate",
		name: "Squares",
		icon: "layout-grid",
		detail: "Large squares. Text can sometimes still be worked out. Not for passwords or account numbers.",
	},
];

export const CROPS: (Choice<string> & { ratio: number | null })[] = [
	{ value: "any", name: "Any shape", ratio: null, detail: "Each side of the frame moves on its own." },
	{ value: "same", name: "As it was", ratio: 0, detail: "The same shape as the whole picture." },
	{ value: "1:1", name: "Square", ratio: 1, detail: "As tall as it is wide." },
	{ value: "4:3", name: "4:3", ratio: 4 / 3, detail: "The shape of most camera photos." },
	{ value: "3:2", name: "3:2", ratio: 3 / 2, detail: "The shape of a printed photo." },
	{ value: "16:9", name: "16:9", ratio: 16 / 9, detail: "The shape of a screen." },
	{ value: "3:4", name: "3:4", ratio: 3 / 4, detail: "A photo standing up." },
	{ value: "9:16", name: "9:16", ratio: 9 / 16, detail: "The shape of a phone." },
];
