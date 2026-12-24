//! Build a populated request, leaving field names and JSON encoding to prost-reflect.

use protox::{
    file::{FileResolver, GoogleFileResolver},
    prost_reflect::{DescriptorPool, DynamicMessage, Kind, MapKey, MessageDescriptor, Value},
};

// An Any requires a concrete type URL even when the payload is empty. Make this
// placeholder available both when rendering the example and when sending it.
pub(super) fn register_any_payload(pool: &mut DescriptorPool) -> Result<(), String> {
    if pool.get_message_by_name("google.protobuf.Any").is_some()
        && pool.get_message_by_name("google.protobuf.Empty").is_none()
    {
        let empty = GoogleFileResolver::new()
            .open_file("google/protobuf/empty.proto")
            .map_err(|e| e.to_string())?;
        pool.add_file_descriptor_proto(empty.file_descriptor_proto().clone())
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub(super) fn request_json(desc: &MessageDescriptor) -> String {
    let mut builder = SampleBuilder {
        path: Vec::new(),
        remaining_fields: 8192,
    };
    super::message_to_json(&builder.message(desc)).unwrap_or_default()
}

struct SampleBuilder {
    path: Vec<MessageDescriptor>,
    remaining_fields: usize,
}

impl SampleBuilder {
    fn message(&mut self, desc: &MessageDescriptor) -> DynamicMessage {
        let mut msg = DynamicMessage::new(desc.clone());
        match desc.full_name() {
            "google.protobuf.Any" => {
                msg.set_field_by_name(
                    "type_url",
                    Value::String("type.googleapis.com/google.protobuf.Empty".into()),
                );
                return msg;
            }
            "google.protobuf.Value" => {
                msg.set_field_by_name("string_value", Value::String("value".into()));
                return msg;
            }
            "google.protobuf.FieldMask" => return msg,
            _ => {}
        }

        // Only stop at a cycle in this branch. Two sibling fields of the same
        // type both need examples. Bound deep and wide acyclic schemas as well.
        let expand = self.path.len() < 24 && !self.path.contains(desc);
        self.path.push(desc.clone());
        self.remaining_fields = self.remaining_fields.saturating_sub(desc.fields().len());
        for field in desc.fields() {
            // A oneof accepts exactly one of its alternatives. A proto3 optional
            // field has a synthetic oneof containing only itself.
            if let Some(group) = field.containing_oneof()
                && group.fields().next().as_ref() != Some(&field)
            {
                continue;
            }

            let kind = field.kind();
            if kind.as_message().is_some() && (!expand || self.remaining_fields == 0) {
                continue;
            }
            let value = if field.is_map() {
                let entry = kind.as_message().expect("map entry");
                let key = match entry.map_entry_key_field().kind() {
                    Kind::String => MapKey::String("key".into()),
                    kind => MapKey::default_value(&kind),
                };
                let value = self.element(&entry.map_entry_value_field().kind());
                Value::Map([(key, value)].into())
            } else if field.is_list() {
                Value::List(vec![self.element(&kind)])
            } else if let Kind::Message(child) = kind {
                Value::Message(self.message(&child))
            } else if field.supports_presence() {
                field.default_value()
            } else {
                // The ProtoJSON serializer already includes implicit scalar defaults.
                continue;
            };
            msg.set_field(&field, value);
        }
        self.path.pop();
        msg
    }

    fn element(&mut self, kind: &Kind) -> Value {
        match kind {
            Kind::Message(child) => Value::Message(self.message(child)),
            _ => kind.default_value(),
        }
    }
}
