import { buildLabel } from '../buildInfo';
import { COMMANDS, keysOf, onKeysChange, runCommand, isMac, type MenuName } from './registry';

/** "mod+shift+t" as a native accelerator ("CmdOrCtrl+Shift+T"). */
function accel(chord?: string): string | undefined {
  if (!chord) return undefined;
  const parts = chord.toLowerCase().split('+');
  const key = parts.pop()!;
  const mods: Record<string, string> = { mod: 'CmdOrCtrl', ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Super' };
  const keys: Record<string, string> = {
    '`': 'Backquote', '\\': 'Backslash', ',': 'Comma', '.': 'Period', '/': 'Slash', '=': 'Equal', '-': 'Minus',
    ';': 'Semicolon', "'": 'Quote', '[': 'BracketLeft', ']': 'BracketRight',
    enter: 'Enter', tab: 'Tab', left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown', escape: 'Escape', space: 'Space',
  };
  const k = keys[key] ?? key.toUpperCase();
  return [...parts.map((p) => mods[p] ?? p), k].join('+');
}

const TITLES: Record<MenuName, string> = { file: 'File', edit: 'Edit', view: 'View', go: 'Go', agent: 'Agent', help: 'Help' };

/**
 * The native menu bar, built from the command registry. macOS only: on Windows and Linux
 * the menu would be a bar inside the window, and veeria's own title bar already covers it.
 * Set localStorage "veeria.nativeMenu" to "1" to try it on another platform.
 */
export async function installMenu() {
  const force = localStorage.getItem('veeria.nativeMenu') === '1' || import.meta.env.VITE_VEERIA_MENU === '1';
  if (!('__TAURI_INTERNALS__' in window) || (!isMac && !force)) return;
  const { Menu, Submenu, MenuItem, PredefinedMenuItem } = await import('@tauri-apps/api/menu');
  const sep = () => PredefinedMenuItem.new({ item: 'Separator' });

  const section = async (name: MenuName) => {
    const items = [];
    for (const c of COMMANDS.filter((x) => x.menu === name)) {
      if (c.sep && items.length) items.push(await sep());
      items.push(await MenuItem.new({ id: c.id, text: c.title, accelerator: accel(keysOf(c)[0]), action: () => runCommand(c.id, 'menu') }));
    }
    return items;
  };

  const submenus = [];
  if (isMac) {
    submenus.push(await Submenu.new({
      text: 'veeria',
      items: [
        await PredefinedMenuItem.new({ item: { About: { name: 'veeria', version: buildLabel(), credits: 'Inference runs through OpenCode (MIT).' } } }),
        await sep(),
        await MenuItem.new({ id: 'app.settings', text: 'Settings…', accelerator: accel(keysOf(COMMANDS.find((c) => c.id === 'file.settings')!)[0]), action: () => runCommand('file.settings', 'menu') }),
        await sep(),
        await PredefinedMenuItem.new({ item: 'Services' }),
        await sep(),
        await PredefinedMenuItem.new({ item: 'Hide' }),
        await PredefinedMenuItem.new({ item: 'HideOthers' }),
        await PredefinedMenuItem.new({ item: 'ShowAll' }),
        await sep(),
        await PredefinedMenuItem.new({ item: 'Quit' }),
      ],
    }));
  }
  submenus.push(await Submenu.new({ text: TITLES.file, items: (await section('file')).filter((i) => !(isMac && i.id === 'file.settings')) }));
  // Copy, paste and undo must stay native or text fields stop answering ⌘C and ⌘V on macOS.
  submenus.push(await Submenu.new({
    text: TITLES.edit,
    items: [
      await PredefinedMenuItem.new({ item: 'Undo' }),
      await PredefinedMenuItem.new({ item: 'Redo' }),
      await sep(),
      await PredefinedMenuItem.new({ item: 'Cut' }),
      await PredefinedMenuItem.new({ item: 'Copy' }),
      await PredefinedMenuItem.new({ item: 'Paste' }),
      await PredefinedMenuItem.new({ item: 'SelectAll' }),
      await sep(),
      ...(await section('edit')),
    ],
  }));
  for (const name of ['view', 'go', 'agent'] as const) submenus.push(await Submenu.new({ text: TITLES[name], items: await section(name) }));
  submenus.push(await Submenu.new({
    text: 'Window',
    items: [await PredefinedMenuItem.new({ item: 'Minimize' }), await PredefinedMenuItem.new({ item: 'Zoom' }), await PredefinedMenuItem.new({ item: 'Fullscreen' })],
  }));
  submenus.push(await Submenu.new({ text: TITLES.help, items: await section('help') }));

  const menu = await Menu.new({ items: submenus });
  if (isMac) await menu.setAsAppMenu();
  else await menu.setAsWindowMenu();
}

let pending: ReturnType<typeof setTimeout> | undefined;
export function wireMenu() {
  void installMenu().catch((e) => console.warn('veeria: native menu failed', e));
  // A changed shortcut rebuilds the menu so its accelerators match.
  onKeysChange(() => {
    clearTimeout(pending);
    pending = setTimeout(() => void installMenu().catch(() => {}), 300);
  });
}
