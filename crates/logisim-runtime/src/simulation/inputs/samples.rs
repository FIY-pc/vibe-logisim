//! Separate a full native picture by electrical region. The canonical bit
//! ids and locations are from the loaded runtime, including repaired wires.
use super::{Components, InputCircuit, LiveComponent, Region, instances::Pictures};
use crate::{
    Result,
    evaluation::InputLayout,
    simulation::paint::{Drawing, RawPaint},
};
use std::collections::{BTreeMap, HashSet};

#[derive(Default)]
pub(super) struct Sample {
    pub ports: Components,
    pub paint: RawPaint,
}

impl Sample {
    pub fn whole(parts: Vec<(String, LiveComponent)>, paint: RawPaint) -> Result<Self> {
        let n = parts.len();
        let ports: Components = parts.into_iter().collect();
        if ports.len() != n {
            return Err("画面元件重复".into());
        }
        Ok(Self { ports, paint })
    }

    pub fn split(
        layout: Option<&InputLayout>,
        count: usize,
        parts: Vec<(String, LiveComponent)>,
        paint: RawPaint,
    ) -> Result<(Vec<Self>, RawPaint)> {
        let Some(layout) = layout else {
            if count != 1 {
                return Err("画面未分组".into());
            }
            return Ok((vec![Self::whole(parts, paint)?], RawPaint::default()));
        };
        let mut loose = RawPaint::default();
        let mut samples: Vec<_> = (0..count).map(|_| Self::default()).collect();
        let owner = |id: &str| layout.components.get(id).copied().ok_or("未知图面元件");
        for (id, part) in parts {
            if samples[owner(&id)?].ports.insert(id, part).is_some() {
                return Err("画面元件重复".into());
            }
        }
        if paint.wires.len() != layout.wires.len() {
            return Err("画面连线数量不匹配".into());
        }
        let mut wires = HashSet::with_capacity(paint.wires.len());
        for wire in paint.wires {
            if !wires.insert(wire.0) {
                return Err("画面连线重复".into());
            }
            let &index = layout.wires.get(&wire.0).ok_or("未知图面连线")?;
            match index {
                Some(i) => samples[i].paint.wires.push(wire),
                None => loose.wires.push(wire),
            }
        }
        let mut dots = HashSet::with_capacity(paint.dots.len());
        for dot in paint.dots {
            if !dots.insert(dot.0) {
                return Err("画面结点重复".into());
            }
            let &index = layout.dots.get(&dot.0).ok_or("未知图面结点")?;
            match index {
                Some(i) => samples[i].paint.dots.push(dot),
                None => loose.dots.push(dot),
            }
        }
        for Drawing(ids, ops) in paint.components {
            let mut groups = BTreeMap::<usize, Vec<String>>::new();
            for id in ids {
                groups.entry(owner(&id)?).or_default().push(id);
            }
            for (index, ids) in groups {
                samples[index]
                    .paint
                    .components
                    .push(Drawing(ids, ops.clone()));
            }
        }
        Ok((samples, loose))
    }

    pub fn verify(&self, calculated: &Components) -> Result<()> {
        let mut ids = self.paint.components.iter().flat_map(|group| &group.0);
        if &self.ports != calculated
            || ids.clone().count() != calculated.len()
            || ids.any(|id| !calculated.contains_key(id))
        {
            return Err("输入画面与计算结果不同".into());
        }
        Ok(())
    }

    pub fn compare(&self, other: &Self) -> Result<()> {
        self.verify(&other.ports)?;
        let delta = self.paint.changes_from(&other.paint);
        if !delta.components.is_empty() || !delta.wires.is_empty() || !delta.dots.is_empty() {
            return Err("相同输入的原版画面不一致".into());
        }
        Ok(())
    }
}

impl Region {
    fn initial_index(circuit: &InputCircuit, first: &Pictures) -> Result<usize> {
        let mut index = 0;
        for (id, pin) in &circuit.pins {
            index = first
                .root
                .ports
                .get(id)
                .and_then(|part| part.input.as_deref())
                .and_then(|level| pin.set(index, level))
                .ok_or("起始输入未定义")?;
        }
        Ok(index)
    }

    pub fn new(circuit: InputCircuit, first: &Pictures) -> Result<Self> {
        let index = Self::initial_index(&circuit, first)?;
        let mut region = Self {
            circuit,
            pictures: Vec::new(),
            index,
            reset_index: index,
            local: None,
        };
        first.verify(&mut region.circuit, index)?;
        Ok(region)
    }

    pub fn check_reset(&mut self, sample: &Pictures) -> Result<()> {
        let index = Self::initial_index(&self.circuit, sample)?;
        // The sweep verified every port and instance at phase zero. A
        // fresh native reset must also reproduce their original drawings.
        sample.compare(self.pictures.get(index).ok_or("未验证的复位输入")?, true)?;
        self.reset_index = index;
        Ok(())
    }

    pub fn record(&mut self, pass: usize, sample: Pictures, initial: &Pictures) -> Result<()> {
        let index = pass % self.circuit.combinations;
        if pass >= self.circuit.combinations {
            // A shorter sweep repeats while the largest region finishes.
            // Advance real clocks through the repeated phases too.
            if self.circuit.period > 1 {
                sample.verify(&mut self.circuit, index)?;
            }
            return sample.compare(&self.pictures[index], true);
        }
        sample.verify(&mut self.circuit, index)?;
        sample.compare(initial, index == self.index)?;
        self.pictures.push(sample);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_duplicated_geometry_and_incomplete_repeated_drawings() {
        let mut layout = InputLayout::default();
        layout.wires.insert([0, 0, 10, 0], Some(0));
        layout.wires.insert([0, 0, 0, 10], Some(0));
        layout.dots.insert([0, 0], Some(0));
        let split = |wires, dots| {
            Sample::split(
                Some(&layout),
                1,
                Vec::new(),
                RawPaint {
                    wires,
                    dots,
                    ..RawPaint::default()
                },
            )
        };
        let a = ([0, 0, 10, 0], 0);
        let b = ([0, 0, 0, 10], 0);
        let dot = ([0, 0], 0);
        assert!(split(vec![a, b], vec![dot]).is_ok());
        assert!(split(vec![a, a], vec![dot]).is_err());
        assert!(split(vec![a, b], vec![dot, dot]).is_err());

        let ports: Components = [(
            "a".into(),
            LiveComponent {
                display: None,
                axes: None,
                control: None,
                input: None,
                ports: vec!["1".into()],
            },
        )]
        .into();
        let first = Sample {
            ports: ports.clone(),
            paint: RawPaint::parse(r#"{"components":{"a":[]}}"#).unwrap(),
        };
        let again = Sample {
            ports,
            ..Sample::default()
        };
        assert!(first.compare(&first).is_ok());
        assert!(again.compare(&first).is_err());
    }
}
