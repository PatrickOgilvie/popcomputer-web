# State machines

Some of what the framework keeps changes over a sequence of requests: a
count, a cookie, a cached value, a one-time token. Each is a state machine,
whether or not its code says so, and each promises something that concurrent
requests, other tabs, prefetches, retries and expiry can break. This page
lists them, says what each promises, and points to the TLA+ models in
[`state-machines/`](state-machines/) that check the promises over every
order of steps within small bounds. The models are checked with TLC through
pstack's `/statechart` skill, which also draws the charts here; the
project's own verify skill, `.claude/skills/verify-state-machines`, says how
to check a change against them.

## The lifecycles

| Lifecycle | Where | States | What moves it |
|---|---|---|---|
| An account's sign-ins | `src/effect/sign-in-limits.ts` `withinSignInLimits`, `sweepSignInFailures` | spent, counting, cooling, cooled: conditions on its `rateLimit` row | a password sign-in, its answer, time, the sweep |
| Inertia's history | `src/middleware.ts` `web()`, `src/page-version.ts` | per tab: its key, its entries, its page's version; per browser: the session cookie and the clear | a page, an answer that ends or starts a session, Back |
| Flash and a failed form's errors | `src/flash.ts` `flashCookieTable`, `openFlash` | empty, holding (for a page's address, or for the next page), unreadable | the answer actually sent: a page at its address or another, a redirect from it or another, anything else, a prefetch |
| Purges a route owes | `src/effect/response-cache.ts` `pendingPurgesTable`, `pendingCacheTagsTable` | open with tags and whether a write committed, then settled; a later add is a defect | `purgeCache`, `tagCache`, a committed write, the work's success or failure |
| `routes.run`, `routes.queue`, `routes.scheduled` | `src/effect/routing.ts` `runJobs`, `failRun`, `run` | registered, done, resolved or rejected; a message acked or retried | the job's exit, its purge |
| Background work of a request | `src/effect/bridge.ts` `createBackgroundSupervisor` | idle, pending, draining, drained, disposed | `background()`, `waitUntil`, the runtimes' disposal |
| The default page cache | `src/page-cache.ts` | per request: dynamic or not; per URL: stored with a deploy's id | a read of a header, binding or the database; the response |
| The data cache | `src/cache.ts` `cache`, `cacheGet`, `cacheSet`, `invalidateCacheTags` | an entry fresh, stale or expired; a tag's generation | a read, a store, a purge |
| The session lookup | `src/effect/auth.ts` `loadUserMiddleware` | the request's user, set once before the action; renewal cookies | the lookup, a renewal, a revocation |
| An address and its links | `docs/address-hooks.md`, `docs/proving-addresses.md`, `docs/auth-plugins.md`, `tests/better-auth/fixture.ts`, `tests/better-auth/app.ts` | none, registered with its latest sign-up's pending password, proven; a link's token unused or used | sign-up, a later sign-up for it, the link's page with that password, sign-in, change-email |
| Application cookies | `src/effect/cookies.ts` | the browser's value; a signed one's signature | `set`, `clear`, the next request |
| Guards and bound records | `src/effect/routing.ts`, `src/effect/guard.ts` | per guarded binding: undecided, read, decided | a guard's read, its layer built, `bound()` |

[The tables](state-machine-tables.md) hold each machine whose table is in the code.

## The models

Each model holds the code as it is, `Design = "code"`, and the code of
release 1.6.0, `Design = "1.6"`, on which every rule breaks: a rule never
seen to fail proves nothing. Each `.cfg` beside a model sets its bounds.

### An account's sign-ins

[`SignInLimits.tla`](state-machines/SignInLimits.tla): three guessers and
the owner, `max` 2, a cooldown of one tick and a window of four.

- **AtMostMaxGuessesAtOnce**: however many guesses arrive together, at most
  `max` reach the password check, unless the owner signs in between them.
- **NoFreshBudgetAfterCooldown**: once the account has cooled down, its count
  starts again from 1 only after a whole window with no guess, counted from
  the end of the cooldown.
- **OwnerSignInClearsCount**: after the owner signs in, only failures after
  that count.

All three hold on the code over 23,529 states. On 1.6, which read the count
before Better Auth's call and wrote it after, three guesses sent together
all reached the check; a guess that failed while the owner's password was
checked stayed counted; and a count past `max` started again a window after
its last failure, its cooldown spent toward the window. The code counts
each sign-in in one conditional upsert before the call, and its row lasts a
window past the end of its cooldown. In the whole graph of a smaller model,
a sign-in during a cooldown is refused and stays there:

```mermaid
stateDiagram-v2
  s0: No sign-ins counted
  s1: Counting sign-ins, a password being checked
  s2: Cooling down, a password being checked
  s3: Counting sign-ins
  s4: Cooldown over, count kept, a password being checked
  s5: No sign-ins counted, a password being checked
  s6: Cooling down
  s7: Cooldown over, count kept
  [*] --> s0
  s0 --> s1: a guess is counted or the owner sends the password
  s1 --> s2: the owner sends the password or a guess is counted
  s1 --> s3: a guess fails
  s1 --> s0: the owner signs in
  s2 --> s4: time passes
  s2 --> s5: the owner signs in
  s3 --> s2: the owner sends the password or a guess is counted
  s2 --> s0: the owner signs in
  s4 --> s5: the owner signs in
  s4 --> s2: a guess is counted or the owner sends the password
  s5 --> s1: a guess is counted
  s5 --> s0: a guess fails
  s2 --> s6: a guess fails
  s4 --> s0: the owner signs in
  s6 --> s7: time passes
  s4 --> s7: a guess fails
  s7 --> s2: a guess is counted or the owner sends the password
```

The model leaves out the Rate Limiting binding, which only narrows a burst
at each Cloudflare location, and the password hash's cost.

### Inertia's history

[`HistoryClear.tla`](state-machines/HistoryClear.tla): two tabs, Ada and
Grace, eight steps, with `history.encrypt`'s default and with `true`, and partial
reloads.

- **BackShowsNoOneElsesPage**: Back never shows a member's page from history
  in a tab whose page is now someone else's, or a guest's, without asking the
  server.

It holds on the code in both modes. Through 1.13 it broke a second way: a partial
reload after the session changed took the new visitor's version and kept the old
visitor's props, which the client merges, so Back then showed them
(`HistoryClear.1.13.cfg` keeps that path). The code answers such a reload with the
409 that reloads the page in full. On 1.6,
the one-time clear reached only the tab that showed the first page after a
switch: Ada signs in, tab 1 shows her page, Grace signs in, tab 2 shows a
page and takes the clear, tab 1 shows Grace's page, and Back in tab 1 shows
Ada's. Under `encrypt: true`, a cookie that simply expired cleared nothing.
The code gives a signed-in page a version that names its user, and Inertia
asks the server for an entry whose version is not the current page's.

The model leaves out Inertia's prefetch cache. Back pressed in a tab before
it asks for any page after the session ended elsewhere is still answered
from that tab's history: only the server knows the session ended.

### The data cache

[`DataCache.tla`](state-machines/DataCache.tla): one value under one tag,
and `cacheSet` given the Effect that reads the record, or, as
`CacheSetGiven = "value"`, a value its request or job read in an earlier
step.

- **NoReadAfterPurgeReturnsTheOldValue**: once a write's purge has run, no
  read returns the value from before it, but one `cacheSet` was given after
  the purge.
- **CacheSetStoresOnlyCurrentValues**: `cacheSet` stores no value a purge has
  already replaced where a read would find it. Given its read, `cacheSet`
  reads the generations first, as `cache` does, so a value the read returned
  before a purge is stored under the older generation and never read. Given
  a value, it stores nothing once a tag's generation was made after its
  request or job began, which a generation's name says.

Both hold on the code: given its read over 402 states
(`DataCache.code.cfg`), and given a value over 425
(`DataCache.code.value.cfg`), as `tests/cache.test.ts` also finds. Before
the work's start was checked, the second broke in three steps given a value.
A purge writes a new generation whether or not the store shows one. On
1.6, `cacheSet` stored no tag and `cacheGet` read none: a value stored by
`cache` or `cacheSet`, its record written and purged, came back from
`cacheGet`. `cache` reads the generations
before it computes, so a purge during its computation leaves the value a
miss. The model leaves out time, so `ttl`, and KV's eventual consistency,
which [the data cache](data-cache.md) describes.

### A magic link

[`MagicLink.tla`](state-machines/MagicLink.tla): the member's link, and a
mail scanner that fetches it and presses no button.

- **OnlyTheMemberSignsIn**: no one but the member signs in with their link.
- **TheMemberSignsIn**: the member who follows an unexpired link is signed in.

Both hold on the code, whose link opens a page whose button posts the token.
On 1.6's template, the scanner's fetch signed it in and left the member's
click on an expired link.

### A failed form's errors

[`Flash.tla`](state-machines/Flash.tla): a form that fails, and another
request from the same browser, a poll or another tab, that renders a page at
another address or at the form's own.

- **TheFormShowsItsErrors**: the form's errors show on the page its redirect
  lands on. The cookie names that page's address, and a page at another
  address takes none of them and writes the cookie only for what it changed,
  since what its request sent may be older than the cookie.

It holds on the code when the other page is at another address
(`Flash.cfg`), and breaks when it is at the form's own (`Flash.same.cfg`), a
known limit below. On 1.15.0 (`Flash.1.15.cfg`), whose cookie named no page,
it broke whichever page the other request rendered. Inertia follows the
form's redirect at once, so only a request in flight then can take them.

## Known limits

The models found these, or the inventory did. They are open: each is fixed
in 1.x where the fix breaks no application, and the rest wait for 2.0.

- A failed form's errors, and flash values, go to the page their redirect
  leads to, but the cookie is one per browser: two tabs on that same address,
  or a page there and its reload, may each take or both show them. Those a
  redirect to another site leaves go to whichever page renders next.
- A visit served from Inertia's prefetch cache never reaches the server, so a
  flash waits for the next page that does. Only Inertia's client can change
  that.
- A chunk a deploy removed fails after the server answered: the page reloads, and
  the flash it took has gone. Keeping it needs the browser to say it showed
  the page.
- A job is retried whole when its purge still fails after two more tries, and
  Cloudflare Queues deliver a message at least once, so a job must be safe to
  run twice, as [background work](background.md) says.
- A value given to `cacheSet` outside a route or job, as in a script, or read
  before its request or job began, is stored as current when a purge ran
  before `cacheSet`, until its `ttl`.
- A GET that read a record before a write, and whose response Workers Cache
  stores more than ten seconds after the write's purge, keeps the old page
  until its `maxAge`. Each purge of Workers Cache is repeated once, ten
  seconds after it succeeds, for responses stored in between.
- A signed cookie's value an earlier release wrote, before the expiry was
  signed with it, stays valid after its `Max-Age` until the cookie is set
  again or its secret changes.
