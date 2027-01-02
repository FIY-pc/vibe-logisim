//! Resolve relative routing instructions using the same observation that
//! proves the final edit. Clients never have to reconstruct physical nets.
use super::{
    Action, Document, Native, Observation, Point, Request, Terminal, batch, branch, observe, on,
    point,
};
use crate::builtin::Nets;
use serde::Deserialize;
use std::collections::BTreeSet;

#[derive(Clone, Copy, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    Horizontal,
    Vertical,
}

#[derive(Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RouteIntent {
    pub action: Action,
    pub source: Terminal,
    pub target: Terminal,
    #[ts(optional)]
    pub tap: Option<Point>,
    #[serde(default)]
    pub via: Vec<Point>,
    #[ts(optional)]
    pub tap_x: Option<i32>,
    #[ts(optional)]
    pub tap_y: Option<i32>,
    #[ts(optional)]
    pub x: Option<i32>,
    #[ts(optional)]
    pub y: Option<i32>,
    #[ts(optional)]
    pub first: Option<Direction>,
}

pub struct RouteError {
    pub code: &'static str,
    pub message: String,
}
impl From<String> for RouteError {
    fn from(message: String) -> Self {
        Self {
            code: "REWIRE",
            message,
        }
    }
}
fn invalid(message: &str) -> RouteError {
    message.to_owned().into()
}

fn branch_point(
    physical: &Nets,
    source: Point,
    axis: usize,
    value: i32,
    sdk_errors: bool,
) -> Result<Point, RouteError> {
    // Physical runs stop at a terminal, even if its signal continues
    // through a tunnel. Count the two halves of a T only once.
    let owner = physical
        .paint
        .iter()
        .find_map(|&([x, y, u, v], net)| on(point(source), (x, y), (u, v)).then_some(net));
    let mut found = BTreeSet::new();
    for &([x, y, u, v], net) in &physical.paint {
        if Some(net) != owner {
            continue;
        }
        let (a, b) = ([x, y][axis], [u, v][axis]);
        if a != b && (a.min(b)..=a.max(b)).contains(&value) {
            found.insert(if axis == 0 { (value, y) } else { (x, value) });
        }
    }
    if found.len() != 1 {
        let axis = ["X", "Y"][axis];
        let count = found.len();
        return Err(RouteError {
            code: if found.is_empty() {
                "NOT_FOUND"
            } else {
                "AMBIGUOUS"
            },
            message: if sdk_errors {
                format!(
                    "Found {count} possible branch points at {axis}={value}. Check the source wire or specify an exact tap."
                )
            } else {
                format!("{axis}={value} 处有 {count} 个分支位置，请检查源线或指定分支点")
            },
        });
    }
    let (x, y) = found.pop_first().unwrap();
    Ok(Point { x, y })
}

fn corners(
    start: Point,
    end: Point,
    first: usize,
    positions: [Option<i32>; 2],
) -> Result<Vec<Point>, RouteError> {
    if positions[first].is_none() && positions[1 - first].is_some() {
        return Err(invalid("首段方向与指定行列不符"));
    }
    let count = positions.iter().flatten().count();
    let mut path = vec![[start.x, start.y]];
    for leg in 0..count + 2 {
        let axis = (first + leg) % 2;
        let next = if leg < count {
            positions[axis].ok_or_else(|| invalid("缺少转向位置"))?
        } else {
            [end.x, end.y][axis]
        };
        let mut pt = *path.last().unwrap();
        if pt[axis] == next {
            continue;
        }
        if path.len() >= 2 {
            let prev = path[path.len() - 2];
            if prev[1 - axis] == pt[1 - axis] {
                if next.cmp(&pt[axis]) != pt[axis].cmp(&prev[axis]) {
                    return Err(invalid("指定行列会使导线原路折返"));
                }
                path.pop();
            }
        }
        pt[axis] = next;
        path.push(pt);
    }
    path.pop();
    Ok(path
        .into_iter()
        .skip(1)
        .map(|[x, y]| Point { x, y })
        .collect())
}

impl RouteIntent {
    fn lower(
        self,
        before: &Observation,
        physical: Option<&Nets>,
    ) -> Result<(Action, Request), RouteError> {
        let via = !self.via.is_empty();
        let choices = [
            self.tap.is_some(),
            self.tap_x.is_some(),
            self.tap_y.is_some(),
        ];
        if choices.iter().filter(|&&b| b).count() > 1 {
            return Err(invalid("只能指定一种分支位置"));
        }
        let search = self.tap_x.or(self.tap_y);
        let steps = [self.x, self.y];
        if via && (search.is_some() || self.first.is_some() || steps.iter().any(Option::is_some)) {
            return Err(invalid("不能同时指定行列和完整折点"));
        }
        if steps
            .into_iter()
            .flatten()
            .chain(search)
            .any(|v| v % 10 != 0)
        {
            return Err(invalid("走线行列需要在 10 单位网格上"));
        }
        if search.is_some() && self.first.is_some() {
            return Err(invalid("从指定行列分支时首段垂直于原线"));
        }
        if search.is_none() && self.first.is_none() && self.x.is_some() && self.y.is_some() {
            return Err(invalid("同时指定行和列时需要指定首段方向"));
        }
        let mut req = Request {
            source: self.source,
            target: self.target,
            tap: self.tap,
            via: self.via,
        };
        let Some((src, dst)) = super::endpoints(before, &req, self.action)? else {
            // Rerouting a successful connection may have added new crossings.
            // checked_in still verifies this pair after every other edit.
            return Ok((self.action, req));
        };
        let first = if let Some(value) = search {
            let axis = usize::from(self.tap_y.is_some());
            req.tap = Some(branch_point(
                physical.unwrap(),
                src.location,
                axis,
                value,
                before.sdk_errors,
            )?);
            1 - axis
        } else if let Some(direction) = self.first {
            direction as usize
        } else {
            match steps {
                [Some(_), None] => 0,
                [None, Some(_)] => 1,
                [None, None] => return Ok((self.action, req)),
                _ => return Err(invalid("同时指定行和列时需要指定首段方向")),
            }
        };
        req.via = corners(req.tap.unwrap_or(src.location), dst.location, first, steps)?;
        Ok((self.action, req))
    }
}

pub async fn route_intents(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    intents: Vec<RouteIntent>,
) -> Result<Document, RouteError> {
    if !(1..=128).contains(&intents.len()) {
        return Err(invalid("批量接线需要 1–128 条连接"));
    }
    let before = observe(native, doc, circuit).await?;
    let physical = intents
        .iter()
        .any(|r| r.tap_x.is_some() || r.tap_y.is_some())
        .then(|| branch::physical(doc, circuit, &before))
        .transpose()?;
    let routes = intents
        .into_iter()
        .enumerate()
        .map(|(i, r)| {
            r.lower(&before, physical.as_ref()).map_err(|mut error| {
                error.message = before.connection_error(i + 1, error.message);
                error
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let links = routes.iter().map(|(a, r)| (*a, r)).collect::<Vec<_>>();
    Ok(
        match batch::checked_in(native, doc, circuit, &links, before).await? {
            Some((_, preview)) => preview,
            None => doc.clone(),
        },
    )
}
