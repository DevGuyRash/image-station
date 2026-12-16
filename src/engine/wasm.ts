import type { Bytes } from "./protocol";

/** Codec binaries travel gzipped inside main.js. */
export async function inflate(binary: Uint8Array): Promise<ArrayBuffer> {
	const stream = new Blob([binary as Bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
	return new Response(stream).arrayBuffer();
}

/** A Rust part that loads when it is first needed and stays for as long as its worker does. */
export function lazy<Module extends { initSync(source: { module: BufferSource }): unknown }>(
	module: Module,
	binary: Uint8Array,
): () => Promise<Module> {
	let loading: Promise<Module> | undefined;
	return () =>
		(loading ??= inflate(binary).then((bytes) => {
			module.initSync({ module: bytes });
			return module;
		}));
}
