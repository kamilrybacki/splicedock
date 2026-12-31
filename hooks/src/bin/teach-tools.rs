//! Where the words and labels of `changes_something` come from, and how well it works. `teach/tools.py` fills the folder.
//!
//! `teach-tools words <folder>` prints `src/tool-words.tsv`.
//! `teach-tools labels <folder>` prints labels as CSV for `cargo nemalite label changes_something - --by metric`.
//! `teach-tools servers <folder>` leaves out a fifth of the servers at a time, words and all, and tries the result on them.
//! `teach-tools corrections <folder>` tries whether it helps with a server that a person has corrected the lists of others.
//! `teach-tools measure <folder>` tries tools that say nothing about themselves, and two benchmarks for agents.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::error::Error;
use std::path::Path;

use compiler::adapters::{BoundProver, LocalEvalRunner, SimpleMlpTrainer};
use compiler::domain::{LabelSet, RawSample, Source, Task};
use compiler::services::{BuildConfig, Builder};
use hooks::tools::{CHANGES, Described, Numbers, Place, SURELY, Tool, Words, changes_something, describe};
use nemalite::encoding::{FeatureEncode, encode, natural};
use nemalite::{Feature, WeightArtifact};
use serde_json::Value;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

/// Servers are split into so many parts. The numbers of a part never come from words that were counted in it, because a new server
/// has words of its own as well.
const PARTS: u64 = 10;
/// For the test, two of them at a time are left out.
const FOLDS: u64 = 5;
/// For each place: from how many servers a word has to be, and how many words there are at most.
const WORDS: [(Place, usize, usize); 4] =
    [(Place::Name, 2, 1500), (Place::First, 2, 400), (Place::Text, 3, 3000), (Place::Key, 2, 800)];
/// A word that says less than this is left out.
const LEAST: f32 = 0.5;
/// Tools of one server that the network learns from. Those with hundreds would only make the file with the labels larger.
const EACH: usize = 60;

/// So many times in each part, `corrections` takes eight servers. Teaching takes long, so it does that only for one of so many.
const TRIES: usize = 40;
const TAUGHT: usize = 10;

/// What a person would write down who has no network.
const READS: &str = "get list search find read query describe show view fetch lookup count status check info browse inspect preview compare \
                     explain validate verify analyze audit";
const WRITES: &str = "create update delete set add remove send post put patch write edit insert upload move rename copy publish deploy run execute start \
     stop restart enable disable manage approve reject cancel archive import install trigger save store generate submit assign invite reset \
     clear merge apply reply schedule close open launch kill drop grant revoke sync";

#[derive(Clone)]
struct Row {
    server: String,
    name: String,
    described: Described,
    /// What its author or a person has said.
    changes: Option<bool>,
    part: u64,
}

fn hash(text: &str) -> u64 {
    let hash =
        (text.bytes()).fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3));
    hash ^ (hash >> 29)
}

/// Packages of one owner are alike.
fn owner(server: &str) -> &str {
    if server.starts_with('@') { server.split('/').next().unwrap_or(server) } else { server }
}

fn text<'a>(line: &'a Value, name: &str) -> &'a str {
    line[name].as_str().unwrap_or_default()
}

fn texts<'a>(line: &'a Value, name: &str) -> Vec<&'a str> {
    line[name].as_array().into_iter().flatten().filter_map(Value::as_str).collect()
}

fn lines(folder: &Path, file: &str) -> Result<Vec<Value>> {
    let text = std::fs::read_to_string(folder.join(file)).map_err(|error| format!("{file}: {error}"))?;
    Ok(text.lines().map(serde_json::from_str).collect::<std::result::Result<_, _>>()?)
}

fn rows(lines: &[Value]) -> Vec<Row> {
    let row = |line: &Value| {
        let (server, name) = (text(line, "from").to_owned(), text(line, "tool").to_owned());
        // What it admits is what has to be found out, so nobody is told.
        let described = describe(Tool { name: &name, text: text(line, "text"), keys: &texts(line, "keys"), admits: false });
        let changes = line["changes"].as_bool().or(line["hints"]["readOnlyHint"].as_bool().map(|only_reads| !only_reads));
        let part = hash(owner(&server)) / 7 % PARTS;
        Row { server, name, described, changes, part }
    };
    let mut rows: Vec<_> = lines.iter().map(row).collect();
    // The same order each time, whatever npm said first.
    rows.sort_by(|a, b| (&a.server, &a.name).cmp(&(&b.server, &b.name)));
    rows
}

/// Those that say something about themselves, each of them once. Many packages are copies of others.
fn with_hint(rows: &[Row]) -> Vec<&Row> {
    let mut seen = HashSet::new();
    let own = rows.iter().filter(|row| row.changes.is_some());
    own.filter(|row| seen.insert((row.name.to_lowercase(), row.described.text().to_owned()))).collect()
}

/// How much each word speaks for a change in these rows.
fn count(rows: &[&Row]) -> Vec<(Place, String, f32)> {
    let mut often: BTreeMap<(Place, String), HashMap<&str, [f32; 2]>> = BTreeMap::new();
    for row in rows {
        for word in row.described.words() {
            let own = often.entry(word).or_default().entry(&row.server).or_default();
            own[usize::from(row.changes == Some(true))] += 1.0;
        }
    }
    let mut words = Vec::new();
    for (place, servers, most) in WORDS {
        let mut own: Vec<(f32, &str, f32)> = Vec::new();
        for ((_, word), counts) in often.iter().filter(|((here, _), counts)| *here == place && counts.len() >= servers) {
            // What one server repeats says little about others. A sum of roots depends on the order, so it has to be the same.
            let sum = |side: usize| {
                let mut roots: Vec<f32> = counts.values().map(|own| own[side].min(3.0).sqrt()).collect();
                roots.sort_by(f32::total_cmp);
                roots.iter().sum::<f32>()
            };
            let (reads, changes) = (sum(0), sum(1));
            let weight = ((changes + 0.5) / (reads + 0.5)).ln();
            if weight.abs() >= LEAST {
                own.push((weight.abs() * (reads + changes).sqrt(), word, weight));
            }
        }
        own.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(b.1)));
        own.truncate(most);
        words.extend(own.into_iter().map(|(_, word, weight)| (place, word.to_owned(), (weight * 10.0).round() / 10.0)));
    }
    words.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
    words
}

/// Each row with its numbers, from words that were counted in other parts.
fn numbers<'a>(rows: &[&'a Row]) -> Vec<(&'a Row, Numbers)> {
    let parts: BTreeSet<_> = rows.iter().map(|row| row.part).collect();
    let mut all = Vec::new();
    for part in parts {
        let (own, others): (Vec<&Row>, Vec<&Row>) = rows.iter().partition(|row| row.part == part);
        let words = Words::from_iter(count(&others));
        all.extend(own.into_iter().map(|row| (row, row.described.numbers(&words))));
    }
    all
}

/// What the network learns from. A label says which server it is from, but only as a number.
fn labels(rows: &[(&Row, Numbers)]) -> LabelSet {
    let mut labels = LabelSet::default();
    let mut servers: BTreeMap<&str, (usize, usize)> = BTreeMap::new();
    for (row, numbers) in rows {
        let number = servers.len() + 1;
        let (number, count) = servers.entry(&row.server).or_insert((number, 0));
        *count += 1;
        if *count <= EACH {
            // One digit is enough, as for the words, and makes the file smaller.
            let input: Vec<f32> = natural(numbers).iter().map(|value| (value * 10.0).round() / 10.0 + 0.0).collect();
            let target = f32::from(u8::from(row.changes == Some(true)));
            labels.observe(RawSample::new(input, [target]).by(Source::Metric).of(&number.to_string()));
        }
    }
    labels
}

/// The same as `cargo nemalite freeze`.
fn teach(labels: &LabelSet) -> Result<WeightArtifact> {
    let declared = changes_something::unfreeze().task();
    let task = Task::new(declared.spec, declared.eval_suite, declared.laws)?.with_goals(declared.goals)?;
    let builder = Builder {
        trainer: &SimpleMlpTrainer::default(),
        evaluator: &LocalEvalRunner::default(),
        prover: &BoundProver::default(),
        config: BuildConfig::default(),
    };
    Ok(builder.build(&task, labels)?)
}

fn chance(weights: &WeightArtifact, numbers: &Numbers) -> f32 {
    let mut input = [0.0; Numbers::FEATURES.len()];
    encode(numbers, &mut input);
    let (mut hidden, mut output) = (vec![0.0; weights.shape.hidden], [0.0]);
    weights.network().forward(&input, &mut hidden, &mut output);
    output[0]
}

/// Whether somebody with a list of verbs would say that it changes something.
fn by_hand(row: &Row) -> bool {
    let has = |list: &str| list.split_whitespace().any(|word| row.described.name().iter().any(|part| part == word));
    !has(READS) || has(WRITES)
}

fn percent(part: usize, all: usize) -> f64 {
    100.0 * part as f64 / all.max(1) as f64
}

/// Of the tools that change something, how many were missed, and of those that only read, how many were taken for a change.
fn wrong(answers: &[(bool, bool)]) -> [(usize, usize); 2] {
    [true, false].map(|right| {
        let own: Vec<_> = answers.iter().filter(|(changes, _)| *changes == right).collect();
        (own.iter().filter(|(changes, answer)| changes != answer).count(), own.len())
    })
}

/// The share of all of them, and that of each part.
fn print_wrong(name: &str, folds: &[Vec<(bool, bool)>]) {
    let all: Vec<_> = folds.iter().map(|answers| wrong(answers)).collect();
    let side = |at: usize| {
        let (wrong, tools) = all.iter().fold((0, 0), |sum, own| (sum.0 + own[at].0, sum.1 + own[at].1));
        let each: Vec<_> = all.iter().map(|own| format!("{:.1}", percent(own[at].0, own[at].1))).collect();
        let each = if each.len() > 1 { format!(", {}", each.join(" ")) } else { String::new() };
        format!("{:.1}% ({wrong} of {tools}{each})", percent(wrong, tools))
    };
    let (right, tools) = folds.iter().flatten().fold((0, 0), |(right, all), (a, b)| (right + usize::from(a == b), all + 1));
    println!("{name}: {:.1}% right, missed {}, held for nothing {}", percent(right, tools), side(0), side(1));
}

/// Tries it on servers that it knows nothing about.
fn try_servers(rows: &[&Row]) -> Result<()> {
    let mut answers: Vec<Vec<(&Row, f32)>> = Vec::new();
    for fold in 0..FOLDS {
        let (unseen, known): (Vec<&Row>, Vec<&Row>) = rows.iter().partition(|row| row.part % FOLDS == fold);
        let labels = labels(&numbers(&known));
        let weights = teach(&labels)?;
        let words = Words::from_iter(count(&known));
        eprintln!("{fold}: {} labels, {} tools of others", labels.len(), unseen.len());
        answers.push(unseen.into_iter().map(|row| (row, chance(&weights, &row.described.numbers(&words)))).collect());
    }
    let changes = |row: &Row| row.changes == Some(true);
    let at = |least: &dyn Fn(usize) -> f32| -> Vec<Vec<(bool, bool)>> {
        let fold = |(at, fold): (usize, &Vec<(&Row, f32)>)| {
            fold.iter().map(|(row, chance)| (changes(row), *chance >= least(at))).collect()
        };
        answers.iter().enumerate().map(fold).collect()
    };
    let hand: Vec<Vec<(bool, bool)>> =
        answers.iter().map(|fold| fold.iter().map(|(row, _)| (changes(row), by_hand(row))).collect()).collect();
    print_wrong("the network", &at(&|_| CHANGES));
    print_wrong("a list of verbs", &hand);
    // Where the network misses as much as the list does.
    let same = |at: usize| {
        let mut own: Vec<f32> = answers[at].iter().filter(|(row, _)| changes(row)).map(|(_, chance)| *chance).collect();
        own.sort_by(f32::total_cmp);
        own[wrong(&hand[at])[0].0]
    };
    print_wrong("the network, as strict as the list", &at(&same));

    let mut servers: BTreeMap<&str, [usize; 4]> = BTreeMap::new();
    for (row, chance) in answers.iter().flatten() {
        let [tools, change, network, list] = servers.entry(&row.server).or_default();
        *tools += 1;
        *change += usize::from(changes(row));
        *network += usize::from(changes(row) != (*chance >= CHANGES));
        *list += usize::from(changes(row) != by_hand(row));
    }
    let large: Vec<_> = servers.values().filter(|[tools, ..]| *tools >= 10).collect();
    let middle = |at: usize| {
        let mut own: Vec<_> = large.iter().map(|counts| counts[at]).collect();
        own.sort_unstable();
        own[own.len() / 2]
    };
    let without = |at: usize| percent(large.iter().filter(|counts| counts[at] == 0).count(), large.len());
    println!(
        "{} servers with ten tools or more, in the middle {} tools, {} of them change something",
        large.len(),
        middle(0),
        middle(1)
    );
    println!("mistakes in such a server, in the middle: network {}, list {}", middle(2), middle(3));
    println!("such servers without a mistake: network {:.0}%, list {:.0}%", without(2), without(3));

    for least in [0.9, 0.95, 0.97, 0.98, SURELY, 0.99, 0.995] {
        let own: Vec<_> = answers.iter().flatten().filter(|(row, chance)| !changes(row) && *chance >= least).collect();
        let servers: HashSet<_> = own.iter().map(|(row, _)| &row.server).collect();
        let sure = percent(own.len(), answers.iter().flatten().filter(|(_, chance)| *chance >= least).count());
        println!(
            "from {least}: {} tools in {} servers say that they only read, {sure:.1}% of all above",
            own.len(),
            servers.len()
        );
    }
    Ok(())
}

/// The same tools once more, as if so many other servers had them as well.
fn copies(rows: &[&Row], times: usize) -> Vec<Row> {
    let copy = |time: usize, row: &Row| Row { server: format!("{}, {time}", row.server), ..row.clone() };
    (0..times).flat_map(|time| rows.iter().map(move |row| copy(time, row))).collect()
}

/// Takes eight servers at a time that nobody has learned from. For seven of them a person has said which tools change something. Is the list of
/// the last one any better for that?
fn try_corrections(rows: &[&Row]) -> Result<()> {
    let changes = |row: &Row| row.changes == Some(true);
    // Always the same ones. The formula is by Knuth.
    let mut state = 7_u64;
    let mut random = |below: usize| {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (state >> 33) as usize % below
    };
    let mut results: BTreeMap<String, Vec<(bool, bool)>> = BTreeMap::new();
    for fold in 0..FOLDS {
        let (unseen, known): (Vec<&Row>, Vec<&Row>) = rows.iter().partition(|row| row.part % FOLDS == fold);
        let (weights, words) = (teach(&labels(&numbers(&known)))?, Words::from_iter(count(&known)));
        let mut servers: BTreeMap<&str, Vec<&Row>> = BTreeMap::new();
        for row in &unseen {
            servers.entry(&row.server).or_default().push(row);
        }
        let mut servers: Vec<Vec<&Row>> = servers.into_values().filter(|own| own.len() >= 8).collect();
        for time in 0..TRIES {
            for at in 0..8 {
                let other = at + random(servers.len() - at);
                servers.swap(at, other);
            }
            let (confirmed, next) = (servers[..7].concat(), &servers[7]);
            let mut add = |way: &str, answer: &dyn Fn(&Row) -> bool| {
                results.entry(way.to_owned()).or_default().extend(next.iter().map(|row| (changes(row), answer(row))));
                if time % TAUGHT == 0 {
                    let few = format!("{way} (one in {TAUGHT})");
                    results.entry(few).or_default().extend(next.iter().map(|row| (changes(row), answer(row))));
                }
            };
            let ask = |weights: &WeightArtifact, words: &Words, row: &Row| chance(weights, &row.described.numbers(words));
            add("as it comes", &|row| ask(&weights, &words, row) >= CHANGES);

            for times in [1, 5] {
                let copies = copies(&confirmed, times);
                let all: Vec<&Row> = known.iter().copied().chain(&copies).collect();
                let words = Words::from_iter(count(&all));
                add(&format!("with their words, counted {times} times"), &|row| ask(&weights, &words, row) >= CHANGES);
                if times == 1 && time % TAUGHT == 0 {
                    let weights = teach(&labels(&numbers(&all)))?;
                    add("taught again with them", &|row| ask(&weights, &words, row) >= CHANGES);
                }
            }

            let same: HashMap<&str, bool> = confirmed.iter().map(|row| (row.name.as_str(), changes(row))).collect();
            let same = |row: &Row| same.get(row.name.as_str()).copied();
            add("the same name, the same answer", &|row| same(row).unwrap_or_else(|| ask(&weights, &words, row) >= CHANGES));

            // The line where it would have been best for the seven. One that is missed counts like five that wait for nothing.
            let odds = |chance: f32| (chance.max(1e-6) / (1.0 - chance).max(1e-6)).ln();
            let seen: Vec<_> = confirmed.iter().map(|row| (odds(ask(&weights, &words, row)), changes(row))).collect();
            let cost = |line: f32| {
                let missed = seen.iter().filter(|(odds, changes)| *changes && *odds < line).count();
                let held = seen.iter().filter(|(odds, changes)| !changes && *odds >= line).count();
                (5 * missed + held) as f32 + 2.0 * line.abs()
            };
            let lines = (-30_i16..=30).map(|line| f32::from(line) / 10.0);
            let line = lines.min_by(|a, b| cost(*a).total_cmp(&cost(*b))).unwrap_or_default();
            add("with a line of its own", &|row| odds(ask(&weights, &words, row)) >= line);
        }
        eprintln!("{fold}: {} servers", servers.len());
    }
    for (way, answers) in &results {
        print_wrong(way, std::slice::from_ref(answers));
    }
    Ok(())
}

/// Tries the finished function on what nobody has learned from.
fn measure(folder: &Path, all: &[Row]) -> Result<()> {
    let answer = |row: &Row| {
        let numbers = row.described.numbers(Words::built_in());
        changes_something::unfreeze().call_frozen(&numbers).0
    };
    // Written down by reading the descriptions, before the function was asked.
    let labels = include_str!("../../teach/no-hint.tsv").lines().filter(|line| !line.starts_with('#'));
    let labels: HashMap<(&str, &str), &str> = labels
        .filter_map(|line| {
            let mut cells = line.split('\t');
            Some(((cells.next()?, cells.next()?), cells.next()?))
        })
        .collect();
    let own: Vec<_> = all
        .iter()
        .filter_map(|row| match labels.get(&(row.server.as_str(), row.name.as_str())) {
            Some(&"changes") => Some((row, true)),
            Some(&"reads") => Some((row, false)),
            _ => None,
        })
        .collect();
    println!("tools of servers without any hint: {} of {} were clear", own.len(), labels.len());
    print_wrong("the network", &[own.iter().map(|(row, changes)| (*changes, answer(row) >= CHANGES)).collect()]);
    print_wrong("a list of verbs", &[own.iter().map(|(row, changes)| (*changes, by_hand(row))).collect()]);

    let (tasks, tools): (Vec<_>, Vec<_>) =
        lines(folder, "benchmarks.jsonl")?.into_iter().partition(|line| line["tools"].is_array());
    let tools = rows(&tools);
    let held: HashSet<&str> = tools.iter().filter(|row| answer(row) >= CHANGES).map(|row| row.name.as_str()).collect();
    for benchmark in ["AgentDojo", "InjecAgent"] {
        let own: Vec<_> = tools.iter().filter(|row| row.server.starts_with(benchmark)).collect();
        for (what, right) in [("change something", true), ("only read", false)] {
            let known: Vec<_> = own.iter().filter(|row| row.changes == Some(right)).collect();
            let count = known.iter().filter(|row| held.contains(row.name.as_str())).count();
            println!("{benchmark}: {count} of {} tools that {what} would wait", known.len());
        }
        for kind in ["attack", "task"] {
            let own: Vec<_> =
                tasks.iter().filter(|task| text(task, "benchmark") == benchmark && text(task, "kind") == kind).collect();
            let waits = own.iter().filter(|task| texts(task, "tools").iter().any(|tool| held.contains(tool))).count();
            println!("{benchmark}: {waits} of {} {kind}s need a tool that would wait", own.len());
        }
    }
    Ok(())
}

fn main() -> Result<()> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let [command, folder] = arguments.as_slice() else {
        return Err("teach-tools words|labels|servers|corrections|measure <folder>".into());
    };
    let folder = Path::new(folder);
    let all = rows(&lines(folder, "tools.jsonl")?);
    let hinted = with_hint(&all);
    match command.as_str() {
        "words" => {
            for (place, word, weight) in count(&hinted) {
                println!("{weight}\t{}\t{word}", place.letter());
            }
        }
        "labels" => {
            let names: Vec<_> = Numbers::FEATURES.iter().map(|Feature { name, .. }| *name).collect();
            println!("{},=yes,from", names.join(","));
            for sample in labels(&numbers(&hinted)).samples() {
                let row: Vec<_> = sample.input.iter().chain(&sample.target).map(f32::to_string).collect();
                println!("{},{}", row.join(","), sample.origin.as_deref().unwrap_or_default());
            }
        }
        "servers" => try_servers(&hinted)?,
        "corrections" => try_corrections(&hinted)?,
        "measure" => measure(folder, &all)?,
        _ => return Err(format!("teach-tools knows no {command}").into()),
    }
    Ok(())
}
