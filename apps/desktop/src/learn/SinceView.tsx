import { useState } from 'react';
import type { KnownCode } from '@veeria/contracts';
import { call } from '../core/bridge';
import { TextDiff } from '../git/DiffView';
import { projectId, useStore } from '../state/store';

/** Tab id prefix, followed by the function's graph id (`file::Name`). */
export const SINCE_PREFIX = 'since://';

/** One function now, against the last version of it you knew. */
export function SinceView({ id }: { id: string }) {
  const cut = id.lastIndexOf('::');
  const file = id.slice(0, cut);
  const symbol = id.slice(cut + 2);
  const [at, setAt] = useState<{ line: number; day: string; commit: string } | null>(null);
  return (
    <TextDiff
      path={file}
      title={symbol}
      note={at ? [`changed since ${at.day}`, at.commit].filter(Boolean).join(' · ') : 'changed since you knew it'}
      line={at?.line}
      load={async () => {
        const c = (await call('learn_since', { projectId: projectId(), file, symbol })) as KnownCode | null;
        if (!c) throw new Error('Nothing has changed since you last knew this function.');
        setAt({ line: c.start, day: new Date(c.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), commit: c.commit });
        return { before: c.known, now: c.now, start: c.start };
      }}
    />
  );
}

export const openSince = (id: string) => useStore.getState().open(SINCE_PREFIX + id, undefined, true);
