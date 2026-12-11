//! Prints what veeria sees of the agent CLIs on this computer (VEE-064):
//! installed or not, signed in or not, and their models.
//!
//!   cargo run -p veeria-engine --example agents

#[tokio::main]
async fn main() {
    for kind in veeria_engine::agents::ALL {
        let p = veeria_engine::agents::probe(kind).await;
        let s = &p.status;
        println!("{} ({}): {:?}", s.name, s.plan, s.state);
        if let Some(d) = &s.detail {
            println!("  {d}");
        }
        if let Some(f) = &s.fix {
            println!("  fix: {f}");
        }
        for (id, name) in &p.models {
            println!("  {}/{id}  {name}", s.id);
        }
    }
}
