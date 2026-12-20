import { create } from 'zustand';
import { call } from '../core/bridge';
import { useStore } from '../state/store';

/**
 * Prompt files a project keeps for its own "/" commands. `.veeria/commands/` comes first;
 * the folders other agent tools use are read too, so a team's existing commands work.
 * `.veeria/commands/review.md` is `/review`; `team/review.md` is `/team:review`.
 */
const SOURCES = ['.veeria/commands/', '.claude/commands/', '.opencode/commands/'];

export interface CustomCommand {
  name: string;
  /** The `description:` line of the frontmatter, else the first line of the prompt. */
  description: string;
  template: string;
  /** Project-relative path of the prompt file. */
  path: string;
  /** The template has $ARGUMENTS or $1, $2 ... */
  takesArgs: boolean;
}

/** The command name a prompt file gives, or null when the path is not a command file. */
export function commandName(path: string): { name: string; rank: number } | null {
  const rank = SOURCES.findIndex((s) => path.startsWith(s));
  if (rank < 0 || !path.endsWith('.md')) return null;
  const name = path.slice(SOURCES[rank].length, -3).split('/').join(':').toLowerCase();
  return /^[a-z0-9][a-z0-9_:-]*$/.test(name) ? { name, rank } : null;
}

/** Splits YAML-style frontmatter off a prompt file; only `description` is read. */
export function parseCommand(name: string, path: string, source: string): CustomCommand {
  let body = source.replace(/^\uFEFF/, '');
  let description = '';
  const fm = body.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (fm) {
    body = body.slice(fm[0].length);
    const d = fm[1].match(/^description:\s*(.*)$/m);
    if (d) description = d[1].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  const template = body.trim();
  if (!description) description = template.split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '').slice(0, 80) ?? '';
  return { name, description, template, path, takesArgs: /\$(ARGUMENTS|\d)/.test(template) };
}

/** Words of an argument string; single or double quotes group words and are removed. */
function words(args: string): string[] {
  const out: string[] = [];
  for (const m of args.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/**
 * The prompt a command sends. `$ARGUMENTS` is the whole argument text, `$1`, `$2` ... are
 * its words, and the highest one used takes the rest. A template without placeholders
 * gets the arguments after a blank line.
 */
export function expandCommand(template: string, args: string): string {
  const a = args.trim();
  const used = [...template.matchAll(/\$(\d)/g)].map((m) => Number(m[1]));
  if (!used.length && !template.includes('$ARGUMENTS')) return a ? `${template}\n\n${a}` : template;
  const w = words(a);
  const top = used.length ? Math.max(...used) : 0;
  const pos = (n: number) => (n === top ? w.slice(n - 1).join(' ') : w[n - 1] ?? '');
  return template.replace(/\$ARGUMENTS/g, a).replace(/\$(\d)/g, (_, n) => pos(Number(n)));
}

interface CustomState { list: CustomCommand[]; loading: boolean }
export const useCustomCommands = create<CustomState>(() => ({ list: [], loading: false }));

let generation = 0;

/** Reads the project's command files again (cheap: a few small files). */
export async function refreshCustomCommands() {
  const { project, tree, ignored } = useStore.getState();
  const gen = ++generation;
  if (!project) { useCustomCommands.setState({ list: [], loading: false }); return; }
  const best = new Map<string, { path: string; rank: number }>();
  for (const p of tree) {
    if (ignored.has(p)) continue;
    const c = commandName(p);
    if (c && (!best.has(c.name) || best.get(c.name)!.rank > c.rank)) best.set(c.name, { path: p, rank: c.rank });
  }
  useCustomCommands.setState({ loading: true });
  const read = await Promise.all([...best].map(async ([name, { path }]) => {
    try {
      const text = (await call('fs_read', { projectId: project.id, path })) as string;
      return parseCommand(name, path, text);
    } catch {
      return null;
    }
  }));
  if (gen !== generation) return;
  const list = read.filter((c): c is CustomCommand => !!c && !!c.template).sort((a, b) => a.name.localeCompare(b.name));
  useCustomCommands.setState({ list, loading: false });
}
