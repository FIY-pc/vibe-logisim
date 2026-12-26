#[tokio::main(flavor = "current_thread")]
async fn main() -> std::io::Result<()> {
    if let Some(arg) = std::env::args_os().nth(1) {
        if arg == "--workspace-stdio" {
            return vibe_circuit_sdk::workspace::client().await;
        }
        if arg == "inspect" {
            std::process::exit(vibe_circuit_sdk::run_read_only(std::env::args_os().skip(1)));
        }
        if arg == "--help" || arg == "-h" {
            println!(
                "vibe-sdk reads one JSON request per line on stdin for the Python bindings.\n\
                 Run vibelogisim --help for inspect, check, run, live and connect."
            );
            return Ok(());
        }
        eprintln!("Use vibelogisim --help for the command-line interface.");
        std::process::exit(2);
    }
    vibe_circuit_sdk::serve_stdio().await
}
