"use client";
import { Sundial } from "./sundial";
import { useEffect, useRef } from "react";
import {
  motion,
  useMotionValue,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from "framer-motion";
export function Landscape() {
  const scene = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const { scrollYProgress } = useScroll({
    target: scene,
    offset: ["start start", "end start"],
  });
  const pointer = useMotionValue(0);
  const drift = useSpring(pointer, { stiffness: 70, damping: 22 });
  const far = useTransform(drift, (v) => v * 6);
  const mid = useTransform(drift, (v) => v * 9);
  const near = useTransform(drift, (v) => v * 13);
  const lift = useTransform(scrollYProgress, [0, 1], [0, 40]);
  useEffect(() => {
    // Start the intro once every plate can paint, so they slide in together (styles/intro.css).
    const plates = [...(scene.current?.querySelectorAll("img") ?? [])];
    Promise.all(plates.map((img) => img.decode().catch(() => {}))).then(
      () => (document.documentElement.dataset.ready = ""),
    );
  }, []);
  useEffect(() => {
    const el = scene.current;
    if (reduced || !el || !matchMedia("(pointer:fine)").matches) return;
    function track(e: PointerEvent) {
      if (window.scrollY < innerHeight * 1.5)
        pointer.set((2 * e.clientX) / innerWidth - 1);
    }
    window.addEventListener("pointermove", track, { passive: true });
    return () => window.removeEventListener("pointermove", track);
  }, [pointer, reduced]);
  return (
    <div ref={scene} className="scenery">
      <Sundial />
      <svg aria-hidden="true" className="birds" viewBox="0 0 120 65">
        <path d="M6 22q12-4 19 5 1-8 14-11M67 15q7-1 12 5 3-7 11-7M50 48q6-3 10 1 1-6 10-7M99 33q5-1 7 2 2-4 7-4" />
      </svg>
      {["high", "middle", "low"].map((plate, i) => (
        <motion.img
          key={plate}
          src={"/art/" + plate + ".webp"}
          width={2800}
          height={1260}
          alt=""
          style={
            reduced
              ? { scale: 1.05 }
              : { scale: 1.05, x: [far, mid, near][i], y: i === 0 ? lift : 0 }
          }
        />
      ))}
    </div>
  );
}
