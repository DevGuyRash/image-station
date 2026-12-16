
/**
 * Compares two pictures of the same size, handed over in strips from the top. Every strip but the last has to hold
 * whole blocks of eight rows.
 */
export class Judge {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * False when the strips cannot be compared or differ in how see-through they are. That settles it.
     */
    compare(a: Uint8Array | number[], b: Uint8Array | number[]): boolean;
    distance(): number;
    constructor(width: number);
    /**
     * 1 only when every pixel is the same.
     */
    score(): number;
}

export function palette(src: Uint8Array | number[], w: number, h: number, gif: boolean, limit: number, hard: boolean): Uint8Array | undefined;

export function refilter(data: Uint8Array | number[], w: number, h: number, bpp: number, hard: boolean): Uint8Array | undefined;

export function repack(src: Uint8Array | number[]): Uint8Array | undefined;

export function resize(src: Uint8Array | number[], w: number, h: number, dw: number, dh: number): Uint8Array | undefined;

export function rgba(src: Uint8Array | number[], w: number, h: number, hard: boolean): Uint8Array | undefined;

export function scanlines(src: Uint8Array | number[], w: number, h: number, hard: boolean): Uint8Array | undefined;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
