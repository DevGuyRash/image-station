//! Bounded still picture readers, lossless copies and vector outlines.
mod psd;
mod trace;
use image::{DynamicImage, ImageDecoder, codecs::*};
use std::io::Cursor;
use wasm_bindgen::prelude::*;

fn raster(mut decoder: impl ImageDecoder, w: u32, h: u32) -> Option<DynamicImage> {
    if decoder.dimensions() != (w, h) {
        return None;
    }
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(448 << 20);
    decoder.set_limits(limits).ok()?;
    DynamicImage::from_decoder(decoder).ok()
}

fn channels(data: Vec<u8>, n: usize, count: usize, cmyk: bool) -> Option<Vec<u8>> {
    if data.len() != count * n {
        return None;
    }
    if n == 4 && !cmyk {
        return Some(data);
    }
    let mut rgba = Vec::with_capacity(4 * count);
    for p in data.chunks_exact(n) {
        rgba.extend(match p {
            [g] => [*g, *g, *g, 255],
            [g, a] => [*g, *g, *g, *a],
            [r, g, b] => [*r, *g, *b, 255],
            [c, m, y, k, ..] if cmyk => {
                let ink = |x: u8| (((255 - x) as u16 * (255 - k) as u16 + 127) / 255) as u8;
                [ink(*c), ink(*m), ink(*y), p.get(4).copied().unwrap_or(255)]
            }
            _ => return None,
        })
    }
    Some(rgba)
}

// The image adapter supports bilevel and 8-bit grey, but not the packed
// 2- and 4-bit indices in small palette TIFFs. Rows end at byte boundaries.
fn packed_grey(b: &[u8], w: u32, h: u32) -> Option<Vec<u8>> {
    use tiff_codec::{
        ColorType,
        decoder::{Decoder, DecodingResult},
    };
    let mut decoder = Decoder::new(Cursor::new(b)).ok()?;
    if decoder.dimensions().ok()? != (w, h) {
        return None;
    }
    let ColorType::Gray(bits @ (2 | 4)) = decoder.colortype().ok()? else {
        return None;
    };
    let DecodingResult::U8(data) = decoder.read_image().ok()? else {
        return None;
    };
    let bits = bits as usize;
    let stride = (w as usize * bits).div_ceil(8);
    if data.len() != stride * h as usize {
        return None;
    }
    let mut out = Vec::with_capacity((w * h * 4) as usize);
    let mask = (1u8 << bits) - 1;
    for row in data.chunks_exact(stride) {
        for x in 0..w as usize {
            let start = x * bits;
            let index = (row[start / 8] >> (8 - bits - start % 8)) & mask;
            let value = index * (255 / mask);
            out.extend([value, value, value, 255]);
        }
    }
    Some(out)
}

/// Only a backstop against absurd sizes. The limit people meet is in `src/engine/protocol.ts`, and it is lower.
const MAX_PIXELS: u32 = 32_000_000;

fn decode(kind: &str, b: &[u8], w: u32, h: u32) -> Option<Vec<u8>> {
    if w == 0 || h == 0 || w > 16383 || h > 16383 || w * h > MAX_PIXELS {
        return None;
    }
    let count = (w * h) as usize;
    let c = Cursor::new(b);
    let img = match kind {
        "psd" => return psd::read(b, w as usize, h as usize),
        "jxl" => {
            use jxl_oxide::*;
            let mut img = JxlImage::builder()
                .alloc_tracker(AllocTracker::with_limit(448 << 20))
                .read(c)
                .ok()?;
            if !img.is_loading_done() || (img.width(), img.height()) != (w, h) {
                return None;
            }
            img.request_color_encoding(EnumColourEncoding::srgb(RenderingIntent::Relative));
            let frame = img.render_frame(0).ok()?;
            let mut stream = frame.stream();
            let n = stream.channels() as usize;
            let mut bytes = vec![0u8; n * count];
            if stream.write_to_buffer(&mut bytes) != bytes.len() {
                return None;
            }
            return channels(bytes, n, count, false);
        }
        "jp2" => {
            use hayro_jpeg2000::*;
            let settings = DecodeSettings {
                strict: true,
                ..Default::default()
            };
            let img = if b.starts_with(&[255, 79]) {
                Image::from_codestream(b, if *b.get(41)? <= 2 { 1 } else { 3 }, &settings)
            } else {
                Image::new(b, &settings)
            }
            .ok()?;
            if (img.width(), img.height()) != (w, h) {
                return None;
            }
            let colors = img.color_space().num_channels() as usize;
            let bytes = img
                .decode(&mut DecoderContext::default())
                .ok()?
                .data_u8()
                .ok()?;
            return channels(
                bytes,
                colors + usize::from(img.has_alpha()),
                count,
                colors == 4,
            );
        }
        "tiff" => match tiff::TiffDecoder::new(c) {
            Ok(decoder) => raster(decoder, w, h)?,
            Err(_) => return packed_grey(b, w, h),
        },
        "pnm" => raster(pnm::PnmDecoder::new(c).ok()?, w, h)?,
        "tga" => raster(tga::TgaDecoder::new(c).ok()?, w, h)?,
        "qoi" => raster(qoi::QoiDecoder::new(c).ok()?, w, h)?,
        "hdr" => raster(hdr::HdrDecoder::new(c).ok()?, w, h)?,
        "exr" => raster(openexr::OpenExrDecoder::new(c).ok()?, w, h)?,
        _ => return None,
    };
    if matches!(
        img,
        DynamicImage::ImageRgb32F(_) | DynamicImage::ImageRgba32F(_)
    ) {
        // A shared shoulder preserves hue in highlights. EXR stores associated alpha.
        let mut out = Vec::with_capacity(count * 4);
        for p in img.into_rgba32f().pixels() {
            let [r, g, b, a] = p.0;
            let peak = r.max(g).max(b).max(0.);
            let gain = 1.0 / (a.max(0.0001) + peak);
            for v in [r, g, b] {
                let x = (v * gain).max(0.);
                let s = if x < 0.0031308 {
                    12.92 * x
                } else {
                    1.055 * x.powf(1. / 2.4) - 0.055
                };
                out.push((s * 255. + 0.5) as u8)
            }
            out.push((255. * a + 0.5) as u8)
        }
        Some(out)
    } else {
        Some(img.into_rgba8().into_raw())
    }
}

#[wasm_bindgen]
pub fn read(kind: &str, b: &[u8], w: u32, h: u32) -> Option<Vec<u8>> {
    decode(kind, b, w, h)
}

#[wasm_bindgen]
pub fn copy(kind: &str, rgba: &[u8], w: u32, h: u32) -> Option<Vec<u8>> {
    if w == 0
        || h == 0
        || w > 16383
        || h > 16383
        || w * h > MAX_PIXELS
        || rgba.len() != 4 * (w * h) as usize
    {
        return None;
    }
    let mut out = Vec::new();
    match kind {
        "tiff" => {
            use tiff_codec::{
                encoder::{TiffEncoder, colortype::RGB8},
                tags::ExtraSamples,
            };
            let mut encoder = TiffEncoder::new(Cursor::new(&mut out)).ok()?;
            let mut page = encoder.new_image::<RGB8>(w, h).ok()?;
            page.extra_samples(&[ExtraSamples::UnassociatedAlpha])
                .ok()?;
            page.write_data(rgba).ok()?;
        }
        "jxl" => {
            use zune_core::{bit_depth::BitDepth, colorspace::ColorSpace, options::EncoderOptions};
            let opt =
                EncoderOptions::new(w as usize, h as usize, ColorSpace::RGBA, BitDepth::Eight);
            zune_jpegxl::JxlSimpleEncoder::new(rgba, opt)
                .encode(&mut out)
                .ok()?;
        }
        _ => return None,
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lossless_rgba() {
        let pixels: Vec<u8> = (0..1536).map(|i| (i * 31 % 256) as u8).collect();
        for kind in ["tiff", "jxl"] {
            let file = copy(kind, &pixels, 24, 16).unwrap();
            assert_eq!(read(kind, &file, 24, 16).unwrap(), pixels, "{kind}");
            assert!(read(kind, &file[..file.len() / 2], 24, 16).is_none());
        }
    }
    #[test]
    fn bad_inputs() {
        let junk: Vec<u8> = (0..4096).map(|i| ((i * 73 + 17) % 256) as u8).collect();
        for kind in [
            "tiff", "jxl", "jp2", "psd", "pnm", "tga", "qoi", "exr", "hdr",
        ] {
            for b in [&[][..], &junk[..7], &junk[..]] {
                assert!(read(kind, b, 32, 32).is_none());
                assert!(read(kind, b, 16384, 1).is_none());
                assert!(read(kind, b, 6000, 6000).is_none());
            }
        }
    }
    #[test]
    fn outlines_are_closed_and_contain_no_raster() {
        let mut pixels = vec![0; 64 * 64 * 4];
        for y in 0i32..64 {
            for x in 0i32..64 {
                if (x - 32).pow(2) + (y - 32).pow(2) < 400 {
                    pixels[(y * 64 + x) as usize * 4 + 3] = 255
                }
            }
        }
        for q in 0..3 {
            let svg = trace::trace(&pixels, 64, q).unwrap();
            assert!(svg.contains('Q') && svg.contains('Z') && !svg.contains("image"));
        }
        let noise: Vec<u8> = (0..16384).map(|i| (i * 31 % 256) as u8).collect();
        assert!(trace::trace(&noise, 64, 0).is_none());
    }
}
