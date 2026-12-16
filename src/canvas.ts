type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** A canvas over the limit of the device stays empty and says nothing. On an iPhone that limit is 16.7 megapixels. */
export function canvasHolds(ctx: Context): boolean {
	if (ctx.canvas.width * ctx.canvas.height <= 2 ** 24) return true;
	ctx.fillRect(0, 0, 1, 1);
	const holds = ctx.getImageData(0, 0, 1, 1).data[3] === 255;
	ctx.clearRect(0, 0, 1, 1);
	return holds;
}

/** Gives the memory back now. Waiting for the garbage collector would keep a whole picture around for each canvas. */
export function release(canvas: HTMLCanvasElement | OffscreenCanvas): void {
	canvas.width = canvas.height = 0;
}
