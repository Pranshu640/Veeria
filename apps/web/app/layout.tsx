import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Analytics } from "@vercel/analytics/next";
import { Header, Footer } from "@/components/navigation";
import { SmoothScroll } from "@/components/smooth-scroll";
import { SpeedInsights } from "@vercel/speed-insights/next";
import "lenis/dist/lenis.css";
import "@/styles/base.css";
import "@/styles/panorama.css";
import "@/styles/editor.css";
import "@/styles/sample.css";
import "@/styles/experience.css";
import "@/styles/lumi.css";
import "@/styles/responsive.css";
import "@/styles/valley.css";
import "@/styles/cave.css";
import "@/styles/intro.css";
const host =
  process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
const origin =
  process.env.SITE_URL || (host ? "https://" + host : "http://localhost:3000");
export const metadata: Metadata = {
  metadataBase: new URL(origin),
  title: {
    default: "Veeria — Keep the agent moving. Stay in control.",
    template: "%s · Veeria",
  },
  description:
    "A desktop IDE with an open-source engine. Start with free hosted AI or bring your own agent. Let Veeria handle routine edits and flag the decisions that need you.",
  icons: { icon: "/lumi.svg" },
};
// The home page assembles its scenery on load (styles/intro.css). The landscape marks the page
// ready once its plates decode; the timeout keeps a slow network from holding the page blank.
const initTheme =
  "try{var d=document.documentElement;if(localStorage.getItem('veeria-theme')==='night')d.dataset.night='';if(location.pathname==='/'){d.dataset.intro='';setTimeout(function(){d.dataset.ready=''},2500)}}catch{}";
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link
          rel="preload"
          href="/fonts/bricolage-grotesque.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <link
          rel="preload"
          href="/fonts/geist.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <script dangerouslySetInnerHTML={{ __html: initTheme }} />
      </head>
      <body>
        <a href="#main" className="skip">
          Skip to content
        </a>
        <SmoothScroll />
        <Header />
        {children}
        <Footer />
        <SpeedInsights />
        <Analytics />
      </body>
    </html>
  );
}
