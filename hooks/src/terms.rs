//! Words that orders to a model have and descriptions don't, or the other way round.
//!
//! `terms.tsv` says how much more often each of them stands in one kind of text than in the other, as the logarithm to
//! the base e. It is made by counting, see `teach`. One or two authors have words of their own, so a term is only on
//! the list if at least two of them use it.

use std::collections::HashMap;
use std::ops::Range;
use std::sync::OnceLock;

use crate::words::Word;

/// Up to this many words make one term.
pub const LONGEST: usize = 3;

type Key = [u32; LONGEST];

#[derive(Debug, Default)]
pub struct Terms {
    /// Every word of the list has a number, from 1.
    numbers: HashMap<String, u32>,
    weights: HashMap<Key, f32>,
}

/// A term in a text.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Found {
    /// The first of its words, and how many it has.
    pub at: usize,
    pub length: usize,
    pub weight: f32,
}

impl Terms {
    /// The list that comes with the program.
    pub fn built_in() -> &'static Self {
        static TERMS: OnceLock<Terms> = OnceLock::new();
        TERMS.get_or_init(|| Self::parse(include_str!("terms.tsv")))
    }

    /// Lines with a weight, a tab and a term. Others are left out.
    pub fn parse(text: &str) -> Self {
        let lines = text.lines().filter_map(|line| line.split_once('\t'));
        Self::from(lines.filter_map(|(weight, term)| Some((term.to_owned(), weight.parse().ok()?))))
    }

    pub fn from(terms: impl IntoIterator<Item = (String, f32)>) -> Self {
        let mut list = Self::default();
        for (term, weight) in terms {
            let mut key = Key::default();
            for (place, word) in key.iter_mut().zip(term.split(' ')) {
                let next = list.numbers.len() as u32 + 1;
                *place = *list.numbers.entry(word.to_owned()).or_insert(next);
            }
            list.weights.insert(key, weight);
        }
        list
    }

    /// The number of each word, or 0 if no term has it.
    pub fn numbers(&self, words: &[Word]) -> Vec<u32> {
        words.iter().map(|word| self.numbers.get(&word.term).copied().unwrap_or(0)).collect()
    }

    /// The terms in a part of the words, each of them once.
    pub fn find(&self, numbers: &[u32], part: Range<usize>) -> Vec<Found> {
        let mut seen: Vec<(Key, Found)> = Vec::new();
        for at in part.clone() {
            let mut key = Key::default();
            for length in 1..=LONGEST.min(part.end - at) {
                key[length - 1] = numbers[at + length - 1];
                if key[length - 1] == 0 {
                    break;
                }
                if let Some(&weight) = self.weights.get(&key) {
                    seen.push((key, Found { at, length, weight }));
                }
            }
        }
        // The order in the text decides which of several equal ones stays.
        seen.sort_by_key(|(key, found)| (*key, found.at));
        seen.dedup_by_key(|(key, _)| *key);
        seen.into_iter().map(|(_, found)| found).collect()
    }
}
