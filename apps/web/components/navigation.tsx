"use client";
import Link from "next/link";
import Image from "next/image";
import { useState } from "react";
import { Icon } from "./icons";
import { repo } from "@/lib/repo";
function Brand() {
  return (
    <Link className="brand" href="/">
      <Image src="/lumi.svg" width={32} height={32} alt="" />
      veeria
    </Link>
  );
}
function theme() {
  const night = document.documentElement.toggleAttribute("data-night");
  try {
    localStorage.setItem("veeria-theme", night ? "night" : "day");
  } catch {}
}
export function Header() {
  const [open, set] = useState(false);
  return (
    <header
      className={"wrap " + (open ? "open" : "")}
      onKeyDown={(e) => {
        if (e.key === "Escape") set(false);
      }}
    >
      <Brand />
      <nav id="navigation" aria-label="Main" onClick={() => set(false)}>
        <Link href="/#review">Playground</Link>
        <Link href="/#flow">Flow</Link>
        <Link href="/#coach">Coach</Link>
        <Link href="/#tour">Tour</Link>
        <Link href="/#faq">FAQ</Link>
      </nav>
      <div className="row">
        <button id="theme" onClick={theme} aria-label="Toggle day or night">
          <Icon name="moon" />
          <Icon name="sun" />
        </button>
        <a className="github" href={repo}>
          <Icon name="git" />
          GitHub <span>↗</span>
        </a>
        <button
          id="menu"
          aria-label="Navigation"
          aria-controls="navigation"
          aria-expanded={open}
          onClick={() => set(!open)}
        >
          <Icon name={open ? "close" : "menu"} />
        </button>
      </div>
    </header>
  );
}
export function Footer() {
  return (
    <footer className="wrap">
      <Brand />
      <Link href="/get-started">Setup</Link>
      <a href={repo}>GitHub ↗</a>
      <a href="#main">Back to top ↑</a>
    </footer>
  );
}
