#!/usr/bin/env node
// Used by .github/workflows/full-checks.yml.
//   check-plan.mjs plan   which heavy checks can this pull request's files affect?
//   check-plan.mjs gate   did everything that was planned really run and pass?
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { api } from './github-api.mjs';

const NOTHING = { desktop: false, allSystems: false, web: false };
const EVERYTHING = { desktop: true, allSystems: true, web: true };
/**
 * The first pattern that fits decides. A file that fits none runs everything, so a new folder is
 * tested in full until someone adds it here.
 */
const AREAS = [
  // The website's tests compare its tour pictures with docs/images.
  [/^docs\/images\//, { ...NOTHING, web: true }],
  [/^docs\/|^(README|AGENTS)\.md$|^(crates|apps\/desktop|apps\/web)\/README\.md$|^packaging\//, NOTHING],
  [/^apps\/web\//, { ...NOTHING, web: true }],
  // The interface is the same on every system, and the website builds its demo from it.
  [/^apps\/desktop\/(src|e2e)\/|^apps\/desktop\/index\.html$/, { desktop: true, allSystems: false, web: true }],
  // scripts/pr-rules.test.mjs compares these with the check.
  [/^CONTRIBUTING\.md$|^\.github\/pull_request_template\.md$|^scripts\/(pr-rules|check-plan)/, { desktop: true, allSystems: false, web: false }],
  [/^(crates|apps\/desktop\/src-tauri)\//, { desktop: true, allSystems: true, web: false }],
];
/** GitHub lists at most this many files, so a longer list may be missing some. */
const LISTED = 3000;

export function plan(files) {
  if (files.length === 0 || files.length >= LISTED) return EVERYTHING;
  const names = files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  const needs = names.map((n) => AREAS.find(([pattern]) => pattern.test(n))?.[1] ?? EVERYTHING);
  const any = (key) => needs.some((n) => n[key]);
  return { desktop: any('desktop'), allSystems: any('allSystems'), web: any('web') };
}

/** Problems, or none. A check may be skipped only when the plan said that it isn't needed. */
export function gate({ planResult, desktop, web }) {
  if (planResult !== 'success') return ['The plan did not finish, so nothing can count as passed.'];
  return [['desktop', desktop], ['website', web]].flatMap(([name, { planned, result }]) => {
    if (planned === 'true') return result === 'success' ? [] : [`The ${name} checks ended as "${result}".`];
    if (planned === 'false') return result === 'skipped' ? [] : [`The ${name} checks were not planned but ended as "${result}".`];
    return [`The plan says nothing about the ${name} checks.`];
  });
}

async function main([command]) {
  const { env } = process;
  if (command === 'plan') {
    const { number, get, all } = api();
    const p = plan(await all(`pulls/${number}/files`));
    // The list is always the newest commit's. After a push it no longer fits the commit under test.
    const { head } = await get(`pulls/${number}`);
    if (head.sha !== env.HEAD_SHA) throw new Error('New commits arrived. Take the label off and add it again.');
    const out = `desktop=${p.desktop}\nall-systems=${p.allSystems}\nweb=${p.web}\n`;
    process.stdout.write(out);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, out);
  } else if (command === 'gate') {
    const problems = gate({
      planResult: env.PLAN_RESULT,
      desktop: { planned: env.DESKTOP_PLANNED, result: env.DESKTOP_RESULT },
      web: { planned: env.WEB_PLANNED, result: env.WEB_RESULT },
    });
    for (const p of problems) console.log(`::error::${p}`);
    if (problems.length) process.exitCode = 1;
    else console.log('Everything this pull request can affect was checked and passed.');
  } else throw new Error('Use "plan" or "gate".');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
