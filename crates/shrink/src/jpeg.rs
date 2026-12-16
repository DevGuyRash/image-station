//! Transcode a single baseline scan without dequantization or an image-sized
//! coefficient buffer. The first pass counts symbols, the second copies the
//! amplitude bits verbatim after each new Huffman code.
use std::{cmp::Reverse, collections::BinaryHeap};
use wasm_bindgen::prelude::*;

#[derive(Default)]
struct Table {
    first: [usize; 16],
    end: [usize; 16],
    offset: [usize; 16],
    symbols: Vec<u8>,
}
impl Table {
    fn read(data: &mut &[u8]) -> Option<Self> {
        let counts = data.get(..16)?;
        let mut t = Self::default();
        let mut code = 0;
        let mut n = 0;
        for (i, &count) in counts.iter().enumerate() {
            code *= 2;
            t.first[i] = code;
            t.offset[i] = n;
            code += count as usize;
            n += count as usize;
            if code >= 2 << i || n > 256 {
                return None;
            }
            t.end[i] = code;
        }
        t.symbols = data.get(16..16 + n)?.to_vec();
        *data = &data[16 + n..];
        Some(t)
    }
    fn symbol(&self, bits: &mut Reader) -> Option<u8> {
        let mut code = 0;
        for i in 0..16 {
            code = code * 2 + bits.take(1)? as usize;
            if code < self.end[i] {
                return self
                    .symbols
                    .get(self.offset[i] + code - self.first[i])
                    .copied();
            }
        }
        None
    }
}
struct Reader<'a> {
    data: &'a [u8],
    bits: u32,
    n: u8,
}
impl Reader<'_> {
    fn take(&mut self, n: u8) -> Option<u32> {
        while self.n < n {
            let (&b, rest) = self.data.split_first()?;
            self.data = if b == 255 {
                rest.strip_prefix(&[0])?
            } else {
                rest
            };
            self.bits = self.bits << 8 | b as u32;
            self.n += 8;
        }
        self.n -= n;
        Some((self.bits >> self.n) & ((1 << n) - 1))
    }
}
#[derive(Default)]
struct Writer {
    out: Vec<u8>,
    bits: u32,
    n: u8,
}
impl Writer {
    fn put(&mut self, value: u32, n: u8) {
        self.bits = self.bits << n | value;
        self.n += n;
        while self.n >= 8 {
            self.n -= 8;
            let b = (self.bits >> self.n) as u8;
            self.out.push(b);
            if b == 255 {
                self.out.push(0);
            }
        }
    }
}
type Codes = [(u32, u8); 256];

fn optimize(counts: &[u32; 256], header: &mut Vec<u8>) -> Option<Codes> {
    // Reserve the all-ones padding code with a dummy leaf. Raise the floor
    // on rare symbols until the tree fits JPEG's sixteen-bit limit.
    let mut floor = 1;
    loop {
        let mut heap = BinaryHeap::new();
        let mut parents = [0; 513];
        for (i, &n) in counts.iter().enumerate() {
            if n > 0 {
                heap.push(Reverse((n.max(floor), i)));
            }
        }
        heap.push(Reverse((1, 256)));
        let mut next = 257;
        while heap.len() > 1 {
            let Reverse((a, i)) = heap.pop()?;
            let Reverse((b, j)) = heap.pop()?;
            parents[i] = next;
            parents[j] = next;
            heap.push(Reverse((a + b, next)));
            next += 1;
        }
        let mut lengths = Vec::new();
        for (i, &count) in counts.iter().enumerate() {
            if count == 0 {
                continue;
            }
            let mut j = i;
            let mut len = 0;
            while parents[j] != 0 {
                len += 1;
                j = parents[j];
            }
            lengths.push((len, i));
        }
        lengths.sort_unstable();
        if lengths.last()?.0 > 16 {
            floor *= 2;
            continue;
        }
        let mut codes = [(0, 0); 256];
        let mut code = 0;
        let mut prev = 0;
        let mut sizes = [0u8; 16];
        for &(len, i) in &lengths {
            code <<= len - prev;
            codes[i] = (code, len);
            code += 1;
            prev = len;
            sizes[len as usize - 1] = sizes[len as usize - 1].checked_add(1)?;
        }
        header.extend(sizes);
        header.extend(lengths.into_iter().map(|(_, i)| i as u8));
        return Some(codes);
    }
}
fn id(tag: u8) -> Option<usize> {
    if tag & 0xee != 0 {
        return None;
    }
    Some((tag & 1) as usize + 2 * (tag >> 4) as usize)
}

struct Scan<'a> {
    tables: [Table; 4],
    blocks: Vec<(usize, usize)>,
    mcus: usize,
    data: &'a [u8],
}
impl Scan<'_> {
    fn walk(&self, mut visit: impl FnMut(usize, u8, u32, u8)) -> Option<()> {
        let mut bits = Reader {
            data: self.data,
            bits: 0,
            n: 0,
        };
        for _ in 0..self.mcus {
            for &(dc, ac) in &self.blocks {
                let n = self.tables[dc].symbol(&mut bits)?;
                if n > 11 {
                    return None;
                }
                visit(dc, n, bits.take(n)?, n);
                let mut k = 1;
                while k < 64 {
                    let sym = self.tables[ac].symbol(&mut bits)?;
                    let n = sym & 15;
                    if n > 10 || n == 0 && sym != 0 && sym != 240 {
                        return None;
                    }
                    visit(ac, sym, bits.take(n)?, n);
                    if sym == 0 {
                        break;
                    }
                    k += 1 + (sym >> 4) as usize;
                    if k > 64 {
                        return None;
                    }
                }
            }
        }
        bits.data.starts_with(&[255, 217]).then_some(())
    }
}
fn word(b: &[u8]) -> Option<usize> {
    Some(u16::from_be_bytes([*b.first()?, *b.get(1)?]) as usize)
}

#[wasm_bindgen]
pub fn repack(src: &[u8]) -> Option<Vec<u8>> {
    if src.len() > 64_000_000 {
        return None;
    }
    let mut rest = src.strip_prefix(&[255, 216])?;
    let mut writer = Writer {
        out: vec![255, 216],
        ..Default::default()
    };
    let mut scan = Scan {
        tables: Default::default(),
        blocks: Vec::new(),
        mcus: 0,
        data: &[],
    };
    let mut components = Vec::new();
    let sos = loop {
        let marker = *rest.strip_prefix(&[255])?.first()?;
        let size = word(rest.get(2..)?)?;
        let mut data = rest.get(4..size + 2)?;
        let segment = &rest[..size + 2];
        rest = &rest[size + 2..];
        match marker {
            0xc4 => {
                while let Some((&tag, tail)) = data.split_first() {
                    data = tail;
                    scan.tables[id(tag)?] = Table::read(&mut data)?;
                }
                continue;
            }
            0xc0 => {
                if scan.mcus != 0 || *data.first()? != 8 {
                    return None;
                }
                let h = word(data.get(1..)?)?;
                let w = word(data.get(3..)?)?;
                let n = *data.get(5)? as usize;
                if !super::valid(w, h) || ![1, 3].contains(&n) || data.len() != 6 + 3 * n {
                    return None;
                }
                let (mut mx, mut my) = (1, 1);
                for c in data[6..].chunks_exact(3) {
                    let (x, y) = ((c[1] >> 4) as usize, (c[1] & 15) as usize);
                    if !(1..=4).contains(&x) || !(1..=4).contains(&y) {
                        return None;
                    }
                    mx = mx.max(x);
                    my = my.max(y);
                    components.push((c[0], x * y));
                }
                if n == 1 {
                    mx = 1;
                    my = 1;
                }
                scan.mcus = w.div_ceil(mx * 8) * h.div_ceil(my * 8);
            }
            0xda => {
                let n = components.len();
                if n == 0
                    || data.len() != 4 + 2 * n
                    || data[0] as usize != n
                    || !data.ends_with(&[0, 63, 0])
                {
                    return None;
                }
                for c in data[1..1 + 2 * n].chunks_exact(2) {
                    let count = components.iter().find(|v| v.0 == c[0])?.1;
                    let dc = c[1] >> 4;
                    let ac = c[1] & 15;
                    if dc > 1 || ac > 1 {
                        return None;
                    }
                    scan.blocks.extend(std::iter::repeat_n(
                        (dc as usize, 2 + ac as usize),
                        if n == 1 { 1 } else { count },
                    ));
                }
                if scan.blocks.len() > 10 {
                    return None;
                }
                scan.data = rest;
                break segment;
            }
            0xdb | 0xe0..=0xef | 0xfe => (),
            _ => return None,
        }
        writer.out.extend_from_slice(segment);
    };
    let mut counts = [[0u32; 256]; 4];
    scan.walk(|id, sym, _, _| counts[id][sym as usize] += 1)?;
    let mut codes = [[(0, 0); 256]; 4];
    let mut dht = Vec::new();
    for (i, freq) in counts.iter().enumerate() {
        if freq.iter().any(|&n| n > 0) {
            dht.push([0, 1, 16, 17][i]);
            codes[i] = optimize(freq, &mut dht)?;
        }
    }
    writer.out.extend([255, 196]);
    writer.out.extend(((dht.len() + 2) as u16).to_be_bytes());
    writer.out.extend(dht);
    writer.out.extend(sos);
    scan.walk(|id, sym, bits, n| {
        let (code, len) = codes[id][sym as usize];
        writer.put(code, len);
        writer.put(bits, n);
    })?;
    writer.put(127, 7);
    writer.out.extend([255, 217]);
    Some(writer.out)
}

#[test]
fn malformed() {
    let mut seed = 17u32;
    for len in 0..512 {
        let mut data = vec![255, 216, 255, 196, 0, 18];
        for _ in 0..len {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            data.push((seed >> 24) as u8);
        }
        assert!(repack(&data).is_none());
    }
}

#[test]
fn one_block_and_every_truncation() {
    // 8x8 grayscale. DC category 1 and AC end-of-block both have code 00.
    // A positive amplitude of one therefore gives 00 1 00 followed by padding.
    let mut data = vec![255, 216, 255, 219, 0, 67, 0];
    data.extend([1; 64]);
    data.extend([255, 192, 0, 11, 8, 0, 8, 0, 8, 1, 1, 17, 0]);
    for (tag, symbol) in [(0, 1), (16, 0)] {
        data.extend([255, 196, 0, 20, tag, 0, 1]);
        data.extend([0; 14]);
        data.push(symbol);
    }
    data.extend([255, 218, 0, 8, 1, 1, 0, 0, 63, 0, 0b00100111, 255, 217]);
    let packed = repack(&data).unwrap();
    // Each symbol now takes one bit. The amplitude must stay between them.
    assert!(packed.ends_with(&[0b01011111, 255, 217]));
    assert_eq!(repack(&packed).unwrap(), packed);
    for i in 0..data.len() {
        assert!(repack(&data[..i]).is_none());
    }
}
