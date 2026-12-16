import type { Bytes } from "./protocol";
export const ascii = (s: string) => new TextEncoder().encode(s);
export function string(b: Bytes, i: number, n: number) {
	const end = Math.min(i + n, b.length);
	let text = "";
	// A function call takes a limited number of arguments.
	for (; i < end; i += 8192) text += String.fromCharCode(...b.subarray(i, Math.min(i + 8192, end)));
	return text;
}
export function join(...parts: Bytes[]) {
	const result = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
	let offset = 0;
	for (const b of parts) {
		result.set(b, offset);
		offset += b.length;
	}
	return result;
}
export function numberBytes(n: number, length: number, little = true) {
	const b = new Uint8Array(4);
	new DataView(b.buffer).setUint32(0, n, little);
	return little ? b.slice(0, length) : b.slice(4 - length);
}
export function requireValid(condition: unknown): asserts condition {
	if (!condition) throw new Error("This picture is incomplete or damaged. Try a fresh copy.");
}
export function riff(id: string, b: Bytes) {
	return join(ascii(id), numberBytes(b.length, 4), b, new Uint8Array(b.length % 2));
}
export const webp = (data: Bytes) => riff("RIFF", join(ascii("WEBP"), data));
// Reflected CRC-32. Generate the eight-bit transitions once per worker.
const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
	let c = byte;
	for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
	return c;
});
export function png(id: string, b: Bytes) {
	const chunk = new Uint8Array(12 + b.length);
	const view = new DataView(chunk.buffer);
	view.setUint32(0, b.length);
	chunk.set(ascii(id), 4);
	chunk.set(b, 8);
	let crc = -1;
	for (let i = 4; i < chunk.length - 4; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ chunk[i]!) & 255]!;
	view.setUint32(chunk.length - 4, ~crc);
	return chunk;
}
export const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
