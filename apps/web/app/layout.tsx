import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Header, Footer } from "@/components/navigation";
import "@/styles/base.css";
import "@/styles/panorama.css";
import "@/styles/editor.css";
import "@/styles/experience.css";
import "@/styles/lumi.css";
import "@/styles/responsive.css";
const host =
  process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
const origin =
  process.env.SITE_URL || (host ? "https://" + host : "http://localhost:3000");
export const metadata: Metadata = {
  metadataBase: new URL(origin),
  title: {
    default: "Veeria — Ship code you understand",
    template: "%s · Veeria",
  },
  description:
    "A macOS IDE for understanding AI edits. Follow a sign-in across five files, see what needs your attention and try the editor in your browser.",
  icons: { icon: "/lumi.svg" },
};
const initTheme =
  "try{if(localStorage.getItem('veeria-theme')==='night')document.documentElement.dataset.night=''}catch{}";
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
        <Header />
        {children}
        <Footer />
      </body>
    </html>
  );
}
