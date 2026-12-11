# Veeria web

A Next.js App Router site for Veeria. The home page includes an interactive review of a three-file edit, a session simulator, a Coach exercise and a tour of the desktop app. The setup page covers the macOS source build and provider sign-in.

## Run from the Veeria workspace

Use Node 22.13 or later and pnpm 10. From the repository root, run the following commands.

```sh
pnpm install --frozen-lockfile
pnpm --filter @veeria/web dev
```

Open http://localhost:3000. The desktop scripts retain their existing behavior. To run the production server, build the application before starting it.

```sh
pnpm --filter @veeria/web check
pnpm --filter @veeria/web start
```

The standalone archive includes its own lockfile. When using that archive, run the same commands inside the extracted project without the filter. If moving the application into the monorepo, apply the workspace patch instead of copying the standalone lockfile.

## Deployment

- On Vercel, import the Veeria repo, select `apps/web` as the project root and use the Next.js preset. Use the repository lockfile. For a standalone deployment, select the directory containing this README.
- On a Node host, run the install and build steps above, then use the start command. Set the host's `PORT` as needed.
- Set `SITE_URL` to the complete public origin, including the scheme, before building for a custom domain. The site can use Vercel's deployment hostname when available. The local metadata fallback is http://localhost:3000.
- The site requires no model tokens or database. Do not add desktop signing credentials to this app.

## Verification

`check` runs ESLint, strict TypeScript, Node tests and a production build. After building, run the browser suite as follows.

```sh
pnpm --filter @veeria/web exec playwright install chromium
pnpm --filter @veeria/web test:e2e
```

Playwright starts a local production server on port 3274 and exercises desktop, tablet and phone layouts. The workspace patch includes a dedicated GitHub Actions workflow. Check the final visual composition, keyboard focus, light and dark themes and reduced motion on actual devices before public release.

## Product behavior

- Review the three files in any order. Pending edits are previewed as proposed. Undo restores earlier decisions.
- Reject the preselected checkbox in Login.tsx and accept the updated test. In Coach, enter `remember ? 30 : 1`. Move the slider before and after expiry, then change the checkbox.
- The demo checks a restricted ternary grammar without running arbitrary input. It simulates the sample tests. It does not connect to a live agent, read repositories or modify files.
- The theme is stored in local storage. Demo decisions and entered code live only in React state for the current page.

## Maintain the app

- `app/` contains the routes, metadata, social card, and layout. `components/` holds the interactive controls. The state transitions and exercise parser live in `lib/review.ts`.
- `styles/` separates the design tokens, landscape, editor, feature sections and breakpoints. Framer Motion handles the layered panorama and interface transitions. The site respects reduced motion.
- Veeria's desktop captures and small Lumi icon live in `public/` alongside the local fonts and their licenses. Regenerate the procedural landscape and social card with `node tooling/print.mjs` from this directory using librsvg and cwebp. The rendered assets are included.
- Review the source build commands in `lib/repo.ts` and the release link before a launch. Replace the source build CTA only once a public desktop download is available.
