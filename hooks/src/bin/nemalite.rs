//! `cargo nemalite`: labels, trains and checks the networks.

use hooks::orders::gives_orders;
use hooks::tools::changes_something;

fn main() -> std::process::ExitCode {
    compiler::cli::run([gives_orders::unfreeze().task(), changes_something::unfreeze().task()])
}
