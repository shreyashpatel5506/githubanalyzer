# Release review and Review Agent: guide

Everything here was built and tested on one computer with fake GitHub, AI and PayPal servers. Nothing was deployed, and no real account, key or payment was used.

## 1. See it yourself (about five minutes)

Needs Chrome and `npm install`. Do not run `next dev` at the same time.

```powershell
$env:SLOW = "500"
```
```powershell
npx playwright test review.spec.ts -g "from the sample" --headed
```
```powershell
npx playwright test review.spec.ts -g "the agent" --headed
```

The first story: sample review, Free scan, $3 test payment, fix for one of three problems, one pull request, merge, check, client summary, renewal, end of the plan. The second: agent on, push, one prepared change, double approval, one pull request, merge, verified.

All tests: `npm test` and `npm run test:e2e`. They block every address outside this computer.

## 2. What happens when a person clicks

| Click | Request | What is saved | What the person sees |
|---|---|---|---|
| Review changes since last scan | `POST /api/scan/enqueue` (`mode: changes`) | `repo_scans`, then `complete_review` updates `review_baselines` and `tracked_findings` in one step | New, still open, no longer detected, not checked |
| Generate Fix PR | `POST .../pr/preview` | `pull_request_suggestions` as `draft` | The exact lines. GitHub is not touched |
| Create pull request | `POST .../pr/create` with the preview's ID | `publishing`, then `published` with the link. One use is counted | View PR |
| Not an issue | `POST .../review/feedback` | `tracked_findings.feedback` | The finding leaves the list, with Undo. It returns if the code around it changes |
| Renew for 30 days | PayPal order, then `fulfill_payment()` | `payments`, `subscriptions.ends_at` | The new end date, only after the server confirmed the payment |
| Approve & create PR (agent) | `POST .../review/agent` (`decide`) | `agent_jobs.decision`, then the same steps as above | View PR |

A failed scan never replaces the last good review.

## 3. Costs

Checked on 2 January 2027. **Check each price again before you rely on it.**

- AI (`openai/gpt-oss-120b` on Groq): a news site reports $0.33 per million input tokens and $0.71 per million output tokens since 1 December 2026. Other pages still show $0.15 and $0.60. I used the higher price.
- PayPal India, payments from abroad: 4.40% plus a fixed fee. The fixed fee in USD was not found. I assumed $0.30.
- Token counts are estimates, not measurements: scan summary 4,000 in and 2,000 out, prepared fix 3,000 in and 1,500 out.

One scan with a written summary costs about $0.003. One prepared fix costs about $0.002. An agent review without a fix uses no AI.

| Pro, 30 days | Light | Typical | Heavy |
|---|---|---|---|
| Scans with summary / prepared fixes | 4 / 1 | 20 / 5 | 100 / 60 |
| AI cost | $0.01 | $0.06 | $0.40 |
| PayPal fee on $3 (partly assumed) | $0.43 | $0.43 | $0.43 |
| Left from $3 | $2.56 | $2.51 | $2.17 |
| Customers needed to pay $20 of fixed costs a month | 8 | 8 | 10 |
| Customers needed to pay $45 of fixed costs a month | 18 | 18 | 21 |

The $20 and $45 are example totals for hosting, and hosting plus a paid database. Not included because unknown: taxes, currency conversion, refunds, support time, README generation, database and server use above the included amounts.

At $3, PayPal's fixed fee costs far more than the AI. PayPal's India page lists a micropayment rate (6.00% plus a smaller fixed fee) that you can apply for.

### Starting with a low budget

| Service | Start with | Pay more when |
|---|---|---|
| Hosting | Vercel Pro, $20 a month with $20 of use included, one person. A free host that allows paid products, such as Netlify, may also work, but long scans were not tested there | Use goes above the included amount |
| Database | Supabase Free, $0. It can pause after a week without activity, and it holds 0.5 GB | Before the 0.5 GB is full: Pro starts at $25 a month |
| AI | Groq, pay for use, about $0.06 per typical Pro customer a month | Set a spending limit in the Groq account if it offers one |
| Review Agent | Off, $0 | The pilot works and real customers ask for it |

So the fixed cost can start at $20 a month, which about 8 Pro customers pay for. Checked on 2 January 2027.

## 4. Before going live

**Blocking**

1. Vercel says its Hobby plan is for non-commercial use only. A site that sells plans needs a paid Vercel plan or another host.
2. Test once with real test keys: GitHub sign-in, one scan, one pull request in a throwaway repository, one PayPal sandbox payment.
3. Run the database change on a copy of the real database first.

**Order**

1. Back up the database.
2. Run `supabase/migrations/20270102_release_review.sql`. It only adds things and can run twice.
3. Deploy the app with `REVIEW_AGENT_ENABLED=false` and `MEASURE_ENABLED=false`.
4. Scan one repository of your own twice and compare with the code.
5. Turn on the agent for yourself, then for the pilot.

**Going back:** deploy the previous version first, then run `supabase/rollback/20270102_release_review_rollback.sql`. It pauses agents and removes the new functions. Saved answers and pull request history stay.

**Watch daily in the first week**

- Scans with status `failed`, and `pending` or `processing` for more than 15 minutes.
- `pull_request_suggestions` that stay in `publishing`.
- Payments that are `completed` without `fulfilled_at`.
- `agent_jobs` with status `failed`.
- Error reference numbers that people send. The log has the same number, without code or keys.

**Stop and go back at once** for a second charge, a second pull request for one problem, a change in the wrong file, data of another account, or no access after payment.

## 5. Review Agent: live setup

Off for everybody until `REVIEW_AGENT_ENABLED=true`. Then each person turns it on for one branch.

1. The Agent tab shows a web address and a secret.
2. The person adds them in the repository's webhook settings on GitHub, with "Just the push event".
3. GitHub sends a first message. "Watching" appears only after that message and one successful review.

Limits: 200 reviews and 30 prepared fixes a month per person (`AGENT_MAX_REVIEWS_PER_MONTH`, `AGENT_MAX_FIXES_PER_MONTH`). It pauses itself when the plan ends, GitHub access is lost or the review limit is reached.

Known limit: there is no timer. If the server stops in the middle of a review, the saved job continues at the next push, visit to the tab or "Run now". A scheduled call to `/api/workers/agent` would close this gap. For the same reason there is no weekly automatic review yet.

Try it on your computer without GitHub, with the app running and the agent turned on:

```powershell
$env:AGENT_SECRET = "<secret from the Agent tab>"
```
```powershell
node scripts/agent-simulator.mjs "<address from the Agent tab>" <github repository id> main <commit sha>
```

## 6. Smaller GitHub permission (proposal, not built)

Today's sign-in asks for `repo`: read and write access to every repository. GitHub's OAuth sign-in has no smaller choice that includes private repositories. A **GitHub App** lets people choose single repositories and gives keys that end after an hour.

1. Register an App with Contents (read and write), Pull requests (read and write) and Metadata (read).
2. Add it beside the current sign-in, behind a switch that is off.
3. New people use the App. Existing people move when they next connect.
4. Remove the old sign-in after everybody moved, and delete the saved keys.

With an App, push messages also arrive without the manual webhook step. This changes what people agreed to, so it needs the owner's decision.

## 7. Measuring

`SELECT * FROM pilot_metrics('2027-02-01', '2027-03-01');` shows, for people who signed up in that period: first scan, useful finding, fix prepared, pull request merged, came back for another revision, paid, paid again. Each person counts once. It reads records the app saves anyway.

"Sample finished" counts browser sessions, only when `MEASURE_ENABLED=true`, as one number a day without personal data. "Paid again" also counts an early renewal, so use the separate day-30 check below for loyalty.

The app already loaded Vercel Analytics and Speed Insights before this work. I did not change that.

## 8. Pilot with ten people

**Who:** ten people who agree, each looking after at least two JavaScript or TypeScript client repositories, with a release in the next two weeks. Nobody was contacted.

**Questions, without hints**

1. Tell me about the last time you handed a release to a client.
2. What did you do to check the code before it?
3. What did you expect to see on this screen?
4. Show me what you would do next.
5. What would you use if this did not exist?

**Worth continuing (day 7):** at least 6 of 10 people marked one finding useful and reviewed a second revision.

**Check again after day 30:** how many paid a second time after the first 30 days, out of those who paid. Fewer than 3 of 10 people paying again means: sell it as a one-time release check, not as a monthly plan.

**Stop early:** any case from "Stop and go back at once", or more than 1 in 5 answered findings marked "Not an issue".
