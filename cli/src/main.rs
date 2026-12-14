//! `dotany`: see lib.rs.

fn main() {
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    std::process::exit(dotany_cli::run(args));
}
