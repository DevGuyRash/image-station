import { Platform } from "obsidian";
import { PictureError, type EngineCallOptions, type PictureEngine, type OptimizeOutcome } from "../contracts";
import { canvasHolds } from "../canvas";
import source from "worker:./worker";
import {
	dimensions,
	type Picture,
	type WorkerRequest,
	type Reply,
	type Retouch,
	type Task,
	type Result,
} from "./protocol";

async function respond(request: WorkerRequest, signal: AbortSignal, pictures?: Picture[]) {
	if (request.op === "page") {
		const picture = pictures?.[request.index];
		if (!picture) throw new Error();
		return picture;
	}
	const canvas = createEl("canvas");
	const colorSpace = request.op === "read" ? request.colorSpace : request.pixels.colorSpace;
	const ctx = canvas.getContext("2d", { colorSpace });
	if (!ctx) throw new Error();
	if (request.op === "write") {
		canvas.width = request.pixels.width;
		canvas.height = request.pixels.height;
		if (!canvasHolds(ctx)) throw new Error();
		ctx.putImageData(request.pixels, 0, 0);
		return new Promise<Blob>((resolve, reject) =>
			canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error())), request.type, request.quality),
		);
	}
	const image = new Image();
	const url = URL.createObjectURL(request.blob);
	const stop = () => image.removeAttribute("src");
	signal.addEventListener("abort", stop);
	try {
		image.src = url;
		await image.decode();
		signal.throwIfAborted();
		const width = request.width ?? image.naturalWidth,
			height = request.height ?? image.naturalHeight;
		dimensions(width, height);
		canvas.width = width;
		canvas.height = height;
		if (!canvasHolds(ctx)) throw new Error();
		ctx.drawImage(image, 0, 0, width, height);
	} finally {
		signal.removeEventListener("abort", stop);
		URL.revokeObjectURL(url);
	}
	return ctx.getImageData(0, 0, canvas.width, canvas.height, { colorSpace });
}

interface Job {
	task: Task;
	pictures?: Picture[];
	resolve: (value: Result) => void;
	reject: (reason: Error) => void;
	detach: () => void;
	worker?: Worker;
}

const RETOUCH: Record<Retouch["op"], true> = { develop: true, suggestTone: true, cutOut: true, contentBox: true };
const isRetouch = (task: Task): task is Retouch => task.op in RETOUCH;

export function createEngine(): PictureEngine {
	const mobile = Platform.isMobile;
	const concurrency = mobile ? 1 : Math.max(1, Math.min(3, Math.floor(navigator.hardwareConcurrency / 2) || 1));
	let disposed = false,
		url: string | undefined;
	const idle: Worker[] = [];
	let retire: number | undefined;
	function releaseIdle() {
		window.clearTimeout(retire);
		for (const w of idle) w.terminate();
		idle.length = 0;
	}

	const pending = new Set<Job>();
	const active = new Set<Job>();
	/** One more worker than usual is for the editor, so that a long list never holds up a slider. */
	function next(): Job | undefined {
		if (disposed) return undefined;
		const editing = [...active].filter(({ task }) => isRetouch(task)).length;
		for (const job of pending) if (isRetouch(job.task) ? !editing : active.size - editing < concurrency) return job;
		return undefined;
	}
	function pump() {
		for (let found = next(); found; found = next()) {
			const job = found;
			pending.delete(job);
			try {
				url ??= URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
				const worker = idle.pop() ?? new Worker(url);
				job.worker = worker;
				active.add(job);
				const controller = new AbortController();
				// A codec call can outlast the search or run out of memory. Keep the latest
				// checked file on this side of the worker, so that neither can erase it.
				let candidate: OptimizeOutcome | undefined;
				function stop(reason: string) {
					if (!candidate) return finish(new PictureError(reason));
					worker.terminate();
					finish(candidate, false);
				}
				const fail = () => stop("This picture could not be processed. It may be damaged or too large.");
				const outOfTime = () => stop("This took too long, so it was stopped. Try a smaller copy.");
				let timer = window.setTimeout(outOfTime, 60000);
				const detach = job.detach;
				job.detach = () => {
					detach();
					controller.abort();
					window.clearTimeout(timer);
					worker.onmessage = worker.onerror = worker.onmessageerror = null;
				};
				function finish(value: Result | Error, reuse = true) {
					if (!active.delete(job)) return;
					job.detach();
					if (value instanceof Error) {
						worker.terminate();
						job.reject(value);
					} else {
						if (reuse) idle.push(worker);
						// Release WASM heaps after a batch, particularly on memory-constrained devices.
						window.clearTimeout(retire);
						retire = window.setTimeout(releaseIdle, mobile ? 5000 : 30000);
						job.resolve(value);
					}
					pump();
				}
				worker.onerror = worker.onmessageerror = fail;
				worker.onmessage = ({ data }: MessageEvent<Reply>) => {
					if ("candidate" in data) {
						candidate = data.candidate;
					} else if ("request" in data) {
						// Each page of a PDF gets the time that a picture of its own would.
						if (data.request.op === "page") {
							window.clearTimeout(timer);
							timer = window.setTimeout(outOfTime, 60000);
						}
						void respond(data.request, controller.signal, job.pictures)
							.then((result) => {
								if (active.has(job)) worker.postMessage({ response: result });
							})
							.catch(fail);
					} else if ("result" in data && data.result instanceof Uint8Array && isRetouch(job.task)) {
						const { width, height, colorSpace } = job.task.pixels;
						finish(new ImageData(new Uint8ClampedArray(data.result.buffer), width, height, { colorSpace }));
					} else if ("error" in data) stop(data.error);
					else finish(data.result);
				};
				// Cloning an ImageData serializes the entire picture. Transfer one private copy instead.
				if (isRetouch(job.task)) {
					const { width, height, colorSpace, data } = job.task.pixels;
					const pixels = { width, height, colorSpace, data: data.slice() };
					worker.postMessage({ task: { ...job.task, pixels }, mobile }, [pixels.data.buffer]);
				} else worker.postMessage({ task: job.task, mobile });
			} catch {
				active.delete(job);
				job.worker?.terminate();
				job.detach();
				job.reject(new PictureError("The picture worker could not start."));
			}
		}
	}
	function cancel(job: Job) {
		if (!pending.delete(job) && !active.delete(job)) return;
		job.detach();
		job.worker?.terminate();
		job.reject(new DOMException("Cancelled", "AbortError"));
		pump();
	}
	function run<T extends Result>(task: Task, options?: EngineCallOptions, pictures?: Picture[]): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const signal = options?.signal;
			if (disposed || signal?.aborted) throw new DOMException("Cancelled", "AbortError");
			if (task.op === "encode") {
				try {
					dimensions(task.pixels.width, task.pixels.height);
				} catch {
					throw new PictureError("This picture is too large to save safely. Try a smaller copy.");
				}
			}
			const maxBytes = (mobile ? 24 : 64) * 1024 * 1024;
			if (
				("bytes" in task && task.bytes.byteLength > maxBytes) ||
				pictures?.some((p) => p.bytes.byteLength > maxBytes)
			)
				throw new PictureError("This picture is too large to open safely. Try a smaller copy.");
			if (pending.size >= 512)
				throw new PictureError("Too many pictures are waiting. Try again after this batch.");
			const abort = () => cancel(job);
			const job: Job = {
				task,
				pictures,
				resolve: resolve as Job["resolve"],
				reject,
				detach: () => signal?.removeEventListener("abort", abort),
			};
			signal?.addEventListener("abort", abort);
			pending.add(job);
			pump();
		});
	}
	return {
		concurrency,
		inspect: (bytes, name, o) => run({ op: "inspect", bytes, name }, o),
		optimize: async (bytes, name, recipe, o) => {
			const result = await run<OptimizeOutcome>({ op: "optimize", bytes, name, recipe }, o);
			if (result.status === "optimized" && result.kind === "jpeg" && /\.jpeg$/i.test(name))
				result.extension = "jpeg";
			return result;
		},
		preview: (bytes, name, edge, o) => run({ op: "preview", bytes, name, edge }, o),
		encode: (pixels, format, quality, o) => run({ op: "encode", pixels, format, quality }, o),
		copyAs: (pictures, format, o) => run({ op: "copyAs", count: pictures.length, format }, o, pictures),
		develop: (pixels, development, o) => run({ op: "develop", pixels, development }, o),
		suggestTone: (pixels, o) => run({ op: "suggestTone", pixels }, o),
		cutOut: (pixels, cuts, o) => run({ op: "cutOut", pixels, cuts }, o),
		contentBox: (pixels, o) => run({ op: "contentBox", pixels }, o),
		dispose() {
			disposed = true;
			for (const job of [...pending, ...active]) cancel(job);
			releaseIdle();
			if (url) URL.revokeObjectURL(url);
		},
	};
}
