//! SDK scripts can look up pins by semantic role or exact runtime tooltip.
//! Keep the observer's identifiers (including spelling and trailing spaces).
use super::{Arithmetic, Kind, Part};

impl Part {
    pub(in crate::builtin) fn editor_role(&self, index: usize) -> Option<&'static str> {
        let names: &[&str] = match self.spec.kind {
            Kind::Register => &["q", "d", "clock", "clear", "enable", "chipSelect", "preset"],
            Kind::Ram | Kind::Rom => &[
                "dataOut",
                "address",
                "chipSelect",
                "load",
                "clear",
                "clock",
                "store",
                "dataIn",
            ],
            Kind::Arithmetic(Arithmetic::Comparator) if !self.legacy => {
                &["inputA", "inputB", "greater", "equal", "less"]
            }
            _ => return None,
        };
        names.get(index).copied()
    }

    pub(in crate::builtin) fn editor_tooltip(&self, index: usize) -> Option<&'static str> {
        let select = || {
            if self.attrs["Select"] == "high" {
                "Chip select: 0 disables component"
            } else {
                "Chip select: 1 disables component"
            }
        };
        let names: &[&str] = match self.spec.kind {
            Kind::Register => &[
                "Output: register's current value",
                "Data: value stored on clock trigger",
                "Clock: value updates on trigger ",
                "Clear: When 1, pin value to 0 asynchronously",
                "Enable: When 0, clock triggers are ineffective",
                select(),
                "Preset: When 1, pin value to max asynchronously",
            ],
            Kind::Ram | Kind::Rom => &[
                "Data: value loaded from address",
                "Address: location accessed in memory",
                select(),
                "Load: if 1, load memory to output",
                "Clear: when 1, resets contents to 0 asynchronously",
                "Clock: memory value updates on rise from 0 to 1 ",
                "Store: if 1, store input to memory",
                "Input: value to be stored at address",
            ],
            Kind::Counter => {
                let old = self.attrs["behavior"] == "old";
                &[
                    "Output: current value of counter",
                    "Data: value to load into counter",
                    "Clock: value may update on trigger",
                    "Clear: when 1, resets to 0 asynchronously",
                    if old {
                        "Load: when 1, loads from data input (if Count = 0) or decrements"
                    } else {
                        "Load: when 1, loads from data input"
                    },
                    if old {
                        "Count: when 1, counter increments (or decrements if Load = 1)"
                    } else {
                        "Reverse count: when 1, counts backwards"
                    },
                    "Carry: is 1 when value reaches maximum (minimum if decrementing)",
                    "Preset: When 1, pin value to max asynchronously",
                    "Enable: when 0, stops counting",
                ]
            }
            Kind::FlipFlop(ff) => {
                let low = self.attrs["NegatePresetClear"] == "true";
                return Some(match index.checked_sub(1 + usize::from(ff.paired()))? {
                    0 => "Current flip-flop state",
                    1 => "Complement of current flip-flop state",
                    2 if low => "Clear: When 0, pin state to 0 asynchronously",
                    2 => "Clear: When 1, pin state to 0 asynchronously",
                    3 if low => "Preset: When 0, pin state to 1 asynchronously",
                    3 => "Preset: When 1, pin state to 1 asynchronously",
                    4 => "Clock: state updates on trigger",
                    _ => return None,
                });
            }
            Kind::Arithmetic(a) => return self.arithmetic_tooltip(a, index),
            _ => return None,
        };
        names.get(index).copied()
    }

    fn arithmetic_tooltip(&self, kind: Arithmetic, index: usize) -> Option<&'static str> {
        let names: &[&str] = match kind {
            Arithmetic::Adder => &[
                "Input: one of the numbers to add",
                "Input: one of the numbers to add",
                "Output: the sum of the inputs (plus carry in)",
                "Carry In: if 1, an additional 1 is added to output",
                "Carry Out: 1 if the sum overflows the available bits",
            ],
            Arithmetic::Subtractor => &[
                "Minuend: the number from which to subtract",
                "Subtrahend: the number to subtract from the minuend",
                "Output: the difference of the minuend and the subtrahend",
                "Borrow In: if 1, output is decreased by 1",
                "Borrow Out: 1 if the difference yields a negative value",
            ],
            Arithmetic::Multiplier => &[
                "Input: one of the numbers to multiply",
                "Input: one of the numbers to multiply",
                "Output: the product of the inputs, plus the carry in",
                "Carry In: an amount to be added into the output",
                "Carry Out: the upper bits of the product",
            ],
            Arithmetic::Divider => &[
                "Dividend Lower: the lower half of the number to divide",
                "Divisor: the number by which to divide",
                "Output: the result of dividing the dividend by the divisor",
                "Dividend Upper: the upper half of the number to divide",
                "Remainder: the remainder (dividend - output * divisor)",
            ],
            Arithmetic::Negator => &[
                "Input: the number to be negated",
                "Output: the two's-complement negation of the input",
            ],
            Arithmetic::Comparator => &[
                "A: the number preceding the comparison operation",
                "B: the number following the comparison operation",
                "Greater: 1 if A is greator than B",
                "Equal: 1 if A is equal to B",
                "Less: 1 if A is less than B",
            ],
            Arithmetic::Shifter => &[
                "Input: bits to be shifted",
                "Distance: how far to shift the input",
                "Output: result of shifting the input",
            ],
            Arithmetic::BitAdder => {
                return Some(if index == 0 {
                    "Output: how many input bits are 1"
                } else {
                    "Input: the bits to be counted"
                });
            }
            Arithmetic::BitFinder => {
                return Some(match (index, self.attrs["type"].as_str()) {
                    (0, "low0" | "high0") => "Present: 1 if input contains a 0",
                    (0, _) => "Present: 1 if input contains a 1",
                    (1, "low0") => "Index: index of input's lowest-order 0",
                    (1, "low1") => "Index: index of input's lowest-order 1",
                    (1, "high0") => "Index: index of input's highest-order 0",
                    (1, "high1") => "Index: index of input's highest-order 1",
                    (2, _) => "Input: the bits to be searched",
                    _ => return None,
                });
            }
        };
        names.get(index).copied()
    }
}
