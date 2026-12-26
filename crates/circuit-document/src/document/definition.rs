//! Structural comparison across saves and independent language bindings.
//! Preserve layer order and the order of stacked components. Ignore record
//! order at distinct sites and the direction used to store a wire.
use super::{BTreeMap, Document, Error, HashSet, Result, digest};
use xmltree::{Element, XMLNode};

impl Document {
    pub fn definition_hashes(&self) -> Result<BTreeMap<String, String>> {
        let tree = &self.source.tree;
        tree.named(tree.root(), "circuit")
            .map(|index| {
                let name = tree.get(index, "name").into_owned();
                let sheet = Element::parse(tree.source(index).as_bytes())
                    .map_err(|e| Error::InvalidDocument(e.to_string()))?;
                Ok((name, signature(sheet)))
            })
            .collect()
    }
}

fn property(e: &Element, k: &str) -> String {
    e.attributes.get(k).cloned().unwrap_or_default()
}
fn signature(mut sheet: Element) -> String {
    let mut records = Vec::new();
    let mut ordered = Vec::new();
    for mut item in sheet.children.drain(..) {
        let Some(part) = item.as_mut_element() else {
            ordered.push(item);
            continue;
        };
        match part.name.as_str() {
            "comp" => {
                let mut seen = HashSet::new();
                if part.children.iter().all(|n| {
                    n.as_element().is_some_and(|a| {
                        a.name == "a"
                            && a.attributes
                                .get("name")
                                .is_some_and(|k| !k.is_empty() && seen.insert(k))
                    })
                }) {
                    part.children
                        .sort_by_cached_key(|n| property(n.as_element().unwrap(), "name"));
                }
            }
            "wire" => {
                let a = property(part, "from");
                let b = property(part, "to");
                if !b.is_empty() && b < a {
                    part.attributes.insert("from".into(), b);
                    part.attributes.insert("to".into(), a);
                }
            }
            _ => {
                ordered.push(item);
                continue;
            }
        }
        let key = (
            part.name.clone(),
            property(part, "loc"),
            property(part, "from"),
            property(part, "to"),
        );
        records.push((key, item));
    }
    records.sort_by(|a, b| a.0.cmp(&b.0));
    ordered.extend(records.into_iter().map(|(_, n)| n));
    sheet.children = ordered;
    // Structured attributes avoid dependence on XML hash-map ordering.
    fn encode(e: &Element, out: &mut Vec<u8>) {
        let attrs: BTreeMap<_, _> = e.attributes.iter().collect();
        serde_json::to_writer(&mut *out, &(&e.namespace, &e.prefix, &e.name, attrs)).unwrap();
        out.push(b'[');
        for node in &e.children {
            match node {
                XMLNode::Element(child) => encode(child, out),
                XMLNode::Text(t) | XMLNode::CData(t) => {
                    serde_json::to_writer(&mut *out, t).unwrap()
                }
                _ => continue,
            }
            out.push(b',');
        }
        out.push(b']');
    }
    let mut bytes = Vec::new();
    encode(&sheet, &mut bytes);
    digest(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn record_order_is_incidental_but_layer_order_matters() {
        fn hash(content: &str) -> String {
            signature(Element::parse(format!("<circuit>{content}</circuit>").as_bytes()).unwrap())
        }
        let layers = "<appear><rect/><ellipse/></appear>";
        let part = "<comp loc='(0,0)'><a name='x' val='1'/><a name='y' val='2'/></comp>";
        let wire = "<wire from='(0,0)' to='(10,0)'/>";
        let old = hash(&format!("{layers}{part}{wire}"));
        assert_eq!(
            old,
            hash(&format!(
                "<wire to='(0,0)' from='(10,0)'/><comp loc='(0,0)'><a name='y' val='2'/><a name='x' val='1'/></comp>{layers}"
            ))
        );
        assert_ne!(
            old,
            hash(&format!("{layers}{part}{}", wire.replace("10", "20")))
        );
        assert_ne!(
            old,
            hash(&format!("{layers}{}{wire}", part.replace("'1'", "'0'")))
        );
        assert_ne!(
            old,
            hash(&format!("<appear><ellipse/><rect/></appear>{part}{wire}"))
        );
        assert_ne!(
            hash("<comp loc='a' name='x'/><comp loc='a' name='y'/>"),
            hash("<comp loc='a' name='y'/><comp loc='a' name='x'/>")
        );
    }
}
