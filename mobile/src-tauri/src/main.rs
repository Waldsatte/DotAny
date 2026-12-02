// The desktop entry point, only so `cargo check` works on a computer; the phones start from `lib.rs`.
fn main() {
    dotany_mobile_lib::run()
}
