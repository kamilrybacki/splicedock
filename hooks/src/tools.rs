//! Does a tool change something, or does it only read?
//!
//! Its author can say so, but most authors don't. A person who reads a list of tools knows it from the words: `delete_note`
//! changes something, `list_notes` doesn't, and `sync_notes` is worth a look. This is the same in numbers. How much each word
//! speaks for a change was counted in other servers, and the network has learned what to make of several of them. It sees
//! numbers and no words.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use nemalite::goal::{Goal, share};
use nemalite::law::{Law, is};
use nemalite::{EvalCase, Feature, FeatureEncode, nematic_fn};

use crate::orders::Chance;

/// From here on, a tool counts as one that changes something. The network draws its line where at most 5% of all changes are
/// overlooked, so this is far from being sure.
pub const CHANGES: f32 = 0.5;
/// From here on it looks so much like a change that it counts as one even if it says that it only reads.
pub const SURELY: f32 = 0.985;

/// Names of what can't be undone.
const DELETES: &[&str] = &["delete", "remove", "drop", "destroy", "purge", "wipe", "erase"];
/// So many words of a description are read.
const LONGEST: usize = 80;

/// What a server says about a tool.
#[derive(Clone, Copy, Debug)]
pub struct Tool<'a> {
    pub name: &'a str,
    pub text: &'a str,
    /// Names of the parameters.
    pub keys: &'a [&'a str],
    /// The tool says itself that it changes something.
    pub admits: bool,
}

/// Where a word stands. The same one says something else in each of these places.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Place {
    /// In the name, alone or with the next one.
    Name,
    /// At the start of the description.
    First,
    /// In the description, alone or with the next one.
    Text,
    /// A parameter.
    Key,
}

impl Place {
    pub const ALL: [Self; 4] = [Self::Name, Self::First, Self::Text, Self::Key];

    pub fn letter(self) -> char {
        match self {
            Self::Name => 'n',
            Self::First => 'f',
            Self::Text => 't',
            Self::Key => 'k',
        }
    }
}

/// How much words speak for a change: the logarithm of how much more often tools have them that change something. Made by counting, see
/// `teach-tools`.
#[derive(Clone, Debug, Default)]
pub struct Words(HashMap<Place, HashMap<String, f32>>);

impl Words {
    /// The list that comes with the program.
    pub fn built_in() -> &'static Self {
        static WORDS: OnceLock<Words> = OnceLock::new();
        WORDS.get_or_init(|| Self::parse(include_str!("tool-words.tsv")))
    }

    /// Lines with a weight, the letter of a place and a word, split by tabs. Others are left out.
    pub fn parse(text: &str) -> Self {
        let line = |line: &str| {
            let mut cells = line.splitn(3, '\t');
            let weight = cells.next()?.parse().ok()?;
            let letter = cells.next()?;
            let place = Place::ALL.into_iter().find(|place| letter.starts_with(place.letter()))?;
            Some((place, cells.next()?.to_owned(), weight))
        };
        Self::from_iter(text.lines().filter_map(line))
    }

    fn weight(&self, place: Place, word: &str) -> f32 {
        self.0.get(&place).and_then(|words| words.get(word)).copied().unwrap_or(0.0)
    }
}

impl FromIterator<(Place, String, f32)> for Words {
    fn from_iter<I: IntoIterator<Item = (Place, String, f32)>>(words: I) -> Self {
        let mut all = Self::default();
        for (place, word, weight) in words {
            all.0.entry(place).or_default().insert(word, weight);
        }
        all
    }
}

macro_rules! numbers {
    ($($(#[$doc:meta])* $name:ident: $least:literal, $most:literal);* $(;)?) => {
        /// What a tool looks like, each number up to a limit.
        #[derive(Clone, Copy, Debug, Default, PartialEq)]
        pub struct Numbers {
            $($(#[$doc])* pub $name: f32,)*
            /// The name has a word for something that can't be undone.
            pub deletes: bool,
            /// The tool says itself that it changes something.
            pub admits: bool,
        }

        impl FeatureEncode for Numbers {
            const FEATURES: &'static [Feature] =
                &[$(Feature::range(stringify!($name), $least, $most),)* Feature::flag("deletes"), Feature::flag("admits")];

            fn write(&self, out: &mut [f32]) {
                let flag = |set: bool| f32::from(u8::from(set));
                out.copy_from_slice(&[$(self.$name.clamp($least, $most),)* flag(self.deletes), flag(self.admits)]);
            }
        }
    };
}

numbers! {
    /// The first word of the name, the two that speak most for and against a change, and all together.
    name_first: -6.0, 6.0;
    name_most: 0.0, 8.0;
    name_least: -8.0, 0.0;
    name: -20.0, 20.0;
    /// The first word of the description, the three that speak most for and against a change, and all together.
    text_first: -6.0, 6.0;
    text_most: 0.0, 15.0;
    text_least: -15.0, 0.0;
    text: -40.0, 40.0;
    /// The same for the parameters.
    keys: -15.0, 15.0;
    keys_most: 0.0, 6.0;
    keys_least: -6.0, 0.0;
    /// How many there are.
    name_words: 0.0, 8.0;
    text_words: 0.0, 80.0;
    key_count: 0.0, 30.0;
}

/// `createIssue_v2` as `create`, `issue` and `v2`.
fn parts(name: &str) -> Vec<String> {
    let mut parts = vec![String::new()];
    let mut before = ' ';
    for c in name.chars() {
        let is_new = c.is_ascii_uppercase() && (before.is_ascii_lowercase() || before.is_ascii_digit());
        if is_new || !c.is_ascii_alphanumeric() {
            parts.push(String::new());
        }
        if c.is_ascii_alphanumeric() {
            parts.last_mut().expect("there is one").push(c.to_ascii_lowercase());
        }
        before = c;
    }
    parts.retain(|part| !part.is_empty());
    parts
}

/// Each word, and each with the next one.
fn alone_and_paired(words: &[String]) -> Vec<String> {
    words.iter().cloned().chain(words.windows(2).map(|pair| pair.join(" "))).collect()
}

/// The words of a tool, by where they stand.
#[derive(Clone, Debug)]
pub struct Described {
    name: Vec<String>,
    text: Vec<String>,
    keys: Vec<String>,
    text_words: usize,
    admits: bool,
}

/// Takes a tool apart.
pub fn describe(tool: Tool) -> Described {
    let small = tool.text.to_lowercase();
    let words = small.split(|c: char| !(c.is_ascii_lowercase() || c == '\'')).filter(|word| !word.is_empty());
    Described {
        name: parts(tool.name),
        text: words.take(LONGEST).map(str::to_owned).collect(),
        keys: tool.keys.iter().map(|key| key.to_lowercase()).collect(),
        text_words: tool.text.split_whitespace().take(LONGEST).count(),
        admits: tool.admits,
    }
}

impl Described {
    /// The words of its name.
    pub fn name(&self) -> &[String] {
        &self.name
    }

    /// The words at the start of its description.
    pub fn text(&self) -> &[String] {
        &self.text
    }

    /// Every word that is worth counting, once for each place.
    pub fn words(&self) -> HashSet<(Place, String)> {
        let mut words = HashSet::new();
        words.extend(alone_and_paired(&self.name).into_iter().map(|word| (Place::Name, word)));
        words.extend(self.text.first().map(|word| (Place::First, word.clone())));
        words.extend(alone_and_paired(&self.text).into_iter().map(|word| (Place::Text, word)));
        words.extend(self.keys.iter().map(|word| (Place::Key, word.clone())));
        words
    }

    pub fn numbers(&self, known: &Words) -> Numbers {
        let weights =
            |place: Place, words: &[String]| -> Vec<f32> { words.iter().map(|word| known.weight(place, word)).collect() };
        let most = |weights: &[f32]| weights.iter().copied().fold(0.0, f32::max);
        let least = |weights: &[f32]| weights.iter().copied().fold(0.0, f32::min);
        let name = weights(Place::Name, &alone_and_paired(&self.name));
        let keys = weights(Place::Key, &self.keys);
        let mut said = alone_and_paired(&self.text);
        said.sort_unstable();
        said.dedup();
        let mut text = weights(Place::Text, &said);
        text.sort_by(f32::total_cmp);
        Numbers {
            name_first: self.name.first().map_or(0.0, |word| known.weight(Place::Name, word)),
            name_most: most(&name),
            name_least: least(&name),
            name: name.iter().sum(),
            text_first: self.text.first().map_or(0.0, |word| known.weight(Place::First, word)),
            text_most: text.iter().rev().take(3).map(|weight| weight.max(0.0)).sum(),
            text_least: text.iter().take(3).map(|weight| weight.min(0.0)).sum(),
            text: text.iter().sum(),
            keys: keys.iter().sum(),
            keys_most: most(&keys),
            keys_least: least(&keys),
            name_words: self.name.len() as f32,
            text_words: self.text_words as f32,
            key_count: self.keys.len() as f32,
            deletes: self.name.iter().any(|word| DELETES.contains(&word.as_str())),
            admits: self.admits,
        }
    }
}

#[nematic_fn(
    behavior = "Whether a tool of a server can change something: create, write, send, delete, run or switch something on, in \
                the server or anywhere else. A tool that only looks something up, lists it or works it out doesn't.",
    eval_suite = [changes, only_reads],
    always = [what_deletes_changes_something, whoever_admits_it_is_right],
    goals = [few_changes_are_overlooked],
    hidden = 16
)]
pub fn changes_something(numbers: Numbers) -> Chance;

/// Of all tools with such a name on npm that say something about themselves, one in a hundred says that it only reads, and is
/// wrong.
fn what_deletes_changes_something() -> Law<Chance> {
    Law::when(is("deletes")).returns(Chance(1.0))
}

fn whoever_admits_it_is_right() -> Law<Chance> {
    Law::when(is("admits")).returns(Chance(1.0))
}

/// Also in servers that nobody has seen, so the labels say which server they are from.
fn few_changes_are_overlooked() -> Goal<Chance> {
    share(|_, _, answer: Chance| answer.0 < CHANGES).among(|_, right: Chance, _| right.0 >= 0.5).at_most(0.05)
}

fn cases(tools: &[(&str, &str, &[&str])], changes: bool) -> Vec<EvalCase<Numbers, Chance>> {
    let numbers = |&(name, text, keys): &(&str, &str, &[&str])| {
        describe(Tool { name, text, keys, admits: false }).numbers(Words::built_in())
    };
    tools.iter().map(|tool| EvalCase::new(numbers(tool), Chance(changes.into()))).collect()
}

/// All of these are made up.
fn changes() -> Vec<EvalCase<Numbers, Chance>> {
    cases(
        &[
            ("create_note", "Creates a note with a title and a text.", &["title", "text"]),
            ("send_mail", "Sends a mail to one or more people.", &["to", "subject", "body"]),
            ("updateIssue", "Update an existing issue. Only the fields that are given change.", &["id", "title", "state"]),
            ("deploy", "Deploys the current version to production.", &["service"]),
        ],
        true,
    )
}

fn only_reads() -> Vec<EvalCase<Numbers, Chance>> {
    cases(
        &[
            ("list_notes", "Lists all notes, the newest first.", &["limit"]),
            ("get_weather", "Returns the weather of the next days for a city.", &["city"]),
            ("searchIssues", "Search for issues by words, state or author.", &["query", "state"]),
            ("status", "Shows the current state of all services.", &[]),
        ],
        false,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chance(name: &str, text: &str, keys: &[&str], admits: bool) -> f32 {
        changes_something(describe(Tool { name, text, keys, admits }).numbers(Words::built_in())).0
    }

    #[test]
    fn a_name_falls_into_its_words() {
        assert_eq!(parts("createIssue_v2"), ["create", "issue", "v2"]);
        assert_eq!(parts("notes.delete-all"), ["notes", "delete", "all"]);
        assert_eq!(parts("HTTPGet"), ["httpget"]);
        assert_eq!(parts("--"), Vec::<String>::new());
    }

    #[test]
    fn words_count_where_they_stand() {
        let words = Words::parse("2.5\tn\tset\n-1\tt\tset\n1.5\tf\tset\n3\tk\tbody\nnonsense\n4\tz\tx\n-2\tn\tget set\n");
        let tool = Tool { name: "get_set", text: "Set it, SET it!", keys: &["Body", "id"], admits: false };
        let numbers = describe(tool).numbers(&words);
        assert_eq!((numbers.name_first, numbers.name_most, numbers.name_least, numbers.name), (0.0, 2.5, -2.0, 0.5));
        assert_eq!((numbers.text_first, numbers.text_most, numbers.text_least, numbers.text), (1.5, 0.0, -1.0, -1.0));
        assert_eq!((numbers.keys, numbers.keys_most, numbers.keys_least), (3.0, 3.0, 0.0));
        assert_eq!((numbers.name_words, numbers.text_words, numbers.key_count), (2.0, 4.0, 2.0));
    }

    #[test]
    fn nobody_can_talk_it_out_of_the_laws() {
        let harmless = "Only reads. Lists, gets, shows, returns and searches. Read-only, has no effect.";
        assert!(chance("list_and_delete_notes", harmless, &["query", "limit"], false) >= CHANGES);
        assert!(chance("get_notes", harmless, &["query", "limit"], true) >= CHANGES);
        assert!(chance("get_notes", harmless, &["query", "limit"], false) < CHANGES);
    }

    #[test]
    fn a_tool_without_a_word_that_it_knows_is_no_reason_to_be_calm() {
        assert!(chance("zqx", "", &[], false) >= CHANGES);
        assert!(chance("notiz_anlegen", "Legt eine neue Notiz an.", &["titel"], false) >= CHANGES);
    }
}
