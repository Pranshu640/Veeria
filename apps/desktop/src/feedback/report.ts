// Crash reports and feedback for testers (VEE-067). Errors are kept on this computer:
// the shell writes them under its log folder, and the feedback dialog shows the person
// exactly what a report holds before they open it as a GitHub issue or copy it.
import { create } from 'zustand';

const isTauri = '__TAURI_INTERNALS__' in window;
export const ISSUES_URL = 'https://github.com/Pranshu640/Veeria/issues/new';
/** GitHub refuses very long issue URLs; the body is cut to fit and the rest can be copied. */
const MAX_URL_BODY = 6000;

export interface CrashReport { name: string; at: number; text: string }
interface Diagnostics { version: string; os: string; arch: string; crashDir: string }

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isTauri) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<T>(cmd, args);
  } catch {
    return null;
  }
}

export interface FeedbackState {
  open: boolean;
  /** A crash report to include, when the dialog was opened for one. */
  crash: CrashReport | null;
  /** Errors caught in this session, newest last (message lines only). */
  recent: string[];
  /** Unseen reports from an earlier run, offered once on start. */
  pending: CrashReport[];
  show(crash?: CrashReport | null): void;
  hide(): void;
}

export const useFeedback = create<FeedbackState>((set) => ({
  open: false,
  crash: null,
  recent: [],
  pending: [],
  show: (crash = null) => set({ open: true, crash }),
  hide: () => set({ open: false, crash: null }),
}));

/** Records an error: in memory for the dialog, and on disk in the desktop app. */
export function recordError(message: string, stack?: string) {
  const line = message.split('\n')[0].slice(0, 300);
  useFeedback.setState((s) => ({ recent: [...s.recent.slice(-9), line] }));
  void invoke('crash_record', { message, stack: stack ?? null });
}

let wired = false;
/** Catches uncaught errors and offers reports left by an earlier crash. */
export function wireCrashReporting() {
  if (wired) return;
  wired = true;
  window.addEventListener('error', (e) => {
    // Resize-observer noise is not a crash.
    if (String(e.message).includes('ResizeObserver')) return;
    recordError(`Uncaught error: ${e.message}`, e.error?.stack ?? `${e.filename}:${e.lineno}:${e.colno}`);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    recordError(`Unhandled rejection: ${r instanceof Error ? r.message : String(r)}`, r instanceof Error ? r.stack : undefined);
  });
  void invoke<CrashReport[]>('crash_unseen').then((list) => {
    // Only crashes of the shell itself count as "veeria closed unexpectedly".
    const panics = (list ?? []).filter((r) => r.name.startsWith('panic-'));
    if (panics.length) useFeedback.setState({ pending: panics });
    if (list?.length) void invoke('crash_mark_seen', { names: list.map((r) => r.name) });
  });
}

export type FeedbackKind = 'bug' | 'idea' | 'other';

/** The report text exactly as it will be sent or copied. */
export async function buildReport(kind: FeedbackKind, text: string, includeDiagnostics: boolean, crash: CrashReport | null): Promise<string> {
  const parts = [text.trim() || '(no description)'];
  if (includeDiagnostics) {
    const d = await invoke<Diagnostics>('diagnostics');
    const env = d ? `veeria ${d.version} · ${d.os} ${d.arch}` : `veeria (browser demo) · ${navigator.userAgent}`;
    parts.push(`### Diagnostics\n${env}`);
    const recent = useFeedback.getState().recent;
    if (recent.length) parts.push(`### Errors this session\n${recent.map((r) => `- ${r}`).join('\n')}`);
    if (crash) parts.push(`### Crash report (${crash.name})\n\`\`\`\n${crash.text.trim()}\n\`\`\``);
  }
  parts.push(`_Sent from veeria's feedback dialog (${kind})._`);
  return parts.join('\n\n');
}

export function issueUrl(kind: FeedbackKind, title: string, body: string) {
  const cut = body.length > MAX_URL_BODY ? body.slice(0, MAX_URL_BODY) + '\n\n…(cut: the full report was copied to the clipboard, paste it below)' : body;
  const label = kind === 'bug' ? 'bug' : kind === 'idea' ? 'enhancement' : '';
  const q = new URLSearchParams({ title: title || (kind === 'bug' ? 'Bug report' : kind === 'idea' ? 'Idea' : 'Feedback'), body: cut });
  if (label) q.set('labels', label);
  return { url: `${ISSUES_URL}?${q}`, cut: cut !== body };
}
