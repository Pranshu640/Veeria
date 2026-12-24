import type { CheckResult, Hunk, Plan } from '@veeria/contracts';

export type PrHost = 'github' | 'gitlab' | 'bitbucket' | 'gitea';
export type PrInfo = {
  host: PrHost; domain: string; baseRepo: string; headRepo: string; branch: string; base: string;
  /** Oldest first; null when the base branch isn't known locally. */
  commits: { subject: string; body: string }[] | null;
  files: string[]; template: string | null;
};
export type OpenPr = {
  number: number; title: string; url: string; draft: boolean; review: string;
  checks: { passed: number; failed: number; pending: number };
};
export type PrLookup = { gh: 'ready' | 'missing' | 'signed-out'; pr: OpenPr | null };

/** GitLab's word for it. */
export const prNoun = (host: PrHost) => (host === 'gitlab' ? 'merge request' : 'pull request');

/** A branch name from a title: "Fix the login page" becomes "fix-the-login-page". */
export function branchName(title: string) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug.slice(0, 48).replace(/-+$/, '') || 'change';
}

type Task = { plan: Plan | null; hunks: Record<string, Hunk>; checks: CheckResult[] };

/**
 * A first draft of the title and description. The plan and the review say what changed and what
 * needs care, but only when this branch holds their files; otherwise the commits speak.
 */
export function draftPr(info: PrInfo, task: Task): { title: string; body: string } {
  const files = new Set(info.files);
  const steps = task.plan?.steps.filter((s) => s.status === 'applied' && files.has(s.file)) ?? [];
  const commits = info.commits ?? [];
  const parts: string[] = [];
  let title: string;
  if (task.plan && steps.length) {
    title = task.plan.goal.trim().split('\n')[0].replace(/\.$/, '');
    parts.push(section('What changed', steps.map((s) => `\`${s.file}\`: ${s.intent}`)));
    const ids = new Set(steps.map((s) => s.id));
    const risky = Object.values(task.hunks).filter((h) => ids.has(h.stepId) && h.tier === 'risky' && (h.decision === 'accepted' || h.decision === 'edited'));
    // One line per function and reason, however many hunks it took.
    const look = [...new Set(risky.map((h) => `\`${h.symbol}\`: ${h.tierReason || h.reason}`))];
    if (look.length) parts.push(section('Please look closely at', look));
    const latest = new Map(task.checks.map((c) => [c.name, c.passed]));
    if (latest.size) parts.push(section('Checks', [...latest].map(([name, ok]) => `${name}: ${ok ? 'passed' : 'failed'}`)));
  } else if (commits.length === 1) {
    title = commits[0].subject;
    if (commits[0].body) parts.push(commits[0].body);
  } else {
    title = info.branch.split('/').pop()!.replace(/[-_]+/g, ' ').trim();
    title = title.charAt(0).toUpperCase() + title.slice(1);
    if (commits.length) parts.push(commits.map((c) => `- ${c.subject}`).join('\n'));
  }
  if (info.template) parts.push(info.template.trim());
  if (title.length > 100) title = title.slice(0, 99).trimEnd() + '…';
  return { title, body: parts.join('\n\n') };
}

const section = (title: string, lines: string[]) => `## ${title}\n\n${lines.map((l) => `- ${l.trim()}`).join('\n')}`;

/** Longer addresses are refused by some hosts. */
const MAX_URL = 7500;

/** The host's own form, filled in. A description too long for an address is left out: `whole` is then false. */
export function prFormUrl(info: PrInfo, pr: { branch: string; base: string; title: string; body: string; draft: boolean }): { url: string; whole: boolean } {
  const root = `https://${info.domain}`;
  const fork = info.headRepo !== info.baseRepo;
  const ref = (s: string) => s.split('/').map(encodeURIComponent).join('/');
  const owner = info.headRepo.split('/')[0];
  const make = (body: string) => {
    const q = new URLSearchParams();
    switch (info.host) {
      case 'gitlab':
        // From the fork's page, GitLab offers the original project as the target itself.
        q.set('merge_request[source_branch]', pr.branch);
        if (!fork) q.set('merge_request[target_branch]', pr.base);
        q.set('merge_request[title]', pr.draft ? `Draft: ${pr.title}` : pr.title);
        if (body) q.set('merge_request[description]', body);
        return `${root}/${info.headRepo}/-/merge_requests/new?${q}`;
      case 'bitbucket':
        q.set('source', pr.branch);
        q.set('dest', `${info.baseRepo}::${pr.base}`);
        q.set('title', pr.title);
        return `${root}/${info.headRepo}/pull-requests/new?${q}`;
      default: {
        const head = fork ? `${encodeURIComponent(owner)}:${ref(pr.branch)}` : ref(pr.branch);
        if (info.host === 'github') { q.set('expand', '1'); if (pr.draft) q.set('draft', '1'); }
        q.set('title', pr.title);
        if (body) q.set('body', body);
        return `${root}/${info.baseRepo}/compare/${ref(pr.base)}...${head}?${q}`;
      }
    }
  };
  const full = make(pr.body);
  const fits = full.length <= MAX_URL;
  return { url: fits ? full : make(''), whole: !pr.body || (fits && info.host !== 'bitbucket') };
}
