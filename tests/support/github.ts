import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';

type Ai = 'good' | 'overbroad' | 'noop' | 'unrelated' | 'malformed' | 'broken-code' | 'hang' | 'down' | 'cut-off' | 'masked' | 'comment';
type Repo = {
    branches: Record<string, Record<string, string>>;
    pulls: Array<{ number: number; title: string; head: string; base: string; body: string; html_url: string; state: string; merged_at?: string | null; merge_commit_sha?: string | null }>;
    /** Every state a branch had, oldest first. */
    history: Record<string, string[]>;
    commits: Record<string, Record<string, string>>;
    /** How often the content of a file was read. */
    reads: number;
    /** Every write GitHub accepted, in order. */
    writes: Array<{ kind: 'branch' | 'file' | 'pull'; branch: string; path?: string; content?: string }>;
    prompts: string[];
    ai: Ai; aiDelayMs: number; canPush: boolean; isPrivate: boolean; truncated: boolean;
    /** 'token' answers 401 to everything, 'lost-pull' creates the pull request and then drops the connection. */
    failure: '' | 'token' | 'lost-pull' | 'pull-500' | 'file-500' | 'down';
};
export const blobSha = (text: string) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex');

/** An in-memory GitHub and AI provider. Nothing here contacts a real service. */
export class FakeNetwork {
    server!: Server;
    url = '';
    repos = new Map<string, Repo>();

    setRepo(name: string, files: Record<string, string>, options: Partial<Repo> = {}): Repo {
        const repo: Repo = {
            branches: { main: { ...files } }, pulls: [], history: {}, commits: {}, reads: 0, writes: [], prompts: [], ai: 'good', aiDelayMs: 0,
            canPush: true, isPrivate: false, truncated: false, failure: '', ...options,
        };
        this.repos.set(name, repo);
        return repo;
    }

    /** The newest commit of a branch. Tests change files directly, so a new commit appears when it is next asked for. */
    private head(repo: Repo, branch: string): string | null {
        const files = repo.branches[branch];
        if (!files) return null;
        const list = repo.history[branch] ??= [];
        const last = list.at(-1);
        if (!last || JSON.stringify(repo.commits[last]) !== JSON.stringify(files)) {
            const sha = createHash('sha1').update(`${last ?? ''}${JSON.stringify(files)}`).digest('hex');
            repo.commits[sha] = { ...files };
            list.push(sha);
        }
        return list.at(-1)!;
    }

    /** A person pushes to GitHub. A file with null is deleted. Returns the commits before and after. */
    push(name: string, files: Record<string, string | null>, branch = 'main') {
        const repo = this.repos.get(name)!;
        const before = this.head(repo, branch);
        repo.branches[branch] = Object.fromEntries(Object.entries({ ...repo.branches[branch], ...files }).filter((entry): entry is [string, string] => entry[1] !== null));
        return { before, after: this.head(repo, branch)! };
    }

    /** A person merges or closes a pull request on GitHub. */
    finish(name: string, number: number, how: 'merged' | 'closed') {
        const repo = this.repos.get(name)!;
        const pull = repo.pulls.find((one) => one.number === number)!;
        pull.state = 'closed';
        if (how === 'merged') {
            const from = repo.commits[repo.history[pull.head][0]];
            const changed = Object.entries(repo.branches[pull.head]).filter(([file, text]) => from[file] !== text);
            pull.merge_commit_sha = this.push(name, Object.fromEntries(changed), pull.base).after;
            pull.merged_at = new Date().toISOString();
        }
        return { before: null, after: this.head(repo, pull.base)! };
    }

    /** Answers like a model would. The prompt format decides which answer is expected. */
    private answer(prompt: string, repo: Repo): string {
        // The old prompt asked for the whole file back.
        if (prompt.includes('Return ONLY the full updated file contents')) {
            const file = prompt.split('Original file contents:\n')[1].replace(/\n\n$/, '');
            return fixEverything(file);
        }
        if (prompt.includes('README.md')) return '# Generated\n\nFictional README.';
        if (!prompt.includes('"replacement"')) {
            return '## Overall Verdict\nFictional review.\n## Project Trajectory Scores\nSecurity: 6/10\nDocumentation: 4/10\n';
        }
        if (repo.ai === 'malformed') return 'Sorry, here is some prose instead of the format you asked for.';
        const lines = [...prompt.matchAll(/^ *(\d+)\| ?(.*)$/gm)].map(([, number, text]) => ({ number: Number(number), text }));
        const target = Number(prompt.match(/^Line: (\d+)/m)![1]);
        const edit = (startLine: number, endLine: number, replacement: string[]) => JSON.stringify({ startLine, endLine, replacement });
        const at = (number: number) => lines.find((line) => line.number === number)!.text;
        if (repo.ai === 'noop') return edit(target, target, [at(target)]);
        if (repo.ai === 'unrelated') return edit(lines[lines.length - 2].number, lines[lines.length - 2].number, ['// unrelated change']);
        if (repo.ai === 'masked') return edit(target, target, [at(target)]);
        if (repo.ai === 'comment') return edit(target, target, [at(target).replace('{}', '{ /* ignored */ }')]);
        if (repo.ai === 'broken-code') return edit(target, target, ['    orders.push(await read(id)']);
        if (repo.ai === 'overbroad') {
            const all = lines.filter((line) => line.number >= 1);
            return edit(all[0].number, all[all.length - 1].number, fixEverything(all.map(({ text }) => text).join('\n')).split('\n'));
        }
        if (/await read/.test(at(target))) return edit(target - 2, target + 2, ['  return Promise.all(ids.map((id) => read(id)));']);
        if (/\.length\]/.test(at(target))) return edit(target, target, [at(target).replace('.length]', '.length - 1]')]);
        if (/catch/.test(at(target))) return edit(target, target, [at(target).replace('{}', '{ throw error; }')]);
        if (/= ['"]/.test(at(target))) return edit(target, target, [at(target).replace(/(['"]).*\1/, 'process.env.API_TOKEN')]);
        return edit(target, target, [`${at(target)} // fixed`]);
    }

    async start(port = 0) {
        this.server = createServer(async (req, res) => {
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(chunk as Buffer);
            const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || 'null') : null;
            const url = new URL(req.url!, 'http://localhost');
            const path = decodeURIComponent(url.pathname);
            const send = (status: number, data: unknown) => {
                res.writeHead(status, { 'Content-Type': 'application/json', 'x-ratelimit-remaining': '5000' });
                res.end(JSON.stringify(data));
            };

            if (path === '/_test/repo') {
                const { name, files, options } = body;
                const existing = this.repos.get(name);
                if (files) return send(200, this.setRepo(name, files, options));
                return send(200, Object.assign(existing ?? {}, options));
            }
            if (path === '/_test/push') return send(200, this.push(body.name, body.files, body.branch));
            if (path === '/_test/finish') return send(200, this.finish(body.name, body.number, body.how));
            if (path.startsWith('/ai/')) {
                const prompt: string = body.messages[0].content;
                const name = [...this.repos.keys()].find((key) => prompt.includes(key));
                const repo = name ? this.repos.get(name)! : this.setRepo('none/none', {});
                repo.prompts.push(prompt);
                if (repo.ai === 'hang') return;
                if (repo.aiDelayMs) await new Promise((done) => setTimeout(done, repo.aiDelayMs));
                if (repo.ai === 'down') return send(400, { error: { message: 'The AI is down' } });
                return send(200, { choices: [{ finish_reason: repo.ai === 'cut-off' ? 'length' : 'stop', message: { content: this.answer(prompt, repo) } }] });
            }
            return this.github(req.method!, path.replace(/^\/github/, ''), url.searchParams, body, send, () => req.socket.destroy());
        });
        await new Promise<void>((resolve) => this.server.listen(port, '127.0.0.1', resolve));
        this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
    }

    private github(method: string, path: string, query: URLSearchParams, body: Record<string, string>, send: (status: number, data: unknown) => void, drop: () => void) {
        const view = (full: string, repo: Repo) => {
            const [login, name] = full.split('/');
            return {
                id: parseInt(blobSha(full).slice(0, 8), 16), name, full_name: full, owner: { login }, private: repo.isPrivate, fork: false, default_branch: 'main',
                language: 'TypeScript', size: 5, stargazers_count: 0, forks_count: 0, watchers_count: 0, open_issues_count: 0, topics: [], description: 'Fictional repository',
                created_at: '2026-01-01T00:00:00Z', pushed_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', archived: false, disabled: false,
                permissions: { push: repo.canPush, pull: true },
            };
        };
        if (path === '/user/repos') return send(200, [...this.repos].filter(([key]) => key.startsWith('fixture/')).slice(-5).map(([key, repo]) => view(key, repo)));
        if (path === '/graphql') return send(200, { data: {} });
        const match = path.match(/^\/repos\/([^/]+\/[^/]+)(\/.*)?$/);
        const repo = match && this.repos.get(match[1]);
        if (!match || !repo) return send(404, { message: 'Not Found' });
        if (repo.failure === 'token') return send(401, { message: 'Bad credentials' });
        if (repo.failure === 'down') return send(500, { message: 'Server Error' });
        const rest = match[2] || '';
        const files = (ref: string | null) => repo.commits[ref ?? ''] ?? repo.branches[ref || 'main'];

        if (rest === '') return send(200, view(match[1], repo));
        if (rest.startsWith('/git/trees/')) {
            return send(200, { truncated: repo.truncated, tree: Object.entries(files(rest.split('/')[3]) ?? {}).map(([file, text]) => ({ type: 'blob', path: file, size: text.length, sha: blobSha(text) })) });
        }
        if (method === 'GET' && rest.startsWith('/git/ref/heads/')) {
            const branch = rest.slice('/git/ref/heads/'.length);
            return files(branch) ? send(200, { object: { sha: this.head(repo, branch) } }) : send(404, { message: 'Not Found' });
        }
        if (method === 'POST' && rest === '/git/refs') {
            const branch = body.ref.replace('refs/heads/', '');
            if (repo.branches[branch]) return send(422, { message: 'Reference already exists' });
            repo.branches[branch] = { ...files(body.sha) };
            this.head(repo, branch);
            repo.writes.push({ kind: 'branch', branch });
            return send(201, { ref: body.ref });
        }
        if (rest.startsWith('/contents/')) {
            const file = rest.slice('/contents/'.length);
            if (method === 'GET') {
                repo.reads++;
                const text = files(query.get('ref'))?.[file];
                return text === undefined ? send(404, { message: 'Not Found' })
                    : send(200, { type: 'file', encoding: 'base64', content: Buffer.from(text).toString('base64'), sha: blobSha(text) });
            }
            if (repo.failure === 'file-500') return send(500, { message: 'Server Error' });
            const current = repo.branches[body.branch]?.[file];
            if (current !== undefined && body.sha !== blobSha(current)) return send(409, { message: 'does not match' });
            const content = Buffer.from(body.content, 'base64').toString();
            repo.branches[body.branch][file] = content;
            repo.writes.push({ kind: 'file', branch: body.branch, path: file, content });
            return send(200, {});
        }
        if (rest === '/pulls' && method === 'GET') {
            const head = query.get('head')?.split(':')[1];
            return send(200, repo.pulls.filter((pull) => !head || pull.head === head).map((pull) => ({ ...pull, id: pull.number, user: { login: 'octocat' }, created_at: '2026-12-01T00:00:00Z', merged_at: pull.merged_at ?? null })));
        }
        if (/^\/pulls\/\d+$/.test(rest)) {
            const pull = repo.pulls.find(({ number }) => `/pulls/${number}` === rest);
            return pull ? send(200, { merged_at: null, merge_commit_sha: null, ...pull }) : send(404, { message: 'Not Found' });
        }
        if (rest === '/branches') return send(200, Object.keys(repo.branches).map((name) => ({ name, commit: { sha: this.head(repo, name) } })));
        if (rest.startsWith('/compare/')) {
            const [from, to] = rest.slice('/compare/'.length).split('...');
            const line = repo.history.main ?? [];
            const status = from === to ? 'identical' : line.includes(from) && line.indexOf(from) < line.indexOf(to) ? 'ahead' : 'diverged';
            return send(200, { status, ahead_by: Math.max(0, line.indexOf(to) - line.indexOf(from)), commits: [], files: [] });
        }
        if (rest === '/pulls' && method === 'POST') {
            if (!repo.canPush) return send(403, { message: 'Forbidden' });
            if (repo.failure === 'pull-500') return send(500, { message: 'Server Error' });
            if (repo.pulls.some((pull) => pull.head === body.head)) return send(422, { message: 'A pull request already exists' });
            const number = repo.pulls.length + 1;
            const pull = { number, title: body.title, head: body.head, base: body.base, body: body.body, html_url: `https://github.com/${match[1]}/pull/${number}`, state: 'open' };
            repo.pulls.push(pull);
            repo.writes.push({ kind: 'pull', branch: body.head });
            if (repo.failure === 'lost-pull') { repo.failure = 'down'; return drop(); }
            return send(201, pull);
        }
        if (rest === '/readme') return files('main')['README.md'] ? send(200, { content: Buffer.from(files('main')['README.md']).toString('base64'), encoding: 'base64' }) : send(404, { message: 'Not Found' });
        if (rest === '/issues' || rest.startsWith('/stats/') || rest === '/commits') return send(200, []);
        return send(404, { message: 'Not Found' });
    }
}

/** What a careless model does: repairs every problem in the file and tidies the formatting. */
function fixEverything(text: string): string {
    return text
        .replace(/ {2}const orders: string\[\] = \[\];\n[\s\S]*?return orders;/, '  return Promise.all(ids.map((id) => read(id)));')
        .replaceAll('catch (error) {}', 'catch (error) { throw error; }')
        .replace('return   null;', 'return null;');
}

/** A and B share a file. C is in another one. "return   null" shows whether formatting was touched. */
export const FIXTURE = {
    'src/orders.ts': `export async function loadOrders(ids: string[], read: (id: string) => Promise<string>) {
  const orders: string[] = [];
  for (const id of ids) {
    orders.push(await read(id));
  }
  return orders;
}

export function parseOrder(text: string) {
  try {
    return JSON.parse(text);
  } catch (error) {}
  return   null;
}
`,
    'src/mail.ts': `export function parseMail(text: string) {
  try {
    return JSON.parse(text);
  } catch (error) {}
  return null;
}
`,
};
/** The same file with only B (the await in the loop, line 4) repaired. */
export const B_FIXED = FIXTURE['src/orders.ts'].replace(/ {2}const orders[\s\S]*?return orders;/, '  return Promise.all(ids.map((id) => read(id)));');
