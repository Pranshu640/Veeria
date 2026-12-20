# Veeria web

The Next.js site opens a working browser build of Veeria directly in the hero. Later sections explain the workflow and show desktop captures. The landing page and setup guide are prerendered. No model tokens, backend, or desktop signing credentials are needed.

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
- **Try the IDE** takes you to Taskly. Use the expand button to keep working in the same session at full size. On narrow screens the Files, Editor and agent buttons move between panes.
- The desktop gallery near the bottom uses captures in `public/tour`. Select a scene or click the image to inspect it.
- Answer the two questions, inspect the plan and approve it to try a review. The browser uses the desktop app’s existing scripted demo engine. It cannot run the native Rust core or use a real agent account.
- Try a different risk level, follow the sign-in map, show a Coach hint, then open **Walk through Taskly**. The walkthrough follows a separate sample request that loads a task list.
- Tap the cat throughout the page. Fish with the cat at the lake, switch the sky at the campfire, roll the yarn in Coach or wake the sleeping cat after the walkthrough.
- Toggle the hanging lanterns and amber vein with a click or the keyboard. Scroll through the cave to reveal Veeria above the lake. Reduced motion keeps a single framed view.

## How the demo ships

`tooling/desktop-demo.mjs` builds the sibling desktop Vite project into ignored `public/taskly` using a dedicated asset base and demo mode. Only the output receives `tooling/launch.js`. It starts one of two fixed scenarios using the browser demo store and refuses native and non-demo projects. No desktop source is modified. The hero starts loading the editor after hydration. Only the current demo stage is sent to the page. Expanding the hero preserves its iframe. The separate walkthrough and Coach dialogs load on demand. Demo preferences and walkthrough history can persist in browser storage.

The sign-in map and Coach card use HTML controls. When updating the desktop captures, verify the zoom targets in `components/tour.tsx`. The 16-pixel desktop icon is separate from the landing page artwork.

From `apps/web`, run `node tooling/lumi.mjs` with librsvg installed to turn the original SVG pixel runs into four transparent 32-frame PNG strips. Run `node tooling/print.mjs` with librsvg and cwebp to regenerate the hero, social preview, cliff and independent lake layers. The waterfall ends at the lake just after the free AI guide. The same command renders the shoreline, slate wall, amber veins, cave arches and pine silhouettes in `tooling/cave.mjs`. The local fonts include their licenses.

## Hosting

Deploy from the monorepo with Next.js, the web root set to `apps/web`, the full workspace install, and access to sibling directories during the build. Use `pnpm build` in the web root. A separately packaged build requires the generated `public/taskly` tree before the app is extracted from its workspace. Set `SITE_URL` to the public origin before building. Otherwise metadata uses the Vercel deployment host when available, then localhost.

### Tester signups

`/download` asks for an email before it shows the installers. `POST /api/testers` sends it to the `testers:add` mutation in Convex (`convex/`), which stores email, platform, signup count and first/last seen in a `testers` table, then the route sets an httpOnly cookie so the person sees the downloads from then on. Emails never reach the browser bundle, and the mutation rejects calls without the shared secret. There is no query on purpose: read the list in the Convex dashboard (Data → testers), which can also export it.

Setup, once, from `apps/web`:

1. `npx convex dev --once` to log in and create the Convex project.
2. `npx convex deploy` to push the schema and mutation to production. Run it again after changing `convex/`.
3. In the Convex dashboard (production) → Settings → Environment variables, add `TESTERS_SECRET` with a long random value.
4. In Vercel, set `CONVEX_URL` to the production deployment URL (`https://<name>.convex.cloud`) and `TESTERS_SECRET` to the same value, then redeploy.

Without these, signups fail with a retry message and nobody reaches the downloads.

Do not deploy desktop credentials, real repositories or model keys. Verify the public release links before replacing the source setup instructions.
