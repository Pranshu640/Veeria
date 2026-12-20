import { byId, runCommand } from '../commands/registry';
import { useStore } from '../state/store';
import type { IconName } from '../shell/Icon';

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
}

const st = () => useStore.getState();

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: 'walk', title: 'Walk me through a part of the code', icon: 'play', args: 'topic' },
  { name: 'explain', title: 'Explain the function under the cursor', icon: 'ask', command: 'lumi.explain' },
  { name: 'new', title: 'Start a new thread', icon: 'plus', command: 'lumi.newThread' },
  { name: 'stop', title: 'Stop veeria', icon: 'close', command: 'lumi.stop' },
  { name: 'model', title: 'Change model', icon: 'models', command: 'lumi.model' },
  { name: 'review', title: 'Switch to Review mode', icon: 'check', run: () => st().setMode('review'), when: () => st().thread.mode !== 'review' },
  { name: 'coach', title: 'Switch to Coach mode', icon: 'coach', run: () => st().setMode('coach'), when: () => st().thread.mode !== 'coach' },
  { name: 'history', title: 'Thread history', icon: 'history', command: 'view.history' },
  { name: 'flow', title: 'Open the Flow view', icon: 'flow', command: 'view.flow' },
  { name: 'shortcuts', title: 'Keyboard shortcuts', icon: 'code', command: 'help.shortcuts' },
];

/** Commands that can run now. */
export function availableSlash(): SlashCommand[] {
  return SLASH_COMMANDS.filter((c) => {
    if (c.when && !c.when()) return false;
    const cmd = c.command && byId.get(c.command);
    return !cmd || !cmd.when || cmd.when();
  });
}

export function runSlash(c: SlashCommand) {
  if (c.run) c.run();
  else if (c.command) runCommand(c.command, 'palette');
}

/** The command a whole message names ("/new"), when it takes no text. */
export function slashOf(text: string): SlashCommand | undefined {
  const m = text.trim().match(/^\/([a-z]+)$/i);
  if (!m) return undefined;
  return availableSlash().find((c) => c.name === m[1].toLowerCase() && !c.args);
}
