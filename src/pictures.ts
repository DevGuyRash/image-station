/** Files that count as pictures. Phones write .jfif too, and browsers report no type for the rarer ones. */
export const PICTURE_NAME =
	/\.(?:avif|jpe?g|jfif|png|webp|svg|bmp|ico|gif|tiff?|heic|heif|jxl|psd|tga|qoi|p[bgpn]m|jp2|j2k|hdr|exr)$/i;
