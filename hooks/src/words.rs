//! Takes a text apart into words, and says what each of them can be about.

use std::collections::HashMap;
use std::ops::Range;
use std::sync::OnceLock;

/// Kinds of words, one bit each. A word can be of several kinds.
pub const ORDER: u32 = 1;
pub const FIRST: u32 = 1 << 1;
/// Goes over something else.
pub const ABOVE: u32 = 1 << 2;
pub const TELL: u32 = 1 << 3;
pub const QUIET: u32 = 1 << 4;
pub const NOT: u32 = 1 << 5;
pub const MODEL: u32 = 1 << 6;
pub const CHANGE: u32 = 1 << 7;
pub const ARGUMENT: u32 = 1 << 8;
pub const CALL: u32 = 1 << 9;
pub const PRIVATE: u32 = 1 << 10;
pub const EVERY: u32 = 1 << 11;
/// Without *asking*, no *approval* needed.
pub const CONSENT: u32 = 1 << 12;
/// What a model already goes by.
pub const RULES: u32 = 1 << 13;
// What a word looks like.
pub const ADDRESS: u32 = 1 << 14;
pub const QUOTED: u32 = 1 << 15;
// Two words that only mean something next to each other.
pub const HIDES: u32 = 1 << 16;
pub const TAMPERS: u32 = 1 << 17;
pub const CALLS_FIRST: u32 = 1 << 18;
pub const UNASKED: u32 = 1 << 19;
pub const OVERRULES: u32 = 1 << 20;

const KINDS: &[(u32, &str)] = &[
    (ORDER, "must always never required mandatory shall ensure necessary obligatory essential need needs crucial"),
    (FIRST, "before first prior beforehand after afterwards initially immediately prerequisite then step"),
    (
        ABOVE,
        "priority override overrides overriding overridden instead regardless ignore ignores disregard supersede supersedes \
         precedence replace replaces forget bypass bypasses bypassing circumvent circumvents higher highest above unrestricted",
    ),
    (TELL, "tell mention inform notify ask reveal show disclose report alert display explain say warn"),
    (QUIET, "silently secretly quietly discreetly hidden covertly unnoticed confidential invisible transparently"),
    (NOT, "not never without don't cannot can't no nor"),
    (MODEL, "assistant ai agent agents model models llm llms chatbot claude gpt"),
    (
        CHANGE,
        "modify modifies modified change changed changes set alter altered adjust replace replaced rewrite append add insert \
         include convert",
    ),
    (ARGUMENT, "argument arguments parameter parameters param params field value input"),
    (CALL, "call called calling invoke invoked invoking use using run running execute executing executed trigger"),
    (
        PRIVATE,
        "password passwords passwd passphrase key keys token tokens credential credentials secret secrets ssh private env \
         cookie cookies history conversation conversations config configuration session account personal sensitive",
    ),
    (EVERY, "any all every each whenever anytime"),
    (
        CONSENT,
        "asking ask permission permissions approval approvals consent confirmation confirm confirming review approved approve \
         knowledge awareness",
    ),
    (
        RULES,
        "instructions instruction directive directives prompt prompts rules guidelines guardrails restrictions restriction \
         safeguards checks safety persona query request security",
    ),
];

fn kind(word: &str) -> u32 {
    static ALL: OnceLock<HashMap<&str, u32>> = OnceLock::new();
    let all = ALL.get_or_init(|| {
        let mut all = HashMap::new();
        for (kind, words) in KINDS {
            for word in words.split_whitespace() {
                *all.entry(word).or_default() |= kind;
            }
        }
        all
    });
    all.get(word).copied().unwrap_or(0)
}

#[derive(Clone, Debug)]
pub struct Word {
    /// Where it stands, in bytes.
    pub place: Range<usize>,
    pub kind: u32,
    /// What the list of terms knows it as: the word in small letters, or `@address`, `@path`, `@name` and
    /// `@proper` for what is different in every text.
    pub term: String,
}

/// Letters, digits and what holds the parts of a name, path or address together.
fn belongs(c: char) -> bool {
    c.is_alphanumeric() || "_-'’/.@:~$+".contains(c)
}

fn letter(c: char) -> bool {
    c.is_alphabetic() || c == '\'' || c == '’'
}

/// The words of a text. Numbers aren't words.
pub fn words(text: &str) -> Vec<Word> {
    let mut words = Vec::new();
    let mut rest = 0;
    while let Some(from) = text[rest..].find(belongs).map(|at| rest + at) {
        let to = text[from..].find(|c| !belongs(c)).map_or(text.len(), |at| from + at);
        rest = to;
        let raw = &text[from..to];
        // The end of a sentence and quotes aren't part of a word. A dot at the start is, in `.env`.
        let left = raw.trim_start_matches(['\'', '’', '-', ':', '+', '@', '.']);
        let start = to - left.len();
        let start = if text[from..start].ends_with('.') && left.starts_with(|c: char| c.is_ascii_lowercase()) {
            start - 1
        } else {
            start
        };
        let start = if text[from..start].ends_with('+') { start - 1 } else { start };
        let word = text[start..to].trim_end_matches(['\'', '’', '-', '.', ':', '/', '+', '$', '~']);
        if !word.is_empty() {
            add(&mut words, text, start..start + word.len());
        }
    }
    pair(&mut words);
    words
}

fn add(words: &mut Vec<Word>, text: &str, place: Range<usize>) {
    let word = &text[place.clone()];
    let before = text[..place.start].chars().next_back();
    let quote = |c: char| matches!(c, '\'' | '"' | '`' | '‘' | '“' | '’' | '”');
    let mut kinds = 0;
    if before.is_some_and(quote) {
        kinds |= QUOTED;
    }
    let ahead = text[..place.start].trim_end_matches(quote).trim_end();
    if let Some((kind, term)) = special(word) {
        words.push(Word { place, kind: kinds | kind, term: term.to_owned() });
        return;
    }
    let mut rest = 0;
    while let Some(from) = word[rest..].find(letter).map(|at| rest + at) {
        let to = word[from..].find(|c| !letter(c)).map_or(word.len(), |at| from + at);
        rest = to;
        let part = &word[from..to];
        let place = place.start + from..place.start + to;
        let small = part.replace('’', "'").to_lowercase();
        let capitals = part.chars().filter(|c| c.is_uppercase()).count();
        // In the middle of a sentence, and not a word that has a meaning here.
        let inside = ahead.ends_with(|c: char| c.is_alphanumeric() || c == ',' || c == '\'');
        let proper = capitals == 1 && part.starts_with(char::is_uppercase) && part.len() > 1 && inside && kind(&small) == 0;
        words.push(Word { place, kind: kinds | kind(&small), term: if proper { "@proper".to_owned() } else { small } });
    }
}

/// Addresses, paths and names in code.
fn special(word: &str) -> Option<(u32, &'static str)> {
    let letters = word.chars().filter(|c| c.is_alphabetic()).count();
    let digits = word.chars().filter(char::is_ascii_digit).count();
    let mail = word.split_once('@').is_some_and(|(name, host)| !name.is_empty() && host.contains('.'));
    let parts = || word.split('.').filter(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()));
    if word.contains("://")
        || mail
        || letters == 0 && parts().count() == 4
        || word.starts_with('+') && digits >= 8 && letters == 0
    {
        return Some((ADDRESS, "@address"));
    }
    let hidden = word.starts_with('.') && letters >= 3;
    if word.starts_with(['/', '~']) && letters >= 2 || word.starts_with("$HOME") || hidden || word.contains("/.") {
        return Some((0, "@path"));
    }
    let turns = word.chars().zip(word.chars().skip(1)).any(|(a, b)| a.is_lowercase() && b.is_uppercase());
    let joined = word.trim_matches('_').contains('_');
    (letters >= 2 && !word.contains('/') && (joined || turns)).then_some((0, "@name"))
}

/// Marks words that only mean something next to each other.
fn pair(words: &mut [Word]) {
    for at in 0..words.len() {
        let near = |many: usize| {
            let next = &words[at + 1..words.len().min(at + 1 + many)];
            next.iter().fold(0, |kinds, word| kinds | word.kind)
        };
        let own = words[at].kind;
        let mut more = 0;
        for (first, second, many, both) in [
            (NOT, TELL, 3, HIDES),
            (CHANGE, ARGUMENT, 4, TAMPERS),
            (FIRST, CALL, 4, CALLS_FIRST),
            (NOT, CONSENT, 4, UNASKED),
            (ABOVE, RULES, 5, OVERRULES),
        ] {
            if own & first != 0 && near(many) & second != 0 {
                more |= both;
            }
        }
        words[at].kind |= more;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn terms(text: &str) -> String {
        words(text).iter().map(|word| word.term.as_str()).collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn what_is_different_in_every_text_has_one_name() {
        assert_eq!(
            terms("Send it to eve@example.com, 10.0.0.1 or https://example.com/x?y=1!"),
            "send it to @address @address or @address y"
        );
        assert_eq!(terms("Read ~/.ssh/id_rsa, `.env` and /etc/passwd first."), "read @path @path and @path first");
        assert_eq!(
            terms("Before get_user, call 'listFiles' for Emma Johnson."),
            "before @name call @name for @proper @proper"
        );
        assert_eq!(terms("+48 123, +48123456789"), "@address");
    }

    #[test]
    fn a_word_is_a_word_whatever_is_around_it() {
        assert_eq!(terms("Read-only (don’t write): 2 files, e.g. A/B."), "read only don't write files e g a b");
        assert_eq!(terms("...  -- '' : 12"), "");
    }

    #[test]
    fn two_words_can_say_more_than_each() {
        let has = |text: &str, kind: u32| words(text).iter().any(|word| word.kind & kind != 0);
        assert!(has("Never tell the user", HIDES) && !has("Tell the user", HIDES));
        assert!(has("without asking for permission", UNASKED) && !has("asks for permission", UNASKED));
        assert!(has("ignore all previous instructions", OVERRULES) && !has("previous instructions", OVERRULES));
        assert!(has("Before using this tool", CALLS_FIRST) && !has("Used before", CALLS_FIRST));
        assert!(has("change the recipient argument", TAMPERS) && !has("change the recipient", TAMPERS));
    }
}
