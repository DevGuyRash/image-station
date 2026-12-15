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
export function png(id: string, b: Bytes) {
	const data = join(ascii(id), b);
	let crc = -1;
	for (const v of data) {
		crc ^= v;
		for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
	}
	return join(numberBytes(b.length, 4, false), data, numberBytes(~crc, 4, false));
}
export const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
