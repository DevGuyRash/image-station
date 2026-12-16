//! Only the merged planes, never layer thumbnails or a partial reconstruction.
use std::io::{Cursor, Read};

fn take<'a>(b: &mut &'a [u8], size: usize) -> Option<&'a [u8]> {
    let (head, tail) = b.split_at_checked(size)?;
    *b = tail;
    Some(head)
}
fn word(b: &mut &[u8]) -> Option<usize> {
    Some(u16::from_be_bytes(take(b, 2)?.try_into().ok()?) as usize)
}
fn block<'a>(b: &mut &'a [u8]) -> Option<&'a [u8]> {
    let size = u32::from_be_bytes(take(b, 4)?.try_into().ok()?) as usize;
    take(b, size)
}
fn unpack(mut src: &[u8], dst: &mut [u8]) -> Option<()> {
    let mut rest = dst;
    while !src.is_empty() {
        let op = take(&mut src, 1)?[0] as usize;
        if op == 128 {
            continue;
        }
        let (chunk, tail) = rest.split_at_mut_checked(if op < 128 { op + 1 } else { 257 - op })?;
        if op < 128 {
            chunk.copy_from_slice(take(&mut src, chunk.len())?)
        } else {
            chunk.fill(take(&mut src, 1)?[0])
        }
        rest = tail;
    }
    rest.is_empty().then_some(())
}

pub fn read(b: &[u8], w: usize, h: usize) -> Option<Vec<u8>> {
    let mut src = b.get(12..)?;
    let planes = word(&mut src)?;
    if take(&mut src, 4)? != (h as u32).to_be_bytes()
        || take(&mut src, 4)? != (w as u32).to_be_bytes()
    {
        return None;
    }
    let unit = match word(&mut src)? {
        8 => 1,
        16 => 2,
        32 => 4,
        _ => return None,
    };
    let mode = word(&mut src)?;
    let colors = match mode {
        1 | 2 => 1,
        3 => 3,
        4 => 4,
        _ => return None,
    };
    if !(colors..=colors + 1).contains(&planes) {
        return None;
    }
    let palette = block(&mut src)?;
    block(&mut src)?;
    block(&mut src)?;
    let compression = word(&mut src)?;
    let mut lengths = if compression == 1 {
        take(&mut src, planes * h * 2)?
    } else {
        &[]
    };
    let mut zip = flate2::read::ZlibDecoder::new(Cursor::new(src));
    let mut out = vec![255u8; w * h * 4];
    let mut row = vec![0; w * unit];
    for plane in 0..planes {
        for line in out.chunks_exact_mut(w * 4) {
            match compression {
                0 => row.copy_from_slice(take(&mut src, w * unit)?),
                1 => unpack(take(&mut src, word(&mut lengths)?)?, &mut row)?,
                2 => zip.read_exact(&mut row).ok()?,
                _ => return None,
            }
            for (p, s) in line.chunks_exact_mut(4).zip(row.chunks_exact(unit)) {
                let value = match unit {
                    1 => s[0],
                    2 => ((u16::from_be_bytes([s[0], s[1]]) as u32 + 128) / 257) as u8,
                    _ => {
                        let x = f32::from_be_bytes(s.try_into().ok()?).max(0.);
                        (255.
                            * if plane == colors {
                                x
                            } else {
                                (x / (1. + x)).powf(1. / 2.2)
                            }
                            + 0.5) as u8
                    }
                };
                if plane == colors {
                    p[3] = value
                } else if mode == 2 {
                    for (i, c) in p[..3].iter_mut().enumerate() {
                        *c = *palette.get(256 * i + value as usize)?
                    }
                } else if mode == 1 {
                    p[..3].fill(value)
                } else if plane == 3 {
                    for c in &mut p[..3] {
                        *c = ((*c as u16 * value as u16 + 127) / 255) as u8
                    }
                } else {
                    p[plane] = value
                }
            }
        }
    }
    // Photoshop's merged RGB preview is composited on white.
    if mode == 3 && planes == 4 {
        for p in out.chunks_exact_mut(4) {
            let a = p[3];
            if a > 0 && a < 255 {
                for c in &mut p[..3] {
                    *c = ((c.saturating_sub(255 - a) as u16 * 255 + a as u16 / 2) / a as u16) as u8
                }
            }
        }
    }
    Some(out)
}
