/** Fuzzy match score of `needle` in `hay` (both lower case): 0 means no match. */
export function fuzzy(needle: string, hay: string) {
  if (!hay) return 0;
  const at = hay.indexOf(needle);
  if (at >= 0) return 100 - Math.min(at, 50) + (at === 0 ? 20 : 0);
  let i = 0;
  let gaps = 0;
  for (const ch of hay) { if (ch === needle[i]) i++; else if (i > 0 && i < needle.length) gaps++; }
  return i === needle.length ? Math.max(1, 30 - gaps) : 0;
}

/** True when a folder above `path` is in `ignored` (what .gitignore excludes). */
export function isUnderIgnored(path: string, ignored: Set<string>) {
  for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) if (ignored.has(path.slice(0, i))) return true;
  return false;
}

/** Project files without what .gitignore excludes (build output, dependencies). */
export function visibleFiles(tree: string[], ignored: Set<string>) {
  return ignored.size ? tree.filter((f) => !ignored.has(f) && !isUnderIgnored(f, ignored)) : tree;
}
