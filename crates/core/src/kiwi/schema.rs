//! Binary schema reader/writer, matching kiwi-schema's `decodeBinarySchema` /
//! `encodeBinarySchema`.
//!
//! Layout: `varuint definitionCount`, then per definition
//! `string name`, `byte kind`, `varuint fieldCount`, then per field
//! `string name`, `varint type`, `byte isArray`, `varuint tag`.

use super::bytes::{err, Error, Reader, Result, Writer};

pub const BUILTIN_TYPES: [&str; 8] = [
    "bool", "byte", "int", "uint", "float", "string", "int64", "uint64",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Enum,
    Struct,
    Message,
}

impl Kind {
    pub fn as_index(self) -> u8 {
        match self {
            Kind::Enum => 0,
            Kind::Struct => 1,
            Kind::Message => 2,
        }
    }

    pub fn from_index(i: u8) -> Result<Self> {
        Ok(match i {
            0 => Kind::Enum,
            1 => Kind::Struct,
            2 => Kind::Message,
            other => return err(format!("unknown definition kind {other}")),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TypeRef {
    Bool,
    Byte,
    Int,
    Uint,
    Float,
    Str,
    Int64,
    Uint64,
    Def(usize),
}

impl TypeRef {
    pub fn is_scalar(&self) -> bool {
        !matches!(self, TypeRef::Def(_))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Field {
    pub name: String,
    pub ty: TypeRef,
    pub is_array: bool,
    /// Field tag used in message encoding.
    pub tag: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Definition {
    pub name: String,
    pub kind: Kind,
    pub fields: Vec<Field>,
}

#[derive(Debug, Clone, Default)]
pub struct Schema {
    pub definitions: Vec<Definition>,
}

impl Schema {
    pub fn definition_by_name(&self, name: &str) -> Option<&Definition> {
        self.definitions.iter().find(|d| d.name == name)
    }

    pub fn index_of(&self, name: &str) -> Option<usize> {
        self.definitions.iter().position(|d| d.name == name)
    }

    pub fn decode(bytes: &[u8]) -> Result<Schema> {
        let mut r = Reader::new(bytes);
        let count = r.read_varuint()? as usize;
        let mut defs: Vec<Definition> = Vec::with_capacity(count);
        let mut raw: Vec<(String, Kind, Vec<(String, i32, bool, u32)>)> = Vec::with_capacity(count);

        for _ in 0..count {
            let name = r.read_string()?;
            let kind = Kind::from_index(r.read_byte()?)?;
            let field_count = r.read_varuint()? as usize;
            let mut fields = Vec::with_capacity(field_count);
            for _ in 0..field_count {
                let fname = r.read_string()?;
                let ftype = r.read_varint()?;
                let is_array = r.read_byte()? != 0;
                let tag = r.read_varuint()?;
                fields.push((fname, ftype, is_array, tag));
            }
            raw.push((name, kind, fields));
        }

        for (name, kind, raw_fields) in raw {
            let mut fields = Vec::with_capacity(raw_fields.len());
            for (fname, ftype, is_array, tag) in raw_fields {
                let ty = if ftype < 0 {
                    let idx = (!ftype) as usize;
                    if idx >= BUILTIN_TYPES.len() {
                        return err(format!("invalid builtin type index {idx}"));
                    }
                    match idx {
                        0 => TypeRef::Bool,
                        1 => TypeRef::Byte,
                        2 => TypeRef::Int,
                        3 => TypeRef::Uint,
                        4 => TypeRef::Float,
                        5 => TypeRef::Str,
                        6 => TypeRef::Int64,
                        _ => TypeRef::Uint64,
                    }
                } else {
                    let idx = ftype as usize;
                    if idx >= count {
                        return err(format!("invalid definition type index {idx}"));
                    }
                    TypeRef::Def(idx)
                };
                fields.push(Field {
                    name: fname,
                    ty,
                    is_array,
                    tag,
                });
            }
            defs.push(Definition { name, kind, fields });
        }

        Ok(Schema { definitions: defs })
    }

    pub fn encode(&self) -> Result<Vec<u8>> {
        let mut w = Writer::new();
        w.write_varuint(self.definitions.len() as u32);
        for def in &self.definitions {
            w.write_string(&def.name)?;
            w.write_byte(def.kind.as_index());
            w.write_varuint(def.fields.len() as u32);
            for field in &def.fields {
                w.write_string(&field.name)?;
                let t = match field.ty {
                    TypeRef::Bool => !(0i32),
                    TypeRef::Byte => !(1i32),
                    TypeRef::Int => !(2i32),
                    TypeRef::Uint => !(3i32),
                    TypeRef::Float => !(4i32),
                    TypeRef::Str => !(5i32),
                    TypeRef::Int64 => !(6i32),
                    TypeRef::Uint64 => !(7i32),
                    TypeRef::Def(i) => i as i32,
                };
                w.write_varint(t);
                w.write_byte(field.is_array as u8);
                w.write_varuint(field.tag);
            }
        }
        Ok(w.into_vec())
    }
}

impl Definition {
    pub fn field_by_name(&self, name: &str) -> Option<&Field> {
        self.fields.iter().find(|f| f.name == name)
    }

    pub fn field_by_tag(&self, tag: u32) -> Option<&Field> {
        self.fields.iter().find(|f| f.tag == tag)
    }
}

pub fn schema_error(msg: impl Into<String>) -> Error {
    Error(msg.into())
}
