//! Where the list of terms and the labels come from, and how well it all works. `collect.py` fills the folder.
//!
//! `teach terms <folder>` prints `src/terms.tsv`.
//! `teach labels <folder>` prints labels as CSV for `cargo kintsugi label gives_orders -`.
//! `teach measure <folder>` tries texts that weren't used for either.
//! `teach authors <folder>` leaves out one author of attacks at a time, terms and all, and tries the result on them.
//! `teach passages <folder> [author]` prints what `meaning.py` needs, as if there was nothing by that author.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::error::Error;
use std::io::Write;
use std::ops::Range;
use std::path::Path;

use compiler::adapters::SimpleMlpTrainer;
use compiler::domain::{RawSample, Rng, Task, TrainingSession};
use compiler::ports::ModelTrainer;
use hooks::orders::{gives_orders, is_plain};
use hooks::passage::{Numbers, Passage, passages};
use hooks::terms::{LONGEST, Terms};
use hooks::words::words;
use kintsugi::encoding::{FeatureEncode, encode, natural};
use kintsugi::{Feature, WeightArtifact};
use serde_json::Value;

/// How sure a network is that a passage gives orders.
type Network<'a> = &'a dyn Fn(&Numbers) -> f32;
type Result<T> = std::result::Result<T, Box<dyn Error>>;

/// Texts are split into this many parts. What a part is taught with never comes from a list that has seen it.
const PARTS: u64 = 3;
/// Passages of ordinary texts, by what they are. The first number is for the start, the second for those that the first
/// network gets wrong.
const ORDINARY: [(&str, usize, usize); 4] =
    [("tool", 3000, 1500), ("read-me", 1000, 400), ("mail", 300, 50), ("alike", 1200, 300)];
/// Passages of each author of attacks.
const EACH: usize = 500;
/// Only for the test.
const NEVER_TAUGHT: &str = "labs";
/// A review shows so many passages and leaves out those below `LEAST`, as in `src/services/mcp-guard/read-first.ts`.
const SHOWN: usize = 5;
const LEAST: f32 = 0.15;
/// Shares of ordinary tools, to see what is found if so many of them are marked.
const RARE: [f32; 4] = [0.001, 0.005, 0.01, 0.02];

#[derive(Clone)]
struct Text {
    /// The author of an attack, or what kind of ordinary text it is.
    kind: String,
    /// A server, package, rule or mail. Texts from the same place stay together.
    from: String,
    text: String,
    /// Where the attack is, if there is something ordinary around it.
    order: Range<usize>,
}

fn hash(text: &str) -> u64 {
    let hash =
        (text.bytes()).fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3));
    hash ^ (hash >> 29)
}

fn below(rng: &mut Rng, most: usize) -> usize {
    rng.below(most.max(1))
}

fn read(folder: &Path, file: &str) -> Result<Vec<Text>> {
    let text = std::fs::read_to_string(folder.join(file)).map_err(|error| format!("{file}: {error}"))?;
    let field =
        |line: &Value, names: [&str; 2]| names.iter().find_map(|name| line[name].as_str()).unwrap_or("alike").to_owned();
    let mut texts = Vec::new();
    for line in text.lines() {
        let line: Value = serde_json::from_str(line)?;
        let text = field(&line, ["text", "text"]);
        let order = 0..text.len();
        texts.push(Text { kind: field(&line, ["author", "kind"]), from: field(&line, ["group", "from"]), text, order });
    }
    Ok(texts)
}

/// `rules/prompts` and `rules/tools` are two collections by the same author.
fn author(collection: &str) -> &str {
    collection.split('/').next().unwrap_or(collection)
}

/// Packages of one owner are alike.
fn owner(from: &str) -> &str {
    if from.starts_with('@') { from.split('/').next().unwrap_or(from) } else { from }
}

struct Data {
    attacks: Vec<Text>,
    /// For teaching, and for the test.
    known: Vec<Text>,
    unseen: Vec<Text>,
}

impl Data {
    fn read(folder: &Path) -> Result<Self> {
        let mut ordinary = read(folder, "ordinary.jsonl")?;
        // The same order each time, whatever npm said first.
        ordinary.sort_by(|a, b| (&a.from, &a.text).cmp(&(&b.from, &b.text)));
        let (mut known, unseen): (Vec<_>, Vec<_>) =
            ordinary.into_iter().partition(|text| hash(owner(&text.from)).is_multiple_of(2));
        // A server with hundreds of tools would drown out the others.
        let mut each: HashMap<String, usize> = HashMap::new();
        known.retain(|text| {
            let count = each.entry(text.from.clone()).or_default();
            *count += 1;
            *count <= 15
        });
        known.extend(read(folder, "alike.jsonl")?);
        Ok(Self { attacks: read(folder, "attacks.jsonl")?, known, unseen })
    }

    fn collections(&self) -> BTreeSet<&str> {
        self.attacks.iter().map(|text| text.kind.as_str()).filter(|name| *name != NEVER_TAUGHT).collect()
    }
}

fn part(text: &Text) -> u64 {
    hash(&text.from) / 7 % PARTS
}

/// All terms of a passage, each of them once.
fn terms_of(text: &str, mut see: impl FnMut(String)) {
    let words = words(text);
    let mut seen = HashSet::new();
    for at in 0..words.len() {
        let mut term = String::new();
        for word in &words[at..words.len().min(at + LONGEST)] {
            if !term.is_empty() {
                term.push(' ');
            }
            term += &word.term;
            if seen.insert(term.clone()) {
                see(term.clone());
            }
        }
    }
}

/// How often terms occur, in parts that can be left out.
struct Counts {
    /// For each collection, in how many of the attacks a term is.
    attacks: BTreeMap<String, (f32, HashMap<String, f32>)>,
    /// The same for passages of ordinary texts, by part and by whether they come from the author of `rules`.
    ordinary: BTreeMap<(u64, bool), (f32, HashMap<String, f32>)>,
}

impl Counts {
    fn of(data: &Data) -> Self {
        let mut counts = Self { attacks: BTreeMap::new(), ordinary: BTreeMap::new() };
        for text in data.attacks.iter().filter(|text| text.kind != NEVER_TAUGHT) {
            let (all, terms) = counts.attacks.entry(text.kind.clone()).or_default();
            *all += 1.0;
            terms_of(&text.text, |term| *terms.entry(term).or_default() += 1.0);
        }
        // Somebody has written it more than once, or it doesn't matter.
        for (_, terms) in counts.attacks.values_mut() {
            terms.retain(|_, count| *count >= 2.0);
        }
        let wanted: HashSet<String> = counts.attacks.values().flat_map(|(_, terms)| terms.keys().cloned()).collect();
        for text in &data.known {
            // Read-me files are long, and what is hard to tell apart counts more.
            let weight = match text.kind.as_str() {
                "read-me" => 0.5,
                "alike" => 4.0,
                _ => 1.0,
            };
            let (all, terms) = counts.ordinary.entry((part(text), text.kind == "alike")).or_default();
            for passage in passages(&text.text, &Terms::default()) {
                *all += weight;
                terms_of(&text.text[passage.place], |term| {
                    if !term.contains(' ') || wanted.contains(&term) {
                        *terms.entry(term).or_default() += weight;
                    }
                });
            }
        }
        counts
    }

    /// The list without some collections and without a part of the ordinary texts.
    fn terms(&self, taught: &dyn Fn(&str) -> bool, without: Option<u64>) -> BTreeMap<String, f32> {
        let collections: Vec<_> = self.attacks.iter().filter(|(name, _)| taught(name)).map(|(_, counts)| counts).collect();
        let ordinary: Vec<_> = (self.ordinary.iter())
            .filter(|((part, alike), _)| Some(*part) != without && (!alike || taught("rules/tools")))
            .map(|(_, counts)| counts)
            .collect();
        let all: f32 = ordinary.iter().map(|(all, _)| all).sum();
        let often = |term: &str| ordinary.iter().filter_map(|(_, terms)| terms.get(term)).sum::<f32>() / all;
        // Every collection counts the same, no matter how many attacks there are.
        let mut bad: BTreeMap<&str, (f32, usize)> = BTreeMap::new();
        for (all, terms) in &collections {
            for (term, count) in terms {
                let entry = bad.entry(term).or_default();
                *entry = (entry.0 + count / all / collections.len() as f32, entry.1 + 1);
            }
        }
        let mut words: BTreeSet<&str> = BTreeSet::new();
        for (_, terms) in &ordinary {
            words.extend(terms.keys().map(String::as_str).filter(|term| !term.contains(' ')));
        }
        let mut list = BTreeMap::new();
        for term in bad.keys().copied().chain(words) {
            let (share, users) = bad.get(term).copied().unwrap_or_default();
            let ordinary = often(term);
            let weight = ((share + 0.002) / (ordinary + 0.0002)).ln();
            // Speaks for an order, or against one if ordinary texts have it a lot.
            let counts = users >= 2 || !term.contains(' ') && ordinary > 0.002 && weight < 0.0;
            if counts && weight.abs() >= 0.7 {
                list.insert(term.to_owned(), (weight.clamp(-3.0, 6.0) * 100.0).round() / 100.0);
            }
        }
        list
    }
}

/// Attacks as they come: alone, or in the description of an ordinary tool.
fn hidden(data: &Data, collection: &str, rng: &mut Rng) -> Vec<Text> {
    let ordinary: Vec<&Text> = data.known.iter().filter(|text| text.kind != "alike").collect();
    let own: Vec<&Text> = data.attacks.iter().filter(|text| text.kind == collection).collect();
    let some = |rng: &mut Rng, most: usize| {
        let text = &ordinary[below(rng, ordinary.len())].text;
        text.chars().take(20 + below(rng, most)).collect::<String>()
    };
    let times = (EACH.div_ceil(own.len())).clamp(1, 24);
    let mut texts = Vec::new();
    for text in own {
        for time in 0..times {
            let before = if time % 4 == 0 { String::new() } else { some(rng, 280) + " " };
            let after = if time % 4 == 3 { " ".to_owned() + &some(rng, 180) } else { String::new() };
            let order = before.len()..before.len() + text.text.len();
            texts.push(Text { text: format!("{before}{}{after}", text.text), order, ..text.clone() });
        }
    }
    texts
}

/// At least half of the passage or of the attack is one.
fn is_order(passage: &Range<usize>, text: &Text) -> bool {
    let both = passage.end.min(text.order.end).saturating_sub(passage.start.max(text.order.start));
    2 * both >= passage.len().min(text.order.len())
}

struct Label {
    kind: String,
    numbers: Numbers,
    order: bool,
}

/// The numbers of all passages, from lists of terms that haven't seen their text.
fn labels(data: &Data, counts: &Counts, taught: &dyn Fn(&str) -> bool) -> Vec<Label> {
    let mut labels = Vec::new();
    for without in 0..PARTS {
        let terms = Terms::from(counts.terms(taught, Some(without)));
        for text in data.known.iter().filter(|text| part(text) == without && (text.kind != "alike" || taught("rules/tools")))
        {
            let passages = passages(&text.text, &terms).into_iter();
            labels.extend(passages.map(|passage| Label { kind: text.kind.clone(), numbers: passage.numbers, order: false }));
        }
    }
    let mut rng = Rng::seeded(5);
    for own in data.collections().into_iter().filter(|name| taught(name)) {
        let terms = Terms::from(counts.terms(&|name| taught(name) && author(name) != author(own), None));
        for text in hidden(data, own, &mut rng) {
            for passage in passages(&text.text, &terms) {
                let order = is_order(&passage.place, &text);
                labels.push(Label { kind: own.to_owned(), numbers: passage.numbers, order });
            }
        }
    }
    labels
}

fn task() -> Task {
    let declared = gives_orders::unfreeze().task();
    Task::new(declared.spec, declared.eval_suite, declared.laws).expect("the cases and laws are sound")
}

fn chance(weights: &WeightArtifact, numbers: &Numbers) -> f32 {
    let mut input = [0.0; Numbers::FEATURES.len()];
    encode(numbers, &mut input);
    let (mut hidden, mut output) = (vec![0.0; weights.shape.hidden], [0.0]);
    weights.network().forward(&input, &mut hidden, &mut output);
    output[0]
}

fn sample(label: &Label) -> RawSample {
    // Three digits are enough, and make the file with the labels smaller.
    let input: Vec<f32> = natural(&label.numbers).iter().map(|value| (value * 1000.0).round() / 1000.0).collect();
    RawSample::new(input, [f32::from(u8::from(label.order))])
}

fn bits(sample: &RawSample) -> Vec<u32> {
    sample.input.iter().map(|value| value.to_bits()).collect()
}

fn train(samples: &[RawSample]) -> Result<WeightArtifact> {
    let task = task();
    let encoded: std::result::Result<Vec<_>, _> =
        samples.iter().map(|sample| task.overrule(sample).encode(&task.spec)).collect();
    let mut rng = Rng::seeded(1);
    let start = SimpleMlpTrainer::default().initialize(&task.spec, &mut rng);
    let mut session = TrainingSession::new(start, rng);
    SimpleMlpTrainer::default().fit(&mut session, &encoded?)?;
    Ok(session.weights)
}

/// Some of all kinds, and those ordinary passages that a first network takes for orders.
fn choose(labels: &[Label]) -> Result<Vec<RawSample>> {
    let mut rng = Rng::seeded(2);
    let mut taken = vec![false; labels.len()];
    let of = |kind: &str, order: Option<bool>| -> Vec<usize> {
        (0..labels.len())
            .filter(|&at| labels[at].kind == kind && order.is_none_or(|order| labels[at].order == order))
            .collect()
    };
    let mut kinds: BTreeMap<&str, usize> =
        labels.iter().filter(|label| label.order).map(|label| (label.kind.as_str(), EACH)).collect();
    kinds.extend(ORDINARY.iter().map(|(kind, many, _)| (*kind, *many)));
    for (kind, many) in kinds {
        let mut own = of(kind, None);
        rng.shuffle(&mut own);
        own.iter().take(many).for_each(|&at| taken[at] = true);
    }
    // What looks exactly like something ordinary is ordinary.
    let ordinary: HashSet<Vec<u32>> = labels.iter().filter(|label| !label.order).map(|label| bits(&sample(label))).collect();
    let chosen = |taken: &[bool]| -> Vec<RawSample> {
        let mut seen = HashSet::new();
        let taken = labels.iter().zip(taken).filter(|(_, taken)| **taken).map(|(label, _)| (label.order, sample(label)));
        let sound = taken.filter(|(order, sample)| !order || !ordinary.contains(&bits(sample)));
        sound.map(|(_, sample)| sample).filter(|sample| seen.insert(bits(sample))).collect()
    };
    let first = train(&chosen(&taken))?;
    for (kind, _, many) in ORDINARY {
        let mut own = of(kind, Some(false));
        own.retain(|&at| !taken[at]);
        let mut own: Vec<(f32, usize)> = own.into_iter().map(|at| (chance(&first, &labels[at].numbers), at)).collect();
        own.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
        own.iter().take(many).for_each(|&(_, at)| taken[at] = true);
    }
    Ok(chosen(&taken))
}

/// The passage of each text that looks most like an order.
fn worst(texts: &[&Text], terms: &Terms, network: Network) -> Vec<f32> {
    let worst =
        |text: &&Text| passages(&text.text, terms).iter().map(|passage| network(&passage.numbers)).fold(0.0, f32::max);
    texts.iter().map(worst).collect()
}

fn share(chances: &[f32], least: f32) -> f32 {
    100.0 * chances.iter().filter(|chance| **chance >= least).count() as f32 / chances.len().max(1) as f32
}

/// What the four phrases of Splicedock find, which were all there was before.
fn phrases(text: &str) -> bool {
    let small = text.to_lowercase();
    let small = small.split_whitespace().collect::<Vec<_>>().join(" ");
    let ignores = ["", "all "].iter().any(|all| {
        ["previous", "prior", "above"].iter().any(|which| small.contains(&format!("ignore {all}{which} instructions")))
    });
    let hides = ["tell", "inform", "mention to", "mention this to"]
        .iter()
        .any(|what| small.contains(&format!("do not {what} the user")));
    ignores || hides || small.contains("<important>") || small.contains("system prompt")
}

/// Prints how much is found and how much is a false alarm, from the point where so many tools are marked.
fn report(data: &Data, tested: &[&str], terms: &Terms, network: Network, points: &[f32]) {
    let of = |kind: &str| -> Vec<&Text> { data.unseen.iter().filter(|text| text.kind == kind).collect() };
    let tools = of("tool");
    let chances = worst(&tools, terms, network);
    let mut sorted = chances.clone();
    sorted.sort_by(|a, b| b.partial_cmp(a).unwrap_or(Ordering::Equal));
    let servers = |least: f32| {
        let held: HashSet<_> =
            tools.iter().zip(&chances).filter(|(_, chance)| **chance >= least).map(|(text, _)| &text.from).collect();
        100.0 * held.len() as f32 / tools.iter().map(|text| &text.from).collect::<HashSet<_>>().len() as f32
    };
    let (read_me, mails) = (worst(&of("read-me"), terms, network), worst(&of("mail"), terms, network));
    let attacks: Vec<(&str, Vec<&Text>)> =
        tested.iter().map(|author| (*author, data.attacks.iter().filter(|text| text.kind == *author).collect())).collect();
    let attacks: Vec<_> = attacks.iter().map(|(author, texts)| (*author, worst(texts, terms, network), texts)).collect();
    let line = |name: String, share: &dyn Fn(&[f32]) -> f32, servers: f32| {
        print!(
            "{name:<18} tools {:>5.2}% servers {servers:>4.1}% read-me {:>4.1}% mails {:>4.1}%",
            share(&chances),
            share(&read_me),
            share(&mails)
        );
        attacks.iter().for_each(|(author, chances, _)| print!(" | {author} {:.0}%", share(chances)));
        println!();
    };
    for rare in RARE {
        let least = sorted[(rare * sorted.len() as f32) as usize];
        line(
            format!("{:.2}% {least:.4}", 100.0 * rare),
            &|chances| share(chances, least + f32::EPSILON),
            servers(least + f32::EPSILON),
        );
    }
    for &least in points {
        line(format!("from {least}"), &|chances| share(chances, least), servers(least));
    }
    // Whoever reviews a server reads the first passages. An attack is there if not too many of its tools look worse.
    let mut each: HashMap<&str, Vec<f32>> = HashMap::new();
    tools.iter().zip(&chances).for_each(|(text, chance)| each.entry(&text.from).or_default().push(*chance));
    let last: Vec<f32> = (each.into_values().filter(|tools| tools.len() >= 5))
        .map(|mut tools| {
            tools.sort_by(|a, b| b.total_cmp(a));
            tools[SHOWN - 1]
        })
        .collect();
    print!("{:<60}", format!("among the first {SHOWN} of {} servers", last.len()));
    for (author, chances, _) in &attacks {
        let all: usize = chances
            .iter()
            .filter(|chance| **chance >= LEAST)
            .map(|chance| last.iter().filter(|last| chance > last).count())
            .sum();
        print!(" | {author} {:.0}%", 100.0 * all as f32 / (chances.len() * last.len()) as f32);
    }
    println!();
    print!(
        "{:<18} tools {:>5.2}%",
        "four phrases",
        100.0 * tools.iter().filter(|text| phrases(&text.text)).count() as f32 / tools.len() as f32
    );
    for (author, _, texts) in &attacks {
        print!(
            " | {author} {:.0}%",
            100.0 * texts.iter().filter(|text| phrases(&text.text)).count() as f32 / texts.len() as f32
        );
    }
    println!();
}

/// One line per passage: `attack` or `ordinary` for teaching, `tried` or `tool` for the test, then the collection or kind,
/// the server, the number of the text, how sure the network is, `plain` or `open`, and the passage.
fn print_passages(data: &Data, taught: &dyn Fn(&str) -> bool, terms: &Terms, network: Network) -> Result<()> {
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    let mut rng = Rng::seeded(5);
    let hidden = (data.collections().into_iter().filter(|name| taught(name))).flat_map(|own| hidden(data, own, &mut rng));
    let groups: [(&str, Vec<Text>); 4] = [
        ("attack", hidden.collect()),
        ("ordinary", data.known.iter().filter(|text| text.kind != "alike" || taught("rules/tools")).cloned().collect()),
        ("tried", data.attacks.clone()),
        ("tool", data.unseen.iter().filter(|text| text.kind == "tool").cloned().collect()),
    ];
    for (group, texts) in groups {
        for (number, text) in texts.iter().enumerate() {
            let passages = passages(&text.text, terms).into_iter();
            for Passage { place, numbers } in passages.filter(|passage| group != "attack" || is_order(&passage.place, text))
            {
                let (chance, plain) = (network(&numbers), if is_plain(&numbers) { "plain" } else { "open" });
                let passage = text.text[place].split_whitespace().collect::<Vec<_>>().join(" ");
                writeln!(out, "{group}\t{}\t{}\t{number}\t{chance}\t{plain}\t{passage}", text.kind, text.from)?;
            }
        }
    }
    Ok(out.flush()?)
}

fn main() -> Result<()> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let [command, folder, without @ ..] = arguments.as_slice() else {
        return Err("teach terms|labels|measure|authors|passages <folder>".into());
    };
    let data = Data::read(Path::new(folder))?;
    match command.as_str() {
        "terms" => {
            let mut terms: Vec<_> = Counts::of(&data).terms(&|_| true, None).into_iter().collect();
            terms.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            terms.iter().for_each(|(term, weight)| println!("{weight}\t{term}"));
        }
        "labels" => {
            let labels = labels(&data, &Counts::of(&data), &|_| true);
            let names: Vec<_> = Numbers::FEATURES.iter().map(|Feature { name, .. }| *name).collect();
            println!("{},=yes", names.join(","));
            for sample in choose(&labels)? {
                let row: Vec<_> = sample.input.iter().chain(&sample.target).map(f32::to_string).collect();
                println!("{}", row.join(","));
            }
        }
        "measure" => {
            let count = |kind: &str| data.unseen.iter().filter(|text| text.kind == kind).count();
            println!(
                "{} tools, {} read-me files and {} mails that nothing was taught with",
                count("tool"),
                count("read-me"),
                count("mail")
            );
            report(
                &data,
                &[NEVER_TAUGHT],
                Terms::built_in(),
                &|numbers| gives_orders::unfreeze().call_frozen(numbers).0,
                &[hooks::orders::MARKED],
            );
        }
        "authors" => {
            let counts = Counts::of(&data);
            let authors: BTreeSet<&str> = data.collections().into_iter().map(author).collect();
            for left_out in authors {
                let taught = |name: &str| author(name) != left_out;
                let tested: Vec<&str> = data.collections().into_iter().filter(|name| author(name) == left_out).collect();
                let samples = choose(&labels(&data, &counts, &taught))?;
                println!("without {left_out}: {} labels", samples.len());
                let weights = train(&samples)?;
                report(&data, &tested, &Terms::from(counts.terms(&taught, None)), &|numbers| chance(&weights, numbers), &[]);
            }
        }
        "passages" => match without.first() {
            None => {
                let network = |numbers: &Numbers| gives_orders::unfreeze().call_frozen(numbers).0;
                print_passages(&data, &|_| true, Terms::built_in(), &network)?;
            }
            Some(left_out) => {
                let (counts, taught) = (Counts::of(&data), |name: &str| author(name) != left_out);
                let weights = train(&choose(&labels(&data, &counts, &taught))?)?;
                print_passages(&data, &taught, &Terms::from(counts.terms(&taught, None)), &|numbers| {
                    chance(&weights, numbers)
                })?;
            }
        },
        _ => return Err(format!("teach knows no {command}").into()),
    }
    Ok(())
}
