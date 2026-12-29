// Reading from GitHub's API inside a workflow. Reads only: nothing here can change anything.
export function api(env = process.env) {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER, GITHUB_API_URL = 'https://api.github.com' } = env;
  const number = Number(PR_NUMBER);
  if (!GITHUB_REPOSITORY || !Number.isInteger(number) || number < 1) throw new Error('Set GITHUB_REPOSITORY and PR_NUMBER.');

  /** One answer. `missing` is returned instead of failing when GitHub has no such thing. */
  const get = async (path, missing) => {
    const res = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
      headers: { accept: 'application/vnd.github+json', ...(GITHUB_TOKEN && { authorization: `Bearer ${GITHUB_TOKEN}` }) },
    });
    if (missing !== undefined && [404, 410].includes(res.status)) return missing;
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
    return res.json();
  };
  /** Every page of a list. */
  const all = async (path) => {
    const out = [];
    for (let page = 1; ; page++) {
      const batch = await get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      out.push(...batch);
      if (batch.length < 100) return out;
    }
  };
  return { number, get, all };
}
