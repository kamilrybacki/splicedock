//! `cargo nemalite`: labels, trains and checks the network.

use hooks::orders::gives_orders;

fn main() -> std::process::ExitCode {
    compiler::cli::run([gives_orders::unfreeze().task()])
}
