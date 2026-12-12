# Veeria web

The Next.js site pairs a small interactive review with a working browser build of Veeria. Later sections explain the workflow and show desktop captures. The landing page and setup guide are prerendered. No model tokens, backend, or desktop signing credentials are needed.

## Run locally

Use Node 22.13 or later and pnpm 10. From the repository root run

```sh
pnpm install --frozen-lockfile
pnpm --filter @veeria/web dev
```

Visit http://localhost:3000. The development command first builds the Taskly demo. Restart it after editing the desktop code. For a production check use

```sh
pnpm --filter @veeria/web check
pnpm --filter @veeria/web exec playwright install chromium
pnpm --filter @veeria/web test:e2e
pnpm --filter @veeria/web start
```

The check command runs ESLint, strict TypeScript, Node tests, the browser build of the desktop app, and Next.js compilation. Playwright starts its own production server on port 3274. Leave that port free during tests. The default root launch scripts still target the desktop app.

## Try the page

- Drag the sun to the opposite horizon. The navigation toggle shares the same preference. Reduced motion removes the travel animation.
- **Try the review** opens the guided example on the page. Inspect the reason for a session change, accept or skip it, confirm the routine helper and finish. This is a small illustration of the review workflow.
- The desktop gallery near the bottom uses captures in `public/tour`. Select a scene or click the image to inspect it.
- Select **Open the full IDE sample** to open the actual Veeria browser UI on the Taskly login project. Answer the two questions, inspect the plan and approve it to try a review. The browser uses the desktop app’s existing scripted demo engine. It cannot run the native Rust core or use a real agent account.
- Try a different risk level, follow the sign-in map, show a Coach hint, then open **Walk through Taskly**. The walkthrough follows a separate sample request that loads a task list.
- Tap Lumi throughout the page. Fish with Lumi at the lake, switch the sky at the campfire, roll the yarn in Coach or wake the sleeping cat after the walkthrough.

## How the demo ships

`tooling/desktop-demo.mjs` builds the sibling desktop Vite project into ignored `public/taskly` using a dedicated asset base and demo mode. Only the output receives `tooling/launch.js`. It starts one of two fixed scenarios using the browser demo store and refuses native and non-demo projects. No desktop source is modified. The larger editor assets and Monaco workers load only when visitors open the sample. Closing the dialog unloads it. Demo preferences and walkthrough history can persist in browser storage.

The sign-in map and Coach card use HTML controls. When updating the desktop captures, verify the zoom targets in `components/tour.tsx`. The 16-pixel desktop icon is separate from the landing page artwork.

From `apps/web`, run `node tooling/lumi.mjs` with librsvg installed to turn the original SVG pixel runs into four transparent 32-frame PNG strips. Run `node tooling/print.mjs` with librsvg and cwebp to regenerate the hero, social preview, cliff and independent lake layers. The two pools sit on the section boundaries in the valley grid. Only the vertical falls and cliff stretch when content changes height. Keep the spillway and shoreline coordinates in `styles/valley.css` aligned with the illustrated pools in `tooling/valley.mjs`. The local fonts include their licenses.

## Hosting

Deploy from the monorepo with Next.js, the web root set to `apps/web`, the full workspace install, and access to sibling directories during the build. Use `pnpm build` in the web root. A separately packaged build requires the generated `public/taskly` tree before the app is extracted from its workspace. Set `SITE_URL` to the public origin before building. Otherwise metadata uses the Vercel deployment host when available, then localhost.

Do not deploy desktop credentials, real repositories or model keys. Verify the public release links before replacing the source setup instructions.
