//! Kiwi binary primitives (mirrors kiwi-schema's `ByteBuffer`).
//!
//! Every number in a fig-kiwi payload goes through one of these encodings, so
//! this module is the foundation for both the schema reader and the message
//! encoder.

use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error(pub String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;

#[inline]
pub fn err<T>(msg: impl Into<String>) -> Result<T> {
    Err(Error(msg.into()))
}

#[derive(Default)]
pub struct Writer {
    pub buf: Vec<u8>,
}

impl Writer {
    pub fn new() -> Self {
        Self { buf: Vec::new() }
    }

    pub fn into_vec(self) -> Vec<u8> {
        self.buf
    }

    pub fn write_byte(&mut self, b: u8) {
        self.buf.push(b);
    }

    pub fn write_varuint(&mut self, mut v: u32) {
        loop {
            let byte = (v & 127) as u8;
            v >>= 7;
            if v == 0 {
                self.buf.push(byte);
                return;
            }
            self.buf.push(byte | 128);
        }
    }

    pub fn write_varint(&mut self, v: i32) {
        // zigzag, same as `(value << 1 ^ value >> 31) >>> 0`
        self.write_varuint(((v << 1) ^ (v >> 31)) as u32);
    }

    pub fn write_varuint64(&mut self, mut v: u64) {
        loop {
            let byte = (v & 127) as u8;
            v >>= 7;
            if v == 0 {
                self.buf.push(byte);
                return;
            }
            self.buf.push(byte | 128);
        }
    }

    pub fn write_varint64(&mut self, v: i64) {
        let u = if v < 0 {
            !((v as u64) << 1)
        } else {
            (v as u64) << 1
        };
        self.write_varuint64(u);
    }

    pub fn write_varfloat(&mut self, v: f32) {
        let bits = v.to_bits().rotate_left(9);
        if bits & 255 == 0 {
            // matches kiwi: a float whose low byte is zero collapses to "0"
            self.buf.push(0);
            return;
        }
        self.buf.extend_from_slice(&bits.to_le_bytes());
    }

    pub fn write_string(&mut self, s: &str) -> Result<()> {
        if s.contains('\0') {
            return err("string contains NUL character");
        }
        self.buf.extend_from_slice(s.as_bytes());
        self.buf.push(0);
        Ok(())
    }

    pub fn write_bytes(&mut self, bytes: &[u8]) {
        self.write_varuint(bytes.len() as u32);
        self.buf.extend_from_slice(bytes);
    }
}

pub struct Reader<'a> {
    data: &'a [u8],
    pub pos: usize,
}

impl<'a> Reader<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    pub fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }

    pub fn read_byte(&mut self) -> Result<u8> {
        if self.pos >= self.data.len() {
            return err("read past end of buffer");
        }
        let b = self.data[self.pos];
        self.pos += 1;
        Ok(b)
    }

    pub fn read_varuint(&mut self) -> Result<u32> {
        let mut value: u32 = 0;
        let mut shift = 0;
        loop {
            let byte = self.read_byte()?;
            value |= ((byte & 127) as u32) << shift;
            shift += 7;
            if byte & 128 == 0 || shift >= 35 {
                break;
            }
        }
        Ok(value)
    }

    pub fn read_varint(&mut self) -> Result<i32> {
        let v = self.read_varuint()?;
        Ok(if v & 1 != 0 {
            !((v >> 1) as i32)
        } else {
            (v >> 1) as i32
        })
    }

    pub fn read_varuint64(&mut self) -> Result<u64> {
        let mut value: u64 = 0;
        let mut shift = 0;
        loop {
            let byte = self.read_byte()?;
            if byte & 128 != 0 && shift < 56 {
                value |= ((byte & 127) as u64) << shift;
                shift += 7;
            } else {
                value |= (byte as u64) << shift;
                return Ok(value);
            }
        }
    }

    pub fn read_varint64(&mut self) -> Result<i64> {
        let u = self.read_varuint64()?;
        Ok(if u & 1 != 0 { !(u >> 1) as i64 } else { (u >> 1) as i64 })
    }

    pub fn read_varfloat(&mut self) -> Result<f32> {
        let first = self.read_byte()?;
        if first == 0 {
            return Ok(0.0);
        }
        let b2 = self.read_byte()?;
        let b3 = self.read_byte()?;
        let b4 = self.read_byte()?;
        let bits = u32::from_le_bytes([first, b2, b3, b4]).rotate_right(9);
        Ok(f32::from_bits(bits))
    }

    pub fn read_string(&mut self) -> Result<String> {
        let mut bytes = Vec::new();
        loop {
            let b = self.read_byte()?;
            if b == 0 {
                break;
            }
            bytes.push(b);
        }
        String::from_utf8(bytes).map_err(|e| Error(format!("invalid UTF-8 in string: {e}")))
    }

    pub fn read_bytes(&mut self) -> Result<&'a [u8]> {
        let len = self.read_varuint()? as usize;
        let end = self.pos + len;
        if end > self.data.len() {
            return err("read array out of bounds");
        }
        let slice = &self.data[self.pos..end];
        self.pos = end;
        Ok(slice)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn varuint_roundtrip() {
        for v in [0u32, 1, 127, 128, 300, 1 << 20, u32::MAX] {
            let mut w = Writer::new();
            w.write_varuint(v);
            let buf = w.into_vec();
            let mut r = Reader::new(&buf);
            assert_eq!(r.read_varuint().unwrap(), v);
            assert_eq!(r.remaining(), 0);
        }
    }

    #[test]
    fn varint_roundtrip() {
        for v in [0i32, 1, -1, 63, -64, i32::MIN, i32::MAX] {
            let mut w = Writer::new();
            w.write_varint(v);
            let buf = w.into_vec();
            let mut r = Reader::new(&buf);
            assert_eq!(r.read_varint().unwrap(), v);
        }
    }

    #[test]
    fn varfloat_roundtrip() {
        for v in [0.0f32, 1.0, -1.0, 0.5, 3.14159, 1e-7, 123456.789] {
            let mut w = Writer::new();
            w.write_varfloat(v);
            let buf = w.into_vec();
            let mut r = Reader::new(&buf);
            assert_eq!(r.read_varfloat().unwrap(), v);
        }
    }

    #[test]
    fn string_roundtrip() {
        let mut w = Writer::new();
        w.write_string("héllo wörld ✳").unwrap();
        let buf = w.into_vec();
        let mut r = Reader::new(&buf);
        assert_eq!(r.read_string().unwrap(), "héllo wörld ✳");
    }
}
