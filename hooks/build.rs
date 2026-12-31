fn main() {
    // Cargo doesn't notice the first frozen weights without this.
    println!("cargo::rerun-if-changed=.nemalite");
}
