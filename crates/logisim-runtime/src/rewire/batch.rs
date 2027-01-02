//! Cut only requested branches and plan all routes together. No intermediate
//! document is published. Check both the cuts and the final native bit nets.
use super::{
    Action, Document, Edit, End, HashMap, HashSet, Native, Observation, Point, Request, Scene,
    branch, contacts, endpoints, nets, observe, occupied, on, point, replacement, route, verify,
};
use crate::routing::Wire;

#[derive(Clone, Copy)]
struct Link<'a> {
    request: &'a Request,
    source: &'a End,
    target: &'a End,
    number: usize,
}

impl Link<'_> {
    fn distance(&self) -> u32 {
        let a = self.request.tap.unwrap_or(self.source.location);
        let b = self.target.location;
        a.x.abs_diff(b.x) + a.y.abs_diff(b.y)
    }
}

/// Keep the provisional branch available to later fan-outs. Split just the
/// segment carrying the take-off, never wires crossed by the new branch.
fn reserve(scene: &mut Scene, points: &[Point]) {
    let at = points[0];
    let bundle = if let Some(w) = scene
        .wires
        .iter_mut()
        .find(|w| on(point(at), point(w.from), point(w.to)))
    {
        let id = w.bundle.clone();
        if at != w.from && at != w.to {
            let mut other = w.clone();
            other.from = at;
            w.to = at;
            scene.wires.push(other);
        }
        id
    } else {
        format!("new:{}:{}", at.x, at.y)
    };
    for pair in points.windows(2) {
        scene.wires.push(Wire {
            id: None,
            from: pair[0],
            to: pair[1],
            bundle: bundle.clone(),
        });
    }
}

struct Candidate {
    cost: i64,
    edits: Vec<Edit>,
}

fn attempt(before: &Observation, links: &[Link<'_>]) -> Result<Candidate, (usize, String)> {
    let mut scene = Scene::clone(before);
    let mut router = scene.branch_router(before.sdk_errors).map_err(|e| (0, e))?;
    for tap in links.iter().filter_map(|l| l.request.tap) {
        router.reserve_tap(tap);
    }
    let mut edits = Vec::with_capacity(links.len());
    // Bound the accumulated grid, including long imported coordinates. A
    // limit on the number of links alone does not bound the stored copper.
    let mut remaining = 1_000_000u32;
    for (i, link) in links.iter().enumerate() {
        let points = route(&scene, &mut router, link.request, link.source, link.target)
            .map_err(|e| (i, before.connection_error(link.number, e)))?;
        for p in points.windows(2) {
            let cells = (p[0].x.abs_diff(p[1].x) + p[0].y.abs_diff(p[1].y)) / 10;
            remaining = remaining
                .checked_sub(cells)
                .ok_or_else(|| (i, "新增导线总长度超限，请分批接线".to_string()))?;
        }
        if i + 1 < links.len() {
            router.add_branch(&points).map_err(|e| (i, e))?;
            reserve(&mut scene, &points);
        }
        edits.push(Edit::Wire { points });
    }
    Ok(Candidate {
        cost: router.cost,
        edits,
    })
}

fn plan(scene: &Observation, links: &mut [Link<'_>]) -> Result<Vec<Edit>, String> {
    // Reserve explicit polylines first. Among automatic routes, attend to
    // fixed take-offs before any unconstrained branch can use them.
    links.sort_by_key(|l| {
        (
            l.request.via.is_empty(),
            l.request.tap.is_none(),
            l.distance(),
            point(l.target.location),
            point(l.source.location),
        )
    });
    let fixed = links.partition_point(|l| !l.request.via.is_empty());
    let free = links.len() - fixed;
    // Only a few orders, irrespective of the number of permutations. A
    // blocked branch gets first choice among its peers on the next pass.
    let budget = if free < 2 {
        1
    } else {
        (1 + 24 / links.len()).clamp(2, 6)
    };
    let mut seen = HashSet::new();
    let mut winner: Option<Candidate> = None;
    let mut error = None;
    let mut order = links.to_vec();
    let mut retry = None;
    for pass in 0..budget {
        order.copy_from_slice(links);
        let rest = &mut order[fixed..];
        if let Some(n) = retry.take() {
            rest.sort_by_key(|l| (l.request.tap.is_none(), l.number != n));
        } else {
            match pass {
                0 => {}
                1 => {
                    rest.reverse();
                    rest.sort_by_key(|l| l.request.tap.is_none());
                }
                2 => rest.sort_by_key(|l| (l.request.tap.is_none(), point(l.target.location))),
                3 => rest.sort_by_key(|l| (l.request.tap.is_none(), point(l.source.location))),
                _ => {
                    rest.rotate_left((pass - 3) % free);
                    rest.sort_by_key(|l| l.request.tap.is_none());
                }
            }
        }
        if !seen.insert(rest.iter().map(|l| l.number).collect::<Vec<_>>()) {
            continue;
        }
        match attempt(scene, &order) {
            Ok(candidate) => {
                if winner.as_ref().is_none_or(|old| candidate.cost < old.cost) {
                    winner = Some(candidate);
                }
            }
            Err((i, e)) => {
                if i < fixed {
                    return Err(e);
                }
                error.get_or_insert(e);
                retry = Some(order[i].number);
            }
        }
    }
    winner
        .map(|c| c.edits)
        .ok_or_else(|| error.unwrap_or_else(|| "无法完成整批接线".into()))
}

/// Connect a nonempty set of outputs and free inputs in one definition.
/// All references, including taps, refer to the same starting revision.
pub async fn connect_many(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    requests: &[Request],
) -> Result<Document, String> {
    let links: Vec<_> = requests.iter().map(|r| (Action::Connect, r)).collect();
    route_many(native, doc, circuit, &links).await
}

/// Explicitly mark each receiver that may lose its private branch.
/// Taps must be unambiguous on the wiring retained after all cuts.
/// All requests, including already satisfied ones, must hold at the end.
pub async fn route_many(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    requests: &[(Action, &Request)],
) -> Result<Document, String> {
    Ok(match checked(native, doc, circuit, requests).await? {
        Some((_, preview)) => preview,
        None => doc.clone(),
    })
}

pub(super) async fn checked(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    requests: &[(Action, &Request)],
) -> Result<Option<(Edit, Document)>, String> {
    if !(1..=128).contains(&requests.len()) {
        return Err("批量接线需要 1–128 条连接".into());
    }
    let before = observe(native, doc, circuit).await?;
    checked_in(native, doc, circuit, requests, before).await
}

pub(super) async fn checked_in(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    requests: &[(Action, &Request)],
    before: Observation,
) -> Result<Option<(Edit, Document)>, String> {
    let mut pending = Vec::new();
    let mut cuts = None;
    let mut targets = HashSet::new();
    let mut taps = HashSet::new();
    for (i, &(action, req)) in requests.iter().enumerate() {
        let number = i + 1;
        let explain = |e| before.connection_error(number, e);
        if !targets.insert((&req.target.component, req.target.port)) {
            return Err(explain(before.diagnostic("同一目标端口只能指定一次", "The same target port was specified more than once. Use each target only once per batch.")));
        }
        let Some((_, target)) = endpoints(&before, req, action).map_err(explain)? else {
            continue;
        };
        if let Some(tap) = req.tap
            && !taps.insert(tap)
        {
            return Err(explain("请为每条支线指定不同的分支点".into()));
        }
        if action == Action::Replace {
            cuts.get_or_insert_with(|| branch::Cuts::new(&before))
                .detach(target.location)
                .map_err(explain)?;
        }
        pending.push((number, req));
    }
    if pending.is_empty() {
        return Ok(None);
    }

    let mut edits = cuts.map(branch::Cuts::edits).unwrap_or_default();
    let preview = |edit| {
        doc.preview(&doc.revision(), circuit, edit)
            .map_err(|e| e.to_string())
    };
    let (candidate, detached);
    let has_cuts = !edits.is_empty();
    let (cut_doc, cut) = if !has_cuts {
        (doc, &before)
    } else {
        candidate = preview(Edit::Batch {
            edits: edits.clone(),
        })?;
        detached = observe(native, &candidate, circuit).await?;
        detached.preserves(&before)?;
        (&candidate, &detached)
    };
    // A T may become an elbow after its private arm is cut. Check each
    // tap on the surviving source wiring, before adding any new branches.
    let mut physical = None;

    let mut moved = HashMap::new();
    let mut links = Vec::with_capacity(pending.len());
    for (number, req) in pending {
        let explain = |e| before.connection_error(number, e);
        let (_, source) = req.source.resolve(cut).map_err(explain)?;
        let (dst, target) = req.target.resolve(cut).map_err(explain)?;
        if has_cuts && occupied(cut, dst, target) {
            return Err(explain("断开后目标仍接到其他端口或导线".into()));
        }
        if let Some(tap) = req.tap {
            let wires = match &physical {
                Some(wires) => wires,
                None => physical.insert(branch::physical(cut_doc, circuit, cut).map_err(explain)?),
            };
            branch::check_tap(cut, wires, source, tap).map_err(explain)?;
        }
        for (to, from) in replacement(cut, source, target).map_err(explain)? {
            if moved.insert(to, from).is_some_and(|old| old != from) {
                return Err(explain("同一目标位不能接到不同信号".into()));
            }
        }
        links.push(Link {
            request: req,
            source,
            target,
            number,
        });
    }

    edits.extend(plan(cut, &mut links)?);
    let edit = Edit::Batch { edits };
    let candidate = preview(edit.clone())?;
    let after = observe(native, &candidate, circuit).await?;
    after.preserves(&before)?;
    for &(_, req) in requests {
        let (_, source) = req.source.resolve(&after)?;
        let (_, target) = req.target.resolve(&after)?;
        if !nets(source).eq(nets(target)) {
            return Err("无法同时保留指定的逐位连接".into());
        }
    }
    verify(contacts(&before), contacts(cut), contacts(&after), &moved)?;
    Ok(Some((edit, candidate)))
}
