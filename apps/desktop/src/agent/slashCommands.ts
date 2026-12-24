import { byId, runCommand } from '../commands/registry';
import { useStore } from '../state/store';
import type { IconName } from '../shell/Icon';
import { expandCommand, useCustomCommands, type CustomCommand } from './customCommands';

/** A command typed as "/name" at the start of a message. */
export interface SlashCommand {
  name: string;
  title: string;
  icon: IconName;
  /** Registry command it runs: its `when` decides whether it is offered. */
  command?: string;
  /** Takes text after the name ("/walk the login flow"): picking it inserts "/name ". */
  args?: string;
  run?: () => void;
  when?: () => boolean;
  /** A project prompt file: picking it inserts "/name " and sending expands it. */
  custom?: CustomCommand;
}

const st = () => useStore.getState();

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: 'walk', title: 'Walk me through a part of the code', icon: 'play', args: 'topic' },
  { name: 'explain', title: 'Explain the function under the cursor', icon: 'ask', command: 'lumi.explain' },
  { name: 'catchup', title: "Catch up on code you haven't read", icon: 'learn', command: 'learn.catchUp' },
  { name: 'new', title: 'Start a new thread', icon: 'plus', command: 'lumi.newThread' },
  { name: 'stop', title: 'Stop veeria', icon: 'close', command: 'lumi.stop' },
  { name: 'model', title: 'Change model', icon: 'models', command: 'lumi.model' },
  { name: 'review', title: 'Switch to Review mode', icon: 'check', run: () => st().setMode('review'), when: () => st().thread.mode !== 'review' },
  { name: 'coach', title: 'Switch to Coach mode', icon: 'coach', run: () => st().setMode('coach'), when: () => st().thread.mode !== 'coach' },
  { name: 'history', title: 'Thread history', icon: 'history', command: 'view.history' },
  { name: 'flow', title: 'Open the Flow view', icon: 'flow', command: 'view.flow' },
  { name: 'shortcuts', title: 'Keyboard shortcuts', icon: 'code', command: 'help.shortcuts' },
];

const BUILT_IN = new Set(SLASH_COMMANDS.map((c) => c.name));

/** The project's own commands. A built-in name wins over a prompt file with the same name. */
function customSlash(): SlashCommand[] {
  return useCustomCommands.getState().list
    .filter((c) => !BUILT_IN.has(c.name))
    .map((c) => ({ name: c.name, title: c.description || c.path, icon: 'file-text' as const, args: c.takesArgs ? 'text' : undefined, custom: c }));
}

/** Commands that can run now: built-ins first, then the project's. */
export function availableSlash(): SlashCommand[] {
  const built = SLASH_COMMANDS.filter((c) => {
    if (c.when && !c.when()) return false;
    const cmd = c.command && byId.get(c.command);
    return !cmd || !cmd.when || cmd.when();
  });
  return [...built, ...customSlash()];
}

/** The prompt to send for a message that starts with one of the project's commands. */
export function expandSlash(text: string): string | null {
  const m = text.trim().match(/^\/([a-z0-9][a-z0-9_:-]*)(?:\s+([\s\S]*))?$/i);
  if (!m) return null;
  const c = customSlash().find((x) => x.name === m[1].toLowerCase());
  return c?.custom ? expandCommand(c.custom.template, m[2] ?? '') : null;
}

export function runSlash(c: SlashCommand) {
  if (c.run) c.run();
  else if (c.command) runCommand(c.command, 'palette');
}

/** The command a whole message names ("/new"), when it takes no text. */
export function slashOf(text: string): SlashCommand | undefined {
  const m = text.trim().match(/^\/([a-z]+)$/i);
  if (!m) return undefined;
  return availableSlash().find((c) => c.name === m[1].toLowerCase() && !c.args && !c.custom);
}
