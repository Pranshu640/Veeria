import Link from "next/link";
export default function NotFound() {
  return (
    <main className="wrap lost" id="main">
      <h1>
        Lost the <em>trail?</em>
      </h1>
      <p>This page doesn’t exist.</p>
      <Link className="primary" href="/">
        Back to Veeria
      </Link>
    </main>
  );
}
