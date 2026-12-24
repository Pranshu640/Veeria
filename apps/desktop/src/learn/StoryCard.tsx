import { useState } from 'react';
import { create } from 'zustand';
import type { CodeStory, StoryChange } from '@veeria/contracts';
import { askAbout } from '../agent/brief';
import { call } from '../core/bridge';
import { usePrefs } from '../state/prefs';
import { useStore } from '../state/store';
import { Icon } from '../shell/Icon';
import { useCatchUp } from './catchup';

/**
 * Why a function is the way it is: the tasks and commits behind it, in the words written
 * down when they were made. No model is asked, so it is there at once and never made up.
 */
interface Asked { projectId: string; file: string; line: number }
export const useStory = create<{ asked: Asked | null; story: CodeStory | null; error: string | null }>(() => ({ asked: null, story: null, error: null }));

export const closeStory = () => useStory.setState({ asked: null, story: null, error: null });

// One thing at a time: catching up on a list takes over from an open story.
useCatchUp.subscribe((s, was) => { if (s.items && s.items !== was.items) closeStory(); });

/** Shows the story of the function at a line of a file, at the top of Learn. */
export async function openStory(file: string, line: number) {
  const st = useStore.getState();
  if (!st.project) return;
  // The story sits next to the code, which agent mode has no room for.
  if (usePrefs.getState().layout === 'agent') usePrefs.getState().setPref('layout', 'editor');
  if (st.panel !== 'learn') st.setPanel('learn');
  const asked = { projectId: st.project.id, file, line };
  useStory.setState({ asked, story: null, error: null });
  // Only the newest question may answer.
  const put = (s: { story: CodeStory } | { error: string }) => { if (useStory.getState().asked === asked) useStory.setState(s); };
  try {
    put({ story: (await call('learn_story', asked)) as CodeStory });
  } catch (err) {
    put({ error: String(err).replace(/^Error: /, '') });
  }
}

/** The newest changes answer most questions; the rest are one click away. */
const FIRST = 3;

export function StoryCard() {
  const { asked, story, error } = useStory();
  if (!asked) return null;
  return (
    <section className="vx-catch" aria-label={story ? `Why ${story.symbol} is here` : 'Why this code is here'}>
      <div className="vx-catch-head">
        {story
          ? <button className="vx-link mono vx-ellipsis" title={`${story.file}:${story.lines.start}`} onClick={() => useStore.getState().showRange(story.file, story.lines.start, story.lines.end)}>{story.symbol}</button>
          : <span className="vx-catch-lead">Why this code is here</span>}
        <span style={{ flex: 1 }} />
        <button className="btn ghost icon xs" aria-label="Close" title="Close" onClick={closeStory}><Icon name="x" size={12} /></button>
      </div>
      {error ? <p className="muted">{error}</p>
        : story ? <Changes key={`${story.file}::${story.symbol}`} story={story} />
        : <p className="muted vx-catch-facts" role="status"><Icon name="spin" size={12} spin /> Looking through its history…</p>}
    </section>
  );
}

function Changes({ story }: { story: CodeStory }) {
  const [all, setAll] = useState(false);
  const rest = story.changes.length - FIRST;
  if (!story.changes.length) return <p className="muted">Nobody wrote down why. It is not in a commit yet, and veeria did not write it.</p>;
  return (
    <>
      <ol className="vx-story">
        {(all ? story.changes : story.changes.slice(0, FIRST)).map((c) => <Change key={`${c.at}${c.commit}${c.title}`} c={c} />)}
      </ol>
      {all && story.more && <p className="muted vx-catch-next">Older changes are in the git log.</p>}
      <div className="vx-catch-actions">
        {!all && rest > 0 && <button className="btn ghost sm" onClick={() => setAll(true)}>{rest} older change{rest === 1 ? '' : 's'}</button>}
        <span style={{ flex: 1 }} />
        <button className="btn ghost icon xs" title={`Ask veeria about ${story.symbol}`} aria-label={`Ask veeria about ${story.symbol}`} onClick={() => { useStore.setState({ agentOpen: true }); askAbout(story.symbol, story.file); }}><Icon name="ask" size={13} /></button>
      </div>
    </>
  );
}

const day = (at: number) => {
  const d = new Date(at);
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' as const;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year });
};

function Change({ c }: { c: StoryChange }) {
  const thread = c.threadId;
  const [err, setErr] = useState(false);
  const show = () => {
    useStore.setState({ agentOpen: true });
    if (thread !== useStore.getState().threadId) void useStore.getState().loadThread(thread!).catch(() => setErr(true));
  };
  return (
    <li>
      <p className="vx-catch-lead">{c.title}</p>
      {c.why && <p>{c.why}</p>}
      <p className="muted vx-catch-next">
        {[day(c.at), c.who || (c.task ? 'not committed' : '')].filter(Boolean).join(' · ')}
        {c.commit && <> · <span className="mono">{c.commit}</span></>}
        {thread && <> <span style={{ whiteSpace: 'nowrap' }}>· {err ? 'The conversation did not open' : <button className="vx-link" title={c.task} onClick={show}>Open the conversation</button>}</span></>}
      </p>
    </li>
  );
}
