import { setIcon } from "obsidian";
import { changeOf, tip } from "./controls";
import { formatBytes } from "./format";

export interface StageSide {
	url: string;
	label: string;
	bytes: number;
}

/**
 * One picture, or two laid over each other with a divider to drag between them. Scroll to zoom, drag to move.
 * Both sides are drawn at the first side's size, so a scaled-down result is judged as it would be seen.
 */
export class CompareStage {
	readonly element: HTMLElement;
	private readonly layers: HTMLElement;
	private readonly before: HTMLImageElement;
	private readonly after: HTMLImageElement;
	private readonly divider: HTMLElement;
	private readonly beforeTag: HTMLElement;
	private readonly afterTag: HTMLElement;
	private readonly zoomLabel: HTMLButtonElement;
	private readonly message: HTMLElement;
	private readonly observer: ResizeObserver;
	private natural = { width: 0, height: 0 };
	private scale = 1;
	private offset = { x: 0, y: 0 };
	private fitted = true;
	private split = 50;

	constructor(parent: HTMLElement) {
		this.element = parent.createDiv({ cls: "ims-stage is-empty" });
		this.layers = this.element.createDiv({ cls: "ims-stage-layers" });
		this.before = this.layers
			.createDiv({ cls: "ims-stage-layer" })
			.createDiv({ cls: "ims-stage-frame" })
			.createEl("img", { attr: { alt: "Before" } });
		this.after = this.layers
			.createDiv({ cls: "ims-stage-layer ims-stage-after" })
			.createDiv({ cls: "ims-stage-frame" })
			.createEl("img", { attr: { alt: "After" } });
		this.divider = this.element.createDiv({
			cls: "ims-stage-divider",
			attr: {
				role: "slider",
				tabindex: "0",
				"aria-label": "Drag to compare before and after",
				"aria-valuemin": "0",
				"aria-valuemax": "100",
			},
		});
		setIcon(this.divider.createDiv({ cls: "ims-stage-grip" }), "chevrons-left-right");
		this.beforeTag = this.element.createDiv({ cls: "ims-stage-tag is-before" });
		this.afterTag = this.element.createDiv({ cls: "ims-stage-tag is-after" });
		this.message = this.element.createDiv({ cls: "ims-stage-message" });

		const tools = this.element.createDiv({ cls: "ims-stage-tools" });
		this.button(tools, "minus", "Zoom out", () => this.zoomBy(1 / 1.5));
		this.zoomLabel = tools.createEl("button", {
			cls: "clickable-icon ims-stage-zoom",
		});
		tip(this.zoomLabel, "Switch between fitting and full size", "");
		this.zoomLabel.addEventListener("click", () => (this.fitted ? this.actualSize() : this.fit()));
		this.button(tools, "plus", "Zoom in", () => this.zoomBy(1.5));

		this.before.addEventListener("load", () => {
			const width = this.before.naturalWidth || 1200;
			const height = this.before.naturalHeight || 800;
			const changed = width !== this.natural.width || height !== this.natural.height;
			this.natural = { width, height };
			this.element.removeClass("is-empty");
			if (changed || this.fitted) this.fit();
		});
		this.before.addEventListener("error", () => this.clear("This picture could not be shown. It may be damaged."));
		this.element.addEventListener("wheel", (event) => this.onWheel(event), { passive: false });
		this.element.addEventListener("dblclick", (event) => {
			if ((event.target as Node).instanceOf(HTMLButtonElement)) return;
			if (this.fitted) this.actualSize(event);
			else this.fit();
		});
		this.element.addEventListener("pointerdown", (event) => this.onPointerDown(event));
		this.divider.addEventListener("keydown", (event) => {
			const step = event.key === "ArrowLeft" ? -5 : event.key === "ArrowRight" ? 5 : 0;
			if (!step) return;
			event.preventDefault();
			this.setSplit(this.split + step);
		});
		this.observer = new ResizeObserver(() => this.fitted && this.fit());
		this.observer.observe(this.element);
		this.setSplit(50);
	}

	/** Shows one picture, or a comparison when `after` is given. */
	show(before: StageSide, after: StageSide | null): void {
		if (this.before.src !== before.url) this.before.src = before.url;
		if (after) this.after.src = after.url;
		this.element.toggleClass("has-after", after !== null);
		this.beforeTag.setText(`${before.label}, ${formatBytes(before.bytes)}`);
		this.afterTag.setText(after ? `${after.label}, ${formatBytes(after.bytes)}` : "");
		this.afterTag.setAttribute("data-change", after ? changeOf(before.bytes, after.bytes) : "same");
		this.setMessage("");
	}

	setMessage(text: string, working = false): void {
		this.message.setText(text);
		this.element.toggleClass("has-message", text !== "");
		this.element.toggleClass("is-working", working);
	}

	clear(message: string): void {
		this.before.removeAttribute("src");
		this.after.removeAttribute("src");
		this.natural = { width: 0, height: 0 };
		this.element.addClass("is-empty");
		this.element.removeClass("has-after");
		this.setMessage(message);
	}

	destroy(): void {
		this.observer.disconnect();
		this.element.remove();
	}

	private button(parent: HTMLElement, icon: string, label: string, action: () => void): void {
		const button = parent.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
		setIcon(button, icon);
		button.addEventListener("click", action);
	}

	private fitScale(): number {
		const { clientWidth, clientHeight } = this.element;
		if (!clientWidth || !this.natural.width) return 1;
		return Math.min(clientWidth / this.natural.width, clientHeight / this.natural.height, 1);
	}

	private fit(): void {
		this.fitted = true;
		this.scale = this.fitScale();
		this.offset = { x: 0, y: 0 };
		this.paint();
	}

	private actualSize(point?: MouseEvent): void {
		this.zoomTo(1, point);
	}

	private zoomBy(factor: number, point?: MouseEvent): void {
		this.zoomTo(this.scale * factor, point);
	}

	/** Keeps whatever is under the pointer in place while the scale changes. */
	private zoomTo(target: number, point?: MouseEvent): void {
		const scale = Math.min(Math.max(target, Math.min(this.fitScale(), 1) / 2), 16);
		const bounds = this.element.getBoundingClientRect();
		const x = point ? point.clientX - bounds.left - bounds.width / 2 : 0;
		const y = point ? point.clientY - bounds.top - bounds.height / 2 : 0;
		const ratio = scale / this.scale;
		this.offset = { x: x - (x - this.offset.x) * ratio, y: y - (y - this.offset.y) * ratio };
		this.scale = scale;
		this.fitted = false;
		this.paint();
	}

	private onWheel(event: WheelEvent): void {
		if (!this.natural.width) return;
		event.preventDefault();
		this.zoomBy(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)), event);
	}

	private onPointerDown(event: PointerEvent): void {
		if (event.button !== 0 || !this.natural.width || (event.target as HTMLElement).closest("button")) return;
		const dragging = this.divider.contains(event.target as Node) ? "divider" : "picture";
		const start = { x: event.clientX - this.offset.x, y: event.clientY - this.offset.y };
		this.element.setPointerCapture(event.pointerId);
		this.element.addClass(`is-dragging-${dragging}`);
		const move = (next: PointerEvent) => {
			if (dragging === "divider") {
				const bounds = this.element.getBoundingClientRect();
				this.setSplit(((next.clientX - bounds.left) / bounds.width) * 100);
			} else {
				this.fitted = false;
				this.offset = { x: next.clientX - start.x, y: next.clientY - start.y };
				this.paint();
			}
		};
		const end = () => {
			this.element.removeClass(`is-dragging-${dragging}`);
			this.element.removeEventListener("pointermove", move);
			this.element.removeEventListener("pointerup", end);
			this.element.removeEventListener("pointercancel", end);
		};
		this.element.addEventListener("pointermove", move);
		this.element.addEventListener("pointerup", end);
		this.element.addEventListener("pointercancel", end);
	}

	private setSplit(percent: number): void {
		this.split = Math.min(Math.max(percent, 0), 100);
		this.element.setCssProps({ "--ims-split": `${this.split}%` });
		this.divider.setAttribute("aria-valuenow", String(Math.round(this.split)));
	}

	private paint(): void {
		this.layers.setCssProps({
			"--ims-width": `${this.natural.width * this.scale}px`,
			"--ims-height": `${this.natural.height * this.scale}px`,
			"--ims-x": `${this.offset.x}px`,
			"--ims-y": `${this.offset.y}px`,
		});
		this.element.toggleClass("is-magnified", this.scale >= 2);
		this.zoomLabel.setText(`${Math.round(this.scale * 100)}%`);
	}
}
