//! Generic kiwi message model plus schema-driven encoder/decoder.
//!
//! A `Message` is an ordered list of (field name, value) pairs. Encoding walks
//! the schema definition (not the message) so field order and tags always match
//! what Figma expects; fields absent from the message are simply skipped.

pub mod bytes;
pub mod media;
pub mod payload;
pub mod schema;

use self::bytes::{err, Error, Reader, Result, Writer};
use self::schema::{Definition, Field, Kind, Schema, TypeRef};

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Bool(bool),
    Byte(u8),
    Int(i32),
    Uint(u32),
    Float(f32),
    Str(String),
    Int64(i64),
    Uint64(u64),
    /// ENUM definition value (encoded as varuint).
    Enum(u32),
    /// STRUCT or MESSAGE definition value.
    Object(Message),
    Array(Vec<Value>),
}

impl Value {
    pub fn as_message(&self) -> Option<&Message> {
        match self {
            Value::Object(m) => Some(m),
            _ => None,
        }
    }

    pub fn as_message_mut(&mut self) -> Option<&mut Message> {
        match self {
            Value::Object(m) => Some(m),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::Str(s) => Some(s),
            _ => None,
        }
    }

    pub fn as_f32(&self) -> Option<f32> {
        match self {
            Value::Float(f) => Some(*f),
            _ => None,
        }
    }

    pub fn as_u32(&self) -> Option<u32> {
        match self {
            Value::Uint(u) => Some(*u),
            Value::Enum(u) => Some(*u),
            _ => None,
        }
    }

    pub fn as_i32(&self) -> Option<i32> {
        match self {
            Value::Int(i) => Some(*i),
            Value::Enum(u) => Some(*u as i32),
            _ => None,
        }
    }

    pub fn as_f32_slice(&self) -> Option<Vec<f32>> {
        match self {
            Value::Array(items) => items.iter().map(|v| v.as_f32()).collect(),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Message {
    pub fields: Vec<(String, Value)>,
}

impl Message {
    pub fn new() -> Self {
        Self { fields: Vec::new() }
    }

    pub fn set(&mut self, name: &str, value: Value) {
        if let Some(slot) = self.fields.iter_mut().find(|(n, _)| n == name) {
            slot.1 = value;
        } else {
            self.fields.push((name.to_string(), value));
        }
    }

    pub fn get(&self, name: &str) -> Option<&Value> {
        self.fields.iter().find(|(n, _)| n == name).map(|(_, v)| v)
    }

    pub fn get_mut(&mut self, name: &str) -> Option<&mut Value> {
        self.fields.iter_mut().find(|(n, _)| n == name).map(|(_, v)| v)
    }

    pub fn remove(&mut self, name: &str) -> Option<Value> {
        let idx = self.fields.iter().position(|(n, _)| n == name)?;
        Some(self.fields.remove(idx).1)
    }

    pub fn with(mut self, name: &str, value: Value) -> Self {
        self.set(name, value);
        self
    }

    pub fn sub(&self, name: &str) -> Option<&Message> {
        self.get(name).and_then(|v| v.as_message())
    }

    pub fn array(&self, name: &str) -> Option<&[Value]> {
        match self.get(name) {
            Some(Value::Array(items)) => Some(items),
            _ => None,
        }
    }

    pub fn float(&self, name: &str) -> Option<f32> {
        self.get(name).and_then(|v| v.as_f32())
    }

    pub fn uint(&self, name: &str) -> Option<u32> {
        self.get(name).and_then(|v| v.as_u32())
    }

    pub fn int(&self, name: &str) -> Option<i32> {
        self.get(name).and_then(|v| v.as_i32())
    }

    pub fn text(&self, name: &str) -> Option<&str> {
        self.get(name).and_then(|v| v.as_str())
    }

    pub fn boolean(&self, name: &str) -> Option<bool> {
        match self.get(name) {
            Some(Value::Bool(b)) => Some(*b),
            _ => None,
        }
    }
}

pub struct Codec<'a> {
    schema: &'a Schema,
}

impl<'a> Codec<'a> {
    pub fn new(schema: &'a Schema) -> Self {
        Self { schema }
    }

    pub fn schema(&self) -> &Schema {
        self.schema
    }

    // ---------- encoding ----------

    pub fn encode_message(&self, def: &Definition, msg: &Message) -> Result<Vec<u8>> {
        let mut w = Writer::new();
        self.write_definition(&mut w, def, msg)?;
        Ok(w.into_vec())
    }

    pub fn encode_by_name(&self, name: &str, msg: &Message) -> Result<Vec<u8>> {
        let def = self
            .schema
            .definition_by_name(name)
            .ok_or_else(|| crate::kiwi::bytes::Error(format!("unknown definition {name}")))?;
        self.encode_message(def, msg)
    }

    fn write_definition(&self, w: &mut Writer, def: &Definition, msg: &Message) -> Result<()> {
        match def.kind {
            // Messages are tag-keyed, so field order is free: keep the order the
            // caller stored them in (this is what makes round-trips byte-identical,
            // since Figma itself does not emit schema order).
            Kind::Message => {
                for (name, value) in &msg.fields {
                    let field = def.field_by_name(name).ok_or_else(|| {
                        Error(format!("message {} has unknown field `{name}`", def.name))
                    })?;
                    w.write_varuint(field.tag);
                    self.write_value(w, field, value, &def.name)?;
                }
                w.write_varuint(0);
            }
            // Structs are positional: every field must be written, in schema order.
            Kind::Enum => return err(format!("cannot encode ENUM {} as a message", def.name)),
            Kind::Struct => {
                for field in &def.fields {
                    let value = msg.get(&field.name).ok_or_else(|| {
                        Error(format!(
                            "struct {} is missing required field `{}`",
                            def.name, field.name
                        ))
                    })?;
                    self.write_value(w, field, value, &def.name)?;
                }
            }
        }
        Ok(())
    }

    fn write_value(&self, w: &mut Writer, field: &Field, value: &Value, owner: &str) -> Result<()> {
        if field.is_array {
            let Value::Array(items) = value else {
                return err(format!("field {owner}.{} expects an array", field.name));
            };
            w.write_varuint(items.len() as u32);
            for item in items {
                self.write_scalar(w, field, item, owner)?;
            }
            return Ok(());
        }
        self.write_scalar(w, field, value, owner)
    }

    fn write_scalar(&self, w: &mut Writer, field: &Field, value: &Value, owner: &str) -> Result<()> {
        let mismatch = || {
            crate::kiwi::bytes::Error(format!(
                "field {owner}.{} has incompatible value {value:?}",
                field.name
            ))
        };
        match (&field.ty, value) {
            (TypeRef::Bool, Value::Bool(b)) => w.write_byte(*b as u8),
            (TypeRef::Byte, Value::Byte(b)) => w.write_byte(*b),
            (TypeRef::Byte, Value::Uint(u)) => w.write_byte(*u as u8),
            (TypeRef::Int, Value::Int(i)) => w.write_varint(*i),
            (TypeRef::Int, Value::Enum(u)) => w.write_varint(*u as i32),
            (TypeRef::Uint, Value::Uint(u)) => w.write_varuint(*u),
            (TypeRef::Uint, Value::Enum(u)) => w.write_varuint(*u),
            (TypeRef::Float, Value::Float(f)) => w.write_varfloat(*f),
            (TypeRef::Str, Value::Str(s)) => w.write_string(s)?,
            (TypeRef::Int64, Value::Int64(i)) => w.write_varint64(*i),
            (TypeRef::Uint64, Value::Uint64(u)) => w.write_varuint64(*u),
            (TypeRef::Uint64, Value::Uint(u)) => w.write_varuint64(*u as u64),
            (TypeRef::Def(idx), _) => {
                let def = &self.schema.definitions[*idx];
                match def.kind {
                    Kind::Enum => match value {
                        Value::Enum(v) | Value::Uint(v) => w.write_varuint(*v),
                        Value::Int(v) => w.write_varuint(*v as u32),
                        other => return Err(mismatch_for(owner, field, other)),
                    },
                    Kind::Struct | Kind::Message => match value {
                        Value::Object(m) => self.write_definition(w, def, m)?,
                        other => return Err(mismatch_for(owner, field, other)),
                    },
                }
            }
            _ => return Err(mismatch()),
        }
        Ok(())
    }

    // ---------- decoding ----------

    pub fn decode_message(&self, def: &Definition, bytes: &[u8]) -> Result<Message> {
        let mut r = Reader::new(bytes);
        let msg = self.read_definition(&mut r, def)?;
        Ok(msg)
    }

    pub fn decode_by_name(&self, name: &str, bytes: &[u8]) -> Result<Message> {
        let def = self
            .schema
            .definition_by_name(name)
            .ok_or_else(|| crate::kiwi::bytes::Error(format!("unknown definition {name}")))?;
        self.decode_message(def, bytes)
    }

    fn read_definition(&self, r: &mut Reader, def: &Definition) -> Result<Message> {
        let mut msg = Message::new();
        if def.kind == Kind::Message {
            loop {
                let tag = r.read_varuint()?;
                if tag == 0 {
                    break;
                }
                let Some(field) = def.field_by_tag(tag) else {
                    return err(format!(
                        "unknown field tag {tag} in message {}",
                        def.name
                    ));
                };
                let value = self.read_value(r, field, &def.name)?;
                msg.set(&field.name, value);
            }
        } else {
            for field in &def.fields {
                let value = self.read_value(r, field, &def.name)?;
                msg.set(&field.name, value);
            }
        }
        Ok(msg)
    }

    fn read_value(&self, r: &mut Reader, field: &Field, owner: &str) -> Result<Value> {
        if field.is_array {
            let count = r.read_varuint()? as usize;
            let mut items = Vec::with_capacity(count.min(1 << 20));
            for _ in 0..count {
                items.push(self.read_scalar(r, field, owner)?);
            }
            return Ok(Value::Array(items));
        }
        self.read_scalar(r, field, owner)
    }

    fn read_scalar(&self, r: &mut Reader, field: &Field, _owner: &str) -> Result<Value> {
        Ok(match &field.ty {
            TypeRef::Bool => Value::Bool(r.read_byte()? != 0),
            TypeRef::Byte => Value::Byte(r.read_byte()?),
            TypeRef::Int => Value::Int(r.read_varint()?),
            TypeRef::Uint => Value::Uint(r.read_varuint()?),
            TypeRef::Float => Value::Float(r.read_varfloat()?),
            TypeRef::Str => Value::Str(r.read_string()?),
            TypeRef::Int64 => Value::Int64(r.read_varint64()?),
            TypeRef::Uint64 => Value::Uint64(r.read_varuint64()?),
            TypeRef::Def(idx) => {
                let def = &self.schema.definitions[*idx];
                match def.kind {
                    Kind::Enum => Value::Enum(r.read_varuint()?),
                    _ => Value::Object(self.read_definition(r, def)?),
                }
            }
        })
    }
}

fn mismatch_for(owner: &str, field: &Field, value: &Value) -> crate::kiwi::bytes::Error {
    crate::kiwi::bytes::Error(format!(
        "field {owner}.{} has incompatible value {value:?}",
        field.name
    ))
}
