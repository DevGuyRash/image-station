import type { RareKind } from "../contracts";
import type { Header } from "./container";
import type { Bytes } from "./protocol";

/** What a type that browsers do not know says about itself, or null when it is none of them. TGA has only its name. */
export function rareHeader(_bytes: Bytes, _name: string): (Header & { kind: RareKind }) | null {
	return null;
}
