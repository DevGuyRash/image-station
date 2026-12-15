/** Codec binaries arrive gzipped (see esbuild.config.mjs). */
declare module "*.wasm" {
	const gzipped: Uint8Array;
	export default gzipped;
}
/** A bundled worker script, as source text. */
declare module "worker:*" {
	const source: string;
	export default source;
}
