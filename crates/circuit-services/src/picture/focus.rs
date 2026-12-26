//! One immutable placement for both the desktop indicator and the PNG.
mod ink;
#[cfg(test)]
mod tests;

use super::{Native, Revision, Trial, Value, Viewport, json};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use vibe_circuit_document::{Circuit, Point};

const BAD_TARGET: &str = "无法在指定电路中确认所指的元件、端口或导线。";
const BAD_PATH: &str = "子电路实例路径与指定电路不符。";
const TOO_LARGE: &str = "所指位置相距太远，无法完整绘制，请分开取图。";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    root: String,
    instance: Vec<String>,
    items: Vec<Target>,
}

#[derive(Copy, Clone, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Component,
    Wire,
    Port,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Target {
    kind: Kind,
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    port: Option<u32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    mark: bool,
}

#[derive(Deserialize, Serialize, Clone, Copy)]
struct Rect {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Serialize)]
struct Located {
    #[serde(flatten)]
    target: Target,
    #[serde(flatten)]
    rect: Rect,
}

#[derive(Serialize)]
struct Focus {
    root: String,
    instance: Vec<String>,
    circuit: String,
    items: Vec<Located>,
    #[serde(skip)]
    context: Vec<Rect>,
}

impl Request {
    fn read(value: &Value) -> Result<Self, String> {
        let items = value["items"].as_array().ok_or(BAD_TARGET)?;
        if !(1..=128).contains(&items.len()) {
            return Err("请一次指出 1 至 128 个位置。".into());
        }
        if value["instance"].as_array().ok_or(BAD_PATH)?.len() > 64 {
            return Err("子电路实例路径不能超过 64 层。".into());
        }
        let request = Self::deserialize(value).map_err(|_| BAD_TARGET)?;
        let mut seen = HashSet::new();
        for (item, raw) in request.items.iter().zip(items) {
            if !raw.is_object()
                || item.id.is_empty()
                || (item.kind == Kind::Port) != item.port.is_some()
                || raw.get("port").is_some_and(Value::is_null)
                || raw.get("mark").is_some_and(|m| m != true)
                || !seen.insert((item.kind, &item.id, item.port))
            {
                return Err(BAD_TARGET.into());
            }
        }
        Ok(request)
    }

    fn page(&self, revision: &Revision, sheet: &str) -> Result<Circuit, String> {
        let mut names = HashSet::new();
        if revision
            .circuit_headers()
            .into_iter()
            .any(|h| !names.insert(h.name))
        {
            return Err("电路名重复，无法确认位置。".into());
        }
        // Each step must enter a distinct local definition. Revisiting
        // a definition along this one path would be a recursive instance.
        let mut page = |name: &str| {
            if name.is_empty() || !names.remove(name) {
                return Err(BAD_PATH.to_string());
            }
            revision
                .circuit_view(name)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| BAD_PATH.into())
        };
        let mut circuit = page(&self.root)?;
        for id in &self.instance {
            let child = circuit
                .components
                .iter()
                .find(|part| part.id == *id && part.library.is_none())
                .ok_or(BAD_PATH)?;
            circuit = page(&child.name)?;
        }
        if circuit.name != sheet {
            return Err(BAD_PATH.into());
        }
        Ok(circuit)
    }
}

impl Target {
    fn locate(
        &self,
        page: &Circuit,
        components: &[Value],
        context: &mut Vec<Rect>,
    ) -> Result<Rect, String> {
        if self.kind == Kind::Wire {
            // A document wire can cover several native atoms after junction
            // repair. Use both original endpoints, never the first atom or net.
            let wire = page
                .wires
                .iter()
                .find(|w| w.id == self.id)
                .ok_or(BAD_TARGET)?;
            let (a, b) = (wire.from, wire.to);
            if a == b || (a.x != b.x && a.y != b.y) {
                return Err(BAD_TARGET.into());
            }
            return Ok(Rect {
                x: a.x.min(b.x),
                y: a.y.min(b.y),
                width: a.x.abs_diff(b.x),
                height: a.y.abs_diff(b.y),
            });
        }
        let part = page
            .components
            .iter()
            .find(|p| p.id == self.id)
            .ok_or(BAD_TARGET)?;
        let measured = components
            .iter()
            .find(|p| p["componentId"] == self.id)
            .ok_or(BAD_TARGET)?;
        if Point::deserialize(&measured["location"]).map_err(|_| BAD_TARGET)? != part.location {
            return Err(BAD_TARGET.into());
        }
        let body = Rect::deserialize(&measured["bounds"]).map_err(|_| BAD_TARGET)?;
        if body.x.checked_add_unsigned(body.width).is_none()
            || body.y.checked_add_unsigned(body.height).is_none()
        {
            return Err(BAD_TARGET.into());
        }
        if let Some(label) = measured.get("labelBounds").filter(|b| !b.is_null()) {
            context.push(Rect::deserialize(label).map_err(|_| BAD_TARGET)?);
        }
        let Some(index) = self.port else {
            return Ok(body);
        };
        context.push(body);
        let end = measured["ends"]
            .as_array()
            .and_then(|ends| ends.iter().find(|p| p["index"] == index))
            .ok_or(BAD_TARGET)?;
        let Point { x, y } = Point::deserialize(&end["location"]).map_err(|_| BAD_TARGET)?;
        Ok(Rect {
            x,
            y,
            width: 0,
            height: 0,
        })
    }
}

async fn measure(
    native: &mut Native,
    revision: &Revision,
    sheet: &str,
    focus: &Value,
) -> Result<Focus, String> {
    let request = Request::read(focus)?;
    let page = request.page(revision, sheet)?;
    let layout = native.layout(revision, sheet).await?;
    let components = layout["focus"]["components"].as_array().ok_or(BAD_TARGET)?;
    let mut context = Vec::new();
    let mut items = Vec::with_capacity(request.items.len());
    for target in request.items {
        let rect = target.locate(&page, components, &mut context)?;
        items.push(Located { target, rect });
    }
    Ok(Focus {
        root: request.root,
        instance: request.instance,
        circuit: page.name,
        items,
        context,
    })
}

impl Focus {
    fn viewport(&self) -> Result<Viewport, String> {
        // Keep the owner's body and pin caption in context without turning
        // them into additional highlights. A lone port still needs neighbors.
        let axis = |extent: fn(Rect) -> (i32, u32), minimum: i64, padding: i64| {
            let mut low = i64::MAX;
            let mut high = i64::MIN;
            for r in self
                .items
                .iter()
                .map(|i| i.rect)
                .chain(self.context.iter().copied())
            {
                let (start, size) = extent(r);
                low = low.min(i64::from(start));
                high = high.max(i64::from(start) + i64::from(size));
            }
            let size = (high - low + 2 * padding).max(minimum);
            let start = low - (size - (high - low)) / 2;
            if size > 8000 || start <= i64::from(i32::MIN) || start + size > i64::from(i32::MAX) {
                return Err(TOO_LARGE);
            }
            Ok((start as i32, size as u32))
        };
        let (x, width) = axis(|r| (r.x, r.width), 210, 48)?;
        let (y, height) = axis(|r| (r.y, r.height), 128, 36)?;
        Ok(super::detailed(Viewport {
            x,
            y,
            width,
            height,
            scale: 1.0,
        }))
    }
}

/// Resolve `{root, instance, items}` on this revision. The instance is an
/// ordered path of local component IDs, empty for a definition. Each item
/// identifies a component or wire by `kind` and `id`. A `port` item uses
/// the owner's ID plus its zero-based `port`. Optional `mark: true` adds
/// emphasis. No submitted pixel coordinates are accepted.
///
/// The result includes the sheet name and a rectangle in circuit units for
/// each item. A port is a point, a wire is its original document segment.
pub async fn resolve(
    native: &mut Native,
    revision: &Revision,
    sheet: &str,
    focus: &Value,
) -> Result<Value, String> {
    let focus = measure(native, revision, sheet, focus).await?;
    Ok(json!(focus))
}

/// The crop and indicator share one measurement. A trial still runs against
/// the named definition in isolation, never against a running instance.
/// A successful image covers all requested items (`complete`), with the
/// same geometry as [resolve] returned under `focus` in the metadata.
pub async fn render_focused(
    native: &mut Native,
    revision: &Revision,
    sheet: &str,
    trial: Option<&Trial>,
    focus: &Value,
) -> Result<(Value, Vec<u8>), String> {
    let focus = measure(native, revision, sheet, focus).await?;
    let area = focus.viewport()?;
    let (mut info, png) = super::draw(native, revision, sheet, trial, area, true).await?;
    let marked = ink::paint(&png, area, &focus.items)?;
    info["focus"] = json!(focus);
    Ok((info, marked))
}
