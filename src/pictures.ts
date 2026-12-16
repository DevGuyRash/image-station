/** Types no Obsidian version can draw; these need a converted preview. */
export const UNDRAWABLE = "heic heif tif tiff jxl psd tga qoi pam pbm pgm ppm pnm jp2 j2k hdr exr".split(" ");

/** Files that count as pictures. Phones write .jfif too. */
export const PICTURE_NAME = new RegExp(`\\.(?:avif|jpe?g|jfif|png|webp|svg|bmp|ico|gif|${UNDRAWABLE.join("|")})$`, "i");

/** What the station may save and later take back: pictures, and the PDF it can make of them. */
export const isSaved = (path: string): boolean => PICTURE_NAME.test(path) || /\.pdf$/i.test(path);
