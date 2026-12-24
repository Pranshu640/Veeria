import { useTurns } from '../agent/turns';
import { takeUpdate, useUpdate } from './updates';

/** The status bar's word on a newer veeria: out, on its way, or waiting for a restart. */
export function UpdateNotice() {
  const { update, install, progress, installError } = useUpdate();
  const busy = useTurns((s) => Object.keys(s.turns).length > 0);
  if (!update) return null;
  const v = `veeria ${update.version}`;
  const [text, title, off] =
    install === 'downloading' ? [progress < 100 ? `Downloading ${v} · ${progress}%` : `Checking ${v}…`, 'You can keep working.', true]
    : install === 'restarting' ? ['Restarting…', '', true]
    : install === 'ready' ? (busy
      ? [`${v} is ready`, 'A restart would stop the work in progress. Wait for it or stop it, then restart.', true]
      : [`Restart for ${v}`, 'Your projects, threads and settings stay.', false])
    : install === 'failed' ? [`Could not install ${v}`, `${installError} Opens the download page instead.`, false]
    : update.installs ? [`Update to ${v}`, 'Downloads it while you work. It starts after a restart.', false]
    : [`${v} is out`, 'Opens the download page. Your projects, threads and settings stay.', false];
  return <button className="vx-status-btn vx-status-update" disabled={off} title={title} onClick={takeUpdate}>{text}</button>;
}
