/** Free articles. Every example marked with a rule is checked by our real scanner in tests/unit/guides.test.ts. */
export type Section = { heading: string; text: string[]; code?: string; rule?: string; list?: string[] };
export type Guide = { slug: string; title: string; description: string; updated: string; answer: string; sections: Section[] };

export const GUIDES: Guide[] = [
    {
        slug: 'array-length-index-undefined', updated: '2027-01-02',
        title: 'Why items[items.length] is undefined in JavaScript',
        description: 'Reading items[items.length] always gives undefined. See why, how to get the last item safely, and what to do with an empty list.',
        answer: 'JavaScript lists start at 0, so the last item is at items.length - 1. Reading items[items.length] looks one place after the end, where there is nothing.',
        sections: [
            { heading: 'The bug', rule: 'INDEX_PAST_END', text: ['A list of three orders has places 0, 1 and 2. Its length is 3, and place 3 is empty. JavaScript gives undefined without an error, so the mistake often shows up later, somewhere else.'], code: 'export function latestOrder(orders: string[]) {\n  return orders[orders.length];\n}' },
            { heading: 'The fix', text: ['Subtract one, or use at(-1), which counts from the end.'], code: 'export function latestOrder(orders: string[]) {\n  return orders.at(-1);\n}' },
            { heading: 'The same mistake in a loop', rule: 'INDEX_PAST_END', text: ['A loop with <= runs one time too many. Use < instead.'], code: 'export function total(prices: number[]) {\n  let sum = 0;\n  for (let i = 0; i <= prices.length; i++) sum += prices[i];\n  return sum;\n}' },
            { heading: 'Do not forget the empty list', text: ['With an empty list, both correct versions still give undefined. Decide what should happen then: show a message, return early, or use a default value.', 'TypeScript warns about this only when noUncheckedIndexedAccess is turned on in tsconfig.json.'] },
            { heading: 'How to test it', text: ['Test with no items, one item and two items. The case with one item finds this bug at once.'] },
        ],
    },
    {
        slug: 'empty-catch-block', updated: '2027-01-02',
        title: 'Empty catch block: what it hides and how to fix it',
        description: 'An empty catch block makes a failure look like success. Learn what to write instead, and when ignoring an error is fine.',
        answer: 'An empty catch block throws the error away. The code goes on as if everything worked, and nobody finds out. Log the error, show it, or throw it again.',
        sections: [
            { heading: 'The problem', rule: 'EMPTY_CATCH', text: ['If the payment service is down, this function returns normally. The shop thinks the payment was saved.'], code: 'export async function savePayment(save: () => Promise<void>) {\n  try {\n    await save();\n  } catch {}\n}' },
            { heading: 'The fix', text: ['Write down what failed and let the caller decide what to do.'], code: "export async function savePayment(save: () => Promise<void>) {\n  try {\n    await save();\n  } catch (error) {\n    console.error('Payment was not saved', error);\n    throw error;\n  }\n}" },
            { heading: 'When ignoring an error is fine', text: ['Sometimes a failure really does not matter, for example when a saved setting cannot be read and a default is good enough. Then use the default inside the catch block and say why in a comment.'] },
            { heading: 'How to test it', text: ['Make the inner call fail once. Then check that the error appears in your log and that the person sees a useful message.'] },
        ],
    },
    {
        slug: 'assignment-instead-of-comparison', updated: '2027-01-02',
        title: 'One equals sign in an if statement: = instead of ===',
        description: 'if (role = "admin") gives everyone the same result and changes the value. See how to find and fix this JavaScript mistake.',
        answer: 'One equals sign stores a value. Three equals signs compare two values. With one sign, the condition does not ask anything: it changes the variable and then uses the new value.',
        sections: [
            { heading: 'The bug', rule: 'ASSIGNMENT_IN_CONDITION', text: ['Here every person becomes an admin, because the text "admin" counts as true.'], code: "export function canDelete(user: { role: string }) {\n  if (user.role = 'admin') {\n    return true;\n  }\n  return false;\n}" },
            { heading: 'The fix', text: ['Compare with three equals signs.'], code: "export function canDelete(user: { role: string }) {\n  return user.role === 'admin';\n}" },
            { heading: 'When it is done on purpose', text: ['Some loops store and check a value in one step, such as while ((match = pattern.exec(text))). Extra brackets around the assignment show other people that it is intended.'] },
            { heading: 'How to stop it from coming back', text: ['ESLint has a rule for this called no-cond-assign. It is part of the recommended rules.', 'Also test the case that should be refused. A test that checks only an admin does not find this bug.'] },
        ],
    },
    {
        slug: 'await-in-loop', updated: '2027-01-02',
        title: 'Await in a loop: when it is slow and when it is right',
        description: 'Await inside a for loop handles one item at a time. Learn when Promise.all is faster, and when the loop must stay as it is.',
        answer: 'An await inside a loop waits for each item before it starts the next one. That is slow for independent work, but correct when the order matters or a service allows only a few requests.',
        sections: [
            { heading: 'One after the other', rule: 'AWAIT_IN_LOOP', text: ['If one request takes 200 ms, 20 requests take about 4 seconds.'], code: 'export async function loadAll(ids: string[], load: (id: string) => Promise<string>) {\n  const results: string[] = [];\n  for (const id of ids) {\n    results.push(await load(id));\n  }\n  return results;\n}' },
            { heading: 'All at the same time', text: ['Promise.all starts all of them and keeps the results in the same order.'], code: 'export async function loadAll(ids: string[], load: (id: string) => Promise<string>) {\n  return Promise.all(ids.map((id) => load(id)));\n}' },
            { heading: 'Keep the loop when', text: [], list: ['each step needs the result of the step before', 'the steps must happen in order, such as database migrations', 'the other service limits how many requests you may send', 'there are thousands of items, which would all start at once'] },
            { heading: 'One failure', text: ['Promise.all fails as soon as one item fails, although the others keep running. Use Promise.allSettled if you want every result, including the failures.'] },
        ],
    },
    {
        slug: 'pagination-missing-items', updated: '2027-01-02',
        title: 'Pagination skips or repeats items: how to find the mistake',
        description: 'Items missing from page 1, or shown twice? Check the start of each page with a simple test of 21 items and 10 per page.',
        answer: 'Most pagination bugs are a wrong start position. If page numbers begin at 1, a page starts at (page - 1) * size. If they begin at 0, it starts at page * size.',
        sections: [
            { heading: 'The bug', rule: 'PAGINATION_GAP', text: ['Page 1 starts at item 10 here, so nobody ever sees the first ten orders.'], code: 'const pageSize = 10;\n\nexport function pageOf(orders: string[], page = 1) {\n  const start = page * pageSize;\n  return orders.slice(start, start + pageSize);\n}' },
            { heading: 'The fix', text: ['Subtract one from the page number before you multiply.'], code: 'const pageSize = 10;\n\nexport function pageOf(orders: string[], page = 1) {\n  const start = (page - 1) * pageSize;\n  return orders.slice(start, start + pageSize);\n}' },
            { heading: 'The test that finds it', text: ['Use 21 items and 10 per page. Page 1 and page 2 have ten items each, and page 3 has exactly one. Put all pages together: you must get all 21 items, each one once.'] },
            { heading: 'The number of pages', text: ['Use Math.ceil(total / size). Math.floor loses the last page when it is not full.'] },
            { heading: 'Items that move while people read', text: ['If new items are added at the top, page 2 can repeat an item from page 1 even when the maths is right. Sort by a fixed order, or continue from the last item the person saw.'] },
        ],
    },
    {
        slug: 'api-key-committed-to-github', updated: '2027-01-02',
        title: 'You pushed an API key to GitHub: what to do first',
        description: 'Deleting the line is not enough, because the key stays in the Git history. Follow these steps in the right order.',
        answer: 'Cancel the key first. Deleting the line does not help, because the key stays in the Git history and others may already have copied it.',
        sections: [
            { heading: 'Do this now, in this order', text: [], list: ['Cancel the key at the service that gave it to you, and make a new one.', 'Check that service for use and costs you do not know.', 'Put the new key in an environment variable, never in the code.', 'Add your .env files to .gitignore.', 'Then, if you need to, remove the old key from the Git history.'] },
            { heading: 'The problem in code', rule: 'HARDCODED_SECRET', text: ['Everyone who can read the repository can use this key.'], code: "const apiKey = 'demo_4f9a8b7c6d5e4f3a2b1c';\n\nexport const headers = { Authorization: `Bearer ${apiKey}` };" },
            { heading: 'The fix', text: ['Read it from the environment and stop early when it is missing.'], code: "const apiKey = process.env.SHOP_API_KEY;\nif (!apiKey) throw new Error('SHOP_API_KEY is missing');\n\nexport const headers = { Authorization: `Bearer ${apiKey}` };" },
            { heading: 'Watch out with browser code', text: ['Code that runs in the browser can be read by everyone. In Next.js, a variable that starts with NEXT_PUBLIC_ is sent to the browser, so never put a secret in one.'] },
            { heading: 'Stop it from happening again', text: ['GitHub can look for known kinds of keys and stop a push that has one. Look for secret scanning and push protection in the settings of your repository.'] },
        ],
    },
    {
        slug: 'client-handoff-checklist', updated: '2027-01-02',
        title: 'Checklist before you hand a JavaScript project to a client',
        description: 'A short release checklist for freelancers: what to test, what to look for in the last changes, and what to write to your client.',
        answer: 'Look at what changed since the last version, test the edges of those changes, remove secrets, and tell your client what you did not check.',
        sections: [
            { heading: '1. Look at what changed', text: ['You do not have to read everything again. Compare with the last version your client accepted. New bugs are usually in new code, or in code that uses it.'] },
            { heading: '2. Test the edges', text: [], list: ['an empty list, one item, and one item more than fits on a page', 'a person who is not allowed to do something', 'a request that fails or takes a long time', 'a phone, and only the keyboard'] },
            { heading: '3. Search for common mistakes', text: [], list: ['empty catch blocks', 'one equals sign inside an if', 'items[items.length]', 'keys and passwords in the code', 'console.log lines you forgot'] },
            { heading: '4. Check the way to production', text: [], list: ['the production build works on a clean copy', 'every environment variable is written down, without its value', 'there is a backup, and you know how to go back'] },
            { heading: '5. Write a short note to your client', text: ['Say what changed, what is still open and what nobody checked. The last part feels uncomfortable, but it prevents the argument later.'] },
        ],
    },
];

export const findGuide = (slug: string) => GUIDES.find((guide) => guide.slug === slug);
