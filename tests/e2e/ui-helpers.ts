import { $, $$, browser } from "@wdio/globals";
import type ImageStation from "../../src/main";
import type { Run } from "../../src/contracts";

/** A picture with enough detail that compression has something to do. Different seeds give different bytes. */
export async function createPicture(path: string, width = 900, height = 600, seed = 1): Promise<void> {
	await browser.executeObsidian(
		async ({ app }, target, w, h, start) => {
			const canvas = activeDocument.createElement("canvas");
			canvas.width = w;
			canvas.height = h;
			const context = canvas.getContext("2d")!;
			const sky = context.createLinearGradient(0, 0, w, h);
			sky.addColorStop(0, `hsl(${start * 47} 70% 45%)`);
			sky.addColorStop(1, "#f2c14e");
			context.fillStyle = sky;
			context.fillRect(0, 0, w, h);
			let state = start;
			const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
			for (let i = 0; i < 400; i++) {
				context.fillStyle = `hsl(${random() * 360} 60% 50% / 0.5)`;
				context.beginPath();
				context.arc(random() * w, random() * h, random() * 40, 0, 7);
				context.fill();
			}
			const blob = await new Promise<Blob>((resolve) => canvas.toBlob((made) => resolve(made!), "image/png"));
			const folder = target.split("/").slice(0, -1).join("/");
			if (folder && !app.vault.getFolderByPath(folder)) await app.vault.createFolder(folder);
			await app.vault.createBinary(target, await blob.arrayBuffer());
		},
		path,
		width,
		height,
		seed,
	);
}

export async function createNote(path: string, content: string): Promise<void> {
	await browser.executeObsidian(
		({ app }, target, text) => app.vault.create(target, text).then(() => undefined),
		path,
		content,
	);
	// Link lookups need Obsidian's index of the new note.
	await browser.waitUntil(() =>
		browser.executeObsidian(({ app }, target) => app.metadataCache.getCache(target) !== null, path),
	);
}

export const readNote = async (path: string): Promise<string> =>
	await browser.executeObsidian(({ app }, target) => app.vault.adapter.read(target), path);

export const paths = (): Promise<string[]> =>
	browser.executeObsidian(({ app }) =>
		app.vault
			.getFiles()
			.map(({ path }) => path)
			.sort(),
	);

export const digest = async (path: string): Promise<string> =>
	await browser.executeObsidian(async ({ app }, target) => {
		const hash = await crypto.subtle.digest("SHA-256", await app.vault.adapter.readBinary(target));
		return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
	}, path);

/** Runs code against the plugin for setup and for reading results. The journeys themselves click. */
export async function withPlugin<T, A extends unknown[]>(
	use: (plugin: ImageStation, ...args: A) => T | Promise<T>,
	...args: A
): Promise<T> {
	return browser.executeObsidian(
		async ({ app }, source, values) => {
			const plugin = (app as never as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins[
				"image-station"
			];
			return new Function(`return (${source})`)()(plugin, ...values) as T;
		},
		use.toString(),
		args as unknown[],
	) as Promise<T>;
}

export const runs = (): Promise<Run[]> => withPlugin((plugin) => plugin.history.runs());

export async function openTab(tab: "optimize" | "library" | "sizes" | "history"): Promise<void> {
	await withPlugin((plugin, name) => plugin.openStation(name), tab);
	await $(`.ims-tab[aria-selected="true"]`).waitForDisplayed();
}

export async function press(text: string, within = "body"): Promise<void> {
	const button = $(within).$(`.//button[normalize-space()="${text}"]`);
	await button.waitForDisplayed({ timeoutMsg: `no button called "${text}"` });
	await standStill(button);
	await button.waitForClickable({ timeoutMsg: `something covers "${text}"` });
	await button.click();
}

export async function openNote(path: string, mode: "preview" | "source" = "preview"): Promise<void> {
	await browser.executeObsidian(
		async ({ app }, target, view) => {
			const leaf = app.workspace.getLeaf("tab");
			await leaf.openFile(app.vault.getFileByPath(target)!, { state: { mode: view, source: false } });
			app.workspace.setActiveLeaf(leaf, { focus: true });
		},
		path,
		mode,
	);
}

/** The picture in the active note's reading view. Obsidian keeps a hidden editor with its own copy in the same tab. */
export const shownPicture = (): ReturnType<typeof $> =>
	$(".workspace-leaf.mod-active .markdown-preview-view .internal-embed img");

/** Messages sit on top until they are clicked away or time out, and catch clicks and drags meanwhile. */
const clearMessages = () =>
	browser.execute(() => document.querySelectorAll<HTMLElement>(".notice").forEach((notice) => notice.click()));

/** Right-clicks, or on a phone sends the event Obsidian sends for a long press, which the emulator does not make. */
export async function openPictureMenu(picture: ReturnType<typeof $>): Promise<void> {
	const phone = await browser.executeObsidian(({ obsidian }) => obsidian.Platform.isPhone);
	if (!phone) {
		await clearMessages();
		// A picture that just loaded may still be taking its size.
		await standStill(picture);
		return picture.click({ button: "right" });
	}
	await picture.scrollIntoView({ block: "center" });
	await browser.execute(
		(element: HTMLElement) => {
			const { left, top } = element.getBoundingClientRect();
			const at = { clientX: left + 20, clientY: top + 20, bubbles: true, cancelable: true };
			element.dispatchEvent(new MouseEvent("contextmenu", at));
		},
		await picture.getElement(),
	);
}

/** Dialogs and sheets slide in on a phone, and an early click lands elsewhere. */
async function standStill(element: ReturnType<typeof $>): Promise<void> {
	let last = Number.NaN;
	await browser.waitUntil(
		async () => {
			const before = last;
			const { y } = await element.getLocation();
			last = y + (await element.getSize("height"));
			return last === before;
		},
		{ interval: 100 },
	);
}

/** Paints every button alike and cuts setting rows away, with selectors as heavy as the ones themes use. */
export const loudTheme = (on: boolean): Promise<void> =>
	browser.execute((wanted) => {
		document.getElementById("loud-theme")?.remove();
		if (!wanted) return;
		const style = document.head.createEl("style", { attr: { id: "loud-theme" } });
		style.textContent = `body button:not(.clickable-icon, [aria-label="Sticker"]):not(.markdown-rendered button.copy, .x .y) {
			background: rgb(1, 2, 3); color: rgb(4, 5, 6); animation: loud 1s infinite; }
			.workspace-leaf-content .view-content .setting-item, .modal .setting-item { clip-path: inset(50%); }
			@keyframes loud { to { opacity: 0.2; } }`;
	}, on);

export async function openEditor(path: string): Promise<void> {
	await withPlugin((plugin, target) => plugin.edit(plugin.app.vault.getFileByPath(target)!), path);
	const canvas = $(".ims-editor-canvas");
	await canvas.waitForDisplayed();
	await clearMessages();
	await standStill(canvas);
}

export async function chooseMenuItem(title: string): Promise<void> {
	// Menus that explain each choice keep the name in an element of its own.
	const item = $(
		`//*[contains(@class,"ims-menu-name") or contains(@class,"menu-item-title")][normalize-space()="${title}"]`,
	);
	await item.waitForDisplayed({ timeoutMsg: `no menu item called "${title}"` });
	await standStill(item);
	await item.click();
}

export async function menuItems(): Promise<string[]> {
	return $$(".menu .menu-item-title").map((item) => item.getText());
}
