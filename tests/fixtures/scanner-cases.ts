/**
 * Labelled JavaScript and TypeScript examples for measuring the scanner.
 *   bug        the scanner should report `rule` on `line`
 *   lookalike  correct code that looks like the bug; reporting `rule` is a false alarm
 *   context    the code alone cannot decide it; only "Needs context" or silence is right
 *   hard       a real bug that the code alone does not prove; a miss is expected and is counted as a miss
 * `unseen` cases were written before the rules and were not used to adjust them.
 */
export type Case = { name: string; rule: string; kind: 'bug' | 'lookalike' | 'context' | 'hard'; unseen?: true; line?: number; file?: string; code: string };

const ASSIGN = 'ASSIGNMENT_IN_CONDITION';
const INDEX = 'INDEX_PAST_END';
const PAGES = 'PAGINATION_GAP';

export const CASES: Case[] = [
    // Assignment where a comparison was meant
    { name: 'status set instead of compared', rule: ASSIGN, kind: 'bug', line: 2, code: "export function canShip(order: { status: string }) {\n  if (order.status = 'paid') return true;\n  return false;\n}" },
    { name: 'flag set to true in an if', rule: ASSIGN, kind: 'bug', line: 2, code: 'export function label(admin: boolean) {\n  if (admin = true) {\n    return "Admin";\n  }\n  return "Member";\n}' },
    { name: 'assignment beside a real check', rule: ASSIGN, kind: 'bug', line: 2, code: "export function open(door: { locked: boolean }, key: string) {\n  if (key.length > 0 && (door.locked = false)) return 'open';\n  return 'closed';\n}" },
    { name: 'assignment in a ternary', rule: ASSIGN, kind: 'bug', unseen: true, line: 2, code: "export const badge = (user: { role: string }) =>\n  (user.role = 'owner') ? 'crown' : 'none';" },
    { name: 'two variables mixed up', rule: ASSIGN, kind: 'bug', unseen: true, line: 3, file: 'a.js', code: "export function sameDay(a, b) {\n  let current = a.day;\n  if (current = b.day) return true;\n  return false;\n}" },
    { name: 'negated assignment', rule: ASSIGN, kind: 'bug', unseen: true, line: 2, code: 'export function retry(job: { done: boolean }) {\n  if (!(job.done = true)) return 1;\n  return 0;\n}' },
    { name: 'else-if assignment', rule: ASSIGN, kind: 'bug', unseen: true, line: 3, code: "export function fee(plan: { kind: string }) {\n  if (plan.kind === 'free') return 0;\n  else if (plan.kind = 'team') return 20;\n  return 10;\n}" },
    { name: 'regex loop with extra parentheses', rule: ASSIGN, kind: 'lookalike', code: 'export function all(re: RegExp, text: string) {\n  const out: string[] = [];\n  let m: RegExpExecArray | null;\n  while ((m = re.exec(text))) out.push(m[0]);\n  return out;\n}' },
    { name: 'assigned and compared', rule: ASSIGN, kind: 'lookalike', code: 'export function read(next: () => string | null) {\n  let line: string | null;\n  let n = 0;\n  while ((line = next()) !== null) n += line.length;\n  return n;\n}' },
    { name: 'plain comparison', rule: ASSIGN, kind: 'lookalike', code: "export const paid = (o: { status: string }) => { if (o.status === 'paid') return 1; return 0; };" },
    { name: 'walking up a tree', rule: ASSIGN, kind: 'lookalike', unseen: true, file: 'a.js', code: 'export function root(node) {\n  let top = node;\n  while (node = node.parent) top = node;\n  return top;\n}' },
    { name: 'assignment inside a callback in a condition', rule: ASSIGN, kind: 'lookalike', unseen: true, code: 'export function any(list: number[]) {\n  let last = 0;\n  if (list.some((n) => { last = n; return n > 3; })) return last;\n  return 0;\n}' },
    { name: 'default parameter and logical assignment', rule: ASSIGN, kind: 'lookalike', unseen: true, code: 'export function cache(store: { v?: number }, make = () => 1) {\n  if (store.v ??= make()) return store.v;\n  return 0;\n}' },
    { name: 'lookup result kept in an if', rule: ASSIGN, kind: 'context', unseen: true, code: 'declare function find(id: string): string | undefined;\nexport function show(id: string) {\n  let user: string | undefined;\n  if (user = find(id)) return user;\n  return "nobody";\n}' },

    // Reading one place after the last item
    { name: 'last item', rule: INDEX, kind: 'bug', line: 2, code: 'export function latest(items: string[]) {\n  return items[items.length];\n}' },
    { name: 'loop runs once too often', rule: INDEX, kind: 'bug', line: 3, code: 'export function total(prices: number[]) {\n  let sum = 0;\n  for (let i = 0; i <= prices.length; i++) sum += prices[i];\n  return sum;\n}' },
    { name: 'last item of a property', rule: INDEX, kind: 'bug', line: 2, code: 'export function lastLine(cart: { lines: { price: number }[] }) {\n  return cart.lines[cart.lines.length].price;\n}' },
    { name: 'at() with the length', rule: INDEX, kind: 'bug', unseen: true, line: 1, code: 'export const newest = (posts: string[]) => posts.at(posts.length);' },
    { name: 'last character', rule: INDEX, kind: 'bug', unseen: true, line: 2, file: 'a.js', code: "export function endsWithSlash(path) {\n  return path[path.length] === '/';\n}" },
    { name: 'loop over a property', rule: INDEX, kind: 'bug', unseen: true, line: 2, code: 'export function names(team: { members: { name: string }[] }, out: string[]) {\n  for (let n = 0; n <= team.members.length; n += 1) {\n    out.push(team.members[n].name);\n  }\n}' },
    { name: 'length kept in a variable first', rule: INDEX, kind: 'bug', unseen: true, line: 3, code: 'export function final(rows: string[]) {\n  const count = rows.length;\n  return rows[count];\n}' },
    { name: 'correct last item', rule: INDEX, kind: 'lookalike', code: 'export const latest = (items: string[]) => items[items.length - 1];' },
    { name: 'append by index', rule: INDEX, kind: 'lookalike', code: 'export function add(items: string[], item: string) {\n  items[items.length] = item;\n  return items;\n}' },
    { name: 'correct loop', rule: INDEX, kind: 'lookalike', code: 'export function total(prices: number[]) {\n  let sum = 0;\n  for (let i = 0; i < prices.length; i++) sum += prices[i];\n  return sum;\n}' },
    { name: 'end handled inside the loop', rule: INDEX, kind: 'lookalike', unseen: true, code: "export function parts(text: string) {\n  const out: string[] = [];\n  let from = 0;\n  for (let i = 0; i <= text.length; i++) {\n    if (i === text.length || text[i] === ',') { out.push(text.slice(from, i)); from = i + 1; }\n  }\n  return out;\n}" },
    { name: 'loop from one reads the item before', rule: INDEX, kind: 'lookalike', unseen: true, code: 'export function sums(n: number[]) {\n  const out = [0];\n  for (let i = 1; i <= n.length; i++) out.push(out[i - 1] + n[i - 1]);\n  return out;\n}' },
    { name: 'length of another list', rule: INDEX, kind: 'lookalike', unseen: true, code: 'export const nextLabel = (labels: string[], used: string[]) => labels[used.length];' },
    { name: 'a value for the end', rule: INDEX, kind: 'lookalike', unseen: true, code: "export function scan(s: string) {\n  let n = 0;\n  for (let i = 0; i <= s.length; i++) n += (s[i] ?? ' ').length;\n  return n;\n}" },

    // Page maths. Contract: 10 per page, 21 orders, page 3 has exactly one order, no order twice.
    { name: 'first page skipped', rule: PAGES, kind: 'bug', line: 2, code: 'export function pageOf<T>(orders: T[], page = 1, size = 10) {\n  const start = page * size;\n  return orders.slice(start, start + size);\n}' },
    { name: 'partial last page not counted', rule: PAGES, kind: 'bug', line: 2, code: 'export function pageCount(total: number, pageSize: number) {\n  const totalPages = Math.floor(total / pageSize);\n  return totalPages;\n}' },
    { name: 'last item of every page lost', rule: PAGES, kind: 'bug', line: 3, code: 'export function pageOf<T>(orders: T[], page: number, size = 10) {\n  const start = (page - 1) * size;\n  return orders.slice(start, start + size - 1);\n}' },
    { name: 'page checked to start at one', rule: PAGES, kind: 'bug', unseen: true, line: 3, code: 'export function rows<T>(all: T[], page: number, perPage: number) {\n  if (page < 1) throw new Error("Pages start at 1");\n  return all.slice(page * perPage, (page + 1) * perPage);\n}' },
    { name: 'rounded page count', rule: PAGES, kind: 'bug', unseen: true, line: 1, file: 'a.js', code: 'export const numPages = (orders, perPage) => Math.round(orders.length / perPage);' },
    { name: 'page count returned directly', rule: PAGES, kind: 'bug', unseen: true, line: 2, code: 'export function getTotalPages(orders: string[], limit: number) {\n  return Math.trunc(orders.length / limit);\n}' },
    { name: 'correct pages from one', rule: PAGES, kind: 'lookalike', code: 'export function pageOf<T>(orders: T[], page = 1, size = 10) {\n  const start = (page - 1) * size;\n  return orders.slice(start, start + size);\n}' },
    { name: 'correct pages from zero', rule: PAGES, kind: 'lookalike', code: 'export function pageOf<T>(orders: T[], page = 0, size = 10) {\n  return orders.slice(page * size, page * size + size);\n}' },
    { name: 'correct page count', rule: PAGES, kind: 'lookalike', code: 'export const totalPages = (orders: string[], size: number) => Math.ceil(orders.length / size);' },
    { name: 'last page index from zero', rule: PAGES, kind: 'lookalike', unseen: true, code: 'export function lastPage(total: number, size: number) {\n  const lastPageIndex = Math.floor((total - 1) / size);\n  return lastPageIndex;\n}' },
    { name: 'page that holds an item', rule: PAGES, kind: 'lookalike', unseen: true, code: 'export const pageForItem = (index: number, size: number) => Math.floor(index / size) + 1;' },
    { name: 'full boxes', rule: PAGES, kind: 'lookalike', unseen: true, code: 'export const fullBoxes = (bottles: number, perBox: number) => Math.floor(bottles / perBox);' },
    { name: 'one extra item to know if there is more', rule: PAGES, kind: 'lookalike', unseen: true, code: 'export function peek<T>(all: T[], page: number, size: number) {\n  const start = (page - 1) * size;\n  const some = all.slice(start, start + size + 1);\n  return { rows: some.slice(0, size), more: some.length > size };\n}' },
    { name: 'page number with no known start', rule: PAGES, kind: 'context', unseen: true, code: 'export const pageOf = <T,>(orders: T[], page: number, size: number) => orders.slice(page * size, page * size + size);' },
    { name: 'wrong page size for the contract', rule: PAGES, kind: 'hard', line: 1, code: 'const PAGE_SIZE = 20;\nexport const pageOf = <T,>(orders: T[], page: number) => orders.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);' },
    { name: 'page start and size in different files', rule: PAGES, kind: 'hard', line: 2, code: "import { offsetFor } from './offset';\nexport const pageOf = <T,>(orders: T[], page: number) => orders.slice(offsetFor(page), offsetFor(page) + 9);" },
    { name: 'index from a helper', rule: INDEX, kind: 'hard', line: 2, code: 'const end = (list: unknown[]) => list.length;\nexport const latest = (items: string[]) => items[end(items)];' },
    { name: 'wrong operator, no assignment', rule: ASSIGN, kind: 'hard', line: 1, code: "export const canRefund = (o: { status: string }) => { if (o.status !== 'paid') return true; return false; };" },

    // Code that waits in order on purpose
    { name: 'waiting between tries', rule: 'AWAIT_IN_LOOP', kind: 'lookalike', code: 'export async function retry(run: () => Promise<boolean>) {\n  for (let i = 0; i < 3; i++) {\n    if (await run()) return true;\n  }\n  return false;\n}' },
    { name: 'next page depends on the last one', rule: 'AWAIT_IN_LOOP', kind: 'lookalike', unseen: true, code: 'export async function everything(load: (c: string | null) => Promise<{ next: string | null }>) {\n  let cursor: string | null = null;\n  do {\n    const page: { next: string | null } = await load(cursor);\n    cursor = page.next;\n  } while (cursor);\n}' },
    { name: 'steps that must keep their order', rule: 'AWAIT_IN_LOOP', kind: 'context', code: 'export async function migrate(steps: (() => Promise<void>)[]) {\n  for (const step of steps) {\n    await step();\n  }\n}' },
    { name: 'first item after a length check', rule: 'UNGUARDED_ARRAY_ACCESS', kind: 'lookalike', code: 'export function first(list: { id: string }[]) {\n  if (list.length === 0) return null;\n  return list[0].id;\n}' },
    { name: 'error hidden', rule: 'EMPTY_CATCH', kind: 'bug', line: 2, code: 'export function parse(t: string) {\n  try { return JSON.parse(t); } catch {}\n  return null;\n}' },
];
