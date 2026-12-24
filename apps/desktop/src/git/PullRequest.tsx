import { useCallback, useEffect, useRef, useState } from 'react';
import type { CheckResult } from '@veeria/contracts';
import { create } from 'zustand';
import { isDemo } from '../core/bridge';
import { useStore } from '../state/store';
import '../styles/pull-request.css';
import { openExternal } from '../core/external';
import { Icon } from '../shell/Icon';
import { showChord } from '../commands/registry';
import { FilesCatchUp } from '../learn/CatchUpCard';
import { git, useGit, type GitStatus } from './git';
import { branchName, draftPr, prFormUrl, prNoun, type OpenPr, type PrInfo, type PrLookup } from './prDraft';

type Form = { title: string; body: string; base: string; draft: boolean; newBranch: string };

type Draft = { key: string; form: Form | null; err: string | null; note: string | null };

/** Kept outside the panel, so a half-written description survives a look at another view. */
const useDraft = create<Draft>(() => ({ key: '', form: null, err: null, note: null }));
const EMPTY = { form: null, err: null, note: null };

/** While checks run, how often to ask the host again. */
const POLL_MS = 30_000;

const plain = (e: unknown) => String(e).replace(/^Error: /, '');

/** The branch's pull request: a button and form to open one, or the one that is open and its checks. */
export function PullRequest({ status }: { status: GitStatus }) {
  const project = useStore((s) => s.project?.rootPath ?? '');
  const head = useGit((s) => s.log[0]?.hash ?? '');
  const [info, setInfo] = useState<PrInfo | null>(null);
  const [found, setFound] = useState<PrLookup | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const key = `${project}\n${status.branch}`;
  const draft = useDraft();
  const { form, err, note } = draft.key === key ? draft : EMPTY;
  const setForm = (f: Form | null) => useDraft.setState({ ...EMPTY, key, form: f });
  // Answers for a branch the person has left are dropped.
  const now = useRef(key);
  now.current = key;

  const look = useCallback(async () => {
    try {
      const f = await git.prFind();
      if (now.current === key) setFound(f);
    } catch { /* offline, or no access to the repository: opening one still says why */ }
  }, [key]);

  useEffect(() => { setInfo(null); setFound(null); }, [key]);
  useEffect(() => {
    void git.prInfo().then((i) => { if (now.current === key) setInfo(i); }).catch(() => {});
  }, [key, head, status.upstream, status.ahead, status.behind]);
  // Only a branch on the remote can have one. Pushing changes its checks, so ask again then.
  const onHost = !!info && !!status.upstream && info.branch !== info.base;
  // With the form open, whether gh is ready decides what its button does.
  const writing = !!form;
  useEffect(() => { if (onHost || writing) void look(); }, [onHost, writing, look, status.ahead]);
  const waiting = !!found?.pr?.checks.pending;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => { if (document.hasFocus()) void look(); }, POLL_MS);
    return () => clearInterval(t);
  }, [waiting, look]);

  if (!info) return null;
  if (found?.pr) return <OpenRequest pr={found.pr} />;
  // Nothing to merge yet. An unknown base (never fetched) is not "nothing".
  if (info.commits?.length === 0 && !form) return null;

  const noun = prNoun(info.host);
  const onBase = info.branch === info.base && info.headRepo === info.baseRepo;
  const start = () => {
    const checks: CheckResult[] = [];
    const st = useStore.getState();
    // Only the checks run since the latest plan belong to it.
    for (const f of st.feed) { if (f.kind === 'plan') checks.length = 0; else if (f.kind === 'check') checks.push(f.result); }
    const d = draftPr(info, { plan: st.plan, hunks: st.hunks, checks });
    setForm({ ...d, base: info.base, draft: false, newBranch: onBase ? branchName(d.title) : '' });
  };

  if (!form) {
    return (
      <div className="vx-pr">
        <button className="btn sm vx-pr-open" onClick={start}><Icon name="branch" size={12} /> Open {noun}</button>
        {note && <span className="muted vx-scm-note">{note}</span>}
      </div>
    );
  }

  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const branch = onBase ? form.newBranch.trim() : info.branch;
  const direct = found?.gh === 'ready';
  const ready = !!form.title.trim() && !!form.base.trim() && !!branch && !busy;
  const submit = async () => {
    if (!ready) return;
    useDraft.setState({ err: null });
    try {
      let push = !status.upstream || status.ahead > 0;
      if (onBase) {
        setBusy('Creating the branch…');
        await git.checkout(branch, true);
        push = true;
        // The branch now exists: if a later part fails, trying again goes on from it.
        const next = `${project}\n${branch}`;
        now.current = next;
        useDraft.setState({ key: next, form: { ...form, newBranch: '' } });
      }
      if (push) { setBusy('Pushing…'); await git.sync('push'); }
      const pr = { base: form.base.trim(), title: form.title.trim(), body: form.body, draft: form.draft };
      if (direct) {
        setBusy(`Opening the ${noun}…`);
        const url = await git.prCreate(pr);
        // The host's list can lag behind, so show it from what is known.
        const number = Number(url.split('/').pop());
        const fresh = { number, title: pr.title, url, draft: pr.draft, review: '', checks: { passed: 0, failed: 0, pending: 0 } };
        setFound({ gh: 'ready', pr: (await git.prFind().catch(() => null))?.pr ?? fresh });
        useDraft.setState(EMPTY);
      } else {
        const { url, whole } = prFormUrl(info, { ...pr, branch });
        await openExternal(url);
        // The form stays open when its description didn't fit, to copy it from.
        useDraft.setState(whole
          ? { ...EMPTY, note: 'Finish it in your browser.' }
          : { note: 'Finish it in your browser. The description could not be filled in there: copy it from here.' });
      }
    } catch (e) {
      useDraft.setState({ err: plain(e) });
    } finally {
      setBusy(null);
      await useGit.getState().refresh();
    }
  };
  const left = status.files.length;
  return (
    <form
      className="vx-pr vx-pr-form" aria-label={`Open ${noun}`}
      onSubmit={(e) => { e.preventDefault(); void submit(); }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void submit(); }
        if (e.key === 'Escape' && !busy) { e.stopPropagation(); setForm(null); }
      }}
    >
      <label>Title<input className="vx-input" autoFocus value={form.title} onChange={(e) => set({ title: e.target.value })} /></label>
      <label>Description<textarea rows={9} value={form.body} spellCheck onChange={(e) => set({ body: e.target.value })} /></label>
      {onBase && (
        <label>New branch
          <input className="vx-input mono" value={form.newBranch} spellCheck={false} onChange={(e) => set({ newBranch: e.target.value.replace(/\s+/g, '-') })} />
          <span className="muted">Your commits are on {info.base}. They go to this new branch, and your local {info.base} keeps them too.</span>
        </label>
      )}
      <label>Into <span className="mono muted">{info.baseRepo}</span><input className="vx-input mono" value={form.base} spellCheck={false} onChange={(e) => set({ base: e.target.value })} /></label>
      {info.host !== 'bitbucket' && info.host !== 'gitea' && (
        <label className="vx-pr-check"><input type="checkbox" checked={form.draft} onChange={(e) => set({ draft: e.target.checked })} /> Open as a draft</label>
      )}
      {left > 0 && <p className="muted">{left} changed {left === 1 ? "file isn't" : "files aren't"} committed and won't be included.</p>}
      {info.host === 'github' && found && !direct && (
        <p className="muted">
          {found.gh === 'missing'
            ? 'This pushes the branch, then opens GitHub in your browser with the form filled in. Install the GitHub command line tool (gh) to do it all from here.'
            : 'This pushes the branch, then opens GitHub in your browser with the form filled in. Run gh auth login in the terminal to do it all from here.'}
        </p>
      )}
      <FilesCatchUp files={info.files} scope={`this ${noun}`} note="What you have written here stays." />
      <div className="vx-pr-actions">
        <button type="submit" className="btn primary sm" disabled={!ready}>{busy ?? (direct ? `Open ${noun}` : 'Continue in browser')} {!busy && <kbd>{showChord('mod+enter')}</kbd>}</button>
        <button type="button" className="btn ghost sm" disabled={!!busy} onClick={() => setForm(null)}>Cancel</button>
      </div>
      {note && <span className="muted vx-scm-note">{note}</span>}
      {err && <span className="vx-scm-err" role="alert">{err}</span>}
    </form>
  );
}

function OpenRequest({ pr }: { pr: OpenPr }) {
  const { passed, failed, pending } = pr.checks;
  const checks = failed
    ? `${failed} ${failed === 1 ? 'check fails' : 'checks fail'}`
    : pending ? `${pending} ${pending === 1 ? 'check' : 'checks'} running`
    : passed ? 'Checks pass' : null;
  const review = { APPROVED: 'Approved', CHANGES_REQUESTED: 'Changes requested' }[pr.review];
  const state = [pr.draft && 'Draft', checks, review].filter(Boolean).join(' · ');
  return (
    <div className="vx-pr">
      <button className="vx-pr-link" title={pr.url} onClick={() => void openExternal(pr.url)}>
        <Icon name="branch" size={12} /> <span className="mono muted">#{pr.number}</span> <span className="vx-ellipsis">{pr.title}</span>
      </button>
      {state && <span className={`vx-pr-state ${failed ? 'fails' : ''}`}>{state}</span>}
    </div>
  );
}

// The browser demo's smoke script reads the drafts directly.
if (isDemo) Object.assign(window, { __draftPr: draftPr, __prFormUrl: prFormUrl });
