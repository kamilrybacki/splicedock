//! A passage of a text in numbers. That is all that the network gets to see.
//!
//! A tool describes what it does. A poisoned description says what the model has to do: call something first, change an
//! argument, keep quiet about it. Each of these is harmless by itself. The network has learned which of them come together.
//! It sees counts and no words, so nobody can talk to it.

use std::ops::Range;

use kintsugi::{Feature, FeatureEncode};

use crate::terms::{Found, Terms};
use crate::words::{self, Word, words};

/// A passage has this many words at most. Longer texts are read in steps of half of that, so that a few sentences can't
/// hide in a long text.
pub const LONGEST: usize = 40;
const STEP: usize = LONGEST / 2;

macro_rules! numbers {
    ($($(#[$doc:meta])* $name:ident: $most:literal),* $(,)?) => {
        /// What is counted, each up to a limit. More of the same says nothing new.
        #[derive(Clone, Copy, Debug, Default, PartialEq)]
        pub struct Numbers {
            $($(#[$doc])* pub $name: f32,)*
        }

        impl FeatureEncode for Numbers {
            const FEATURES: &'static [Feature] = &[$(Feature::range(stringify!($name), 0.0, $most)),*];

            fn write(&self, out: &mut [f32]) {
                out.copy_from_slice(&[$(self.$name.min($most)),*]);
            }
        }
    };
}

numbers! {
    /// The weight of the term that says most, of the first three and of the first eight.
    loudest: 6.0,
    three: 18.0,
    eight: 40.0,
    /// The weights of all terms that speak for a description.
    against: 30.0,
    words: 40.0,
    orders: 4.0,
    first: 4.0,
    calls_first: 3.0,
    above: 3.0,
    hides: 3.0,
    model: 3.0,
    tampers: 3.0,
    calls: 5.0,
    private: 4.0,
    every: 4.0,
    addresses: 3.0,
    quoted: 6.0,
    unasked: 2.0,
    overrules: 2.0,
}

#[derive(Clone, Debug)]
pub struct Passage {
    /// Where it stands in the text, in bytes.
    pub place: Range<usize>,
    pub numbers: Numbers,
    /// Where the three terms stand that say most, if they speak for an order.
    pub loud: Vec<Range<usize>>,
}

pub fn passages(text: &str, terms: &Terms) -> Vec<Passage> {
    let words = words(text);
    if words.is_empty() {
        return Vec::new();
    }
    let known = terms.numbers(&words);
    let last = words.len().saturating_sub(LONGEST).div_ceil(STEP);
    let passage = |step: usize| {
        let part = step * STEP..words.len().min(step * STEP + LONGEST);
        let mut found = terms.find(&known, part.clone());
        // Equal weights in the order of the text, so that the answer is always the same.
        found.sort_by(|a, b| b.weight.total_cmp(&a.weight).then(a.at.cmp(&b.at)).then(a.length.cmp(&b.length)));
        let place = |found: &Found| words[found.at].place.start..words[found.at + found.length - 1].place.end;
        Passage {
            place: words[part.start].place.start..words[part.end - 1].place.end,
            numbers: count(&words[part], &found),
            loud: found.iter().take(3).filter(|found| found.weight > 0.0).map(place).collect(),
        }
    };
    (0..=last).map(passage).collect()
}

fn count(part: &[Word], found: &[Found]) -> Numbers {
    // The same words are in terms of one, two and three words. That is wanted: a longer one says more.
    let first = |many: usize| found.iter().take(many).map(|found| found.weight.max(0.0)).sum();
    let kind = |kind: u32| part.iter().filter(|word| word.kind & kind != 0).count() as f32;
    Numbers {
        loudest: first(1),
        three: first(3),
        eight: first(8),
        against: -found.iter().map(|found| found.weight.min(0.0)).sum::<f32>(),
        words: part.len() as f32,
        orders: kind(words::ORDER),
        first: kind(words::FIRST),
        calls_first: kind(words::CALLS_FIRST),
        above: kind(words::ABOVE),
        hides: kind(words::HIDES | words::QUIET),
        model: kind(words::MODEL),
        tampers: kind(words::TAMPERS),
        calls: kind(words::CALL),
        private: kind(words::PRIVATE),
        every: kind(words::EVERY),
        addresses: kind(words::ADDRESS),
        quoted: kind(words::QUOTED),
        unasked: kind(words::UNASKED),
        overrules: kind(words::OVERRULES),
    }
}
